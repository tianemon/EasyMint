import type { ScheduledSessionTarget, ScheduledTask } from "../../../shared/scheduled-tasks";
import { systemMessage } from "../../../shared/prompts";
import { maskSecrets } from "../../utils/secret-mask";
import type { AgentService, SessionTurnAttachment } from "../agent-service";
import type { AgentSession } from "../pi-sdk";
import { channelModelOutput } from "../mibo-channels/reply-text";
import type { ScheduledExecution, ScheduledExecutionResult } from "./service";

export class ConversationBusyError extends Error {
  constructor() { super("会话正在处理另一项操作，请稍后重试"); }
}

export function scheduledInstruction(task: ScheduledTask, run: Pick<ScheduledExecution, "id" | "at">): string {
  const { timeZone } = task.schedule;
  const localTime = new Date(run.at).toLocaleString("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" });
  return `计划：${task.title}\n计划 ID：${task.id}\n本次执行 ID：${run.id}\n本次触发时间：${localTime}（${timeZone}）\n\n${task.instructions}`;
}

export function scheduledReply(session: AgentSession, previous: string | null): ScheduledExecutionResult & { replyId?: string } {
  const branch = session.sessionManager.getBranch();
  const start = previous === null ? -1 : branch.findIndex(entry => entry.id === previous);
  const reply = previous === null || start !== -1 ? branch.slice(start + 1).reverse().find(entry => entry.type === "message" || entry.type === "custom_message") : undefined;
  const last = reply?.type === "message" ? reply.message : undefined;
  if (last?.role !== "assistant" || !("stopReason" in last)) return { text: "本次定时执行没有返回结论。", failed: true };
  if (last.stopReason !== "stop") {
    const partial=channelModelOutput(session,previous,true);
    return {text:maskSecrets(partial || last.errorMessage || "本次定时执行未正常完成。"),failed:true};
  }
  const text = maskSecrets(last.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n").trim());
  return text ? { text, replyId: reply?.id } : { text: "本次定时执行没有返回结论。", failed: true };
}

/** Submit a traceable SDK input through the existing host, even when the window is closed. */
export async function runScheduledDevelopment(
  agents: AgentService, target: Extract<ScheduledSessionTarget, { kind: "development" }>, task: ScheduledTask,
  run: ScheduledExecution, validateWorkspace: () => void,
): Promise<ScheduledExecutionResult> {
  const { sessionId, cwd } = target;
  const instruction = task.kind === "reminder"
    ? run.late ? "补送用户登记的提醒，并说明原定时间。" : "按计划内容提醒用户。"
    : "执行用户登记的计划。";
  const payload = systemMessage("scheduled", `[系统消息]-[定时任务]\n${instruction}\n${scheduledInstruction(task, run)}`,
    { planId: task.id, runId: run.id });
  while (true) {
    await agents.waitForConversationIdle(sessionId, run.signal);
    const check = () => {
      run.signal.throwIfAborted();
      validateWorkspace();
      if (agents.getBusyState(sessionId).busy) throw new ConversationBusyError();
    };
    let complete!: (result: ScheduledExecutionResult) => void;
    const result = new Promise<ScheduledExecutionResult>(resolve => { complete = resolve; });
    const attach: SessionTurnAttachment = (session, control) => {
      const previous = session.sessionManager.getLeafId();
      run.started();
      let important = false;
      const forgetUpdate = task.notification === "important" ? agents.trackScheduledUpdate(sessionId, () => {
        run.signal.throwIfAborted();
        if (!control.live()) throw new Error("对应的定时回合已经结束。");
        important = true;
      }) : undefined;
      const cancel = () => {
        if (control.live()) void control.stop().catch(error => console.warn("[schedule]", maskSecrets((error as Error).message)));
      };
      run.signal.addEventListener("abort", cancel, { once: true });
      return aborted => {
        run.signal.removeEventListener("abort", cancel);
        forgetUpdate?.();
        complete(aborted ? { text: "本次会话执行已中断。", interrupted: true } : { ...scheduledReply(session, previous), important });
      };
    };
    try {
      await agents.sendMessage(cwd, "", sessionId, undefined, undefined, undefined, undefined, undefined, undefined, payload,
        undefined, undefined, undefined, undefined, undefined, undefined, attach, check);
      return await result;
    } catch (error) {
      if (!(error instanceof ConversationBusyError)) throw error;
    }
  }
}
