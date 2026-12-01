import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { MintBotTaskRun } from "../../shared/mintbot";
import { latestTaskRuns, taskSummary } from "./mintbot-tasks";

type Receipt = NonNullable<MintBotTaskRun["inbox"]>[number];
type Report = NonNullable<MintBotTaskRun["reports"]>[number];
type Entry = Receipt & { key: string; kind: "note" | "scope"; disableWeb: boolean; requiredQuote?: string };
type Event = Report & { key: string; request?: string };
type Delivery = {
  key: string;
  version: number;
  kind: Report["kind"] | "status" | "parent";
  text: string;
  order: number;
  publishedAt?: number;
  handled?: "obsolete" | "covered";
};
type DeliveryCoverage = { refs: ReadonlyArray<{ runId: string; version: number }>; answer: string };
type TaskRef = { id: string; runId: string; version: number };
type Notice = { timestamp: number; id: string; refs: string[]; sources: TaskRef[]; text: string };
type Wait = {
  when: "results" | "decision";
  refs: TaskRef[];
  quote: string;
  notify: boolean;
  notifyQuote?: string;
  quietSources?: boolean;
};
type Row = Omit<MintBotTaskRun, "inbox" | "reports"> & {
  entries?: Entry[];
  attempts?: { id: string; version: number; entries: number[]; accepted: boolean }[];
  events?: Event[];
  wait?: Wait;
  triggerRunIds?: string[];
  triggerReports?: { runId: string; key: string }[];
  publishedAt?: number;
  // Absent on old executions. Historical results keep their original visibility.
  deliveries?: Delivery[];
  intakeClosed?: boolean;
  pendingContinuation?: boolean;
  noWeb?: boolean;
};
export type RequestScope = { version: number; entries: Entry[]; web: boolean };
export const openRun = (state: MintBotTaskRun["state"]) => ["queued", "recorded", "submitted", "received", "running", "uncertain", "stopping"].includes(state);
const decisionEligible = (state: MintBotTaskRun["state"]) => ["recorded", "submitted", "received", "running", "attention"].includes(state);
const accepting = (state: MintBotTaskRun["state"]) => ["queued", "recorded", "running"].includes(state);
const version = (row: Row) => row.entries?.at(-1)?.version ?? 1;

function enqueueDelivery(row: Row, rows: Row[], key: string, kind: Delivery["kind"], text: string, basis: number) {
  if (!row.deliveries || row.deliveries.some(item => item.key === key && item.version === basis)) return;
  const last = rows.reduce((max, run) => Math.max(max, run.deliveries?.at(-1)?.order ?? 0), 0);
  row.deliveries.push({ key, kind, text, version: basis, order: last + 1 });
}

