import type { AgentSession } from "../pi-sdk";
import { disposePiSession } from "../pi-session";
import { terminalReply } from "../mintbot-tasks";
import { maskSecrets } from "../../utils/secret-mask";
import { DialogueStore, wakeMode, type Actor, type Letter, type MessageInput } from "./store";
import type { MintBotAgentPool } from "../mintbot-agent-pool";

interface Options {
  pool: MintBotAgentPool;
  active: (message?: Letter) => boolean;
  authorized: (actor: Pick<Actor, "clientId" | "requestId">) => boolean;
  open: (actor: Actor, signal: AbortSignal, runId: string) => Promise<AgentSession>;
  foreground: (id: string, control: AbortController) => () => void;
  wakeMain: () => void;
  changed: () => void;
  error: (error: unknown) => void;
}
type Flight = {
  session: AgentSession;
  actor: Actor;
  runId: string;
  control: AbortController;
  batch: Map<string, boolean>;
};
function packet(m: Letter) {
  return {
    customType: "mibo-agent-message",
    display: false,
    details: { messageId: m.messageId, from: m.from, source: m.source },
    content:
      "MiBo 会话消息（来源由主机核对）" +
      JSON.stringify({
        source: m.source,
        scheduledOrigin: m.scheduledOrigin,
        from: m.from,
        messageId: m.messageId,
        replyTo: m.replyTo,
        refs: m.refs,
        taskId: m.taskId,
        scheduleId: m.scheduleId,
        occurrenceId: m.occurrenceId,
        text: m.text,
      }),
  };
}
export class DialogueRuntime {
  private live = new Map<string, Flight>();
  private runners = new Map<string, Promise<void>>();
  private listeners = new Map<string, (m: Letter) => void>();
  private executing = new Map<string, { actor: Letter; control: AbortController }>();
  private suspended = true;
  private initialized = false;
  constructor(
    readonly store: DialogueStore,
    private options: Options,
  ) {}
  get main() {
    return this.store.main;
  }
  ownsRun(id: string, run: string) {
    const job = this.executing.get(run);
    return job?.actor.to === id && !job.control.signal.aborted && !this.suspended;
  }
  busy(id: string) {
    return this.live.has(id) || this.runners.has(id);
  }
  check(actor: Pick<Actor, "clientId" | "requestId">, message?: Letter) {
    if (this.suspended || !this.options.active(message) || !this.options.authorized(actor))
      throw Error("会话已停用或来源已失效。");
  }
  start() {
    if (!this.initialized) {
      this.store.recover();
      this.initialized = true;
    }
    this.suspended = false;
    this.refresh();
  }
  refresh() {
    for (const { actor, control } of this.executing.values())
      if (this.suspended || !this.options.active(actor) || !this.options.authorized(actor)) control.abort();
    for (const key of this.listeners.keys()) {
      const m = this.store.get(key);
      if (m?.endedAt) {
        const accept = this.listeners.get(key);
        this.listeners.delete(key);
        accept?.(m);
        continue;
      }
      if (
        m?.state === "queued" &&
        (this.suspended ||
          !this.options.active(m) ||
          !this.options.authorized(m) ||
          this.store.peer(m.to)?.state !== "active")
      )
        this.finish(key, "interrupted", undefined, "定时目标不可用。");
    }
    if (!this.options.active() || this.suspended || !this.store.exists()) return;
    for (const id of this.store.recipients()) this.wake(id);
  }
  stopRun(actor: string, runId: string) {
    const f = [...this.live.values()].find((item) => item.runId === runId);
    if (!f || f.actor.sessionId === this.main) throw Error("找不到正在执行的通用会话。");
    if (actor !== this.main && this.store.peer(f.actor.sessionId)?.creatorSessionId !== actor)
      throw Error("仅创建者或 MiBo 可停止此执行。");
    f.control.abort();
    return { runId, stopRequested: true };
  }
  async pause() {
    this.suspended = true;
    this.refresh();
    await Promise.allSettled([...this.runners.values()]);
  }
  send(op: string, actor: Actor, input: MessageInput, source: Letter["source"] = "agent") {
    if (source === "schedule" && input.independent) {
      if (this.suspended || !this.options.authorized(actor)) throw Error("计划来源已失效。");
    } else this.check(actor);
    const m = this.store.post(op, actor, input, source);
    if (m.state === "queued") {
      if (!this.options.active(m)) this.finish(m.messageId, "interrupted", undefined, "会话已停用。");
      else this.wake(m.to);
    }
    return this.store.get(m.messageId)!;
  }
  private finish(id: string, state: Letter["state"], result?: string, reason?: string) {
    this.store.change(id, { state, result, reason, endedAt: Date.now() });
    const listener = this.listeners.get(id);
    if (listener) {
      this.listeners.delete(id);
      listener(this.store.get(id)!);
    }
  }
  wait(id: string, signal: AbortSignal): Promise<Letter> {
    const m = this.store.get(id)!;
    if (!wakeMode(m) || m.endedAt) return Promise.resolve(m);
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.listeners.delete(id);
        const row = this.store.get(id);
        if (row?.state === "queued") this.finish(id, "interrupted", undefined, "定时执行已停止。");
        this.executing.get(id)?.control.abort();
        reject(signal.reason);
      };
      if (signal.aborted) return abort();
      this.listeners.set(id, (reply) => {
        signal.removeEventListener("abort", abort);
        resolve(reply);
      });
      signal.addEventListener("abort", abort, { once: true });
    });
  }
  private runnable(id: string) {
    if (this.suspended || !this.store.exists()) return;
    if (id !== this.main && this.store.peer(id)?.state !== "active") return;
    return this.store.pending(id).find((m) => wakeMode(m) && this.options.active(m));
  }
  // Only the existing foreground queue may acquire the main Pi journal.
  claimMain() {
    const next = this.runnable(this.main);
    return next ? () => this.drive(next) : undefined;
  }
  wake(id: string) {
    if (this.suspended) return;
    const current = this.live.get(id);
    if (current && current.session.isStreaming) {
      if (id !== this.main && this.store.peer(id)?.state !== "active") return;
      for (const m of this.store.pending(id)) {
        if (
          !this.options.active(m) ||
          m.delivery === "nextTurn" ||
          m.delivery === "prompt" ||
          m.source === "schedule" ||
          m.clientId !== current.actor.clientId ||
          (m.scheduledOrigin && !current.actor.scheduledOrigin)
        )
          continue;
        if (!this.options.authorized(m)) {
          this.finish(m.messageId, "failed", undefined, "发起设备已解除配对。");
          continue;
        }
        if (!this.store.claim(m.messageId, current.runId)) continue;
        current.batch.set(m.messageId, false);
        // Do not await the receiver from the sending tool. The SDK admits the message at a safe boundary.
        void current.session
          .sendCustomMessage(packet(m), m.delivery === "context" ? { triggerTurn: false } : { deliverAs: m.delivery })
          .catch((error) => {
            if (current.batch.get(m.messageId) === false) {
              current.batch.delete(m.messageId);
              this.finish(m.messageId, "failed", undefined, String(error));
            }
          });
      }
    }
    if (id === this.main) {
      this.options.wakeMain();
      return;
    }
    if (this.runners.has(id) || !this.runnable(id)) return;
    const runner = this.options.pool.run(id, async () => {
      for (let m = this.runnable(id); m; m = this.runnable(id)) await this.drive(m);
    });
    this.runners.set(id, runner);
    void runner.then(
      () => {
        this.runners.delete(id);
        if (this.runnable(id)) this.wake(id);
      },
      (e) => {
        this.runners.delete(id);
        this.options.error(e);
      },
    );
  }
  // A busy receiver may finish before the SDK pulls a queued steer. Keep it pending until consumption.
  async attach(session: AgentSession, actor: Actor, control: AbortController, runId: string, first?: Letter) {
    const id = actor.sessionId;
    const flight: Flight = { session, actor, control, runId, batch: new Map() };
    if (first) flight.batch.set(first.messageId, false);
    const off = session.subscribe((event) => {
      // A second message may have arrived while the journal and model were
      // opening, before isStreaming was true. Admit it on the SDK's first
      // safe boundary without starting another run.
      if (event.type === "agent_start" && this.live.get(id) === flight && this.store.exists()) this.wake(id);
      if (
        event.type === "message_start" &&
        event.message.role === "custom" &&
        event.message.customType === "mibo-agent-message"
      ) {
        const key = (event.message.details as { messageId: string })?.messageId;
        if (flight.batch.has(key)) {
          flight.batch.set(key, true);
          this.store.change(key, { state: "submitted" });
        }
      }
    });
    const close = (reason?: string, body?: string) => {
      off();
      if (this.live.get(id) === flight) this.live.delete(id);
      for (const [key, seen] of flight.batch) {
        if (!seen && key !== first?.messageId && !reason) {
          this.store.change(key, { state: "queued", runId: undefined });
          continue;
        }
        const m = this.store.get(key);
        if (m)
          this.finish(
            key,
            reason ? (control.signal.aborted ? "interrupted" : "failed") : "completed",
            key === first?.messageId && id !== this.main ? body : undefined,
            reason,
          );
      }
      if (id !== this.main) {
        const usage = session.getContextUsage?.();
        const last = session.messages.filter((m) => m.role === "assistant").at(-1);
        this.store.usage(id, {
          contextTokens: usage?.tokens ?? null,
          contextWindow: usage?.contextWindow ?? null,
          lastInput: last?.usage?.input,
          lastOutput: last?.usage?.output,
          lastCacheRead: last?.usage?.cacheRead,
          measuredAt: Date.now(),
        });
      }
      if (flight.batch.size) this.options.changed();
    };
    try {
      if (this.store.exists() && this.options.active())
        for (const m of this.store.pending(id)) {
          if (wakeMode(m)) continue;
          if (!this.options.authorized(m)) {
            this.finish(m.messageId, "failed", undefined, "来源已失效。");
            continue;
          }
          if (!this.store.claim(m.messageId, runId)) continue;
          flight.batch.set(m.messageId, false);
          await session.sendCustomMessage(packet(m), {
            deliverAs: m.delivery === "nextTurn" ? "nextTurn" : undefined,
            triggerTurn: false,
          });
        }
      this.live.set(id, flight);
      return close;
    } catch (e) {
      close(String(e));
      throw e;
    }
  }
  private async drive(m: Letter) {
    const id = m.to,
      run = m.messageId;
    if (!this.runnable(id) || !this.store.claim(run, run)) return;
    const control = new AbortController();
    this.executing.set(run, { actor: m, control });
    let session: AgentSession | undefined,
      finish: ((err?: string, text?: string) => void) | undefined,
      reason: string | undefined,
      body: string | undefined;
    let release: (() => void) | undefined;
    const abort = () => {
      void session?.abort().catch(this.options.error);
    };
    try {
      this.check(m, m);
      if (id === this.main) release = this.options.foreground(run, control);
      const actor: Actor = {
        sessionId: id,
        clientId: m.clientId,
        scheduledOrigin: m.scheduledOrigin,
        requestId: m.requestId,
        settings: this.store.require(id)?.settings ?? {},
      };
      session = await this.options.open(actor, control.signal, run);
      this.check(m, m);
      control.signal.throwIfAborted();
      control.signal.addEventListener("abort", abort, { once: true });
      finish = await this.attach(session, actor, control, run, m);
      this.check(m, m);
      control.signal.throwIfAborted();
      // Observe this launch only. A provider that stops early must never cause
      // the previous turn's answer to be reported as a fresh execution result.
      let last: Parameters<typeof terminalReply>[0] | undefined;
      const releaseEnd = session.subscribe((event) => {
        if (event.type === "message_end" && event.message.role === "assistant") last = event.message;
      });
      try {
        await session.sendCustomMessage(packet(m), { triggerTurn: true });
      } finally {
        releaseEnd();
      }
      control.signal.throwIfAborted();
      const reply = last ? terminalReply(last) : undefined;
      // Ordinary correspondence does not require a textual reply.
      if (m.source === "agent" && last?.stopReason === "stop" && !reply?.result) return;
      if (reply?.state === "failed") {
        body = reply.result;
        throw Error(reply.error);
      }
      if (!reply && m.source === "schedule") throw Error("定时执行没有返回新的模型回执。");
      if (reply?.state === "stopped") throw Error("会话执行中断。");
      if (reply?.state === "result") body = reply.result;
    } catch (e) {
      reason = maskSecrets(e instanceof Error ? e.message : String(e)) || "会话执行未完成。";
    } finally {
      this.executing.delete(run);
      control.signal.removeEventListener("abort", abort);
      try {
        if (finish) finish(reason, body);
        else this.finish(run, control.signal.aborted ? "interrupted" : "failed", undefined, reason);
      } finally {
        try {
          if (session) await disposePiSession(session);
        } finally {
          release?.();
        }
      }
    }
  }
}
