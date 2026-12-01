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

function directQuoteOffsets(user: string, quote: string, direct: string) {
  const projected = directTaskText(quote);
  const offsets: number[] = [];
  if (!projected.trim()) return offsets;
  for (let at = user.indexOf(quote); at >= 0; at = user.indexOf(quote, at + quote.length)) {
    if (direct.slice(at, at + quote.length) === projected) offsets.push(at);
  }
  return offsets;
}

export function isDirectTaskQuote(user: string, quote: string) {
  return directQuoteOffsets(user, quote, directTaskText(user)).length > 0;
}

const taskNote = /补充|补(?:一下|份|个)?资料|追加|加上|加(?:个|一个)(?:条件|要求|约束)|另(?:外)?(?:还有|补充)|还有(?:一个|一条|一点|个|条|点)|another condition|one more|also add|additional requirement/iu;
const taskScope = /改(?:查|看|测|为|成|用|口|范围)|换(?:成|查|看)|更改|调整范围|缩小范围|扩大范围|变更范围|(?:只|仅)(?:看|查|检查|核对|测|验证|用|保留|处理|对比|分析|关注|跑|做)|instead|change.{0,12}(?:scope|to)|only (?:check|read|test|use|review)/iu;
const noWeb = /(?:不要|禁止|不能|不允许|不用|无需|别|不)(?:再)?(?:联网|上网|用网|用网页)|(?:只|仅)(?:用|使用)(?:已有|给定|交接|本地|本机)(?:材料|资料|文件)|(?:改成|改为|请|只|仅)\s*离线|\b(?:run offline|go offline|do not use the web|do not go online)\b/iu;
const noteIntroduction = /^\s*(?:(?:请|我来|我再|先|另外)\s*)?(?:还有(?:个|一个|一条|一点)(?:条件|要求|约束|补充)|(?:补充|追加)(?:一下|几点|说明)?|another condition|one more)\s*[:：]?\s*$/iu;

function hasDirectInstruction(clause: string, pattern: RegExp) {
  const instruction = pattern.exec(clause);
  if (!instruction) return false;
  const prefix = clause.slice(0,instruction.index);
  return !taskConstraint.test(prefix) &&
    !/(?:举例|例如|示例|假设|先讨论|是否|要不要|怎么|如何|为什么|不想|\b(?:how|what|whether|why)\b)/iu.test(prefix) &&
    !/(?:吗|么|可不可以|行不行|能不能)\s*$/u.test(clause);
}

export function requestsOffline(user: string) {
  return [...directTaskText(user).matchAll(taskClause)].some(clause => hasDirectInstruction(clause[0], noWeb));
}

export function authorizesTaskAmendment(user: string, amendment: string, kind: "note" | "scope", disableWeb = false) {
  const direct = directTaskText(user);
  const clauses = [...direct.matchAll(taskClause)];
  const cue = kind === "note" ? taskNote : taskScope;
  if (disableWeb && !clauses.some(clause => hasDirectInstruction(clause[0], noWeb))) return false;
  return directQuoteOffsets(user, amendment, direct).some(offset => {
    const index = clauses.findIndex(clause => clause.index <= offset && offset < clause.index + clause[0].length);
    if (index < 0) return false;
    const clause = clauses[index];
    if (taskConstraint.test(direct.slice(clause.index, offset))) return false;
    if (hasDirectInstruction(clause[0], cue) || kind === "scope" && hasDirectInstruction(clause[0], noWeb)) return true;
    const previous = clauses[index - 1];
    return kind === "note" && !!previous && noteIntroduction.test(previous[0]) &&
      /^[，,\s]*$/u.test(direct.slice(previous.index + previous[0].length,clause.index));
  });
}

/** Only direct instructions in this input can expand a lookup into mutating project work. */
export function permitsProjectExecution(text:string) {
  const direct = directTaskText(text);
  if (/仅供参考|仅作参考|仅讨论|先讨论|只讨论|不要执行|不要动手|do not execute|for reference only/iu.test(direct))return false;
  const action=/实现|修复|修改|改成|改为|改一下|新增|添加|创建|新建|优化|部署|提交|发布|删除|写入|保存|追加|写.{0,6}(?:文件|脚本|代码)|运行|重跑|跑.{0,5}(?:验证|测试|构建)|构建|编译|安装|执行|实施|落地|照做|动手|开发|做完|处理|验证|测试|调试|implement|fix|change|add|create|write|deploy|commit|delete|run|build|install|test|verify/iu;
  return direct.split(/[，,。；;！？!?\n]/u).some(clause=>{
    if (/(?:过|了|成功|通过|完成|失败)(?:了)?(?:吗|么)|进度|做到哪|什么结果|什么意思|what (?:was|is) the result|did .+ (?:pass|succeed|fail)/iu.test(clause))return false;
    const match=action.exec(clause);
    return !!match && !/(?:怎么|如何|为什么|能否考虑|是否需要|要不要|不要|不用|无需|别|没有让你|how to|why|don.t|do not)/iu.test(clause.slice(0,match.index));
  });
}

export function requestsContinuation(text:string) {
  const direct=directTaskText(text);
  if (/仅供参考|举例|先讨论|是否|要不要|继续了吗|继续了[吗么]|吗[？?]?\s*$|[？?]\s*$/iu.test(direct))return false;
  return direct.split(/[，,；;。!?！？\n]/u).some(clause=>{
    if (/(?:接着|继续)(?:给我|跟我|再)?(?:说|讲|聊|解释|回答|展开)/u.test(clause)) return false;
    const move=/(?:继续|接着|再(?:做|查|跑|核对|验证)|续做|重跑|rerun|continue|retry)/iu.exec(clause);
    return !!move && !/(?:不|别|停|无需|不用|勿|don.t|do not)/iu.test(clause.slice(0,move.index));
  });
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
