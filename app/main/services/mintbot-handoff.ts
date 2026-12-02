import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { MintBotCommandReceipt, MintBotTaskRun } from "../../shared/mintbot";
import { dateBoundInstruction, latestTaskRuns, taskSummary, unquotedUserText } from "./mintbot-tasks";

type Receipt = NonNullable<MintBotTaskRun["inbox"]>[number];
type Report = NonNullable<MintBotTaskRun["reports"]>[number];
type Entry = Receipt & { verificationTargets?: MintBotTaskRun["verificationTargets"]; materials?: string; day?: string; key: string; kind: "note" | "scope"; disableWeb: boolean; requiredQuote?: string };
type Event = Report & { key: string; request?: string; resolved?: { version: number; request: string } };
function decisionState(row: Row, event: Event): NonNullable<Report["decision"]>["state"] {
  if (event.resolved) return "resolved";
  if (!coversCurrentScope(row, event.version)) return "superseded";
  if (row.entries?.some(entry => entry.answerTo === event.key)) return "answered";
  return "open";
}
function pendingDecisions(row: Row) {
  return (row.events ?? []).filter(event => event.kind === "decision" && !event.resolved && coversCurrentScope(row,event.version));
}
/** Carry the question and its latest answer. Provider receipts belong only to the execution that obtained them. */
function carryDecisionState(previous: Row, answer?: MintBotTaskRun["decisionAnswer"]) {
  const questions = pendingDecisions(previous);
  if (answer && !questions.some(question => question.key === answer.id)) throw new Error("这个问题已经解决或执行范围已变化。");
  if (!questions.length) return {};
  const entries: Entry[] = [];
  for (const question of questions) {
    const latest = previous.entries?.filter(entry => entry.answerTo === question.key).at(-1);
    const text = answer?.id === question.key ? answer.text : latest?.text;
    if (text) entries.push({key:"answer/" + question.key, kind:"note", answerTo:question.key, text, day:latest?.day,
      materials:latest?.materials, version:entries.length+2, status:"pending", disableWeb:false});
  }
  return {events:questions.map(({key,kind,text}) => ({key,kind,text,version:1})), entries};
}

function decisionDetails(row: Row) {
  return pendingDecisions(row).map(event => ({key:event.key,text:event.text,state:decisionState(row,event)}));
}

function questionsForUser(row: Row) {
  return pendingDecisions(row).filter(event => decisionState(row,event) === "open");
}
function claimedQuestionsStillOpen(parent: Row, rows: Row[]) {
  if (!parent.triggerReports) return !rows.some(row => parent.triggerRunIds?.includes(row.runId) && !decisionEligible(row.state));
  return parent.triggerReports.every(ref => rows.some(row => row.runId === ref.runId && decisionEligible(row.state)
    && questionsForUser(row).some(event => event.key === ref.key)));
}
function evidenceRequirement(wait?: Wait) {
  return wait?.requiresPassingTests ? "passing_tests" as const : wait?.requiresTestRuns ? "test_runs" as const : "reports" as const;
}
type InputFrontier = { accepted: number; finished: number };
type Delivery = {
  afterInput?: number;
  key: string;
  version: number;
  kind: Report["kind"] | "status" | "parent";
  text: string;
  order: number;
  publishedAt?: number;
  publishedSeq?: number;
  handled?: "obsolete" | "covered";
  coveredBy?: string;
  presentation?: {requestId: string; text?: string};
};
type DeliveryCoverage = { requestId?:string; refs: ReadonlyArray<{ runId: string; version: number }>; answer: string };
type TaskRef = { id: string; runId: string; version: number };
export type MintBotNotice = { sequence:number; timestamp: number; id: string; refs: string[]; sources: TaskRef[]; text: string; withFiles?: boolean; unscopedSynthesis?: true };
type Wait = {
  when: "results" | "decision";
  refs: TaskRef[];
  quote: string;
  notify: boolean;
  notifyQuote?: string;
  quietSources?: boolean;
  mutedTaskIds?: string[];
  requiresTestRuns?: boolean;
  requiresPassingTests?: boolean;
  afterInput?: number;
};
type Row = Omit<MintBotTaskRun, "inbox" | "reports"> & {
  entries?: Entry[];
  attempts?: { id: string; version: number; entries: number[]; accepted: boolean }[];
  events?: Event[];
  wait?: Wait;
  /** The claimed synthesis receives only its authorized quote and the referenced tasks. */
  scopedSynthesis?: true;
  triggerRunIds?: string[];
  triggerReports?: { runId: string; key: string }[];
  publishedAt?: number;
  // Absent on old executions. Historical results keep their original visibility.
  deliveries?: Delivery[];
  intakeClosed?: boolean;
  pendingContinuation?: boolean;
  continuationClaimed?: boolean;
  noWeb?: boolean;
};
export type RequestScope = { version: number; entries: Entry[]; web: boolean; decisions?: ReturnType<typeof decisionDetails> };
export const ownedTask = (run?: Pick<MintBotTaskRun, "kind">) => run?.kind === "research" || run?.kind === "work";
export const openRun = (state: MintBotTaskRun["state"]) => ["queued", "recorded", "submitted", "received", "running", "uncertain", "stopping"].includes(state);
const decisionEligible = (state: MintBotTaskRun["state"]) => ["recorded", "submitted", "received", "running", "attention"].includes(state);
const accepting = (state: MintBotTaskRun["state"]) => ["queued", "recorded", "running"].includes(state);
const version = (row: Row) => row.entries?.at(-1)?.version ?? 1;

// Intake numbers order all messages. Only a revision of the requirements makes earlier evidence stale.
function requiredVersion(row: Row, through = version(row)) {
  return row.entries?.filter(entry => entry.version <= through &&
    (entry.kind === "scope" || entry.disableWeb || entry.requiredQuote)).at(-1)?.version ?? 1;
}

function coversCurrentScope(row: Row, basis: number) {
  return basis >= requiredVersion(row) && basis <= version(row);
}

function verificationRule(row: Row, basis = version(row)) {
  const scope = row.entries?.filter(entry => entry.kind === "scope" && entry.version <= basis).at(-1);
  const revised = row.entries?.filter(entry => entry.kind === "scope" && entry.version <= basis && entry.verificationTargets !== undefined).at(-1);
  const targets = revised ? revised.verificationTargets : row.verificationTargets;
  const instruction = scope?.text ?? row.instruction;
  const clauses = unquotedUserText(instruction).split(/[，,。；;！？!?\n]/u);
  return {
    instruction,
    required: revised ? !!targets?.length : !!row.requiresCommand,
    targets: targets?.length ? targets : undefined,
    expectedExit: revised ? undefined : row.expectedVerificationExit,
    kinds: (["test", "build", "check"] as const).filter(kind => {
      const keyword = validationKeywords[kind];
      return clauses.some(clause => keyword.test(clause) && !forbids(clause, keyword));
    }),
  };
}

