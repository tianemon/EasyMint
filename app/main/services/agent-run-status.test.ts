import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, AgentSessionEvent } from "./pi-sdk";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { AgentService } from "./agent-service";
import type { Store } from "./store";
import { removeDesktopSessions, setDesktopSessions } from "./session-visibility";
import { backgroundShellRegistry, type BackgroundShell } from "./background-shell/registry";
import { createDelegation, finishDelegation, resetRegistry } from "./task/registry";

const sent = vi.hoisted(() => ({ events: [] as Array<{ channel: string; data: unknown }>, dispose: vi.fn(async () => {}) }));
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./ipc-broadcast", () => ({
  broadcast: (channel: string, data: unknown) => { sent.events.push({ channel, data }); },
  broadcastEvent: (channel: string, data: unknown) => { sent.events.push({ channel, data }); return { sequence: sent.events.length }; },
}));
vi.mock("./pi-session", async importOriginal => ({ ...await importOriginal<typeof import("./pi-session")>(), disposePiSession: sent.dispose }));
afterEach(() => { sent.events.length = 0; sent.dispose.mockClear(); resetRegistry(); vi.restoreAllMocks(); vi.useRealTimers(); });

function setup(run: (emit: (event: AgentSessionEvent) => void) => Promise<void>) {
  const listeners = new Set<(event: AgentSessionEvent) => void>();
  const emit = (event: AgentSessionEvent) => { for (const listener of listeners) listener(event); };
  const session = {
    sessionManager: SessionManager.inMemory("/tmp"), messages: [{ role: "assistant", stopReason: "stop" }],
    isIdle: true, isStreaming: false, isCompacting: false,
    abort: vi.fn(async () => {}), clearQueue: () => ({ steering: [], followUp: [] }),
    subscribe: (listener: (event: AgentSessionEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    sendCustomMessage: vi.fn(() => run(emit)), getContextUsage: () => undefined, getLastAssistantText: () => "",
  };
  const chat = { chatId: "chat", sessionId: "session", session, abortController: new AbortController(),
    firstUserMessage: "", promptDone: undefined as Promise<void> | undefined };
  const service = new AgentService({ getProjects: (): ReturnType<Store["getProjects"]> => [], getSettings: () => ({ memory: { enabled: false, background: false } }) } as Store);
  (service as unknown as { activeChats: Map<string, object> }).activeChats.set("chat", chat);
  return { service, chat, session, listeners };
}
const stream = () => sent.events.filter(event => event.channel === "agent:stream").map(event => event.data as { type: string; outcome?: string });

describe("notifications during compaction", () => {
  async function withPiSession(run: (session: AgentSession, faux: ReturnType<typeof fauxProvider>, manager: SessionManager, dir: string) => Promise<void>) {
    const dir = mkdtempSync(join(tmpdir(), "em-notification-"));
    try {
      const runtime = await ModelRuntime.create({ modelsPath: null, authPath: join(dir, "auth.json"), allowModelNetwork: false });
      const faux = fauxProvider({ provider: "notification-test", tokensPerSecond: 0,
        models: [{ id: "test", contextWindow: 64000, maxTokens: 10000 }] });
      runtime.registerNativeProvider(faux.provider);
      await runtime.refresh({ allowNetwork: false });
      const settingsManager = SettingsManager.inMemory({ cacheWarming: "off" });
      const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true });
      await resourceLoader.reload();
      const manager = SessionManager.create(dir, dir);
      const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime,
        model: runtime.getModel("notification-test", "test"), resourceLoader, settingsManager, sessionManager: manager, noTools: "builtin" });
      try { await run(session, faux, manager, dir); }
      finally { session.dispose(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  it.each(["manual", "auto", "stop"])("preserves Pi history and request order during %s compaction", mode =>
    withPiSession(async (session, faux, manager, dir) => {
      const { service, chat } = setup(async () => {});
      Object.assign(chat, { session, sessionId: session.sessionId, projectPath: dir });
      const requests: string[][] = [];
      const notices = ["noticeA", "noticeB", "noticeC", "noticeD"];
      const events: string[] = [];
      let stopped: ReturnType<AgentService["abort"]> | undefined;
      faux.setResponses([
        fauxAssistantMessage("first"),
        fauxAssistantMessage(mode === "auto" ? "z".repeat(32000) : "second"),
        () => {
          notices.forEach((text, index) => {
            service.injectSystemMessage(session.sessionId, text, "delegation", { triggerTurn: index % 2 === 0 });
          });
          if (mode === "stop") stopped = service.abort(session.sessionId, { clearQueue: true, rewind: true });
          return fauxAssistantMessage("summary");
        },
        ...["reply", "extra"].map(text => (context: unknown) => {
          requests.push(JSON.stringify(context).match(/notice[A-D]/g) ?? []);
          return fauxAssistantMessage(text);
        }),
      ]);
      await session.prompt("a".repeat(84000));
      if (mode !== "auto") await session.prompt("b".repeat(84000));
      session.subscribe(event => {
        if (event.type === "compaction_end") events.push(event.aborted ? "aborted" : "compacted");
        if (event.type === "agent_start") events.push("start");
      });
      if (mode === "auto") service.injectSystemMessage(session.sessionId, "b".repeat(84000), "shell", { triggerTurn: true });
      else await service.compact(session.sessionId);
      await service.waitForConversationIdle(session.sessionId, new AbortController().signal);
      if (mode === "stop") {
        expect(await stopped).toEqual({ rewound: false });
        expect(events).toEqual(["aborted"]);
      } else expect(events).toContain("compacted");
      expect(requests).toEqual(mode === "stop" ? [] : [notices]);
      const reopened = SessionManager.open(manager.getSessionFile()!, dir);
      expect(reopened.getBranch().flatMap(entry => entry.type === "custom_message"
        ? String(entry.content).match(/notice[A-D]/g) ?? [] : [])).toEqual(notices);
      expect(session.agent.hasQueuedMessages()).toBe(false);
      if (mode === "stop") {
        service.injectSystemMessage(session.sessionId, "new result", "shell", { triggerTurn: true });
        await chat.promptDone;
        expect(requests).toEqual([notices]);
        expect(session.getLastAssistantText()).toBe("reply");
      }
    }));

  it("starts a real Pi notification run only after the summary is committed", () =>
    withPiSession(async (session, faux, manager, dir) => {
      faux.setResponses(["first", "second", "summary", "shell acknowledged"].map(text => fauxAssistantMessage(text)));
      await session.prompt("a".repeat(90000));
      await session.prompt("b".repeat(90000));
      const { service, chat } = setup(async () => {});
      Object.assign(chat, { session, sessionId: session.sessionId, projectPath: dir });
      const events: string[] = [];
      session.subscribe(event => {
        if (["compaction_start", "compaction_end", "agent_start", "agent_end"].includes(event.type)) events.push(event.type);
        if (event.type === "compaction_start") {
          service.injectSystemMessage(session.sessionId, "needs input", "human-action");
          service.injectSystemMessage(session.sessionId, "finished", "shell", { triggerTurn: true });
        }
      });
      await service.compact(session.sessionId);
      await chat.promptDone;
      expect(events).toEqual(["compaction_start", "compaction_end", "agent_start", "agent_end"]);
      expect(session.getLastAssistantText()).toBe("shell acknowledged");
      expect(manager.getBranch().filter(entry => entry.type === "custom_message" || entry.type === "compaction")
        .map(entry => entry.type)).toEqual(["compaction", "custom_message", "custom_message"]);
      expect(stream().filter(event => event.type === "custom_event")).toHaveLength(2);
    }));

  it.each([false, true])("records notices without continuing or leaving steering after auto compaction (stop=%s)", stop =>
    withPiSession(async (session, faux, manager, dir) => {
      // Two inputs fit the window. The final reply pushes usage over Pi's native threshold.
      faux.setResponses(["first", "z".repeat(32000), "summary", "unexpected"].map(text => fauxAssistantMessage(text)));
      await session.prompt("a".repeat(84000));
      const { service, chat } = setup(async () => {});
      Object.assign(chat, { session, sessionId: session.sessionId, projectPath: dir });
      let stopped: ReturnType<AgentService["abort"]> | undefined;
      const events: string[] = [];
      session.subscribe(event => {
        if (event.type === "agent_start" || event.type === "compaction_end") events.push(event.type);
        if (event.type !== "compaction_start") return;
        // Let the host observe compaction_start before the background result arrives.
        queueMicrotask(() => {
          service.injectSystemMessage(session.sessionId, "background result", "delegation", { triggerTurn: stop });
          if (stop) stopped = service.abort(chat.chatId, { clearQueue: true });
        });
      });
      service.injectSystemMessage(session.sessionId, "b".repeat(84000), "shell", { triggerTurn: true });
      await chat.promptDone;
      if (stop) expect(await stopped).toEqual({ rewound: false });
      expect(events).toEqual(["agent_start", "compaction_end"]);
      expect(session.agent.hasQueuedMessages()).toBe(false);
      expect(manager.getBranch().filter(entry => entry.type === "custom_message" &&
        String(entry.content).includes("background result"))).toHaveLength(1);
    }));

  it.each(["success", "failure", "cancel"])("delivers mixed notifications once in order after manual %s", async outcome => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const { service, session, chat, listeners } = setup(async () => {});
    Object.assign(session, { compact: async () => {
      session.isCompacting = true;
      await gate;
      session.isCompacting = false;
      for (const listener of listeners) listener({
        type: "compaction_end", reason: "manual", aborted: outcome === "cancel", willRetry: false,
        result: outcome === "success" ? { summary: "summary", firstKeptEntryId: "id", tokensBefore: 10 } : undefined,
        errorMessage: outcome === "failure" ? "failed" : undefined,
      });
      if (outcome !== "success") throw new Error(outcome);
    } });
    const delivered: string[] = [];
    session.sendCustomMessage.mockImplementation(async (...args: unknown[]) => {
      const payload = args[0] as { content: string; details: { kind: string; startsExecution: boolean } };
      expect(session.isCompacting).toBe(false);
      delivered.push(payload.details.kind);
      for (const listener of listeners) listener({ type: "message_start", message: {
        ...payload, role: "custom", timestamp: Date.now(), customType: "system_message", display: true,
      } } as AgentSessionEvent);
    });
    const pending = service.compact("session");
    service.injectSystemMessage("session", "needs input", "human-action");
    service.injectSystemMessage("session", "progress", "delegation", { children: [] });
    service.injectSystemMessage("session", "result", "shell", { triggerTurn: true });
    expect(session.sendCustomMessage).not.toHaveBeenCalled();
    expect(chat.promptDone).toBeUndefined();
    finish();
    await pending;
    await chat.promptDone;
    expect(delivered).toEqual(["human-action", "delegation", "shell"]);
    expect(session.sendCustomMessage).toHaveBeenNthCalledWith(2, expect.objectContaining({
      details: expect.objectContaining({ subagents: [], startsExecution: false }),
    }), { triggerTurn: false });
    expect(session.sendCustomMessage).toHaveBeenNthCalledWith(3, expect.anything(), { triggerTurn: true });
    expect(stream().filter(event => event.type === "custom_event")).toHaveLength(3);
    expect(listeners.size).toBe(0);
  });

  it("keeps scheduled work waiting through manual setup and drops notifications for a replaced session", async () => {
    let finish!: () => void;
    const { service, session } = setup(async () => {});
    Object.assign(session, { compact: () => new Promise<void>(resolve => { finish = resolve; }) });
    const pending = service.compact("session");
    const idle = vi.fn();
    const waiting = service.waitForConversationIdle("session", new AbortController().signal).then(idle);
    service.injectSystemMessage("session", "old", "flow", { triggerTurn: true });
    await Promise.resolve();
    expect(idle).not.toHaveBeenCalled();
    const replacement = setup(async () => {});
    (service as unknown as { activeChats: Map<string, object> }).activeChats.set("chat", replacement.chat);
    finish();
    await Promise.all([pending, waiting]);
    expect(idle).toHaveBeenCalledOnce();
    expect(session.sendCustomMessage).not.toHaveBeenCalled();
    expect(replacement.session.sendCustomMessage).not.toHaveBeenCalled();
  });

  it.each([false, true])("keeps single wakes live but delivers mixed batches after settlement (mixed=%s)", async mixed => {
    let emit!: (event: AgentSessionEvent) => void;
    let finish!: () => void;
    const { service, session } = setup(async send => {
      emit = send;
      await new Promise<void>(resolve => { finish = resolve; });
    });
    service.injectSystemMessage("session", "initial", "shell", { triggerTurn: true });
    session.isStreaming = true;
    session.sendCustomMessage.mockImplementation(async () => {});
    emit({ type: "compaction_start", reason: "threshold" });
    if (mixed) service.injectSystemMessage("session", "one", "flow");
    service.injectSystemMessage("session", "two", "delegation", { triggerTurn: true });
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(1);
    emit({ type: "compaction_end", reason: "threshold", aborted: false, willRetry: false,
      result: { summary: "summary", firstKeptEntryId: "id", tokensBefore: 10 } });
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(mixed ? 1 : 2);
    session.isStreaming = false;
    finish();
    await service.waitForConversationIdle("session", new AbortController().signal);
    if (mixed) {
      expect(session.sendCustomMessage).toHaveBeenNthCalledWith(2, expect.objectContaining({ content: expect.stringContaining("one") }), { triggerTurn: false });
    }
    expect(session.sendCustomMessage).toHaveBeenLastCalledWith(expect.objectContaining({ content: expect.stringContaining("two") }), { triggerTurn: true });
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(mixed ? 3 : 2);
  });
});

describe("host run status ownership", () => {
  it("keeps a closed tab's running session until it finishes", async () => {
    vi.useFakeTimers();
    const { service } = setup(async () => {});
    const running = (service as unknown as { activePromptSessions: Set<string> }).activePromptSessions;
    const kill = vi.spyOn(service, "killChat").mockResolvedValue();
    running.add("session");
    service.reclaimChat("session");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(kill).not.toHaveBeenCalled();
    running.delete("session");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(kill).toHaveBeenCalledOnce();
  });
  it("does not reclaim a session still open in another window", async () => {
    vi.useFakeTimers();
    const { service } = setup(async () => {});
    const kill = vi.spyOn(service, "killChat").mockResolvedValue();
    setDesktopSessions(77, ["session"]);
    try {
      service.reclaimChat("session");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(kill).not.toHaveBeenCalled();
    } finally { removeDesktopSessions(77); }
  });
  it("keeps background commands alive after their tab closes", async () => {
    vi.useFakeTimers();
    const { service } = setup(async () => {});
    const shell = vi.spyOn(backgroundShellRegistry, "list").mockReturnValue([{ sessionId: "session" } as BackgroundShell]);
    const kill = vi.spyOn(service, "killChat").mockResolvedValue();
    service.reclaimChat("session");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(kill).not.toHaveBeenCalled();
    shell.mockReturnValue([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(kill).toHaveBeenCalledOnce();
  });
  it("keeps delegated tasks alive after their tab closes", async () => {
    vi.useFakeTimers();
    const { service } = setup(async () => {});
    const task = createDelegation("session", [{ task: "work" }]);
    const kill = vi.spyOn(service, "killChat").mockResolvedValue();
    service.reclaimChat("session");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(kill).not.toHaveBeenCalled();
    finishDelegation(task, "completed");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(kill).toHaveBeenCalledOnce();
  });
  it("registers system-triggered runs and publishes completion only after prompt settlement", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { service, chat, session, listeners } = setup(async emit => {
      emit({ type: "turn_start" } as AgentSessionEvent);
      emit({ type: "agent_end", willRetry: false, messages: [fauxAssistantMessage("new reply")] });
      emit({ type: "agent_settled", aborted: false });
      await gate;
    });
    service.injectSystemMessage("session", "summary", "delegation", { triggerTurn: true });
    expect(session.sendCustomMessage).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ startsExecution: true }) }), { triggerTurn: true });
    expect(service.getBusyState("session").busy).toBe(true);
    expect(stream().map(event => event.type)).toEqual(["turn_start"]);
    expect(sent.events.some(event => event.channel === "agent:exit")).toBe(false);
    const done = chat.promptDone; release(); await done;
    expect(stream().at(-1)).toMatchObject({ type: "turn_end", outcome: "completed" });
    expect(service.getBusyState("session").busy).toBe(false);
    expect(listeners.size).toBe(0);
  });
  it("does not start a learning continuation after a long completed run, including recovered legacy flags", async () => {
    vi.useFakeTimers();
    const { service, chat, session, listeners } = setup(async emit => {
      emit({ type: "agent_start" } as AgentSessionEvent);
      emit({ type: "turn_start" } as AgentSessionEvent);
      for (let i = 0; i < 16; i++) {
        emit({ type: "tool_execution_start", toolCallId: `tool-${i}`, toolName: "bash", args: {} });
        emit({ type: "tool_execution_end", toolCallId: `tool-${i}`, toolName: "bash", result: { content: [{ type: "text", text: i === 0 ? "failed" : "ok" }] }, isError: i === 0 });
      }
      emit({ type: "agent_end", willRetry: false, messages: [fauxAssistantMessage("new reply")] });
      emit({ type: "agent_settled", aborted: false });
    });
    // Old in-memory metadata must not revive the removed automatic follow-up.
    Object.assign(chat, { learnToolInstalled: true, learnSuggestDone: false });
    const inject = vi.spyOn(service, "injectSystemMessage");
    service.injectSystemMessage("session", "requested work", "delegation", { triggerTurn: true });
    await chat.promptDone;
    await vi.runAllTimersAsync();
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(1);
    expect(inject).toHaveBeenCalledTimes(1);
    expect(stream().filter(event => event.type === "turn_end")).toEqual([expect.objectContaining({ outcome: "completed" })]);
    expect(service.getBusyState("session").busy).toBe(false);
    expect(listeners.size).toBe(0);
  });
  it("marks ordinary notifications as part of the current execution", async () => {
    const { service, session } = setup(async () => {});
    service.injectSystemMessage("session", "progress", "delegation");
    expect(session.sendCustomMessage).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ startsExecution: false }) }), { triggerTurn: false });
    await Promise.resolve();
  });
  it.each([false, true])("reports failed/cancelled startup accurately (abort=$0)", async aborted => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail!: () => void;
    const { service, chat } = setup(() => new Promise((_, reject) => { fail = () => reject(new Error("network unavailable")); }));
    service.injectSystemMessage("session", "summary", "delegation", { triggerTurn: true });
    if (aborted) chat.abortController.abort();
    const done = chat.promptDone; fail(); await done;
    expect(stream().at(-1)).toMatchObject({ type: "turn_end", outcome: aborted ? "cancelled" : "failed" });
    expect(service.peekBufferedStream("session").at(-1)).toMatchObject({ type: "turn_end" });
    expect(service.getBusyState("session").busy).toBe(false);
  });
  it("publishes a failed SDK settlement only once, after the owning promise resolves", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { service, chat } = setup(async emit => {
      emit({ type: "agent_end", willRetry: false, messages: [fauxAssistantMessage("", { stopReason: "error", errorMessage: "original overflow" })] });
      emit({ type: "compaction_end", reason: "overflow", result: undefined, aborted: false, willRetry: false, errorMessage: "summary failed" });
      emit({ type: "agent_settled", aborted: false });
      await gate;
    });
    service.injectSystemMessage("session", "summary", "delegation", { triggerTurn: true });
    expect(stream().map(event => event.type)).toEqual(["compaction_finished"]);
    const done = chat.promptDone; release(); await done;
    expect(stream().slice(1)).toEqual([
      expect.objectContaining({ type: "error", operation: "compaction", message: "summary failed" }),
      expect.objectContaining({ type: "turn_end", outcome: "failed" }),
    ]);
  });

  it("does not flush a buffered SDK failure if the owning promise rejects after settlement", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { service, chat } = setup(async emit => {
      emit({ type: "agent_end", willRetry: false, messages: [fauxAssistantMessage("", { stopReason: "error", errorMessage: "buffered error" })] });
      emit({ type: "agent_settled", aborted: false });
      throw new Error("outer SDK error");
    });
    service.injectSystemMessage("session", "summary", "delegation", { triggerTurn: true });
    await chat.promptDone;
    expect(stream().map(event => event.type)).toEqual(["error", "turn_end"]);
    expect(stream().at(-1)?.outcome).toBe("failed");
    expect(stream()[0]).not.toMatchObject({ message: "buffered error" });
  });
  it("releases an intercepted prompt without claiming model success", async () => {
    const { service, chat } = setup(async () => {});
    service.injectSystemMessage("session", "summary", "delegation", { triggerTurn: true });
    await chat.promptDone;
    expect(stream().some(event => event.type === "turn_end")).toBe(false);
    expect(sent.events.at(-1)).toMatchObject({ channel: "agent:exit" });
    expect(service.getBusyState("session").busy).toBe(false);
  });
  it("defers a system continuation until the prior bridge releases its registration", async () => {
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    let runs = 0;
    const { service, chat, session, listeners } = setup(async emit => {
      emit({ type: "turn_start" } as AgentSessionEvent);
      await new Promise<void>(resolve => { if (++runs === 1) releaseFirst = resolve; else releaseSecond = resolve; });
      emit({ type: "agent_settled", aborted: false });
    });
    service.injectSystemMessage("session", "first", "delegation", { triggerTurn: true });
    const firstDone = chat.promptDone;
    service.injectSystemMessage("session", "second", "delegation", { triggerTurn: true });
    expect(session.sendCustomMessage).toHaveBeenCalledTimes(1);
    releaseFirst(); await firstDone;
    await vi.waitFor(() => expect(session.sendCustomMessage).toHaveBeenCalledTimes(2));
    expect(service.getBusyState("session").busy).toBe(true);
    expect(listeners.size).toBe(1);
    const secondDone = chat.promptDone; releaseSecond(); await secondDone;
    expect(stream().filter(event => event.type === "turn_end")).toHaveLength(2);
    expect(service.getBusyState("session").busy).toBe(false);
  });
  it("distinguishes a running prompt from an idle manual compaction in recovery snapshots", () => {
    const { service, session } = setup(async () => {});
    session.isCompacting = true;
    expect(service.getBusyState("session")).toMatchObject({ busy: true, running: false, compacting: true, chatId: "chat", pendingAsks: [] });
  });
  it("does not confirm closing before a prompt finishes, and shares concurrent close calls", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { service, chat } = setup(async emit => { await gate; emit({ type: "agent_settled", aborted: true }); });
    service.injectSystemMessage("session", "pending", "delegation", { triggerTurn: true });
    let closed = false;
    const first = service.killChat("chat").then(() => { closed = true; });
    const second = service.killChat("chat");
    await new Promise(resolve => setTimeout(resolve, 0));
    const premature = closed;
    const disposedEarly = sent.dispose.mock.calls.length;
    release(); await chat.promptDone; await Promise.all([first, second]);
    expect(premature).toBe(false); expect(disposedEarly).toBe(0);
    expect(sent.dispose).toHaveBeenCalledTimes(1);
    expect(sent.events.filter(event => event.channel === "agent:chat-closed")).toHaveLength(1);
  });
  it("retains a session when closing cannot confirm settlement within its budget", async () => {
    vi.useFakeTimers(); vi.spyOn(console, "warn").mockImplementation(() => {});
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { service, chat } = setup(async () => { await gate; });
    service.injectSystemMessage("session", "pending", "delegation", { triggerTurn: true });
    const result = service.killChat("chat").catch(error => error);
    await vi.advanceTimersByTimeAsync(8000);
    expect((await result).message).toContain("已保留会话");
    expect(service.findActiveChat("session")).toBe(chat);
    expect(sent.dispose).not.toHaveBeenCalled();
    release(); await chat.promptDone;
    await service.killChat("chat");
    expect(sent.dispose).toHaveBeenCalledTimes(1);
  });
});

