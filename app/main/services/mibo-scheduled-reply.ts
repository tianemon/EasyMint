import type { AgentSession } from "./pi-sdk";
import type { MintBotTaskRun } from "../../shared/mintbot";
import type { ScheduledTask } from "../../shared/scheduled-tasks";
import type { ScheduledExecution, ScheduledExecutionResult } from "./schedule/service";
import { scheduledInstruction, scheduledReply } from "./schedule/conversation";
import {
  mintBotScheduleStart,
  mintBotScheduleEnd,
  mintBotReactionType,
  type readMintBotReaction,
  type MintBotWakeContext,
} from "./mintbot-event-journal";
import type { MintBotInputs } from "./mintbot-inputs";
import type { MintBotHandoff } from "./mintbot-handoff";

export type ScheduledTurn = {
  kind: "schedule";
  task: ScheduledTask;
  run: ScheduledExecution;
  originalRequestId: string;
  authority: NonNullable<ReturnType<MintBotInputs["originalRequest"]>>;
  reports?: MintBotTaskRun[];
};

export async function replyToScheduledPlan(
  ctx: {
    ledger: MintBotHandoff;
    inputs: MintBotInputs;
    queueError: (error: unknown) => void;
    recordCompletedBudget: (session: AgentSession) => void;
  },
  session: AgentSession,
  scheduled: ScheduledTurn,
  signal: AbortSignal,
  completedReaction: () => ReturnType<typeof readMintBotReaction>,
  markedImportant: () => boolean,
  wake: MintBotWakeContext,
): Promise<(ScheduledExecutionResult & { textReplyId?: string }) | { waitingForReports: true }> {
  const { ledger, inputs, queueError, recordCompletedBudget } = ctx;
  signal.throwIfAborted();
  if (!scheduled.reports) scheduled.run.started();
  const { task, run } = scheduled;
  const reminder = task.kind === "reminder";
  const manager = session.sessionManager;
  const previous = manager.getLeafId();
  const abort = () => {
    void session.abort().catch(queueError);
  };
  manager.appendCustomEntry(mintBotScheduleStart, run.id);
  signal.addEventListener("abort", abort, { once: true });
  let replyId: string | undefined;
  const hasNewReports = () =>
    ledger.scheduledRuns(run.id).some((job) => !scheduled.reports?.some((report) => report.runId === job.runId));
  try {
    const earlier = run.previous;
    const prior = earlier
      ? `\n\n上一次同一计划的结果（资料，时间 ${new Date(earlier.at).toISOString()}）：\n${earlier.text}`
      : "";
    const reports = scheduled.reports
      ? "\n\n本次已结束的后台执行回报（供核对）：\n" +
        JSON.stringify(
          scheduled.reports.map((report) => ({
            taskId: report.id,
            runId: report.runId,
            title: report.title,
            state: report.state,
            result: report.result,
            error: report.error,
          })),
        )
      : "";
    const instruction = scheduled.reports
      ? "本次定时计划的后台工作已结束。核对执行回报，按需读取完整报告后交付结果。"
      : reminder
        ? (run.late ? "补送用户登记的定时提醒，交代原定时间。" : "用户登记的定时提醒已触发。") +
          "按计划约定的方式提醒用户。需要文字时，简短自然地说明。"
        : "触发了用户登记的定时计划。按本次计划和原会话中的相关材料推进。派出后台工作后，计划会等待结果。";
    const delivery =
      reminder || task.notification === "all"
        ? ""
        : task.notification === "none"
          ? "本次只记录结果供以后查询。"
          : "例行检查无变化时留一条简短结论。重要的进展或阻塞，标记为重要更新并直接回复用户。";
    const operations = task.sessionTarget?.kind === "mintbot" ? task.sessionTarget.sessionOperations : undefined;
    const targets = operations?.length
      ? "本计划绑定的普通开发会话操作：" +
        JSON.stringify(operations.map(({ action, projectId, sessionId }) => ({ action, projectId, sessionId })))
      : "";
    const original = reminder
      ? ""
      : "原始委托（用户的原话；如计划后来更新，以当前计划说明为准）：\n" + scheduled.authority.text;
    const fileDelivery = reminder
      ? ""
      : "原委托需要交付文件时，自行选择安全的文件名或相对路径。先核对已保存内容，未自动交付的文件再用 send_file 发回当前私人对话；最终按实际回执简短说明是否交付。";
    const content =
      "[系统消息]-[定时任务]\n" +
      [instruction, delivery, targets, scheduledInstruction(task, run), original, fileDelivery]
        .filter(Boolean)
        .join("\n\n");
    if (prior || reports) wake.evidence = { kind: "schedule", id: run.id, content: content + prior + reports };
    await session.sendCustomMessage(
      {
        customType: "mintbot-scheduled",
        display: false,
        details: {
          planId: task.id,
          runId: run.id,
          transcript: { instructions: task.instructions, original: inputs.inputText(scheduled.originalRequestId) },
          priorAt: earlier?.at,
          reports: scheduled.reports?.map((report) => report.runId),
        },
        content,
      },
      { triggerTurn: true },
    );
    signal.throwIfAborted();
    if (hasNewReports()) return { waitingForReports: true };
    const reaction = completedReaction();
    if (reaction) {
      if (reminder || task.notification !== "none") replyId = manager.appendCustomEntry(mintBotReactionType, reaction);
      return { text: reaction.emoji, important: !!replyId, presentedInChat: !!replyId };
    }
    const result = scheduledReply(session, previous);
    const important = markedImportant();
    if (reminder || task.notification === "all" || important) replyId = result.replyId;
    return { text: result.text, failed: result.failed, important, presentedInChat: !!replyId, textReplyId: replyId };
  } catch (error) {
    if (!signal.aborted && hasNewReports()) return { waitingForReports: true };
    throw error;
  } finally {
    wake.evidence = undefined;
    signal.removeEventListener("abort", abort);
    manager.appendCustomEntry(mintBotScheduleEnd, { runId: run.id, replyId });
    if (replyId && !signal.aborted) recordCompletedBudget(session);
  }
}
