import type { MintBotTaskRun } from "../../shared/mintbot";
import { latestTaskRuns, unquotedUserText } from "./mintbot-tasks";

// Each agent owns one session journal. Serialize turns even while a session is opening or being disposed.
export class MintBotAgentPool {
  private readonly tails = new Map<string, Promise<void>>();

  busy(agentId: string): boolean {
    return this.tails.has(agentId);
  }

  run(agentId: string, execute: () => Promise<void>): Promise<void> {
    const previous = this.tails.get(agentId) ?? Promise.resolve();
    const turn = previous.then(execute);
    const tail = turn.catch(() => {});
    this.tails.set(agentId, tail);
    void tail.then(() => {
      if (this.tails.get(agentId) === tail) this.tails.delete(agentId);
    });
    return turn;
  }
}

// Apply negation to the requested action, including requests to avoid reuse.
const negated = /(?:不要|不必|不需要|用不着|没必要|无需|无须|不用|(?<![分特区差识辨])别|勿|do not|don't|no need (?:for|to))\s*(?:再|另外|重新|专门)?\s*$/iu;
const clauses = (text: string) => text.split(/[，,。！？；;!?\n]/u);

const freshWording = /(?:(?:新(?:建|开|的)?|另开|另建)(?:一个|个)?(?:后台|项目|调查)?(?:会话|代理)|(?:new|fresh) (?:background |project )?(?:chat|session|agent))/iu;
function deniesNewSession(clause: string) {
  const fresh = freshWording.exec(clause);
  return !!fresh && negated.test(clause.slice(0, fresh.index).replace(/(?:开|创建|create |start )?(?:一个|a )?\s*$/iu, ""));
}

export function wantsExistingResearch(text: string) {
  return clauses(unquotedUserText(text)).some(deniesNewSession) && !requestsFreshSession(text);
}

export function requestsFreshSession(text: string): boolean {
  return clauses(unquotedUserText(text)).some(clause => {
    const reuse = /(?:复用|沿用|用上次|用之前|用当前|reuse)/iu.exec(clause);
    if (reuse && negated.test(clause.slice(0, reuse.index))) return true;
    return freshWording.test(clause) && !deniesNewSession(clause);
  });
}

export function independentResearch(text: string): boolean {
  if (requestsFreshSession(text)) return true;
  return clauses(unquotedUserText(text)).some(clause => {
    const match = /(?:独立(?:地|再|重新)?(?:复核|验证|核验|核对|检查|调查)|盲(?:测|审)|independent(?:ly)? (?:review|verif(?:y|ication)|check)|verify independently)/iu.exec(clause);
    return !!match && !negated.test(clause.slice(0, match.index));
  });
}

export type ResearchScope = "public" | "project";

export function researchCandidates(runs: MintBotTaskRun[], scope: ResearchScope, projectId?: string) {
  // A reused journal contains *all* preceding tasks, including earlier revisions.
  const blocked = new Set<string>();
  for (const run of runs) {
    if (run.kind !== "research" || !run.agentId) continue;
    if ((scope === "public" && run.researchScope !== "public") || run.researchScope === "isolated" ||
        (run.projectId !== projectId && !(scope === "public" && run.researchScope === "public"))) blocked.add(run.agentId);
  }
  return latestTaskRuns(runs).reverse().filter(run => run.kind === "research" && run.agentId && !blocked.has(run.agentId));
}

/** A task can be resumed after a later run has added private material to the same journal. */
export function researchJournalAllowed(task: MintBotTaskRun, rows: MintBotTaskRun[]) {
  const journals = new Set([task.agentId ?? task.runId, task.parentRunId].filter(Boolean));
  return rows.every(other => {
    if (other.kind !== "research" || other.runId === task.runId || !journals.has(other.agentId ?? other.runId)) return true;
    if (task.researchScope === "public") return other.researchScope === "public";
    if (task.projectId !== other.projectId) return false;
    return (other.researchScope !== "isolated" && task.researchScope !== "isolated") || other.id === task.id;
  });
}

/** A delivery can contain facts from every earlier use of its worker journal. */
export function publicResearchEvidence(runs: MintBotTaskRun[], taskIds?: string[]): boolean {
  if (!taskIds?.length) return false;
  const privateAgents = new Set(runs.filter(run => run.researchScope !== "public").map(run => run.agentId));
  const latest = new Map(latestTaskRuns(runs).map(run => [run.id, run]));
  return taskIds.every(id => {
    const task = latest.get(id);
    return task?.kind === "research" && !!task.agentId && !privateAgents.has(task.agentId);
  });
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
function words(text: string): Set<string> {
  return new Set([...segmenter.segment(text.toLowerCase())].filter(word => word.isWordLike).map(word => word.segment));
}

export function hasRelatedCandidate(candidates: MintBotTaskRun[], query: string) {
  const terms = words(query);
  return candidates.some(run => [...words(run.title + " " + (run.effectiveInstruction ?? run.instruction))]
    .some(word => terms.has(word) && !/^(?:的|在|了|查|帮|我|一下|the|a|for|of|and|check|please)$/iu.test(word)));
}

/** Keywords rank the candidates sent to the main model. Only that model decides semantic relatedness. */
export function researchChoices(candidates: MintBotTaskRun[], query: string, offset: number) {
  const terms = words(query);
  const ranked = [...candidates].reverse().map(run => {
    const context = [run.effectiveInstruction ?? run.instruction, run.followUp].filter(Boolean).join("\n").slice(0, 200);
    const hits = [...words(run.title + " " + context)].filter(w => terms.has(w)).length;
    return { run, context, hits };
  }).sort((a, b) => b.hits - a.hits);
  const agents = new Set<string>();
  const matches = ranked.filter(({ run }) => {
    if (agents.has(run.agentId!)) return false;
    agents.add(run.agentId!);
    return true;
  });
  const limit = 12;
  return { candidates: matches.slice(offset, offset + limit).map(({ run, context }) => ({
    taskId: run.id, title: run.title, context, state: run.state,
  })), nextOffset: offset + limit < matches.length ? offset + limit : undefined };
}

const closers: Record<string, string> = { "「": "」", "『": "』", "“": "”", "‘": "’", '"': '"', "'": "'" };

export function sessionDirections(text: string): string[] {
  const targets: string[] = [];
  const original = text.toLowerCase();
  const direct = unquotedUserText(original);
  for (const segment of direct.matchAll(/[^，,。！？；;!?\n]+/gu)) {
    const clause = original.slice(segment.index, segment.index + segment[0].length);
    if (/(?:不要|不许|不能|(?<![分特区差识辨])别|避免|不用|勿|do not|don't|never)/iu.test(segment[0])) continue;
    for (const match of clause.matchAll(/(?:派给|发给|交给|转给|发送到|交由|让|使用|继续用|\bsend to |\bassign to |\buse )\s*(?:名为\s*)?/giu)) {
      if (!segment[0].slice(match.index, match.index + match[0].length).trim()) continue;
      if (/(?:怎么|如何|怎样|为什么|how (?:do|to)|why ).*$/iu.test(segment[0].slice(0, match.index))) continue;
      const rest = clause.slice(match.index + match[0].length);
      if (/^(?:让|使用|继续用|use )/iu.test(match[0])) {
        const endQuote = closers[rest.charAt(0)];
        const end = endQuote ? rest.indexOf(endQuote, 1) : -1;
        const explicit = /^(?:当前会话|这个会话|本会话|(?:the |current |this )?(?:chat|session)\b)/iu.test(rest)
          || (end > 0 && /^\s*(?:的|这个|这条|那个|那条)?(?:会话|聊天|chat\b|session\b)/iu.test(rest.slice(end + 1)))
          || (!endQuote && /^[^\s「『“‘"']{1,80}?(?:会话|聊天)(?:来|去|继续|处理|调查|核对|$)/u.test(rest));
        if (!explicit) continue;
      }
      targets.push(rest.replace(/^(?:the )?(?:chat|session)\s+/iu, ""));
    }
  }
  return targets;
}

/** Resolve an affirmative user reference against all candidate titles, independently of the model. */
export function addressedSession(text: string, sessions: { sessionId: string; title: string }[], currentId?: string, directions = sessionDirections(text)) {
  if (requestsFreshSession(text)) return undefined;
  const names = new Map<string, Set<string>>();
  function add(name: string, id: string) {
    const key = name.trim().toLowerCase();
    if (!key) return;
    const ids = names.get(key) ?? new Set<string>();
    ids.add(id);
    names.set(key, ids);
  }
  for (const session of sessions) add(session.title, session.sessionId);
  if (currentId) {
    for (const name of ["当前会话", "这个会话", "本会话", "current chat", "current session", "this chat", "this session"]) add(name, currentId);
  }
  const candidates = [...names.keys()].sort((a, b) => b.length - a.length);
  const targets = new Set<string>();
  for (const targetText of directions) {
    const close = closers[targetText.charAt(0)];
    if (close) {
      const end = targetText.indexOf(close, 1);
      const quoted = end > 0 && names.get(targetText.slice(1, end));
      if (!quoted) throw new Error("找不到指名的会话，请核对完整标题。");
      for (const id of quoted) targets.add(id);
      continue;
    }
    const name = candidates.find(name => targetText.startsWith(name) &&
      !(/[a-z0-9_]$/i.test(name) && /^[a-z0-9_]/i.test(targetText.slice(name.length))));
    if (name) for (const id of names.get(name)!) targets.add(id);
  }
  if (targets.size > 1) throw new Error("这条指令对应多个会话，请说明要交给哪一个。");
  return targets.values().next().value;
}