it("binds project-task stop to its own launch and refuses a later turn in the same chat",async()=>{
  const gates: (()=>void)[]=[];
  const {service,chat,session}=setup(async()=>new Promise<void>(done=>gates.push(done)));
  const launch=(service as unknown as {launchPrompt:(...args:unknown[])=>void}).launchPrompt.bind(service);
  let old: Parameters<import("./agent-service").SessionTurnAttachment>[1] | undefined;
  const sys={customType:"system_message",content:"fixture",display:false,details:{kind:"delegation"}};
  launch(session,"session","chat","",chat,undefined,sys,(_:unknown,control:NonNullable<typeof old>)=>{old=control;return ()=>{};});
  await vi.waitFor(()=>expect(gates.length).toBe(1));
  expect(old?.live()).toBe(true);
  const clearQueue=vi.spyOn(session,"clearQueue");
  const stopped=old!.stop();
  gates[0]();await chat.promptDone;await stopped;
  expect(clearQueue).not.toHaveBeenCalled();
  const called=session.abort.mock.calls.length;
  expect(called).toBeGreaterThan(0);
  expect(old?.live()).toBe(false);
  launch(session,"session","chat","",chat,undefined,sys);
  await vi.waitFor(()=>expect(gates.length).toBe(2));
  expect(old?.owns()).toBe(false);expect(()=>old?.stop()).toThrow("结束");
  expect(session.abort).toHaveBeenCalledTimes(called);
  gates[1]();await chat.promptDone;
});