const validationKeywords = {
  test: /测试|用例|\btests?\b/iu,
  build: /构建|编译|\bbuild\b/iu,
  check: /静态检查|类型检查|\b(?:lint|typecheck)\b/iu,
};
const validationLabels: Record<string, string> = {
  "verification:test": "测试", "verification:build": "构建", "verification:check": "静态检查",
};

function currentCommandAttempts(row: Row) {
  const basis = version(row);
  const latest = new Map<string, Event & { command: MintBotCommandReceipt }>();
  for (const event of row.events ?? []) {
    const command = event.command;
    if (event.version !== basis || !command || !Number.isSafeInteger(command.startedOrder) || command.startedOrder < 1) continue;
    const key = JSON.stringify([command.verificationId, command.commandKey ?? command.verificationId ?? command.attemptId]);
    const previous = latest.get(key)?.command;
    if (!previous || command.startedOrder > previous.startedOrder || (command.startedOrder === previous.startedOrder && command.attemptId === previous.attemptId)) {
      latest.set(key, { ...event, command });
    }
  }
  return [...latest.values()].sort((a,b) => a.command.startedOrder - b.command.startedOrder);
}

function verificationState(row: Row, commands = currentCommandAttempts(row)) {
  const rule = verificationRule(row);
  const labels = new Map(rule.targets?.map(target => [target.id, target]));
  const attempts = commands.filter(event => {
    const id = event.command.verificationId;
    return !!id && (!rule.targets || labels.has(id));
  });
  const missing = rule.targets
    ? rule.targets.filter(target => !attempts.some(event => event.command.verificationId === target.id)).map(target => target.label)
    : !rule.required ? [] : rule.kinds.length > 1
      ? rule.kinds.filter(kind => !attempts.some(event => event.command.verificationId === "verification:" + kind))
        .map(kind => validationLabels["verification:" + kind])
      : !attempts.length ? ["本轮验证"] : [];
  const outstanding = attempts.filter(event => event.kind !== "command_exit" || !Number.isInteger(event.command.exitCode) || event.command.interrupted);
  const failed = attempts.filter(event => {
    const code = event.command.exitCode;
    if (outstanding.includes(event)) return false;
    const expected = (rule.targets ? labels.get(event.command.verificationId!)?.expectedExitCode : rule.expectedExit) ?? 0;
    return expected === "nonzero" ? code === 0 : code !== expected;
  });

  const ran = attempts.length > 0 && !missing.length && !outstanding.length;
  return {
    missing, outstanding, failed,
    ran,
    evidence: attempts.map(event => {
      const label = labels.get(event.command.verificationId!)?.label ?? validationLabels[event.command.verificationId!] ?? "本轮验证";
      const status = outstanding.includes(event) ? "待核对" : failed.includes(event) ? "未通过" : "符合预期";
      return `${label}（${status}）\n${event.text}`;
    }),
  };
}

function queueMissedRequirements(row: Row, rows: Row[], basis?: number) {
  // The new run and the unconsumed receipts are committed together. Never replay an uncertain effect.
  const scope = row.entries?.filter(entry => entry.kind === "scope").at(-1);
  const required = row.entries?.some(entry => entry.status === "unused" && entry.version > (basis ?? 0) && (entry === scope || entry.requiredQuote || entry.answerTo));
  if (required && ownedTask(row) && ["result","attention"].includes(row.state) && !rows.some(r => r.id === row.id && r.revision > row.revision)) {
    const sharedReport = !!row.reportPath || !!row.requiresReport || row.events?.some(event => event.key.startsWith("report-file:"));
    const wrote = row.events?.some(event => event.key.startsWith("performed:write:") || event.key.startsWith("performed:edit:"));
    const readOnly = !wrote && (row.kind === "research" ? !sharedReport
      : row.preparedRole?.readOnly || row.preparedRole?.profile === "project-read" || row.workspace?.permissionMode === "readonly");
    if (readOnly && basis && !row.entries?.some(entry => entry.status === "unknown")) {
      const notes = (row.entries ?? []).filter(entry => entry.kind === "note");
      const rule = verificationRule(row);
      const material = [scope?.materials, ...notes.map(entry => entry.materials)].filter(Boolean).join("\n");
      rows.push({ id:row.id, runId:randomUUID(), kind:row.kind, revision:row.revision+1, state:"queued", pendingContinuation:true, deliveries:[],
        title:row.title, projectId:row.projectId, projectName:row.projectName, researchScope:row.researchScope, agentId:row.agentId ?? row.runId,
        preparedRole:row.preparedRole, workerSettings:row.workerSettings, workspace:row.workspace, reportPath:row.reportPath,
        finalOnly:row.finalOnly, requiresReport:row.requiresReport, muted:row.muted, receivedDay:scope?.day ?? row.receivedDay,
        requiresCommand:rule.required, verificationTargets:rule.targets, expectedVerificationExit:rule.expectedExit,
        instruction:[dateBoundInstruction(scope?.text ?? row.instruction, scope?.day ?? row.receivedDay),
          ...(!scope && row.followUp ? [dateBoundInstruction(row.followUp,row.followUpDay)] : []),
          ...notes.filter(entry => !entry.answerTo).map(entry => dateBoundInstruction(entry.text,entry.day))].join("\n"),
        handoffMaterials:material || undefined, noWeb:!!row.noWeb || !!row.entries?.some(entry => entry.disableWeb),
        ...carryDecisionState(row) });
    } else if (row.state === "attention") {
      const reason = readOnly ? "新要求的接收状态需要核对，请确认后续做。" : "最新要求未执行。请先核对上一轮的文件或操作回执，再按新范围续做。";
      row.error = reason;
      const status = row.deliveries?.find(item => item.key === "status:attention" && !item.publishedAt);
      if (status) status.text = row.title + "：" + reason;
    }
  }
}

function enqueueDelivery(row: Row, rows: Row[], key: string, kind: Delivery["kind"], text: string, basis: number) {
  if (row.muted || (row.finalOnly && kind === "finding") || !row.deliveries || row.deliveries.some(item => item.key === key && item.version === basis)) return;
  const last = rows.reduce((max, run) => Math.max(max, run.deliveries?.at(-1)?.order ?? 0), 0);
  row.deliveries.push({ key, kind, text, version: basis, order: last + 1 });
}

/** Freeze the admission cutoff once, so continuous unrelated input cannot starve delivery. */
function awaitingInput(item: { afterInput?: number }, frontier?: InputFrontier) {
  if (!frontier || frontier.finished >= frontier.accepted) return false;
  item.afterInput ??= frontier.accepted;
  return item.afterInput > frontier.finished;
}

function willNotify(wait: Wait | undefined) {
  return !!wait?.notify && !wait.mutedTaskIds?.length;
}

function parentStatus(row: Row, rows: Row[], message: string) {
  if (!willNotify(row.wait)) return;
  row.deliveries ??= [];
  enqueueDelivery(row, rows, "parent-status", "status", message, version(row));
}

