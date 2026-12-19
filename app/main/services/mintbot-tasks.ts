import type { MintBotTaskRun, MintBotTaskSummary } from "../../shared/mintbot";
import type { AgentSession } from "./pi-sdk";

export function latestTaskRuns<T extends MintBotTaskRun>(runs: readonly T[]): T[] {
  const latest = new Map<string, T>();
  for (const run of runs) {
    if (run.revision > (latest.get(run.id)?.revision ?? 0)) {
      latest.delete(run.id);
      latest.set(run.id, run);
    }
  }
  return [...latest.values()].reverse();
}

export function taskSummary(run: MintBotTaskRun): MintBotTaskSummary {
  const { id, runId, revision, kind, title, instruction, state, projectId, projectName, sessionId, agentId, researchScope, paused } = run;
  return { id, runId, revision, kind, title, instruction, state, projectId, projectName, sessionId, agentId, researchScope, ...(paused && {paused}) };
}

/** A completed assistant message published while the SDK run continues with tools. */
export function assistantStageText(message: {role:string;content?:unknown;stopReason?:string}): string {
  if (message.role !== "assistant" || message.stopReason !== "toolUse" ||
      Array.isArray(message.content) && message.content.some(block => block?.type === "toolCall" && block.name === "report_to_parent")) return "";
  return messageText(message.content).trim();
}

/** Supply only stored source dates, outside the original task instruction. */
export function taskInstructionDates(task: Pick<MintBotTaskRun, "receivedDay" | "instructionDays" | "followUp" | "followUpDay">): string | undefined {
  const dates = {
    requestDay: task.instructionDays?.length ? undefined : task.receivedDay,
    requestParts: task.instructionDays?.some(part => part.day) ? task.instructionDays : undefined,
    followUpDay:task.followUp ? task.followUpDay : undefined,
  };
  if (!Object.values(dates).some(Boolean)) return;
  return "当前任务原文的发言日期（发言时记录的本地日历日；有分段时 start/end 是当前任务要求原文内从零开始、左闭右开的 UTF-16 区间）：\n"
    + JSON.stringify(dates);
}

export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(block => block?.type === "text" && typeof block.text === "string")
    .map(block => block.text).join("\n");
}

export function terminalReply(message: { stopReason?: string; content?: unknown; errorMessage?: string }) {
  if (message.stopReason === "aborted") return { state: "stopped" as const };
  if (message.stopReason === "error" || message.stopReason === "length") {
    return { state: "failed" as const, error: message.errorMessage || (message.stopReason === "length"
      ? "回复达到输出上限。" : "模型请求失败。"), result: messageText(message.content) || undefined };
  }
  if (message.stopReason !== "stop") return undefined;
  const result = messageText(message.content).trim();
  return result ? { state: "result" as const, result } : { state: "failed" as const, error: "执行结束，未返回正文。" };
}

export async function promptWithStop(session: AgentSession, text: string, signal: AbortSignal, started?: () => void, images?: NonNullable<Parameters<AgentSession["prompt"]>[1]>["images"]) {
  const abort = () => { void session.abort().catch(error => console.warn("[mintbot] Abort failed", error)); };
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await session.prompt(text, {
      expandPromptTemplates: false,
      ...(images?.length ? { images } : {}),
      preflightResult(disposition) {
        if (disposition !== "started") return;
        if (signal.aborted) queueMicrotask(abort);
        else started?.();
      },
    });
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
