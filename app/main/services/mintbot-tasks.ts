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

// Preserve character offsets so an exact quote can be checked at each of its
// occurrences. A product name in quotes is fine; a quoted instruction cannot grant a turn.
export function unquotedUserText(text: string) {
  return text.replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|《[^》]*》|"[^"]*"|(?<![a-z])'[^'\n]+'(?![a-z])/giu, quoted => " ".repeat(quoted.length));
}

const taskClause = /[^，,。；;！？!?\n]+/gu;
const referenceTaskText = /^\s*(?:举个?例|例如|示例|假设|for example|(?:(?:这份|该|原来|之前|上次|刚才)(?:的)?\s*)?(?:(?:网页|文档|报告|记录)(?:上|里|中)?|(?:同事|客户|别人|有人|对方|他|她|你|助手)(?:之前|刚才|曾经)?|(?:the )?(?:report|document)|he\b|she\b|they\b)\s*(?:说|写道|写着|要求|建议|提到|\b(?:said|wrote|asked|suggested)\b))/iu;
const taskConstraint = /不要|别|勿|不许|不用|无需|不需要|禁止|不能|没有(?:要求|让)|除非|\b(?:don.t|do not|unless)\b/iu;

function directTaskText(text: string) {
  const hide = (value: string) => " ".repeat(value.length);
  const prose = text.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, hide)
    .replace(/^[ \t]*(?:>|(?:用户|助手|Bot|User|Assistant)[：:])[^\n]*/gimu, hide);
  return unquotedUserText(prose).replace(/`[^`\n]*`/gu, hide)
    .replace(/[^。；;！？!?\n]+/gu, sentence => {
      const report = [...sentence.matchAll(taskClause)].find(clause => referenceTaskText.test(clause[0]));
      return report ? sentence.slice(0, report.index) + hide(sentence.slice(report.index)) : sentence;
    })
    .split(/(?:仅供参考|仅作参考|只供参考|for reference only)\s*[:：\n]/iu)[0];
}

function hasDirectInstruction(clause: string, pattern: RegExp) {
  const instruction = pattern.exec(clause);
  if (!instruction) return false;
  const prefix = clause.slice(0,instruction.index);
  return !taskConstraint.test(prefix) &&
    !/(?:举例|例如|示例|假设|先讨论|是否|要不要|怎么|如何|为什么|不想|\b(?:how|what|whether|why)\b)/iu.test(prefix) &&
    !/(?:吗|么|可不可以|行不行|能不能)\s*$/u.test(clause);
}

export function authorizesOrdinarySessionRequest(user: string, action: "create" | "send" | "follow") {
  const patterns = {
    create: /(?:新(?:建|开)?|另(?:建|开)|创建|建立|开(?:一|个)|建(?:一|个)).{0,22}(?:会话|对话)|\b(?:create|open|start|new)\b.{0,32}\b(?:session|conversation|chat)\b/iu,
    send: /代发|代我(?:转|发)|转达|(?:先|再|接着|帮我)?发(?:给|到|过去|一|第)|发送|给.{0,24}(?:会话|对话).{0,12}发|(?:让|继续用|用).{0,24}(?:会话|对话)|\b(?:send|forward|relay)\b/iu,
    follow: /跟进|跟踪|盯(?:着|一下|住)?|看着.{0,10}(?:回合|任务|会话)|\b(?:follow|watch|track)\b/iu,
  };
  return Array.from(directTaskText(user).matchAll(taskClause)).some(clause => hasDirectInstruction(clause[0], patterns[action]));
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
