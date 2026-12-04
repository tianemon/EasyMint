import type { MintBotTaskRun } from "../../shared/mintbot";
import { latestTaskRuns, unquotedUserText } from "./mintbot-tasks";
import { indexDeliveryEvidence } from "./mintbot-evidence";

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

export function requestsFreshSession(text: string): boolean {
  return clauses(unquotedUserText(text)).some(clause => {
    const reuse = /(?:复用|沿用|用上次|用之前|用当前|reuse)/iu.exec(clause);
    if (reuse && negated.test(clause.slice(0, reuse.index))) return true;
    return freshWording.test(clause) && !deniesNewSession(clause);
  });
}

export type ResearchScope = "public" | "project";

export function researchCandidates(runs: MintBotTaskRun[], scope: ResearchScope, projectId?: string) {
  const evidence = indexDeliveryEvidence(runs);
  const outsideProject = new Set<string>();
  if (scope === "project") for (const run of runs) {
    if (run.kind === "research" && run.agentId && (run.researchScope === "isolated" || run.projectId !== projectId)) {
      outsideProject.add(run.agentId);
    }
  }
  return latestTaskRuns(runs).reverse().filter(run => {
    if (run.kind !== "research" || !run.agentId || outsideProject.has(run.agentId)) return false;
    const sources = evidence.forRun(run);
    return scope === "public" ? !sources.length : sources.every(project => project === (projectId ?? null));
  });
}

/** A task can be resumed after a later run has added private material to the same journal. */
export function researchJournalAllowed(task: MintBotTaskRun, rows: MintBotTaskRun[]) {
  const sources = indexDeliveryEvidence(rows).forRun(task);
  if (task.researchScope === "public") return !sources.length;
  if (task.agentId && task.researchScope !== "isolated" && sources.some(project => project !== (task.projectId ?? null))) return false;
  const journals = new Set([task.agentId ?? task.runId, task.parentRunId].filter(Boolean));
  return rows.every(other => {
    if (other.kind !== "research" || other.runId === task.runId || !journals.has(other.agentId ?? other.runId)) return true;
    if (task.projectId !== other.projectId) return false;
    return (other.researchScope !== "isolated" && task.researchScope !== "isolated") || other.id === task.id;
  });
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
export function taskWords(text: string): Set<string> {
  return new Set([...segmenter.segment(text.toLowerCase())].filter(word => word.isWordLike).map(word => word.segment));
}

/** Rank a short list for the model. The model decides whether work is related. */
export function rankTaskCandidates(candidates: MintBotTaskRun[], query: string, limit = 5) {
  const terms = taskWords(query);
  const ranked = [...candidates].reverse().map(task => {
    const context = (task.effectiveInstruction ?? task.instruction).slice(0, 200);
    const hits = [...taskWords(task.title + " " + context)].filter(word => terms.has(word)).length;
    return { task, hits };
  }).sort((a, b) => b.hits - a.hits);
  const agents = new Set<string>();
  return ranked.filter(({ task }) => {
    const id = task.agentId ?? task.runId;
    if (agents.has(id)) return false;
    agents.add(id);
    return true;
  }).slice(0, limit).map(({ task }) => ({ taskId: task.id, title: task.title, state: task.state }));
}
