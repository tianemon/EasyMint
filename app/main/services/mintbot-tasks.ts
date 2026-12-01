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

export function finalDeliveryOnly(user: string) {
  const direct = unquotedUserText(user.replace(/```[\s\S]*?(?:```|$)/gu, ""));
  if (/仅供参考|仅作参考|举例|例如|假设我说|for example/iu.test(direct)) return false;
  const cue = /(?:做完|完成|查完|跑完)(?:(?:以|之)?后)?再(?:说|报|告诉我)|(?:只|仅)(?:要|看|告诉我|发)?(?:最终|最后)?结果|只在.{0,8}(?:完成|做完).{0,8}(?:回复|通知)|only (?:send|tell me|reply with) (?:the )?(?:final )?result/iu;
  return direct.split(/[，,；;。!?！？\n]/u).some(clause => {
    const match = cue.exec(clause);
    return !!match && !/(?:不要|不必|不希望|不是|不用|别|don.t|do not)\s*(?:等)?\s*$/iu.test(clause.slice(0,match.index));
  });
}

// Keep relative dates tied to the request even if this instruction is queued,
// persisted or combined with later scope revisions.
export function dateBoundInstruction(text: string, day?: string): string {
  if (!day || !/昨天|前天|今天|明天|后天|明早|今晚|[本这上下]周|\b(?:today|tomorrow|yesterday|(?:this|next|last) week)\b/iu.test(text)) return text;
  const hints = ["用户发言日 " + day];
  const offsets: [RegExp, string, number][] = [[/昨天|\byesterday\b/iu, "昨天", -1], [/明天|明早|\btomorrow\b/iu, "明天", 1]];
  for (const [term, label, offset] of offsets) {
    if (!term.test(unquotedUserText(text))) continue;
    const date = new Date(day + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + offset);
    hints.push(label + " " + date.toISOString().slice(0, 10));
  }
  return text + "\n\n相对日期参考（" + hints.join("，") + "）。";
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