function forwardedText(text: string) {
  const body = text.replace(/^请(?:主[ ]*Agent|MintBot)[ ]*(?:告诉|提醒|转告)用户[：:] ?/u, "");
  if (!body.trim() || /^\s*(?:>|【引文】|["'“‘「『]|`|~~~| {4})/u.test(body)) return text;
  return body;
}

function applicable(row: Row, event: Delivery) {
  if (event.version !== version(row)) return false;
  if (event.kind === "incomplete") return row.state === "attention";
  if (event.kind === "final") return row.state === "result";
  if (event.kind === "decision") return decisionEligible(row.state) && questionsForUser(row).some(question => question.key === event.key);
  if (event.kind === "finding") return ["running", "result", "attention"].includes(row.state);
  return true;
}

function visible(run: Row): MintBotTaskRun {
  const { id, kind, title, state } = run;
  const scope = run.entries?.filter(entry => entry.kind === "scope").at(-1);
  return {
    id, kind, title, state, runId: run.runId, revision: run.revision, instruction: run.instruction,
    muted: run.muted, receivedDay: run.receivedDay, followUpDay: run.followUpDay,
    effectiveInstruction: scope?.text, effectiveDay: scope?.day,
    projectId: run.projectId, projectName: run.projectName, followUp: run.followUp, result: run.result, error: run.error,
    ...(run.preparedRole ? { executionRole: { id: run.preparedRole.template?.id ?? null, revision: run.preparedRole.template?.revision,
      profile: run.preparedRole.profile }, executionTools: run.executionTools, executionMode: run.executionMode } : {}),
    scopeVersion: version(run),
    inbox: run.entries?.map(({ text, status, version, answerTo }) => ({ text, status, version, ...(answerTo ? { answerTo } : {}) })),
    reports: run.events?.map(event => ({ text: event.text, kind: event.kind, version: event.version,
      ...(event.kind === "decision" ? {decision: {id: event.key, state: decisionState(run,event)}} : {}),
      ...(event.command ? {command: event.command} : {}) })),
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
    return this.rows().map(row => ({ ...taskSummary(row), trackedSession:row.trackedSession, requiresCommand:row.requiresCommand, verificationTargets:row.verificationTargets, expectedVerificationExit:row.expectedVerificationExit, preparedRole: row.preparedRole, workerSettings: row.workerSettings, reportPath:row.reportPath, finalOnly:row.finalOnly, requiresReport:row.requiresReport, workspace: row.workspace, requestId: row.requestId, parentRunId: row.parentRunId,
      scopeVersion:version(row), followUp: row.followUp, receivedDay: row.receivedDay, followUpDay: row.followUpDay, error: row.error, result: row.result,
      effectiveInstruction: row.entries?.filter(entry => entry.kind === "scope").at(-1)?.text }));
  }
  details(taskId: string) {
    const rows = this.rows();
    return rows.filter(row => row.id === taskId).sort((a,b) => b.revision - a.revision).map(row => {
      const detail = visible(row);
      if (row.wait) detail.condition = { when: row.wait.when, notify: willNotify(row.wait), evidenceRequired: evidenceRequirement(row.wait),
        sources: row.wait.refs.map(ref => rows.find(r => r.runId === ref.runId)?.title ?? "—") };
      return detail;
    });
  }
  requestRecorded(requestId: string) {
    return this.rows().some(r => r.requestId === requestId || r.deliveries?.some(item => item.presentation?.requestId === requestId) || r.entries?.some(e => e.key.startsWith(requestId + "/")));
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

  hasUnpublishedFinal(runId: string) {
    const row = this.rows().find(r => r.runId === runId);
    return row?.state === "result" && !!row.deliveries?.some(d => d.kind === "final" && !d.handled && d.publishedAt === undefined);
  }

  /** Use the pending final itself for this reply. Its source, artifacts and publication key stay intact. */
  presentFinal(runId: string, basis: number, requestId: string, wording?: string) {
    const rows = this.rows();
    const row = rows.find(run => run.runId === runId);
    const item = row?.deliveries?.find(delivery => delivery.kind === "final" && !delivery.handled && delivery.publishedAt === undefined);
    if (!row || !item || row.state !== "result" || row.muted || version(row) !== basis ||
        latestTaskRuns(rows).find(run => run.id === row.id)?.runId !== runId || !applicable(row,item)) return false;
    if (item.presentation) return item.presentation.requestId === requestId;
    if (rows.some(parent => parent.wait && parent.wait.when === "results" && this.matches(parent.wait,rows) &&
      parent.wait.refs.some(ref => ref.runId === runId) && (parent.wait.quietSources ||
        willNotify(parent.wait) && ["waiting","running","result"].includes(parent.state)))) return false;
    item.presentation = {requestId,text:wording?.trim() || undefined};
    this.commit(rows);
    return true;
  }

  hasPresentedReply(requestId:string) {
    return this.rows().some(row => row.deliveries?.some(item => item.presentation?.requestId === requestId));
  }

  withdrawUndelivered(runId: string) {
    const rows = this.rows();
    const run = rows.find(r => r.runId === runId);
    if (!run || !ownedTask(run) || !run.deliveries?.some(d => !d.handled && d.publishedAt === undefined)) return false;
    // Keep completed work in history. Cancel only outstanding publications and
    // arrangements which still depend on this withdrawn delivery.
    for (const row of rows) {
      if (row !== run) {
        if (!row.wait?.refs.some(ref => ref.runId === runId)) continue;
        if (row.state === "waiting" || row.state === "running") row.state = "stopped";
      }
      for (const d of row.deliveries ?? []) {
        if (d.publishedAt === undefined && !d.handled) d.handled = "obsolete";
      }
    }
    this.commit(rows);
    return true;
  }

  setMuted(id: string, runId: string, muted: boolean) {
    const rows = this.rows();
    const run = latestTaskRuns(rows).find(r => r.id === id);
    if (!run || (!ownedTask(run) && !run.trackedSession) || run.runId !== runId) throw new Error("本次执行已变化，请重新定位。");
    run.muted = muted;
    for (const row of rows) {
      if (row !== run) {
        if (!row.wait?.notify || !row.wait.refs.some(ref => ref.id === id)) continue;
        const mutedTasks = new Set(row.wait.mutedTaskIds);
        if (muted) mutedTasks.add(id);
        else mutedTasks.delete(id);
        row.wait.mutedTaskIds = mutedTasks.size ? [...mutedTasks] : undefined;
      }
      if (!muted) continue;
      for (const item of row.deliveries ?? []) {
        if (item.publishedAt === undefined && !item.handled) item.handled = "obsolete";
      }
    }
    this.commit(rows);
    return { ...taskLabel(run), muted };
  }

  needsSettlement(runId: string) {
    return this.rows().some(row => row.runId === runId && ownedTask(row) && !!row.deliveries);
  }

  finalReport(runId: string) {
    return this.rows().find(row => row.runId === runId)?.events?.find(e => e.key === "terminal");
  }

  record(run: MintBotTaskRun & { noWeb?: boolean }) {
    const rows = this.rows();
    const existing = rows.find(r => r.runId === run.runId);
    if (existing) {
      // A pre-catalog pending continuation first acquires a host role when it is claimed.
      if (run.preparedRole && !existing.preparedRole && existing.state === "recorded" && existing.id === run.id && existing.kind === run.kind) {
        existing.preparedRole = run.preparedRole;
        this.commit(rows);
      }
      return;
    }
    const previous = run.revision > 1 ? rows.find(r => r.id === run.id && r.revision === run.revision - 1) : undefined;
    const decisions = run.carryDecisions && previous ? carryDecisionState(previous,run.decisionAnswer) : {};
    this.persistRun({ ...taskSummary(run),
      ...decisions, trackedSession:run.trackedSession, requestId: run.requestId, parentRunId: run.parentRunId,
      followUp: run.followUp, receivedDay: run.receivedDay, followUpDay: run.followUpDay, noWeb: run.noWeb, reportPath:run.reportPath, requiresReport:run.requiresReport, finalOnly:run.finalOnly ?? previous?.finalOnly, muted: run.muted ?? previous?.muted, workspace: run.workspace, preparedRole: run.preparedRole, workerSettings: run.workerSettings,
      requiresCommand: run.requiresCommand, verificationTargets: run.verificationTargets, expectedVerificationExit: run.expectedVerificationExit, deliveries: ownedTask(run) || run.trackedSession ? [] : undefined }, undefined, rows);
  }

  noteLoadout(runId: string, tools: string[], mode: string) {
    this.mutate(runId, row => { row.executionTools = [...tools]; row.executionMode = mode; });
  }

  transition(update: Pick<MintBotTaskRun, "runId" | "state" | "error" | "result" | "sessionId">, basis?: number) {
    const rows = this.rows();
    const current = rows.find(r => r.runId === update.runId);
    if (!current) throw new Error("执行记录不存在。");
    if (current.sessionId && update.sessionId && current.sessionId !== update.sessionId) throw new Error("执行目标已绑定。");
    this.persistRun({ ...current, state: update.state, result: update.result, error: update.error,
      sessionId: current.sessionId ?? update.sessionId }, basis,rows);
  }

  private persistRun(run: Row, finalVersion?: number, rows = this.rows()) {
    let row = rows.find(r => r.runId === run.runId);
    if (!row) { row = { ...run }; rows.push(row); }
    else {
      if ((!openRun(row.state) && row.state !== "waiting") || (row.state === "stopping" && run.state === "running")) return;
      Object.assign(row, run);
    }
    if (row.state !== "queued" && row.state !== "recorded") delete row.continuationClaimed;
    const terminal = row.events?.find(e => e.key === "terminal" && e.text === run.result);
    const basis = finalVersion ?? terminal?.version;
    const minimum = requiredVersion(row);
    const deliveryBasis = basis && coversCurrentScope(row, basis) ? basis : minimum;
    if (run.state === "result" && (minimum > 1 || basis !== undefined && basis > version(row)) &&
        (basis === undefined || !coversCurrentScope(row, basis))) {
      // Recovery can retain the reply without certifying the latest requirements.
      if (!terminal) (row.events ??= []).push({ key: basis === undefined ? "unconfirmed-final" : "terminal",
        kind: "final", version: basis ?? 0, text: run.result ?? "" });
      row.state = "attention";
      row.error = "已有回复，最新要求尚待核对。";
      delete row.result;
    }
    const partial = row.events?.some(e => e.key === "terminal" && e.kind === "incomplete" && e.version === version(row));
    if (row.state === "result" && partial) {
      row.state = "attention";
      row.error = "已取得部分结果，仍有要求缺少证据。";
    }
    if (row.state === "result" && pendingDecisions(row).length) {
      row.state = "attention";
      if (!terminal && row.result) (row.events ??= []).push({key:"terminal",kind:"final",version:deliveryBasis,text:row.result});
      delete row.result;
      row.error = questionsForUser(row).length ? "本轮还有待决定事项。" : "已收到答复，执行端尚未确认问题已解决。";
    }
    if (row.kind === "research" && row.requiresReport && row.state === "result" &&
        !row.events?.some(event => event.kind === "operation" && event.key.startsWith("report-file:") && event.version === version(row))) {
      row.state = "attention";
      row.error = "本轮尚未取得所需调查文档的保存回执。";
      delete row.result;
    }
    if (row.kind === "work" && row.state === "result") {
      const events = row.events ?? [];
      const ended = new Set(events.filter(e => e.key.startsWith("shell-exit:") || e.key.startsWith("shell-failed:")).map(e => e.key.split(":")[1]));
      const pendingShell = events.some(e => e.key.startsWith("shell-start:") && !ended.has(e.key.slice("shell-start:".length)));
      const receipts = events.filter(e => e.version === version(row)).reverse();
      const oldFailure = receipts.find(e => e.key.startsWith("shell-failed:") && !e.command);
      const commands = currentCommandAttempts(row);
      const commandPassed = commands.some(event => event.kind === "command_exit" && event.command.exitCode === 0 && !event.command.interrupted);
      const verification = verificationState(row, commands);
      const writableRole = row.preparedRole?.profile === "project-work" && !row.preparedRole.readOnly;
      const toolPerformed = receipts.some(event => event.key.startsWith("performed:") &&
        (!writableRole || /^performed:(?:write|edit)(?::|$)/u.test(event.key) || /^(?:write|edit) /u.test(event.text)));
      const operated = toolPerformed || commandPassed || (verification.ran && !verification.failed.length);
      if (pendingShell || oldFailure || verification.failed.length || verification.outstanding.length || verification.missing.length || !operated) {
        row.state = "attention";
        const refused = receipts.find(e => e.key.startsWith("denied:") || e.key.startsWith("unconfirmed:"));
        const problems = [
          pendingShell ? "命令只有启动回执，退出结果尚待核对。" : "",
          oldFailure?.text,
          !operated ? commands.find(event => !event.command.verificationId)?.text : "",
          verification.missing.length ? `本轮缺少命令退出回执：${verification.missing.join("、")}。` : "",
          ...verification.evidence,
        ].filter(Boolean);
        row.error = problems.join("\n\n") || refused?.text || "本次项目操作还没有可核对的执行回执。";
        delete row.result;
      }
    }
    if (!openRun(row.state) || row.state === "stopping") this.close(row);
    if ((ownedTask(row) || row.trackedSession) && row.deliveries) {
      if (row.state === "result" && row.result) {
        enqueueDelivery(row, rows, "terminal", "final", row.result, version(row));
      } else if (row.state === "attention" && partial && row.result) {
        enqueueDelivery(row, rows, "terminal", "incomplete", row.result, version(row));
      } else if (row.state === "failed" || row.state === "interrupted" ||
        (row.state === "attention" && !questionsForUser(row).length)) {
        const explanation = row.error ?? (row.state === "interrupted" ? "上次查询中断了。" : "查询未能完成。");
        enqueueDelivery(row, rows, "status:" + row.state, "status", row.title + "：" + explanation, version(row));
      }
    }
    if (row.kind === "parent" && (row.state === "failed" || row.state === "interrupted")) {
      parentStatus(row, rows, `关于“${row.title}”，这次后续处理没能完成。已取得的资料保留在原任务里。`);
    }
    queueMissedRequirements(row,rows,basis);
    this.commit(rows);
  }

  inheritedScope(runId: string) {
    const row = this.rows().find(r => r.runId === runId);
    const scope = row?.entries?.filter(entry => entry.kind === "scope").at(-1);
    return { noWeb: !!row?.noWeb || !!row?.entries?.some(e => e.disableWeb),
      instruction: scope?.text ?? row?.instruction, day: scope?.day ?? row?.receivedDay };
  }

  claimContinuation() {
    const rows = this.rows();
    const row = rows.find(r => r.pendingContinuation && r.state === "queued");
    if (!row) return;
    row.pendingContinuation = false;
    row.continuationClaimed = true;
    row.state = "recorded";
    this.commit(rows);
    return { ...taskSummary(row), handoffMaterials:row.handoffMaterials, requiresCommand:row.requiresCommand, verificationTargets:row.verificationTargets, expectedVerificationExit:row.expectedVerificationExit, receivedDay:row.receivedDay, muted:row.muted, preparedRole: row.preparedRole, workerSettings: row.workerSettings, workspace:row.workspace, reportPath:row.reportPath, finalOnly:row.finalOnly, requiresReport:row.requiresReport, noWeb:row.noWeb };
  }

  recoverUnstartedContinuation(runId: string) {
    return this.mutate(runId, row => {
      if (!row.continuationClaimed || row.state !== "recorded" || row.attempts?.length || row.events?.some(event => event.kind !== "decision")) return false;
      row.continuationClaimed = false;
      row.pendingContinuation = true;
      row.state = "queued";
      return true;
    });
  }

  pendingContinuation(runId: string) { return !!this.rows().find(r => r.runId === runId)?.pendingContinuation; }

  inputReceipt(id:string, runId:string, key:string) {
    const entry = this.rows().find(run => run.id === id && run.runId === runId)?.entries?.find(entry => entry.key === key);
    return entry && {version:entry.version, status:entry.status};
  }

  append(id: string, execution: number, key: string, text: string, kind: Entry["kind"], disableWeb: boolean, requiredQuote?: string, expected?: number,
    source?: { projectId?: string; publicOnly: boolean; isolated?: boolean; day?: string; requiresReport?:boolean;reportPath?:string;materials?:string; answerTo?:string; verificationTargets?:MintBotTaskRun["verificationTargets"] }) {
    const rows = this.rows();
    const run = latestTaskRuns(rows).find(r => r.id === id);
    if (!run || (!ownedTask(run) && !run.trackedSession) || run.revision !== execution) throw new Error("目标执行已经变化，请重新查看任务。");
    const row = rows.find(r => r.runId === run.runId)!;
    const previous = row.entries?.find(e => e.key === key);
    if (previous) return { version: previous.version, status: previous.status };
    if (row.intakeClosed || !accepting(row.state)) throw new Error("本轮已关闭收件。只有明确续做才会开启后续执行。");
    if (expected !== undefined && expected !== version(row)) throw new Error("范围已变化，请核对后再追加。");
    if (source?.answerTo && (kind !== "note" || !pendingDecisions(row).some(event => event.key === source.answerTo))) {
      throw new Error("这个问题已经解决或执行范围已变化。");
    }
    const v = version(row) + 1;
    if (kind === "scope") for (const e of row.entries ?? []) {
      if (e.kind === "scope" && e.status === "pending") e.status = "superseded";
    }
    if (row.kind === "research" && source && !source.publicOnly && row.researchScope !== "isolated") {
      row.researchScope = !source.isolated && row.projectId === source.projectId ? "project" : "isolated";
    }
    if (row.kind === "research" && source?.requiresReport !== undefined) {
      row.requiresReport = source.requiresReport;
      if (!source.requiresReport) delete row.reportPath;
      else if (source.reportPath) row.reportPath = source.reportPath;
    }
    (row.entries ??= []).push({ key, text, kind, disableWeb, requiredQuote, answerTo:source?.answerTo, verificationTargets:source?.verificationTargets, day: source?.day, materials: source?.materials, version: v, status: "pending" });
    this.commit(rows);
    return { version: v, status: "pending" as const };
  }

  scope(runId: string): RequestScope {
    const row = this.rows().find(r => r.runId === runId);
    if (!row) throw new Error("执行不存在。");
    const entries = row.entries ?? [];
    const currentScope = entries.filter(e => e.kind === "scope").at(-1);
    const decisions = decisionDetails(row);
    return { version: version(row), ...(decisions.length ? {decisions} : {}), entries: entries.filter(e => e.kind === "note" || e === currentScope),
      web: !row.noWeb && !entries.some(e => e.disableWeb) };
  }

  receipt(runId: string, requestId: string, scope: RequestScope, confirmed: boolean) {
    // Pi can make several requests per turn. Only new intake or an answer awaiting confirmation needs a receipt.
    if (!scope.entries.some(entry => entry.status !== "included" || scope.decisions?.some(question => question.key === entry.answerTo))) return;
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

  openDecisions(runId: string) {
    const row = this.rows().find(run => run.runId === runId);
    return row ? decisionDetails(row) : [];
  }

  resolveDecisions(runId: string, basis: number, ids: string[], request?: string) {
    this.mutate(runId, row => {
      const attempt = row.attempts?.find(item => item.id === request && item.accepted && item.version === basis);
      if (!attempt || row.intakeClosed || !coversCurrentScope(row,basis)) throw new Error("请在已收到答复的当前执行中确认。");
      for (const id of new Set(ids)) {
        const event = row.events?.find(item => item.kind === "decision" && item.key === id && coversCurrentScope(row,item.version));
        const answer = row.entries?.filter(entry => entry.answerTo === id).at(-1);
        if (!event || !answer || answer.status !== "included" || !attempt.entries.includes(answer.version)) throw new Error("本轮尚未收到这个问题的答复。");
        event.resolved ??= {version:basis, request:attempt.id};
      }
    });
  }

  verification(runId: string, basis: number) {
    const row = this.rows().find(item => item.runId === runId);
    if (!row) throw new Error("执行记录不存在。");
    return verificationRule(row, basis);
  }

  report(runId: string, basis: number, key: string, kind: Event["kind"], text: string, request?: string, command?: MintBotCommandReceipt) {
    this.mutate(runId, (row, rows) => {
      if (key === "terminal") this.close(row);
      if (row.events?.some(e => e.key === key && e.version === basis)) return;
      (row.events ??= []).push({ key, kind, text, version: basis, request, ...(command ? { command } : {}) });
      if (ownedTask(row) && (kind === "finding" || kind === "decision") && !row.intakeClosed && accepting(row.state)) {
        enqueueDelivery(row, rows, key, kind, text, basis);
      }
    });
  }

  waitFor(ids: string[], when: Wait["when"], quote: string, notifyQuote: string | undefined, requestId: string, publishOnReady = false, quietSources = false, requireRuns = requiresTestRuns(quote), requirePasses = requiresPassingTests(quote)) {
    const rows = this.rows();
    const refs = [...new Set(ids)].map(id => {
      const row = rows.filter(r => r.id === id).sort((a,b) => b.revision - a.revision)[0];
      if (!row || row.kind === "parent") throw new Error("请选择已经派出的执行任务。");
      return { id, runId: row.runId, version: version(row) };
    });
    const previous = rows.find(row => row.requestId === requestId && row.wait?.when === when && row.wait.quote === quote
      && JSON.stringify(row.wait.refs) === JSON.stringify(refs));
    if (previous) return this.waitReceipt(previous);
    const hasOwned = refs.some(ref => ownedTask(rows.find(r => r.runId === ref.runId)));
    const id = randomUUID();
    const row: Row = { id, runId: id, revision: 1, kind: "parent", title: quote.slice(0,80), instruction: quote,
      state: "waiting", requestId, deliveries: [], wait: { refs, quote, when, notify: !!notifyQuote || publishOnReady, notifyQuote, quietSources,
        requiresTestRuns: when === "results" && (requireRuns || requirePasses) && hasOwned, requiresPassingTests: when === "results" && requirePasses && hasOwned } };
    rows.push(row);
    this.commit(rows);
    return this.waitReceipt(row);
  }

  private waitReceipt(row: Row) {
    return { ...taskLabel(row), evidenceRequired: evidenceRequirement(row.wait),
      ...(row.wait?.requiresTestRuns ? { limitation: row.wait.requiresPassingTests
        ? "比较前每项必做验证都须有本轮通过回执。" : "实测比较需要所依赖任务的本轮运行回执。" } : {}) };
  }

  /** Claim once on disk before asking the parent model. An ambiguous crash is never replayed. */
  claim(frontier?: InputFrontier) {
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
        if (row.wait!.when === "results") {
          if (!row.wait!.requiresTestRuns) return r.state === "result" ? [{ title: r.title, text: r.result ?? "" }] : [];
          if (r.kind !== "work" || !["result", "attention", "failed"].includes(r.state)) return [];
          const verification = verificationState(r);
          if (!verification.ran || row.wait!.requiresPassingTests && verification.failed.length) return [];
          return [{ title: r.title, text: verification.evidence.join("\n\n") }];
        }
        if (!decisionEligible(r.state)) return [];
        return questionsForUser(r).map(e => ({ title: r.title, text: e.text }));
      });
      const ready = row.wait.when === "results" ? evidence.length === inputs.length : evidence.length > 0;
      const exhausted = row.wait.when === "results"
        ? row.wait.requiresTestRuns
          ? inputs.every(r => r && !openRun(r.state))
          : inputs.some(r => r && !openRun(r.state) && r.state !== "result")
        : inputs.every(r => r && !openRun(r.state));
      if (!ready && !exhausted) continue;
      const previousCutoff = row.wait.afterInput;
      if (awaitingInput(row.wait, frontier)) {
        if (row.wait.afterInput !== previousCutoff) dirty = true;
        continue;
      }
      if (!ready) {
        row.state = "attention";
        row.error = row.wait.requiresPassingTests ? "还缺必做验证的通过回执，尚不能按通过后的结果比较。"
          : row.wait.requiresTestRuns ? "还缺实际运行记录，尚不能按实测结果比较。"
          : "依赖执行已结束，等待条件未满足。";
        parentStatus(row, rows, `关于“${row.title}”，${row.error}`);
        dirty = true;
        continue;
      }
      row.state = "running";
      row.scopedSynthesis = true;
      if (row.wait.when === "decision") {
        row.triggerReports = inputs.flatMap(r => !r || !decisionEligible(r.state) ? []
          : questionsForUser(r).map(e => ({ runId: r.runId, key: e.key })));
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
      if (!this.matches(row.wait, rows) || !claimedQuestionsStillOpen(row, rows)) { row.state = "attention"; row.error = "汇总期间依赖已修订。"; return; }
      row.result = result; row.state = "result";
      if (willNotify(row.wait) && !row.publishedAt) {
        row.deliveries ??= [];
        enqueueDelivery(row, rows, "parent", "parent", result, version(row));
      }
    });
  }

  /**
   * One synchronous transaction at a foreground response boundary. Publishing a report
   * changes the chat projection; it never sends input to either agent.
   */
  publishPending(covered?: DeliveryCoverage, frontier?: InputFrontier): number {
    const rows = this.rows();
    const newest = new Map(latestTaskRuns(rows).map(row => [row.id, row.runId]));
    const waits = rows.filter(row => row.wait && willNotify(row.wait) && ["waiting", "running", "result"].includes(row.state)
      && this.matches(row.wait, rows)
      && claimedQuestionsStillOpen(row, rows));
    const quiet = rows.flatMap(row => row.wait?.quietSources ? row.wait.refs : []);
    const pending = rows.flatMap(row => (row.deliveries ?? [])
      .filter(item => !item.handled && item.publishedAt === undefined)
      .map(item => ({ row, item }))).sort((a, b) => a.item.order - b.item.order);
    const now = Date.now();
    let changed = false;
    let published = 0;
    if (!pending.length) return 0;
    let sequence = this.noticesFrom(rows).at(-1)?.sequence ?? 0;
    for (const { row, item } of pending) {
      const owners = waits.filter(parent => parent.wait?.refs.some(ref => ref.runId === row.runId && ref.version === item.version)
        && ((item.kind === "decision" && parent.wait.when === "decision" && (parent.state === "waiting"
          || parent.triggerReports?.some(e => e.runId === row.runId && e.key === item.key)))
          || (parent.wait.when === "results" && (item.kind === "final" || (item.kind === "status" &&
            row.kind === "work" && row.state === "attention" && parent.wait.requiresTestRuns && !parent.wait.requiresPassingTests && verificationState(row).ran)))));
      const validParent = row.kind !== "parent" || waits.includes(row)
        || (item.kind === "status" && row.wait && willNotify(row.wait) && this.matches(row.wait, rows));
      const valid = newest.get(row.id) === row.runId && applicable(row, item) && validParent;
      if (valid && owners.length && owners.every(owner => owner.state !== "result")) continue;
      const displayed = item.presentation?.text ?? (ownedTask(row) && item.kind !== "status" ? forwardedText(item.text) : item.text);
      const hasFiles = item.kind === "final" && row.events?.some(e => e.version <= item.version && coversCurrentScope(row, e.version) && e.key.startsWith("report-file:"));
      const sameText = !item.presentation && !hasFiles && row.deliveries?.some(other => other !== item && (other.publishedAt !== undefined || other.handled === "covered")
        && coversCurrentScope(row, other.version) && other.text === displayed);
      const answered = !item.presentation && covered?.refs.some(ref => ref.runId === row.runId && coversCurrentScope(row, ref.version))
        && covered.answer.includes(displayed);
      const previousCutoff = item.afterInput;
      if (valid && !answered && awaitingInput(item, frontier)) {
        if (previousCutoff !== item.afterInput) changed = true;
        continue;
      }
      changed = true;
      if (!valid || row.muted || (row.muted !== false && quiet.some(ref => ref.runId === row.runId && ref.version === item.version))) {
        item.handled = "obsolete";
      } else {
        item.text = displayed;
        if (item.presentation) delete item.presentation.text;
        if (owners.length || sameText || answered) {
          item.handled = "covered";
          if (answered && hasFiles) item.coveredBy = covered?.requestId;
        }
        else { item.publishedAt = now; item.publishedSeq = ++sequence; }
      }
      if (item.publishedAt === undefined) continue;
      published++;
    }
    if (changed) this.commit(rows);
    return published;
  }

  coveredFileRefs() {
    const result = new Map<string,{owner:string;version:number}[]>();
    for (const run of this.rows()) for (const delivery of run.deliveries ?? []) {
      if (delivery.coveredBy) {
        const refs = result.get(delivery.coveredBy) ?? [];
        refs.push({owner:run.runId,version:delivery.version});
        result.set(delivery.coveredBy,refs);
      }
    }
    return result;
  }

  notices(options?: { taskIds?: ReadonlySet<string>; limit?: number }): MintBotNotice[] {
    return this.noticesFrom(this.rows(),options);
  }

  private noticesFrom(rows:Row[], options?: { taskIds?: ReadonlySet<string>; limit?: number }): MintBotNotice[] {
    const byRun = new Map(rows.map(run => [run.runId, run]));
    const all = rows.flatMap(row => {
      const sources = row.wait?.refs.map(ref => {
        const run = byRun.get(ref.runId);
        const terminal = row.wait?.when === "results" ? run?.events?.find(event => event.key === "terminal") : undefined;
        return run && terminal && coversCurrentScope(run, ref.version) && coversCurrentScope(run, terminal.version)
          ? { ...ref, version: terminal.version } : ref;
      }) ?? [{ id: row.id, runId: row.runId, version: version(row) }];
      const refs = sources.map(s => s.id);
      const notices: (MintBotNotice & { order: number })[] = [];
      const legacySynthesis = row.kind === "parent" && !row.scopedSynthesis;
      if (row.publishedAt && row.result) notices.push({ sequence:0, timestamp: row.publishedAt, order: 0, id: row.id, refs, sources, text: row.result, withFiles:true,
        ...(legacySynthesis ? {unscopedSynthesis:true} : {}) });
      for (const item of row.deliveries ?? []) {
        if (item.publishedAt === undefined) continue;
        const id = row.wait ? row.id : JSON.stringify([row.id, row.runId, item.version, item.key]);
        notices.push({ sequence:item.publishedSeq ?? 0, timestamp: item.publishedAt, order: item.order, id, refs,
          sources: row.wait ? sources : [{ id: row.id, runId: row.runId, version: item.version }], text: item.text, withFiles:["final","parent","incomplete"].includes(item.kind),
          ...(legacySynthesis && item.kind === "parent" ? {unscopedSynthesis:true} : {}) });
      }
      return notices;
    }).sort((a, b) => a.timestamp - b.timestamp || a.order - b.order || a.id.localeCompare(b.id));
    // Pre-sequence deliveries retain their original order. Allocate their positions
    // before filtering by task so a notice has the same reference in every view.
    let legacy = 0;
    for (const notice of all) if (!notice.sequence) notice.sequence = ++legacy;
    all.sort((a,b) => a.sequence - b.sequence);
    const visible = options?.taskIds ? all.filter(n => n.refs.some(id => options.taskIds!.has(id))) : all;
    return options?.limit === undefined ? visible : visible.slice(Math.max(0, visible.length - options.limit));
  }
}

// A quoted substring cannot override a prohibition in the user's full sentence.
const hypothetical = /举例|例如|假设我说|先讨论|只讨论|考虑是否|不要执行|do not execute|for example|considering whether/i;
const notification = /通知|告诉|提醒|打扰|问我|向我确认|notify|tell|ask/i;
const synthesis = /比较|对比|汇总|总结|合并|整理|分析|综合|差异|区别|异同|差别|哪一?(?:个|家|款|项).{0,12}(?:好|低|高|便宜|合适)|(?:选|挑|推荐).{0,18}(?:低|高|好|合适|便宜|贵|省|优)|compare|summari[sz]e|combine|differences?|choose|recommend/i;
const negative = /不(?:需要|想|希望|用|必|要|准|可|能|得|应|再|愿|打算|允许)|无[须需]|禁止|(?<![分特区差识辨])别|勿|do not|don't|no need|never/i;

function forbids(user: string, action: RegExp) {
  return user.split(/[，,。；;！!？?\n]/u).some(clause => {
    const no = negative.exec(clause);
    return !!no && action.test(clause.slice(no.index));
  });
}

export function projectNeedsCommand(text: string) {
  const action = unquotedUserText(text).split(/[，,。；;！？!?\n]/u).some(clause =>
    !/(?:不用|无需|不必|不要|别|先不|do not|don.t|skip)\s*(?:再|实际|重新)?\s*(?:跑|执行|运行|构建|测试|run|test|build)/iu.test(clause) &&
    /(?:跑|运行|执行).{0,24}(?:测试|验证|用例|构建|\b(?:tests?|build|checks?|verify|lint|pytest|vitest|tsc)\b)|(?:再跑|重跑)(?:一遍|一次|一下)|\b(?:re)?run\b.{0,24}\b(?:tests?|build|checks?|verification)\b/iu.test(clause));
  return requiresTestRuns(text, action);
}

export function projectExpectedExit(text: string): number | "nonzero" | undefined {
  const direct = unquotedUserText(text.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/gu, ""));
  if (hypothetical.test(direct) || forbids(direct, /退出|错误码|失败|复现|diagnos|reproduc|exit code/iu)) return undefined;
  const requested = /(?:预期|应当|应该|须|应|expect(?:ed|s)?).{0,18}?(?:退出码|错误码|exit code)\s*(?:为|是|=|of|to be)?\s*(\d+)\b/iu.exec(direct);
  if (requested) return Number(requested[1]);
  if (/(?:复现.{0,12}(?:失败|报错)|(?:诊断|定位|排查|查明).{0,14}(?:失败原因|报错原因)|(?:reproduce|diagnose).{0,24}(?:failure|error))/iu.test(direct) &&
      !/(?:修复|解决后|直到.{0,5}通过|fix|until.{0,8}pass)/iu.test(direct)) return "nonzero";
}

export function requiresPassingTests(text: string) {
  const direct = unquotedUserText(text);
  if (forbids(direct, /通过|成功|pass|succeed/iu)) return false;
  return /(?:都|均|全部|每项|各项|测试|验证|用例|构建).{0,20}(?:通过|成功)(?:了)?(?:以后|之后|后|才|再)|(?:all.{0,20}(?:tests|checks|builds)|(?:once|after|when).{0,20}(?:tests|checks|builds)).{0,14}(?:passed?|succeed(?:ed)?)/iu.test(direct);
}

// Distinguish waiting for a new execution from comparing records already supplied.
export function requiresTestRuns(text: string, suggested = false) {
  const direct = unquotedUserText(text);
  let existingRecordsOnly = false;
  for (const clause of direct.split(/[，,。；;！？!?\n]/u)) {
    const action = /实测|真机(?:测试|验证|上跑)|实际(?:测试|验证|运行|跑|测)|运行测试|都跑/iu.exec(clause);
    if (!action) continue;
    const before = clause.slice(0, action.index);
    const after = clause.slice(action.index + action[0].length);
    if (/(?:不用|不必|不要|无需|无须|不需要|(?<![分特区差识辨])别).{0,8}$/u.test(before)
      || /^(?:的)?(?:报告|记录|数据|日志|材料|证据)/u.test(after)) {
      existingRecordsOnly = true;
      continue;
    }
    if (/(?:必须|务必|先|分别|各自|都要|亲自).{0,12}$/u.test(before)
      || /^(?:都|均|全部|成功|已|各自|执行|测试|一遍|一轮|一下|了)*(?:完成|跑完|测完|完毕|结束|通过|过|完)?(?:了)?(?:以后|之后|后|才|再)/u.test(after)) return true;
  }
  if (/(?:once|after|when).{0,50}(?:tests? (?:have |has )?(?:run|passed|finished)|tested on)/iu.test(direct)) return true;
  return suggested && !existingRecordsOnly;
}

export function authorizedWait(user: string, quote: string, when: Wait["when"], notify?: string) {
  if (!quote || !user.includes(quote)) return false;
  const direct = unquotedUserText(user);
  if (hypothetical.test(direct) || /(?:是否应该|要不要)(?:先)?(?:等|安排|登记|比较)/u.test(direct)) return false;
  const condition = when === "results" ? /(?:完成后|结束后|查完|查好|齐了|到齐|都到|拿到|收到|出结果|查清|(?:跑过|跑完|测完|通过|回来|出来|准备好|弄好|有结果)(?:了)?(?:以后|之后|后|时|再|就)|等.{1,30}(?:齐|回来|出来|跑完|测完)|once|after|when)/iu
    : /(?:遇到|需要|如果|若|碰到|when|if).{0,30}(?:决定|选择|确认|决策|取舍|decision|input|approval)/iu;
  const action = when === "results" ? synthesis : /问我|告诉我|通知我|提醒我|向我确认|报告|汇报|整理|列出|ask me|notify me|tell me|report/i;
  if (forbids(direct, action)) return false;
  if (notify && (!direct.includes(notify) || !/问我|告诉我|通知我|提醒我|向我确认|ask me|notify me|tell me/i.test(notify)
    || forbids(direct, notification) || /等我问|我再问/i.test(direct))) return false;
  for (let start = user.indexOf(quote); start >= 0; start = user.indexOf(quote, start + quote.length)) {
    const instructions = direct.slice(start, start + quote.length);
    if (condition.test(instructions) && action.test(instructions)) return true;
  }
  return false;
}

/** Check a task control against the user's own instruction, not text pasted as a reference. */
export function authorizedResearchControl(user: string, action: "stop" | "mute" | "unmute", quote = user) {
  if (!quote.trim() || !user.includes(quote)) return false;
  // Keep offsets for matching the cited span. Reference introductions apply to
  // the material that follows them; a direct request before the material survives.
  const masked = unquotedUserText(user.replace(
    /```[\s\S]*?(?:```|(?![\s\S]))|~~~[\s\S]*?(?:~~~|(?![\s\S]))|^[ \t]*(?:>|(?:用户|助手|Bot|User|Assistant)[：:])[^\n]*/gimu,
    match => " ".repeat(match.length),
  ));
  const direct = masked.split(/(?:仅供参考|仅作参考|只供参考|for reference only)\s*[:：\n]/iu)[0];
  if (hypothetical.test(direct) || /(?:以上|上述)(?:内容)?仅(?:供|作)参考/u.test(direct)) return false;
  const mute = /等我(?:再)?问|我问(?:了|时)?再(?:说|报|告诉)|(?:先别|别再|不要|不用|不必|无需|(?<![分特区差识辨])别|暂停|停掉|停止|取消)(?:再|主动|给我|这项任务的)?(?:主动)?(?:报|汇报|通知|提醒|打扰|告诉我)|(?:do not|don't|stop) (?:notifying|notify|reminding|remind|reporting|sending (?:me )?updates)|only (?:tell|report).*when I ask/iu;
  const stop = /停(?:一下|一停|下|掉|了|止|手|吧)|暂停|中止|终止|取消|不用(?:再)?(?:查|做|跑|继续|测)|(?:别|不要)(?:再|继续)?(?:查|做|跑|测)|不(?:查|做)了|^\s*(?:请|先)?停\s*$|\b(?:stop|cancel|abort)\b/iu;
  const resume = /(?:恢复|继续|照常|可以|记得).{0,10}(?:报|通知|提醒|告诉我)|(?:完成|查完|有结果|好了).{0,8}(?:报|通知|提醒|告诉我)|\b(?:resume notifications|notify me|tell me when)\b/iu;
  const rule = action === "stop" ? stop : action === "mute" ? mute : resume;
  for (const part of direct.matchAll(/[^，,。；;！？!?\n]+/gu)) {
    const clause = part[0];
    if (/如何|怎么|要不要|该不该|是否(?:应该|应当|需要)|是什么意思|how (?:do|to)|what does/iu.test(clause)) continue;
    if (action === "stop" && (mute.test(clause) || forbids(clause, /停|取消|中止|终止|\b(?:stop|cancel|abort)\b/iu) || /没让你.{0,8}停/u.test(clause))) continue;
    if (action === "mute" && /(?:不要|不用|别)(?:暂停|停止|取消)/u.test(clause)) continue;
    if (action === "unmute" && (mute.test(clause) || forbids(clause, resume))) continue;
    const cue = rule.exec(clause);
    if (!cue) continue;
    const start = part.index + cue.index;
    for (let at = user.indexOf(quote); at >= 0; at = user.indexOf(quote, at + quote.length)) {
      if (at <= start && start + cue[0].length <= at + quote.length) return true;
    }
  }
  return false;
}

export function authorizedContinuation(user: string, quote: string) {
  return user.includes(quote) && !hypothetical.test(user)
    && /(?:必须|务必|一定要|记得|仍要|也要|must|required).{0,40}(?:验证|完成|执行|处理|继续|续做|核对|检查|补做|check|continue|finish|complete|verify)/i.test(quote)
    && !forbids(user, /另开|再开|重开|重跑|重新|执行|补做|继续|续做|重试|retry|restart|continue|run/i)
    && !/来不及.{0,4}算了/i.test(user);
}
