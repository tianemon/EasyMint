import type { MintBotTaskRun, MintBotTaskSummary } from "../../shared/mintbot";
import type { AgentSession } from "./pi-sdk";

export function latestTaskRuns(runs: MintBotTaskRun[]): MintBotTaskRun[] {
  const latest = new Map<string, MintBotTaskRun>();
  for (const run of runs) {
    if (run.revision > (latest.get(run.id)?.revision ?? 0)) {
      latest.delete(run.id);
      latest.set(run.id, run);
    }
  }
  return [...latest.values()].reverse();
}

export function taskSummary(run: MintBotTaskRun): MintBotTaskSummary {
  const { id, runId, revision, kind, title, instruction, state, projectId, projectName, sessionId, agentId, researchScope } = run;
  return { id, runId, revision, kind, title, instruction, state, projectId, projectName, sessionId, agentId, researchScope };
}

// Preserve character offsets so an exact quote can be checked at each of its
// occurrences. A product name in quotes is fine; a quoted instruction cannot grant a turn.
export function unquotedUserText(text: string) {
  return text.replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|《[^》]*》|"[^"]*"|(?<![a-z])'[^'\n]+'(?![a-z])/giu, quoted => " ".repeat(quoted.length));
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