function forwardedText(text: string) {
  const body = text.replace(/^请(?:主[ ]*Agent|MintBot)[ ]*(?:告诉|提醒|转告)用户[：:] ?/u, "");
  if (!body.trim() || /^\s*(?:>|【引文】|["'“‘「『]|`|~~~| {4})/u.test(body)) return text;
  return body;
}

function applicable(row: Row, event: Delivery) {
  if (event.version !== version(row)) return false;
  if (event.kind === "final") return row.state === "result";
  if (event.kind === "decision") return decisionEligible(row.state);
  if (event.kind === "finding") return ["running", "result", "attention"].includes(row.state);
  return true;
}

function visible(run: Row): MintBotTaskRun {
  const { id, kind, title, state } = run;
  return {
    id, kind, title, state, runId: run.runId, revision: run.revision, instruction: run.instruction,
    effectiveInstruction: run.entries?.filter(e => e.kind === "scope").at(-1)?.text,
    projectName: run.projectName, followUp: run.followUp, result: run.result, error: run.error,
    scopeVersion: version(run),
    inbox: run.entries?.map(({ text, status, version }) => ({ text, status, version })),
    reports: run.events?.map(({ text, kind, version }) => ({ text, kind, version })),
  };
}

export function taskLabel(run: MintBotTaskRun) {
  return { id: run.id, execution: run.revision, kind: run.kind, title: run.title, state: run.state };
}

/** Single process owner. Every mutation commits before publishing or starting work. */
export class MintBotHandoff {
  constructor(private file: string, private changed: () => void) {}

  private rows(): Row[] {
    if (!existsSync(this.file)) return [];
    const rows: Row[] = JSON.parse(readFileSync(this.file, "utf8"));
    return rows.map(row => ({ ...row, kind: row.kind ?? "session", runId: row.runId ?? row.id, revision: row.revision ?? 1 }));
  }

  private commit(rows: Row[]) {
    writeFileSync(this.file + ".tmp", JSON.stringify(rows), { mode: 0o600 });
    renameSync(this.file + ".tmp", this.file);
    this.changed();
  }

  private mutate<T>(runId: string, operation: (row: Row, rows: Row[]) => T): T {
    const rows = this.rows();
    const row = rows.find(r => r.runId === runId);
    if (!row) throw new Error("执行记录不存在。");
    const before = JSON.stringify(row);
    const result = operation(row, rows);
    if (before !== JSON.stringify(row)) this.commit(rows);
    return result;
  }

  all(): MintBotTaskRun[] {
    return this.rows().map(row => ({ ...taskSummary(row), requestId: row.requestId, parentRunId: row.parentRunId,
      followUp: row.followUp, error: row.error, result: row.result,
      effectiveInstruction: row.entries?.filter(entry => entry.kind === "scope").at(-1)?.text }));
  }
  details(taskId: string) {
    const rows = this.rows();
    return rows.filter(row => row.id === taskId).sort((a,b) => b.revision - a.revision).map(row => {
      const detail = visible(row);
      if (row.wait) detail.condition = { when: row.wait.when, notify: row.wait.notify,
        sources: row.wait.refs.map(ref => rows.find(r => r.runId === ref.runId)?.title ?? "—") };
      return detail;
    });
  }
  requestRecorded(requestId: string) {
    return this.rows().some(r => r.requestId === requestId || r.entries?.some(e => e.key.startsWith(requestId + "/")));
  }

  private close(row: Row) {
    row.intakeClosed = true;
    for (const entry of row.entries ?? []) {
      if (entry.status === "pending") entry.status = "unused";
      if (entry.status === "attempted") entry.status = "unknown";
    }
  }

  closeIntake(runId: string) {
    this.mutate(runId, row => this.close(row));
  }

  needsSettlement(runId: string) {
    return this.rows().some(row => row.runId === runId && row.kind === "research" && !!row.deliveries);
  }

  finalReport(runId: string) {
    return this.rows().find(row => row.runId === runId)?.events?.find(e => e.key === "terminal");
  }

  record(run: MintBotTaskRun & { noWeb?: boolean }) {
    if (this.rows().some(r => r.runId === run.runId)) return;
    this.persistRun({ ...taskSummary(run), requestId: run.requestId, parentRunId: run.parentRunId,
      followUp: run.followUp, noWeb: run.noWeb, deliveries: run.kind === "research" ? [] : undefined });
  }

  transition(update: Pick<MintBotTaskRun, "runId" | "state" | "error" | "result" | "sessionId">, basis?: number) {
    const current = this.rows().find(r => r.runId === update.runId);
    if (!current) throw new Error("执行记录不存在。");
    if (current.sessionId && update.sessionId && current.sessionId !== update.sessionId) throw new Error("执行目标已绑定。");
    this.persistRun({ ...current, state: update.state, result: update.result, error: update.error,
      sessionId: current.sessionId ?? update.sessionId }, basis);
  }

  private persistRun(run: Row, finalVersion?: number) {
    const rows = this.rows();
    let row = rows.find(r => r.runId === run.runId);
    if (!row) { row = { ...run }; rows.push(row); }
    else {
      if ((!openRun(row.state) && row.state !== "waiting") || (row.state === "stopping" && run.state === "running")) return;
      Object.assign(row, run);
    }
    if (run.state === "result" && row.entries?.length) {
      // On crash recovery the transcript alone cannot prove which scope produced a reply.
      const capture = row.events?.find(e => e.key === "terminal" && e.text === run.result);
      const basis = finalVersion ?? capture?.version;
      if (basis !== version(row)) {
        if (basis !== undefined && !capture) (row.events ??= []).push({ key: "terminal", kind: "final", version: basis, text: run.result ?? "" });
        row.state = "attention";
        row.error = "已有回复，最新要求尚待核对。";
        if (basis === undefined) (row.events ??= []).push({ key: "unconfirmed-final", kind: "final", version: 0, text: run.result ?? "" });
        delete row.result;
      }
    }
    if (row.state === "result" && row.events?.some(e => e.kind === "decision" && e.version === version(row))) {
      row.state = "attention";
      row.error = "本轮报告了待决定事项，交付仍待核对。";
    }
    if (!openRun(row.state) || row.state === "stopping") this.close(row);
    if (row.kind === "research" && row.deliveries) {
      if (row.state === "result" && row.result) {
        enqueueDelivery(row, rows, "terminal", "final", row.result, version(row));
      } else if (row.state === "failed" || row.state === "interrupted" ||
        (row.state === "attention" && !row.events?.some(e => e.kind === "decision" && e.version === version(row)))) {
        const explanation = row.error ?? (row.state === "interrupted" ? "上次查询中断了。" : "查询未能完成。");
        enqueueDelivery(row, rows, "status:" + row.state, "status", row.title + "：" + explanation, version(row));
      }
    }
    // The new run and the unconsumed receipts are committed together. Never replay an uncertain effect.
    const required = row.entries?.filter(e => e.requiredQuote && e.status === "unused");
    if (required?.length && row.kind === "research" && ["result", "attention"].includes(row.state) && !rows.some(r => r.id === row.id && r.revision > row.revision)) {
      const scope = row.entries?.filter(e => e.kind === "scope").at(-1);
      rows.push({ id: row.id, runId: randomUUID(), kind: "research", revision: row.revision + 1,
        title: row.title, projectId: row.projectId, researchScope: row.researchScope, agentId: row.agentId,
        instruction: [scope?.text ?? row.instruction, ...(row.entries ?? []).filter(e => e.kind === "note").map(e => e.text)].join("\n"),
        noWeb: !!row.noWeb || !!row.entries?.some(e => e.disableWeb), state: "queued", deliveries: [], pendingContinuation: true });
    }
    this.commit(rows);
  }

  inheritedScope(runId: string) {
    const row = this.rows().find(r => r.runId === runId);
    return { noWeb: !!row?.noWeb || !!row?.entries?.some(e => e.disableWeb),
      instruction: row?.entries?.filter(e => e.kind === "scope").at(-1)?.text ?? row?.instruction };
  }

  claimContinuation() {
    const rows = this.rows();
    const row = rows.find(r => r.pendingContinuation && r.state === "queued");
    if (!row) return;
    row.pendingContinuation = false;
    row.state = "recorded";
    this.commit(rows);
    return taskSummary(row);
  }

  pendingContinuation(runId: string) { return !!this.rows().find(r => r.runId === runId)?.pendingContinuation; }

  append(id: string, execution: number, key: string, text: string, kind: Entry["kind"], disableWeb: boolean, requiredQuote?: string, expected?: number,
    source?: { projectId?: string; publicOnly: boolean }) {
    const rows = this.rows();
    const run = latestTaskRuns(rows).find(r => r.id === id);
    if (!run || run.kind !== "research" || run.revision !== execution) throw new Error("目标执行已经变化，请重新查看任务。");
    const row = rows.find(r => r.runId === run.runId)!;
    const previous = row.entries?.find(e => e.key === key);
    if (previous) return { version: previous.version, status: previous.status };
    if (row.intakeClosed || !accepting(row.state)) throw new Error("本轮已关闭收件。只有明确续做才会开启后续执行。");
    if (expected !== undefined && expected !== version(row)) throw new Error("范围已变化，请核对后再追加。");
    const v = version(row) + 1;
    if (kind === "scope") for (const e of row.entries ?? []) {
      if (e.kind === "scope" && e.status === "pending") e.status = "superseded";
    }
    if (source && !source.publicOnly && row.researchScope !== "isolated") {
      row.researchScope = row.projectId === source.projectId ? "project" : "isolated";
    }
    (row.entries ??= []).push({ key, text, kind, disableWeb, requiredQuote, version: v, status: "pending" });
    this.commit(rows);
    return { version: v, status: "pending" as const };
  }

  scope(runId: string): RequestScope {
    const row = this.rows().find(r => r.runId === runId);
    if (!row) throw new Error("执行不存在。");
    const entries = row.entries ?? [];
    const currentScope = entries.filter(e => e.kind === "scope").at(-1);
    return { version: version(row), entries: entries.filter(e => e.kind === "note" || e === currentScope),
      web: !row.noWeb && !entries.some(e => e.disableWeb) };
  }

  receipt(runId: string, requestId: string, scope: RequestScope, confirmed: boolean) {
    this.mutate(runId, row => {
      if (row.intakeClosed || !accepting(row.state)) return;
      const attempts = row.attempts ??= [];
      let attempt = attempts.find(a => a.id === requestId);
      if (!attempt) {
        attempt = { id: requestId, version: scope.version, entries: scope.entries.map(e => e.version), accepted: false };
        attempts.push(attempt);
      }
      if (confirmed) attempt.accepted = true;
      const keys = new Set(scope.entries.map(e => e.key));
      for (const e of row.entries ?? []) if (keys.has(e.key) && ["pending", "attempted", "superseded"].includes(e.status)) {
        e.status = confirmed ? "included" : "attempted";
      }
    });
  }

  report(runId: string, basis: number, key: string, kind: Event["kind"], text: string, request?: string) {
    this.mutate(runId, (row, rows) => {
      if (key === "terminal") this.close(row);
      if (row.events?.some(e => e.key === key && e.version === basis)) return;
      (row.events ??= []).push({ key, kind, text, version: basis, request });
      if (row.kind === "research" && kind !== "final" && !row.intakeClosed && accepting(row.state)) {
        enqueueDelivery(row, rows, key, kind, text, basis);
      }
    });
  }

  waitFor(ids: string[], when: Wait["when"], quote: string, notifyQuote: string | undefined, requestId: string, publishOnReady = false, quietSources = false) {
    const rows = this.rows();
    const refs = [...new Set(ids)].map(id => {
      const row = rows.filter(r => r.id === id).sort((a,b) => b.revision - a.revision)[0];
      if (!row || row.kind === "parent") throw new Error("请选择已经派出的执行任务。");
      return { id, runId: row.runId, version: version(row) };
    });
    const previous = rows.find(row => row.requestId === requestId && row.wait?.when === when && row.wait.quote === quote
      && JSON.stringify(row.wait.refs) === JSON.stringify(refs));
    if (previous) return taskLabel(previous);
    const id = randomUUID();
    const row: Row = { id, runId: id, revision: 1, kind: "parent", title: quote.slice(0,80), instruction: quote,
      state: "waiting", requestId, deliveries: [], wait: { refs, quote, when, notify: !!notifyQuote || publishOnReady, notifyQuote, quietSources } };
    rows.push(row);
    this.commit(rows);
    return taskLabel(row);
  }

  /** Claim once on disk before asking the parent model. An ambiguous crash is never replayed. */
  claim() {
    const rows = this.rows();
    let dirty = false;
    for (const row of rows) {
      if (row.state !== "waiting" || !row.wait) continue;
      const inputs = row.wait.refs.map(ref => rows.find(r => r.runId === ref.runId));
      if (!this.matches(row.wait, rows)) {
        row.state = "attention"; row.error = "依赖任务已修订，请核对后续安排。"; dirty = true; continue;
      }
      const evidence = inputs.flatMap(r => {
        if (!r) return [];
        if (row.wait!.when === "results") return r.state === "result" ? [{ title: r.title, text: r.result ?? "" }] : [];
        if (!decisionEligible(r.state)) return [];
        return (r.events ?? []).filter(e => e.kind === "decision" && e.version === version(r)).map(e => ({ title: r.title, text: e.text }));
      });
      const ready = row.wait.when === "results" ? evidence.length === inputs.length : evidence.length > 0;
      if (!ready) {
        if (row.wait.when === "results" ? inputs.some(r => r && !openRun(r.state) && r.state !== "result") : inputs.every(r => r && !openRun(r.state))) {
          row.state = "attention"; row.error = "依赖执行已结束，等待条件未满足。"; dirty = true;
        }
        continue;
      }
      row.state = "running";
      if (row.wait.when === "decision") {
        row.triggerReports = inputs.flatMap(r => !r || !decisionEligible(r.state) ? []
          : (r.events ?? []).filter(e => e.kind === "decision" && e.version === version(r)).map(e => ({ runId: r.runId, key: e.key })));
        row.triggerRunIds = [...new Set(row.triggerReports.map(event => event.runId))];
      }
      this.commit(rows);
      const sources = row.wait.refs.map(ref => {
        const source = rows.find(r => r.runId === ref.runId)!;
        return { ...ref, title: source.title,
          instruction: source.entries?.filter(e => e.kind === "scope").at(-1)?.text ?? source.instruction };
      });
      return { run: taskSummary(row), evidence, sources };
    }
    if (dirty) this.commit(rows);
  }

  private matches(wait: Wait, rows: Row[]) {
    return wait.refs.every(ref => {
      const r = rows.find(row => row.runId === ref.runId);
      return r && version(r) === ref.version && !rows.some(other => other.id === r.id && other.revision > r.revision);
    });
  }

  finishParent(runId: string, result: string) {
    this.mutate(runId, (row, rows) => {
      if (row.state !== "running" || !row.wait) return;
      if (!this.matches(row.wait, rows) || rows.some(r => row.triggerRunIds?.includes(r.runId) && !decisionEligible(r.state))) { row.state = "attention"; row.error = "汇总期间依赖已修订。"; return; }
      row.result = result; row.state = "result";
      if (row.wait.notify && !row.publishedAt) {
        row.deliveries ??= [];
        enqueueDelivery(row, rows, "parent", "parent", result, version(row));
      }
    });
  }

  /**
   * One synchronous transaction at a foreground response boundary. Publishing a report
   * changes the chat projection; it never sends input to either agent.
   */
  publishPending(covered?: DeliveryCoverage): number {
    const rows = this.rows();
    const newest = new Map(latestTaskRuns(rows).map(row => [row.id, row.runId]));
    const waits = rows.filter(row => row.wait?.notify && ["waiting", "running", "result"].includes(row.state)
      && this.matches(row.wait, rows)
      && !rows.some(r => row.triggerRunIds?.includes(r.runId) && !decisionEligible(r.state)));
    const quiet = rows.flatMap(row => row.wait?.quietSources ? row.wait.refs : []);
    const pending = rows.flatMap(row => (row.deliveries ?? [])
      .filter(item => !item.handled && item.publishedAt === undefined)
      .map(item => ({ row, item }))).sort((a, b) => a.item.order - b.item.order);
    const now = Date.now();
    let changed = false;
    let published = 0;
    for (const { row, item } of pending) {
      const owners = waits.filter(parent => parent.wait?.refs.some(ref => ref.runId === row.runId && ref.version === item.version)
        && ((item.kind === "decision" && parent.wait.when === "decision" && (parent.state === "waiting"
          || parent.triggerReports?.some(e => e.runId === row.runId && e.key === item.key)))
          || (item.kind === "final" && parent.wait.when === "results")));
      const valid = newest.get(row.id) === row.runId && applicable(row, item) && (row.kind !== "parent" || waits.includes(row));
      if (valid && owners.length && owners.every(owner => owner.state !== "result")) continue;
      changed = true;
      const displayed = row.kind === "research" && item.kind !== "status" ? forwardedText(item.text) : item.text;
      const sameText = row.deliveries?.some(other => other !== item && (other.publishedAt !== undefined || other.handled === "covered")
        && other.version === item.version && other.text === displayed);
      const answered = covered?.refs.some(ref => ref.runId === row.runId && ref.version === item.version)
        && covered.answer.includes(displayed);
      if (!valid || quiet.some(ref => ref.runId === row.runId && ref.version === item.version)) {
        item.handled = "obsolete";
      } else {
        item.text = displayed;
        if (owners.length || sameText || answered) item.handled = "covered";
        else item.publishedAt = now;
      }
      if (item.publishedAt === undefined) continue;
      published++;
    }
    if (changed) this.commit(rows);
    return published;
  }

  notices(options?: { taskIds?: ReadonlySet<string>; limit?: number }): Notice[] {
    const all = this.rows().flatMap(row => {
      const sources = row.wait?.refs ?? [{ id: row.id, runId: row.runId, version: version(row) }];
      if (options?.taskIds && !sources.some(s => options.taskIds!.has(s.id))) return [];
      const refs = sources.map(s => s.id);
      const notices: (Notice & { order: number })[] = [];
      if (row.publishedAt && row.result) notices.push({ timestamp: row.publishedAt, order: 0, id: row.id, refs, sources, text: row.result });
      for (const item of row.deliveries ?? []) {
        if (item.publishedAt === undefined) continue;
        const id = row.wait ? row.id : JSON.stringify([row.id, row.runId, item.version, item.key]);
        notices.push({ timestamp: item.publishedAt, order: item.order, id, refs,
          sources: row.wait ? sources : [{ id: row.id, runId: row.runId, version: item.version }], text: item.text });
      }
      return notices;
    }).sort((a, b) => a.timestamp - b.timestamp || a.order - b.order);
    return options?.limit === undefined ? all : all.slice(Math.max(0, all.length - options.limit));
  }
}

// A quoted substring cannot override a prohibition in the user's full sentence.
const hypothetical = /举例|例如|假设我说|先讨论|只讨论|考虑是否|是否应该|不要执行|do not execute|for example|considering whether/i;
const notification = /通知|告诉|提醒|打扰|问我|向我确认|notify|tell|ask/i;
const synthesis = /比较|对比|汇总|总结|合并|整理|分析|综合|核对差异|compare|summari[sz]e|combine/i;
const negative = /不(?:需要|想|希望|用|必|要|准|可|能|得|应|再|愿|打算|允许)|无[须需]|禁止|别|勿|do not|don't|no need|never/i;

function forbids(user: string, action: RegExp) {
  return user.split(/[，,。；;！!？?\n]/u).some(clause => {
    const no = negative.exec(clause);
    return !!no && action.test(clause.slice(no.index));
  });
}

export function authorizedWait(user: string, quote: string, when: Wait["when"], notify?: string) {
  if (!user.includes(quote) || hypothetical.test(user)
    || /[“「『《"']/.test(user.slice(0, user.indexOf(quote)).trimEnd().slice(-1))) return false;
  const condition = when === "results" ? /(?:完成后|结束后|查完|查好|齐了|到齐|都到|拿到|收到|出结果|查清|once|after|when)/i
    : /(?:遇到|需要|如果|若|碰到|when|if).{0,30}(?:决定|选择|确认|决策|取舍|decision|input|approval)/i;
  const action = when === "results" ? synthesis : /问我|告诉我|通知我|提醒我|向我确认|报告|汇报|整理|列出|ask me|notify me|tell me|report/i;
  if (!condition.test(quote) || !action.test(quote) || forbids(user, action)) return false;
  return !notify || (user.includes(notify) && /问我|告诉我|通知我|提醒我|向我确认|ask me|notify me|tell me/i.test(notify)
    && !forbids(user, notification) && !/等我问|我再问/i.test(user));
}

export function authorizedContinuation(user: string, quote: string) {
  return user.includes(quote) && !hypothetical.test(user)
    && /(?:必须|务必|一定要|记得|仍要|也要|must|required).{0,40}(?:验证|完成|执行|处理|继续|续做|核对|检查|补做|check|continue|finish|complete|verify)/i.test(quote)
    && !forbids(user, /另开|再开|重开|重跑|重新|执行|补做|继续|续做|重试|retry|restart|continue|run/i)
    && !/来不及.{0,4}算了/i.test(user);
}
