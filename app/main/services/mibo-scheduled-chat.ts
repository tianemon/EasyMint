import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import type { BotHost } from "./mintbot-lifecycle";
import type { MintBotInputs } from "./mintbot-inputs";
import type { MintBotTaskRun } from "../../shared/mintbot";
import type { ScheduledTask } from "../../shared/scheduled-tasks";
import type { ScheduledExecution, ScheduledExecutionResult } from "./schedule/service";
import { scheduledInstruction } from "./schedule/conversation";
import type { ScheduledTurn } from "./mibo-scheduled-reply";
import type { Actor } from "./mibo-agents/store";
import type { DialogueRuntime } from "./mibo-agents/runtime";
import { openRun, ownedTask, type MintBotHandoff } from "./mintbot-handoff";
import { getSessionManagerClassLite } from "./pi-sdk";
import { maskSecrets } from "../utils/secret-mask";
import { appendMintBotFixedReminder } from "./mintbot-event-journal";

interface ScheduledChatJob {
  task: ScheduledTask;
  run: ScheduledExecution;
  resolve(result: ScheduledExecutionResult): void;
  reject(error: unknown): void;
  release(): void;
  waitingForReports?: boolean;
}

// Main-chat jobs share the foreground queue. An addressed session owns
// its own execution and resolves the same scheduled run by message ID.
export function createScheduledChat(ctx: {
  host: BotHost;
  quitting: () => boolean;
  inputs: MintBotInputs;
  ledger: MintBotHandoff;
  sessionFile: string;
  directory: string;
  dialogues: DialogueRuntime;
  enabled: (id: string) => boolean;
  paired: (id: string) => boolean;
  roomSettings: () => Actor["settings"];
  fromNote: (requestId: string, planId: string) => boolean;
  notify: (all: boolean) => void;
  wake: () => void;
  stopResearch: (task: MintBotTaskRun) => void;
  processMain: (turn: ScheduledTurn) => Promise<ScheduledExecutionResult | { waitingForReports: true } | void>;
}) {
  const {
    host,
    inputs,
    ledger,
    sessionFile,
    directory,
    dialogues,
    enabled,
    roomSettings,
    notify,
    stopResearch,
    processMain,
  } = ctx;
  const { generation } = host,
    rooms = dialogues.store;
  const pendingSchedules = new Map<string, ScheduledChatJob>();
  const scheduledRequests = new Set<string>();

  function stopQueuedSchedules() {
    for (const job of pendingSchedules.values()) {
      job.release();
      job.resolve({ text: "MiBo 的当前对话已暂停或退出。", interrupted: true });
    }
    pendingSchedules.clear();
  }

  const scheduledPeers = new Map<
    string,
    {
      important: boolean;
      policy: ScheduledTask["notification"];
      bindings?: Record<string, string>;
      signal: AbortSignal;
      task: ScheduledTask;
    }
  >();
  // A committed plan belongs to the service. Channel inbox rows are transport history only.
  function currentCommission(task: ScheduledTask, signal: AbortSignal) {
    const target = task.sessionTarget;
    if (
      target?.kind !== "mintbot" ||
      target.generation !== generation ||
      signal.aborted ||
      !host.active() ||
      !enabled("schedule")
    )
      return false;
    const owner = inputs.requestClient(target.requestId);
    return inputs.ownsHistoryRequest(target.requestId, owner) && (!owner || ctx.paired(owner));
  }
  function claimScheduledJob() {
    for (const job of pendingSchedules.values()) {
      const reports = job.waitingForReports ? ledger.scheduledRuns(job.run.id) : undefined;
      if (reports?.some((task) => openRun(task.state) || task.state === "waiting")) continue;
      pendingSchedules.delete(job.run.id);
      job.release();

      return () => completeScheduledJob(job, reports);
    }
  }

  function queueScheduledJob(job: ScheduledChatJob) {
    job.run.signal.throwIfAborted();
    const cancel = () => {
      pendingSchedules.delete(job.run.id);
      job.release();
      job.reject(job.run.signal.reason);
    };
    job.release = () => job.run.signal.removeEventListener("abort", cancel);
    pendingSchedules.set(job.run.id, job);
    job.run.signal.addEventListener("abort", cancel, { once: true });
    ctx.wake();
  }

  async function completeScheduledJob(job: ScheduledChatJob, reports?: MintBotTaskRun[]) {
    const { task, run } = job;
    try {
      run.signal.throwIfAborted();
      const target = task.sessionTarget;
      if (target?.kind !== "mintbot" || target.generation !== generation || !host.active()) {
        job.resolve({ text: "原 MiBo 对话已停用或已切换。", interrupted: true });
        return;
      }
      if (task.kind === "reminder" && task.reminderDelivery === "notification") {
        const cycle = host.cycle();
        const SessionManager = await getSessionManagerClassLite();
        run.signal.throwIfAborted();
        if (!host.active() || ctx.quitting() || cycle !== host.cycle()) {
          job.resolve({ text: "原 MiBo 对话已停用或已切换。", interrupted: true });
          return;
        }
        run.started();
        // The plan was created in this original conversation, not by an online device.
        if (!existsSync(sessionFile)) {
          // A note may be the first activity on a new host. An empty file
          // lets Pi initialize its own session header for the fixed reminder.
          if (!ctx.fromNote(target.requestId, task.id)) throw new Error("原 MiBo 对话记录不存在，本次提醒没有送达。");
          mkdirSync(directory, { recursive: true, mode: 0o700 });
          writeFileSync(sessionFile, "", { flag: "wx", mode: 0o600 });
        }
        const manager = SessionManager.open(sessionFile, directory, host.base);
        const when = run.late
          ? new Date(run.at).toLocaleString("zh-CN", { timeZone: task.schedule.timeZone })
          : undefined;
        const text = when ? `补送提醒（原定 ${when}）：\n${task.instructions}` : task.instructions;
        appendMintBotFixedReminder(manager, { runId: run.id, scheduledAt: run.at, text });
        try {
          notify(true);
        } catch (error) {
          console.warn("[mintbot] 提醒已写入，实时刷新信号未送出。", error);
        }
        job.resolve({ text, presentedInChat: true });
        return;
      }
      if (reports && task.kind === "agent" && task.notification === "none") {
        const text = reports
          .map((report) => `${report.title}\n${report.result ?? maskSecrets(report.error ?? "本次没有返回结论。")}`)
          .join("\n\n");
        job.resolve({
          text: text || "本次没有返回结论。",
          failed: reports.every((report) => report.state !== "result"),
        });
        return;
      }
      const original = inputs.rememberTaskRequest({
        id: run.id,
        taskId: task.id,
        runId: run.id,
        originRequestId: target.requestId,
      });
      if (!original) throw new Error("无法找到这项定时计划的原始委托。");
      const authority = { ...original, receivedAt: run.at };
      const result = await processMain({
        kind: "schedule",
        task,
        run,
        originalRequestId: target.requestId,
        authority,
        reports,
      });
      if (!result) throw new Error("MiBo 的本次定时执行没有回执。");
      if ("waitingForReports" in result) queueScheduledJob({ ...job, waitingForReports: true });
      else job.resolve(result);
    } catch (error) {
      job.reject(error);
    }
  }

  async function schedule(task: ScheduledTask, run: ScheduledExecution): Promise<ScheduledExecutionResult> {
    run.signal.throwIfAborted();
    if (
      !host.active() ||
      ctx.quitting() ||
      task.sessionTarget?.kind !== "mintbot" ||
      task.sessionTarget.generation !== generation
    ) {
      return { text: "原 MiBo 对话已停用或已切换。", interrupted: true };
    }
    if (task.kind === "agent" && !currentCommission(task, run.signal))
      return { text: "定时委托已失效。", interrupted: true };
    const independent = task.kind === "agent" && task.newSession === true;
    if (independent || task.sessionTarget.agentSessionId) {
      const original = inputs.originalRequest(task.sessionTarget.requestId);
      if (!original || (!independent && !enabled("dispatch")) || !enabled("schedule"))
        return { text: "计划来源或会话已停用。", interrupted: true };
      const origin: Actor = {
        sessionId: generation,
        requestId: task.sessionTarget.requestId,
        clientId: original.clientId,
        settings: roomSettings(),
      };
      const agentId = independent
        ? rooms.create(
            JSON.stringify(["new-session", run.id]),
            origin,
            task.title,
            { model: task.model ?? origin.settings.model, thinking: task.thinking ?? origin.settings.thinking },
            task.title,
          ).sessionId
        : task.sessionTarget.agentSessionId!;
      if (agentId === generation || rooms.peer(agentId)?.state !== "active")
        return { text: "目标会话不可用。", interrupted: true };
      run.started();
      const item = dialogues.send(
        JSON.stringify(["schedule", run.id]),
        origin,
        {
          to: agentId,
          text: scheduledInstruction(task, run),
          delivery: "prompt",
          scheduleId: task.id,
          occurrenceId: run.id,
          independent,
        },
        "schedule",
      );
      const plan = {
        important: false,
        policy: task.notification,
        bindings: task.sessionTarget.ownerBindings,
        signal: run.signal,
        task,
      };
      scheduledPeers.set(item.messageId, plan);
      try {
        const finished = await dialogues.wait(item.messageId, run.signal);
        const text = [finished.result, finished.reason && maskSecrets(finished.reason)].filter(Boolean).join("\n");
        return {
          text: text || "会话已结束。",
          important: plan.important,
          interrupted: finished.state === "interrupted",
          failed: finished.state !== "completed",
        };
      } finally {
        scheduledPeers.delete(item.messageId);
      }
    }
    scheduledRequests.add(run.id);
    try {
      return await new Promise<ScheduledExecutionResult>((resolve, reject) =>
        queueScheduledJob({ task, run, resolve, reject, release: () => {} }),
      );
    } finally {
      scheduledRequests.delete(run.id);
      if (run.signal.aborted && host.active() && !ctx.quitting()) {
        for (const child of ledger.scheduledRuns(run.id)) {
          if (ownedTask(child) && ["recorded", "queued", "running"].includes(child.state)) stopResearch(child);
        }
      }
    }
  }
  return {
    schedule,
    claim: claimScheduledJob,
    stopQueued: stopQueuedSchedules,
    currentCommission,
    owns: (id: string) => scheduledRequests.has(id),
    peer: (id: string) => scheduledPeers.get(id),
  };
}
