import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { MintBotReadCheck, MintBotCommandReceipt, MintBotCompanionState, MintBotTaskRun, MintBotTaskSender } from "../../shared/mintbot";
import { verifiesRead } from "./mintbot-main-turn";
import { compactLegacyMintBotLedger, decodeMintBotLedger, encodeMintBotLedger } from "./mintbot-ledger-format";
import { latestTaskRuns, taskSummary } from "./mintbot-tasks";

type Receipt = NonNullable<MintBotTaskRun["inbox"]>[number];
type Report = NonNullable<MintBotTaskRun["reports"]>[number];
type Entry = Receipt & { originRequestId?: string; verificationTargets?: MintBotTaskRun["verificationTargets"]; materials?: string; day?: string; key: string; kind: "note" | "scope"; disableWeb: boolean; requiredQuote?: string };
type Event = Report & { operation?:string; key: string; request?: string; resolved?: { version: number; request: string } };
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
function carryDecisionState(previous: Row, answer?: MintBotTaskRun["decisionAnswer"], sender?: NonNullable<MintBotTaskRun["assignment"]>["sender"], requestId?: string) {
  const questions = pendingDecisions(previous);
  if (answer && !questions.some(question => question.key === answer.id)) throw new Error("这个问题已经解决或执行范围已变化。");
  if (!questions.length) return {};
  const entries: Entry[] = [];
  for (const question of questions) {
    const latest = previous.entries?.filter(entry => entry.answerTo === question.key).at(-1);
    const newAnswer = answer?.id === question.key;
    const text = newAnswer ? answer.text : latest?.text;
    if (text) entries.push({key:"answer/" + question.key, kind:"note", answerTo:question.key, text, day:latest?.day,
      materials:latest?.materials, sender:newAnswer ? sender : latest?.sender, originRequestId:newAnswer ? requestId : latest?.originRequestId,
      version:entries.length+2, status:"pending", disableWeb:false});
  }
  return {events:questions.map(({key,kind,text,sender}) => ({key,kind,text,sender,version:1})), entries};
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
export type MintBotMainDisposition = {
  pinReply?:true; checklist?:string[]; pinReplyEdge?:import("../../shared/mintbot").MintBotPinEdge; checklistEdge?:import("../../shared/mintbot").MintBotPinEdge;
  outcome: "delivered" | "partial" | "needs_user" | "continued" | "noted";
  text?: string;
  observation?: MintBotReadCheck;
  /** Extra material in the main turn, derived by the host. */
  projects?: (string | null)[];
};
export interface MintBotMainEvent {
  /** Durable identity of this single claim in the original MiBo conversation. */
  id: string;
  taskId: string;
  runId: string;
  requestId?: string;
  kind: "final" | "finding" | "decision" | "incomplete" | "status" | "wait-results" | "wait-decision";
  title: string;
  instruction: string;
  notify: boolean;
  dialogue?:boolean;
  sources: TaskRef[];
  evidence: {title: string; text: string}[];
  recheck?: MintBotReadCheck;
}
type MainReview = {
  id: string;
  originRequestId?: string;
  disposition?: MintBotMainDisposition;
  interrupted?: string;
};
type InputFrontier = { accepted: number; finished: number };
/** A foreground turn can yield to a newer input. The original commission,
 * never the interruption, supplies the continuation's authority. */
export type MainWorkSource = {
  requestId: string;
  bindings?: Record<string,string>;
};
export type MainWorkClaim = MainWorkSource & {
  id: string;
  tasks: {taskId:string; runId:string; title:string}[];
};
type MainWorkMarker = MainWorkSource & {
  executionId?: string;
  through: number;
  phase: "foreground" | "pending" | "claimed" | "started";
};
type Delivery = {
  afterInput?: number;
  key: string;
  version: number;
  kind: "finding" | "decision" | "incomplete" | "final" | "status" | "parent";
  text: string;
  order: number;
  publishedAt?: number;
  publishedSeq?: number;
  handled?: "obsolete" | "covered";
  coveredBy?: string;
  presentation?: {requestId: string; text?: string; projects?: (string | null)[]; replyEntryId?: string};
  review?: MainReview;
};
type TaskRef = { id: string; runId: string; version: number };
export type MintBotDeliveryReceipt = {
  state: "published" | "pending" | "interrupted" | "quiet" | "none";
  noticeId?: string;
  replyEntryId?: string;
};
export type MintBotNotice = { pinReply?:true;checklist?:string[];pinReplyEdge?:import("../../shared/mintbot").MintBotPinEdge;checklistEdge?:import("../../shared/mintbot").MintBotPinEdge;sequence:number; timestamp: number; id: string; refs: string[]; sources: TaskRef[]; text: string; withFiles?: boolean; unscopedSynthesis?: true; mainEventId?: string; adoptedBy?: string; projects?: (string | null)[] };
type Wait = {
  when: "results" | "decision";
  refs: TaskRef[];
  recheck?: MintBotReadCheck;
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
  originRequestId?: string | null;
  scheduleRunId?: string;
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
  mainWork?: MainWorkMarker;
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

function messageOrigin(row: Row, sender?: MintBotTaskSender) {
  return { sender, recordedAt: Date.now(), order: (row.entries?.length ?? 0) + (row.events?.length ?? 0) + 1 };
}

function recordReport(row: Row, event: Event) {
  const origin = messageOrigin(row, event.sender);
  (row.events ??= []).push({ ...event, ...origin });
}

function reportFileRefs(run: Row | undefined, runId: string, basis: number) {
  const from = run ? requiredVersion(run, basis) : 1;
  const versions = new Set([basis]);
  for (const event of run?.events ?? []) {
    if (event.key.startsWith("report-file:") && event.version >= from && event.version <= basis) versions.add(event.version);
  }
  return [...versions].map(version => ({ owner: runId, version }));
}

function verificationRule(row: Row, basis = version(row)) {
  const revised = row.entries?.filter(entry => entry.kind === "scope" && entry.version <= basis && entry.verificationTargets !== undefined).at(-1);
  const targets = revised ? revised.verificationTargets : row.verificationTargets;
  return {
    required: revised ? !!targets?.length : !!row.requiresCommand,
    targets: targets?.length ? targets : undefined,
    expectedExit: revised ? undefined : row.expectedVerificationExit,
  };
}

const validationLabels: Record<string, string> = {
  "verification:test": "测试", "verification:build": "构建", "verification:check": "静态检查",
};

function currentCommandAttempts(row: Row) {
  const latest = new Map<string, Event & { command: MintBotCommandReceipt }>();
  for (const event of row.events ?? []) {
    const command = event.command;
    if (!coversCurrentScope(row, event.version) || !command || !Number.isSafeInteger(command.startedOrder) || command.startedOrder < 1) continue;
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
  const labeled = commands.filter(event => {
    const id = event.command.verificationId;
    return !!id && (!rule.targets || labels.has(id));
  });
  const bound = !!rule.targets || labeled.length > 0 || rule.expectedExit !== undefined;
  const attempts = rule.targets || labeled.length ? labeled : rule.expectedExit !== undefined ? commands.slice(-1) : commands;
  // Old class-labelled receipts lack the manifest of checks originally required.
  const unscopedLegacy = !rule.targets && labeled.some(event => event.command.verificationId?.startsWith("verification:"));
  const unconfirmed = attempts.filter(event => event.kind !== "command_exit" || !Number.isInteger(event.command.exitCode) || event.command.interrupted);
  const hasExit = attempts.length > unconfirmed.length;
  const missing = rule.targets
    ? rule.targets.filter(target => !attempts.some(event => event.command.verificationId === target.id)).map(target => target.label)
    : !rule.required ? [] : unscopedLegacy ? ["旧记录未登记验证清单"]
      : !(bound ? attempts.length : hasExit) ? ["本轮验证"] : [];
  const outstanding = bound ? unconfirmed : [];
  // A bound check has a known pass condition. Other commands are execution receipts for the Agent to interpret.
  const failed = bound ? attempts.filter(event => {
    const code = event.command.exitCode;
    if (outstanding.includes(event)) return false;
    const expected = (rule.targets ? labels.get(event.command.verificationId!)?.expectedExitCode : rule.expectedExit) ?? 0;
    return expected === "nonzero" ? code === 0 : code !== expected;
  }) : [];
  const ran = bound && hasExit && !missing.length && !outstanding.length;
  return {
    missing, outstanding, failed, ran, passed: bound && ran && !failed.length,
    evidence: attempts.map(event => {
      const id = event.command.verificationId;
      const label = id ? labels.get(id)?.label ?? validationLabels[id] ?? "本轮验证" : "本轮命令";
      if (!bound) return event.text;
      const status = outstanding.includes(event) ? "待核对" : failed.includes(event) ? "未通过" : "符合预期";
      return label + "（" + status + "）\n" + event.text;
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
      const parts = [{text:scope?.text ?? row.instruction, day:scope ? scope.day : row.receivedDay},
        ...(!scope && row.followUp ? [{text:row.followUp,day:row.followUpDay}] : []),
        ...notes.filter(entry => !entry.answerTo).map(({text,day}) => ({text,day}))];
      let start = 0;
      const instructionDays = parts.flatMap(({text,day}, index) => {
        const end = start + text.length;
        const ranges = index === 0 && !scope && row.instructionDays?.length ? row.instructionDays : [{start,end,day}];
        start = end + 1;
        return ranges;
      });
      rows.push({ id:row.id, runId:randomUUID(), kind:row.kind, revision:row.revision+1, state:"queued", paused:row.paused, pendingContinuation:true, deliveries:[],
        assignment:{sender:"host",recordedAt:Date.now()},
        title:row.title, projectId:row.projectId, projectName:row.projectName, researchScope:row.researchScope, agentId:row.agentId ?? row.runId,
        preparedRole:row.preparedRole, workerSettings:row.workerSettings, workspace:row.workspace, reportPath:row.reportPath,
        finalOnly:row.finalOnly, requiresReport:row.requiresReport, muted:row.muted, receivedDay:parts[0]?.day,
        requiresCommand:rule.required, verificationTargets:rule.targets, expectedVerificationExit:rule.expectedExit,
        instruction:parts.map(part => part.text).join("\n"), instructionDays,
        handoffMaterials:material || undefined, noWeb:!!row.noWeb || !!row.entries?.some(entry => entry.disableWeb),
        originRequestId: currentOrigin(row, rows), ...carryDecisionState(row) });
    } else if (row.state === "attention") {
      const reason = readOnly ? "新要求的接收状态需要核对，请确认后续做。" : "最新要求未执行。请先核对上一轮的文件或操作回执，再按新范围续做。";
      row.error = reason;
      const status = row.deliveries?.find(item => item.key === "status:attention" && !item.publishedAt);
      if (status) status.text = row.title + "：" + reason;
    }
  }
}

function userOrigin(rows: Row[], requestId?: string) {
  if (!requestId) return;
  for (const row of rows) {
    const delivery = row.deliveries?.find(item => item.review?.id === requestId);
    if (delivery) return delivery.review?.originRequestId;
  }
  return requestId;
}

function currentOrigin(row: Row, rows: Row[]) {
  // Reconstructed answers belong to the predecessor's intake. This execution's initial authority is its own request.
  const revision = row.entries?.filter(entry => entry.kind === "scope" || (entry.answerTo && !entry.key.startsWith("answer/"))).at(-1);
  if (revision) return revision.originRequestId;
  return row.originRequestId === undefined ? userOrigin(rows, row.requestId) : row.originRequestId ?? undefined;
}

function nextDeliveryOrder(rows: Row[]) {
  return rows.reduce((max, run) => Math.max(max, run.deliveries?.at(-1)?.order ?? 0), 0) + 1;
}

function pendingDeliveries(rows: Row[]) {
  return rows.flatMap(row => (row.deliveries ?? []).filter(item => !item.handled && item.publishedAt === undefined)
    .map(item => ({row, item}))).sort((a,b) => a.item.order - b.item.order);
}

function deliveryNoticeId(row:Row, item:Delivery) {
  return row.wait ? row.id : JSON.stringify([row.id,row.runId,item.version,item.key]);
}

function isResultDelivery(row:Row,item:Delivery) {
  return item.kind==="final" || item.kind==="incomplete" || item.kind==="status" ||
    item.kind==="parent" && row.wait?.when==="results";
}

function findReview(rows: Row[], id: string) {
  for (const row of rows) {
    const item = row.deliveries?.find(delivery => delivery.review?.id === id);
    if (item) return {row, item};
  }
}

function evidenceForWait(row: Row, inputs: Row[]) {
  const wait = row.wait!;
  return inputs.flatMap(run => {
    if (wait.when === "decision") {
      if (!decisionEligible(run.state)) return [];
      return questionsForUser(run)
        .filter(question => !row.triggerReports || row.triggerReports.some(ref => ref.runId === run.runId && ref.key === question.key))
        .map(question => ({title:run.title,text:question.text}));
    }
    if (!wait.requiresTestRuns) return run.state === "result" ? [{title:run.title,text:run.result ?? ""}] : [];
    if (run.kind !== "work" || !["result","attention","failed"].includes(run.state)) return [];
    const checked = verificationState(run);
    if (!checked.ran || wait.requiresPassingTests && !checked.passed) return [];
    return [{title:run.title,text:checked.evidence.join("\n\n")}];
  });
}

function deliverySources(row: Row, basis: number, byRun: (id: string) => Row | undefined): TaskRef[] {
  if (!row.wait) return [{id:row.id,runId:row.runId,version:basis}];
  return row.wait.refs.map(ref => {
    const source = byRun(ref.runId);
    const terminal = row.wait!.when === "results" && source?.events?.find(event => event.key === "terminal");
    return source && terminal && coversCurrentScope(source,ref.version) && coversCurrentScope(source,terminal.version)
      ? {...ref,version:terminal.version} : ref;
  });
}

function reviewSummary(row: Row): MintBotTaskRun["mainReview"] {
  const item = row.deliveries?.filter(delivery => delivery.handled !== "obsolete").at(-1);
  if (!item) return;
  if (item.review?.disposition) {
    const {outcome,text} = item.review.disposition;
    return {outcome,...(text ? {text} : {})};
  }
  if (item.presentation) return {outcome:"delivered",text:item.presentation.text ?? item.text};
  if (item.review?.interrupted) return {outcome:"interrupted", text:item.review.interrupted};
  if (item.review) return {outcome:"reviewing"};
  if (item.publishedAt !== undefined) return;
  return item.handled ? undefined : {outcome:"pending"};
}

function enqueueDelivery(row: Row, rows: Row[], key: string, kind: Delivery["kind"], text: string, basis: number) {
  if (row.scheduleRunId || row.muted || (row.finalOnly && kind === "finding") || !row.deliveries || row.deliveries.some(item => item.key === key && item.version === basis)) return;
  if (kind === "final") {
    for (const item of row.deliveries) {
      if (item.kind === "finding" && item.key.startsWith("assistant-text:") && !item.review && item.publishedAt === undefined) item.handled = "covered";
    }
  }
  row.deliveries.push({ key, kind, text, version: basis, order: nextDeliveryOrder(rows) });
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

function applicable(row: Row, event: Delivery) {
  if (!coversCurrentScope(row, event.version)) return false;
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
    executedModel:run.executedModel, executedThinking:run.executedThinking,
    muted: run.muted, paused: run.paused, receivedDay: run.receivedDay, followUpDay: run.followUpDay,
    effectiveInstruction: scope?.text, effectiveDay: scope?.day,
    projectId: run.projectId, projectName: run.projectName, sessionId:run.sessionId, followUp: run.followUp, result: run.result, error: run.error,
    legacyCoverage:run.legacyCoverage,
    ...(run.preparedRole ? { executionRole: { id: run.preparedRole.template?.id ?? null, revision: run.preparedRole.template?.revision,
      profile: run.preparedRole.profile }, executionTools: run.executionTools, executionMode: run.executionMode } : {}),
    assignment: run.assignment, scopeVersion: version(run), requiredScopeVersion: requiredVersion(run), mainReview:reviewSummary(run),
    inbox: run.entries?.map(({ text, kind, status, version, answerTo, sender, recordedAt, order, includedAt }) => ({
      text, kind, status, version, sender, recordedAt, order, includedAt, ...(answerTo ? { answerTo } : {}),
    })),
    reports: run.events?.map(event => ({ id: event.key, text: event.text, kind: event.kind, version: event.version,
      sender: event.sender, recordedAt: event.recordedAt, order: event.order,
      ...(event.sessionId?{sessionId:event.sessionId,executionId:event.executionId,refs:event.refs}:{}),
      ...(event.kind === "decision" ? {decision: {id: event.key, state: decisionState(run,event)}} : {}),
      ...(event.command ? {command: event.command} : {}) })),
  };
}

export function taskLabel(run: MintBotTaskRun) {
  return { id: run.id, execution: run.revision, kind: run.kind, title: run.title, state: run.state };
}

/** Single process owner. Every mutation commits before publishing or starting work. */
export class MintBotHandoff {
  private readonly admissionListeners = new Set<() => void>();
  private workOwners?: Set<string>;
  constructor(private file: string, private changed: () => void, private isScheduleRun: (requestId: string) => boolean = () => false) {}

  private scheduleOwner(rows: Row[], requestId?: string): string | undefined {
    if (!requestId) return undefined;
    return this.isScheduleRun(requestId) ? requestId : findReview(rows, requestId)?.row.scheduleRunId;
  }

  scheduledRuns(runId: string): MintBotTaskRun[] {
    return latestTaskRuns(this.rows().filter(row => row.scheduleRunId === runId)).map(visible);
  }

  private rows(): Row[] {
    if (!existsSync(this.file)) return [];
    const rows = decodeMintBotLedger<Row>(readFileSync(this.file, "utf8"));
    return rows.map(row => ({ ...row, kind: row.kind ?? "session", runId: row.runId ?? row.id, revision: row.revision ?? 1 }));
  }

  private writeSnapshot(content: string) {
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = this.file + ".tmp";
    try {
      writeFileSync(temporary, content, { mode: 0o600 });
      renameSync(temporary, this.file);
    } catch (error) {
      try { rmSync(temporary, { force: true }); }
      catch { /* Preserve the original write failure. */ }
      throw error;
    }
  }

  compactLegacyStorage(): void {
    if (!existsSync(this.file)) return;
    const packed = compactLegacyMintBotLedger(readFileSync(this.file, "utf8"));
    if (packed) this.writeSnapshot(packed);
  }

  private commit(rows: Row[]) {
    this.writeSnapshot(encodeMintBotLedger(rows));
    this.indexMainWork(rows);
    for (const wake of this.admissionListeners) wake();
    this.changed();
  }

  paused(runId: string): boolean {
    return this.rows().some(row => row.runId === runId && row.paused);
  }

  setPaused(runId: string, paused: boolean) {
    return this.mutate(runId, row => {
      if (!(ownedTask(row) || row.trackedSession)) throw new Error("只可暂停本对话管理的任务。");
      if (paused) row.paused = true;
      else delete row.paused;
      return { ...taskLabel(row), paused };
    });
  }

  async waitUntilResumed(runId: string, signal: AbortSignal): Promise<void> {
    while (this.paused(runId)) {
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const detach = () => { this.admissionListeners.delete(wake); signal.removeEventListener("abort", abort); };
        const wake = () => { detach(); resolve(); };
        const abort = () => { detach(); reject(signal.reason); };
        this.admissionListeners.add(wake);
        signal.addEventListener("abort", abort, {once:true});
      });
    }
    signal.throwIfAborted();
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
    return this.rows().map(row => ({ ...taskSummary(row), sessionMode:row.sessionMode, executedModel:row.executedModel, executedThinking:row.executedThinking, trackedSession:row.trackedSession, requiresCommand:row.requiresCommand, verificationTargets:row.verificationTargets, expectedVerificationExit:row.expectedVerificationExit, preparedRole: row.preparedRole, workerSettings: row.workerSettings, reportPath:row.reportPath, finalOnly:row.finalOnly, muted:row.muted, requiresReport:row.requiresReport, workspace: row.workspace, requestId: row.requestId, parentRunId: row.parentRunId, assignment:row.assignment,
      scopeVersion:version(row), followUp: row.followUp, receivedDay: row.receivedDay, followUpDay: row.followUpDay, error: row.error, result: row.result,
      effectiveInstruction: row.entries?.filter(entry => entry.kind === "scope").at(-1)?.text }));
  }
  /** Transport projection of persisted execution receipts, not the lightweight task list. */
  deviceRuns(projectId?:string,runId?:string):MintBotTaskRun[] {
    return this.rows().filter(row=>row.kind==="session"&&
      (!projectId||row.projectId===projectId)&&(!runId||row.runId===runId)).map(row=>({
      ...taskSummary(row),trackedSession:row.trackedSession,result:row.result,error:row.error,
      reports:row.events?.filter(event=>event.kind==="progress"||event.kind==="finding"||event.kind==="final")
        .map(({key,text,kind,version})=>({id:key,text,kind,version})),
    }));
  }
  details(taskId: string) {
    const rows = this.rows();
    return rows.filter(row => row.id === taskId).sort((a,b) => b.revision - a.revision).map(row => {
      const detail = visible(row);
      if (row.wait) detail.condition = { when: row.wait.when, ...(row.wait.recheck ? {recheck:row.wait.recheck} : {}), notify: willNotify(row.wait), evidenceRequired: evidenceRequirement(row.wait),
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

  unpublishedFinalRuns() {
    return new Set(this.rows().filter(row => row.state === "result"
      && row.deliveries?.some(d => d.kind === "final" && !d.handled && d.publishedAt === undefined)).map(row => row.runId));
  }

  /** Pair execution state with what the user can actually see at this turn's cutoff. */
  deliveryReceipts(runIds: readonly string[], cutoff: number) {
    const rows = this.rows();
    const wanted = new Set(runIds);
    const current = new Map(rows.filter(row=>wanted.has(row.runId)).map(row=>[row.runId,row]));
    const receipts = new Map<string,MintBotDeliveryReceipt>();
    for (const row of current.values()) {
      const applicableItems = (row.deliveries ?? []).filter(item=>isResultDelivery(row,item) && applicable(row,item)).reverse();
      const reply = applicableItems.find(item=>item.presentation?.replyEntryId);
      const pending = applicableItems.find(item=>!item.handled && item.publishedAt===undefined);
      receipts.set(row.runId,reply ? {state:"published",replyEntryId:reply.presentation!.replyEntryId} : {
        state:row.muted || row.wait && !willNotify(row.wait) ? "quiet"
          : pending?.review?.interrupted ? "interrupted" : pending ? "pending" : "none",
      });
    }
    const resultNotices = new Map<number,Row>();
    const legacyNotices = new Map<string,Row>();
    const legacyKey = (id:string,at:number) => JSON.stringify([id,at]);
    for (const row of rows) {
      if (row.publishedAt && row.result) legacyNotices.set(legacyKey(row.id,row.publishedAt),row);
      for (const item of row.deliveries ?? []) {
        if (item.publishedAt===undefined || !isResultDelivery(row,item)) continue;
        if(item.publishedSeq) resultNotices.set(item.publishedSeq,row);
        else legacyNotices.set(legacyKey(deliveryNoticeId(row,item),item.publishedAt),row);
      }
    }
    for (const notice of this.noticesFrom(rows)) {
      if (notice.sequence>cutoff) break;
      const origin = resultNotices.get(notice.sequence) ?? legacyNotices.get(legacyKey(notice.id,notice.timestamp));
      if(!origin) continue;
      if(origin.wait && current.has(origin.runId)) receipts.set(origin.runId,{state:"published",noticeId:notice.id});
      for (const source of notice.sources) {
        const row = current.get(source.runId);
        if (row && coversCurrentScope(row,source.version)) receipts.set(row.runId,{state:"published",noticeId:notice.id});
      }
    }
    return receipts;
  }

  /** Use the pending final itself for this reply. Its source, artifacts and publication key stay intact. */
  presentFinal(runId: string, basis: number, requestId: string, wording?: string, projects?: (string | null)[], replyEntryId?: string) {
    const rows = this.rows();
    const row = rows.find(run => run.runId === runId);
    const item = row?.deliveries?.find(delivery => delivery.kind === "final" && !delivery.handled && delivery.publishedAt === undefined);
    if (!row || !item || item.review && !item.review.interrupted || row.state !== "result" || row.muted || version(row) !== basis ||
        latestTaskRuns(rows).find(run => run.id === row.id)?.runId !== runId || !applicable(row,item)) return false;
    if (item.presentation) return item.presentation.requestId === requestId;
    if (this.sourceHeld(row,item,rows)) return false;
    item.presentation = {requestId,text:wording?.trim() || undefined, ...(projects ? {projects:[...new Set(projects)]} : {}),
      ...(replyEntryId ? {replyEntryId} : {})};
    // The SDK already saved this visible reply. Link the receipt without publishing a second message.
    if (replyEntryId) item.handled = "covered";
    this.commit(rows);
    return true;
  }

  hasPresentedReply(requestId:string) {
    return this.rows().some(row => row.deliveries?.some(item => item.presentation?.requestId === requestId));
  }

  withdrawUndelivered(runId: string) {
    const rows = this.rows();
    const run = rows.find(r => r.runId === runId);
    if (!run || (!ownedTask(run) && !run.trackedSession && !run.wait) ||
        !run.deliveries?.some(d => !d.handled && d.publishedAt === undefined)) return false;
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
    if (!run || (!ownedTask(run) && !run.trackedSession && !run.wait) || run.runId !== runId) throw new Error("本次执行已变化，请重新定位。");
    run.muted = muted;
    if (run.wait) {
      run.wait.notify = !muted && !run.scheduleRunId;
      run.wait.quietSources = muted;
    }
    for (const row of rows) {
      if (row !== run) {
        if (!row.wait || !row.wait.refs.some(ref => ref.id === id)) continue;
        const mutedTasks = new Set(row.wait.mutedTaskIds);
        if (muted) mutedTasks.add(id);
        else mutedTasks.delete(id);
        row.wait.mutedTaskIds = mutedTasks.size ? [...mutedTasks] : undefined;
      }
      if (!muted) continue;
      for (const item of row.deliveries ?? []) {
        if (item.publishedAt === undefined && !item.handled && (!row.wait || item.review?.disposition || item.presentation)) item.handled = "obsolete";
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

  record(run: MintBotTaskRun & { noWeb?: boolean }, assignedBy?: NonNullable<MintBotTaskRun["assignment"]>["sender"]) {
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
    const originRequestId=run.requestId ? userOrigin(rows,run.requestId) : previous && currentOrigin(previous,rows);
    const decisions = run.carryDecisions && previous ? carryDecisionState(previous,run.decisionAnswer,assignedBy,originRequestId ?? undefined) : {};
    this.persistRun({ ...taskSummary(run),
      ...decisions, trackedSession:run.trackedSession, sessionMode:run.sessionMode, requestId: run.requestId, originRequestId, parentRunId: run.parentRunId,
      scheduleRunId: this.scheduleOwner(rows, run.requestId),
      ...(assignedBy ? { assignment: { sender: assignedBy, recordedAt: Date.now() } } : {}),
      followUp: run.followUp, receivedDay: run.receivedDay, followUpDay: run.followUpDay, instructionDays:run.instructionDays, noWeb: run.noWeb, reportPath:run.reportPath, requiresReport:run.requiresReport, finalOnly:run.finalOnly ?? previous?.finalOnly, muted: run.muted ?? previous?.muted, workspace: run.workspace, preparedRole: run.preparedRole, workerSettings: run.workerSettings,
      requiresCommand: run.requiresCommand, verificationTargets: run.verificationTargets, expectedVerificationExit: run.expectedVerificationExit, deliveries: ownedTask(run) || run.trackedSession ? [] : undefined }, undefined, rows);
  }

  /** The same durable row owns progress and terminal delivery. Conversation
   * messages and SDK stops alone never assert completion of a user's task. */
  dialogueTask(input:{
    action:"create"|"progress"|"complete"|"fail"|"stop"|"continue"|"note"|"wait"|"pause"|"resume";
    taskId:string;runId?:string;title?:string;text:string;refs?:string[];
    operation:string;sessionId:string;executionId:string;requestId:string;main:string;
    foreground?:MainWorkSource & {through:number};
  }){
    const rows=this.rows();
    const prior=latestTaskRuns(rows).find(r=>r.id===input.taskId);
    const key="dialogue:"+input.operation;
    const replay=rows.find(r=>r.id===input.taskId&&r.events?.some(e=>e.key===key));
    if(replay){
      const receipt=replay.events!.find(e=>e.key===key)!;
      if(receipt.operation!==input.action||receipt.text!==input.text||receipt.sessionId!==input.sessionId||
         JSON.stringify(receipt.refs)!==JSON.stringify(input.refs)||input.title&&input.title!==replay.title)
        throw Error("同一操作的任务内容已变化。");
      return visible(replay);
    }
    if(input.action==="create"?!!prior:prior?.kind!=="dialogue")throw Error("任务编号已占用或任务不存在。");
    if(input.runId&&input.runId!==prior?.runId)throw Error("任务已经续做，请查看最新执行。");
    const fresh=input.action==="create"||input.action==="continue";
    const unfinished=prior&&(openRun(prior.state)||prior.state==="waiting"||prior.state==="attention");
    if(fresh&&unfinished)throw Error("任务仍在进行，可直接补充进展或恢复。");
    if(prior&&!fresh&&!unfinished)throw Error("这次任务已结束，可续做新一轮。");
    const isMain=input.sessionId===input.main;
    const row:Row=fresh?{
      kind:"dialogue",id:input.taskId,runId:input.operation,revision:(prior?.revision??0)+1,
      title:input.title??prior!.title,instruction:input.text,state:"recorded",
      requestId:input.requestId,originRequestId:userOrigin(rows,input.requestId),
      parentRunId:prior?.runId,assignment:{sender:"mibo",recordedAt:Date.now()},
      deliveries:[],
    }:prior!;
    if(fresh)rows.push(row);
    const complete=input.action==="complete";
    const failed=input.action==="fail";
    const stopped=input.action==="stop";
    if(input.action!=="note"&&input.action!=="pause"){
      row.sessionId=input.sessionId;
      row.agentId=input.sessionId;
    }
    recordReport(row,{key,operation:input.action,version:1,sessionId:input.sessionId,executionId:input.executionId,
      sender:isMain?"mibo":"worker",kind:complete?"final":failed?"incomplete":fresh?"operation":"progress",
      text:input.text,refs:input.refs});
    if(input.action!=="note"){
      // A pause suppresses further scheduling. A result already in flight
      // can still arrive, and progress alone does not undo the user's pause.
      if(input.action==="pause")row.paused=true;
      else if(input.action==="resume"||complete||failed||stopped)delete row.paused;
      if(!isMain||complete||failed||stopped||row.paused||input.action==="wait")delete row.mainWork;
      else if(input.foreground && row.mainWork?.phase!=="pending" && row.mainWork?.executionId!==input.executionId)
        row.mainWork={...input.foreground,executionId:input.executionId,phase:"foreground"};
    }
    if(complete||failed||stopped){
      row.state=complete?"result":failed?"failed":"stopped";
      if(complete)row.result=input.text;
      else row.error=input.text;
      this.close(row);
      // The main conversation already observes its own tool result. A worker's
      // terminal state wakes it via the durable event queue, not a synthetic reply.
      if(!isMain)enqueueDelivery(row,rows,key,complete?"final":"status",input.text,1);
    }else if(input.action==="wait")row.state="waiting";
    else if(!fresh&&input.action!=="note"&&input.action!=="pause")row.state="running";
    this.commit(rows);
    return visible(row);
  }

  /** Only real overlapping input arms another turn. Merely remaining open or
   * reporting progress during a review cannot turn into a polling loop. */
  finishMainWork(executionId:string, accepted:number, options:{channelPending?:boolean; issue?:string; recovering?:boolean}={}) {
    const rows=this.rows();
    let changed=false;
    for(const row of rows){
      const marker=row.mainWork;
      if(!marker||marker.executionId!==executionId)continue;
      changed=true;
      const interrupted=accepted>marker.through || options.channelPending;
      const issue=options.issue ?? (options.recovering && marker.phase==="started"
        ? "上次续做已经开始，未确认最终结果，请先核对已执行的操作。" : undefined);
      if(!issue && (marker.phase==="claimed" || interrupted)){
        delete marker.executionId;
        marker.phase="pending";
      }else{
        delete row.mainWork;
        if(issue){
          row.state="attention";
          recordReport(row,{key:"main-interrupted:"+executionId,kind:"progress",sender:"host",version:1,text:issue});
        }
      }
    }
    if(changed)this.commit(rows);
  }

  private indexMainWork(rows:Row[]){
    this.workOwners=new Set(rows.flatMap(row=>row.mainWork?[row.mainWork.requestId]:[]));
  }

  mainWorkOwners():ReadonlySet<string>{
    if(!this.workOwners)this.indexMainWork(this.rows());
    return this.workOwners!;
  }

  activeMainWork(){
    const rows=this.rows();
    this.indexMainWork(rows);
    return [...new Set(rows.flatMap(row=>row.mainWork?.executionId?[row.mainWork.executionId]:[]))];
  }

  claimMainWork(main:string, through:number, delegated:(taskId:string)=>boolean):MainWorkClaim|undefined {
    if(this.workOwners?.size===0)return;
    const rows=this.rows();
    let claim:MainWorkClaim|undefined;
    for(const row of latestTaskRuns(rows)){
      const marker=row.mainWork;
      if(marker?.phase!=="pending" || row.kind!=="dialogue" || row.sessionId!==main || row.paused ||
          !openRun(row.state) || (claim && claim.requestId!==marker.requestId) || delegated(row.id))continue;
      claim??={id:randomUUID(),requestId:marker.requestId,bindings:marker.bindings,tasks:[]};
      claim.tasks.push({taskId:row.id,runId:row.runId,title:row.title});
      row.mainWork={requestId:marker.requestId,bindings:marker.bindings,executionId:claim.id,through,phase:"claimed"};
    }
    if(claim)this.commit(rows);
    return claim;
  }

  startMainWork(claim:MainWorkClaim,delegated:(taskId:string)=>boolean){
    const rows=this.rows();
    const current=claim.tasks.filter(task=>{
      const marker=rows.find(row=>row.runId===task.runId&&row.id===task.taskId)?.mainWork;
      if(marker?.phase!=="claimed"||marker.executionId!==claim.id||delegated(task.taskId))return false;
      marker.phase="started";
      return true;
    });
    if(current.length)this.commit(rows);
    return current;
  }

  noteLoadout(runId: string, tools: string[], mode: string) {
    this.mutate(runId, row => { row.executionTools = [...tools]; row.executionMode = mode; });
  }

  transition(update: Pick<MintBotTaskRun, "runId" | "state" | "error" | "result" | "sessionId" | "legacyCoverage">, basis?: number,
    execution?: Pick<MintBotTaskRun, "executedModel" | "executedThinking">) {
    const rows = this.rows();
    const current = rows.find(r => r.runId === update.runId);
    if (!current) throw new Error("执行记录不存在。");
    if (current.sessionId && update.sessionId && current.sessionId !== update.sessionId) throw new Error("执行目标已绑定。");
    this.persistRun({ ...current, ...execution, state:update.state,result:update.result,error:update.error,
      legacyCoverage:update.legacyCoverage,sessionId:current.sessionId??update.sessionId },basis,rows);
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
      if (!terminal) recordReport(row, { key: basis === undefined ? "unconfirmed-final" : "terminal",
        kind: "final", version: basis ?? 0, text: run.result ?? "" });
      row.state = "attention";
      row.error = "已有回复，最新要求尚待核对。";
      delete row.result;
    }
    const receipts = (row.events ?? []).filter(event => coversCurrentScope(row, event.version));
    const partial = receipts.some(e => e.key === "terminal" && e.kind === "incomplete");
    if (row.state === "result" && partial) {
      row.state = "attention";
      row.error = "已取得部分结果，仍有要求缺少证据。";
    }
    if (row.state === "result" && pendingDecisions(row).length) {
      row.state = "attention";
      if (!terminal && row.result) recordReport(row, {key:"terminal",kind:"final",version:deliveryBasis,text:row.result});
      delete row.result;
      row.error = questionsForUser(row).length ? "本轮还有待决定事项。" : "已收到答复，执行端尚未确认问题已解决。";
    }
    if (row.kind === "research" && row.requiresReport && row.state === "result" &&
        !receipts.some(event => event.kind === "operation" && event.key.startsWith("report-file:"))) {
      row.state = "attention";
      row.error = "本轮尚未取得所需调查文档的保存回执。";
      delete row.result;
    }
    if (row.kind === "work" && row.state === "result") {
      const events = row.events ?? [];
      const ended = new Set(events.filter(e => e.key.startsWith("shell-exit:") || e.key.startsWith("shell-failed:")).map(e => e.key.split(":")[1]));
      const pendingShell = events.some(e => e.key.startsWith("shell-start:") && !ended.has(e.key.slice("shell-start:".length)));
      const oldFailure = receipts.filter(e => e.key.startsWith("shell-failed:") && !e.command).at(-1);
      const commands = currentCommandAttempts(row);
      const commandPassed = commands.some(event => event.kind === "command_exit" && event.command.exitCode === 0 && !event.command.interrupted);
      const verification = verificationState(row, commands);
      const toolPerformed = receipts.some(event => event.key.startsWith("performed:"));
      const operated = toolPerformed || commandPassed || verification.passed;
      if (pendingShell || oldFailure || verification.failed.length || verification.outstanding.length || verification.missing.length || !operated) {
        row.state = "attention";
        const refused = receipts.filter(e => e.key.startsWith("denied:") || e.key.startsWith("unconfirmed:")).at(-1);
        const problems = [
          pendingShell ? "命令只有启动回执，退出结果尚待核对。" : "",
          oldFailure?.text,
          !operated ? commands.find(event => !event.command.verificationId)?.text : "",
          verification.missing.length ? `本轮缺少命令退出回执：${verification.missing.join("、")}。` : "",
          ...verification.evidence,
        ].filter(Boolean);
        row.error = problems.join("\n\n") || refused?.text || "本次项目操作还没有可核对的执行回执。";
        if (!terminal && row.result) recordReport(row, { key: "terminal", kind: "final", version: deliveryBasis, text: row.result });
        delete row.result;
      }
    }
    if (!openRun(row.state) || row.state === "stopping") this.close(row);
    if ((ownedTask(row) || row.trackedSession) && row.deliveries) {
      if (row.state === "result" && row.result) {
        enqueueDelivery(row, rows, "terminal", "final", row.result, deliveryBasis);
      } else if (row.state === "attention" && partial && row.result) {
        enqueueDelivery(row, rows, "terminal", "incomplete", row.result, deliveryBasis);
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
      instruction: scope?.text ?? row?.instruction, day: scope ? scope.day : row?.receivedDay, instructionDays:scope ? undefined : row?.instructionDays, materials: scope?.materials };
  }

  claimContinuation() {
    const rows = this.rows();
    const row = rows.find(r => r.pendingContinuation && r.state === "queued" && !r.paused);
    if (!row) return;
    row.pendingContinuation = false;
    row.continuationClaimed = true;
    row.state = "recorded";
    this.commit(rows);
    return { ...taskSummary(row), handoffMaterials:row.handoffMaterials, requiresCommand:row.requiresCommand, verificationTargets:row.verificationTargets, expectedVerificationExit:row.expectedVerificationExit, receivedDay:row.receivedDay, instructionDays:row.instructionDays, muted:row.muted, preparedRole: row.preparedRole, workerSettings: row.workerSettings, workspace:row.workspace, reportPath:row.reportPath, finalOnly:row.finalOnly, requiresReport:row.requiresReport, noWeb:row.noWeb };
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

  inputReceipt(id:string, runId:string, key:string, match?: {text:string; kind:Entry["kind"]}) {
    const entry = this.rows().find(run => run.id === id && run.runId === runId)?.entries?.find(entry => entry.key === key);
    if (entry && match && (entry.text !== match.text || entry.kind !== match.kind)) throw new Error("此追加请求已绑定其他内容。");
    return entry && {version:entry.version, status:entry.status};
  }

  // Only the live execution can consume a newly committed instruction.
  private readonly intakeListeners = new Map<string, () => void>();
  watchIntake(runId: string, listener: () => void) {
    this.intakeListeners.set(runId, listener);
    return () => { if (this.intakeListeners.get(runId) === listener) this.intakeListeners.delete(runId); };
  }

  append(id: string, execution: number, key: string, text: string, kind: Entry["kind"], disableWeb: boolean, requiredQuote?: string, expected?: number,
    source?: { projectId?: string; publicOnly: boolean; isolated?: boolean; day?: string; requiresReport?:boolean;reportPath?:string;materials?:string; answerTo?:string; originRequestId?:string; verificationTargets?:MintBotTaskRun["verificationTargets"]; sender?: "mibo" | "user" }) {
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
    if (row.kind === "research" && kind === "scope" && source?.requiresReport !== undefined) {
      row.requiresReport = source.requiresReport;
      if (!source.requiresReport) delete row.reportPath;
      else if (source.reportPath) row.reportPath = source.reportPath;
    }
    const origin = messageOrigin(row, source?.sender);
    (row.entries ??= []).push({ key, text, kind, disableWeb, requiredQuote, originRequestId:userOrigin(rows,source?.originRequestId), answerTo:source?.answerTo, verificationTargets:source?.verificationTargets, day: source?.day, materials: source?.materials, version: v, status: "pending", ...origin });
    this.commit(rows);
    this.intakeListeners.get(run.runId)?.();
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
        if (confirmed) e.includedAt = Date.now();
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

  report(runId: string, basis: number, key: string, kind: Event["kind"], text: string, request?: string, command?: MintBotCommandReceipt, sender: "host" | "worker" = "host") {
    this.mutate(runId, (row, rows) => {
      if (key === "terminal") this.close(row);
      if (row.events?.some(e => e.key === key && e.version === basis)) return;
      recordReport(row, { key, kind, text, version: basis, request, sender, ...(command ? { command } : {}) });
      if ((ownedTask(row) || row.trackedSession) && (kind === "finding" || kind === "decision") && !row.intakeClosed && accepting(row.state)) {
        enqueueDelivery(row, rows, key, kind, text, basis);
      }
    });
  }

  waitFor(ids: string[], when: Wait["when"], quote: string, notifyQuote: string | undefined, requestId: string, publishOnReady = false, quietSources = false, requireRuns = false, requirePasses = false, recheck?: MintBotReadCheck) {
    const rows = this.rows();
    const refs = [...new Set(ids)].map(id => {
      const row = rows.filter(r => r.id === id).sort((a,b) => b.revision - a.revision)[0];
      if (!row || row.kind === "parent") throw new Error("请选择已经派出的执行任务。");
      return { id, runId: row.runId, version: requiredVersion(row) };
    });
    const previous = rows.find(row => row.requestId === requestId && row.wait?.when === when && row.wait.quote === quote
      && JSON.stringify(row.wait.refs) === JSON.stringify(refs) && JSON.stringify(row.wait.recheck) === JSON.stringify(recheck));
    if (previous) return this.waitReceipt(previous);
    const mutedTaskIds = refs.filter(ref => rows.find(run => run.runId === ref.runId)?.muted).map(ref => ref.id);
    const id = randomUUID();
    const scheduleRunId = this.scheduleOwner(rows, requestId);
    const row: Row = { id, runId: id, revision: 1, kind: "parent", title: quote.slice(0,80), instruction: quote,
      state: "waiting", requestId, originRequestId:userOrigin(rows,requestId), scheduleRunId, deliveries: [], wait: { refs, quote, when, recheck, ...(mutedTaskIds.length ? {mutedTaskIds} : {}), notify: !scheduleRunId && (!!notifyQuote || publishOnReady), notifyQuote, quietSources,
        requiresTestRuns: when === "results" && (requireRuns || requirePasses), requiresPassingTests: when === "results" && requirePasses } };
    rows.push(row);
    this.commit(rows);
    return this.waitReceipt(row);
  }

  private waitReceipt(row: Row) {
    return { ...taskLabel(row), evidenceRequired: evidenceRequirement(row.wait),
      ...(row.wait?.requiresTestRuns ? { limitation: row.wait.requiresPassingTests
        ? "比较前每项必做验证都须有本轮通过回执。" : "实测比较需要所依赖任务的本轮运行回执。" } : {}) };
  }

  private matches(wait: Wait, rows: Row[]) {
    return wait.refs.every(ref => {
      const run = rows.find(row => row.runId === ref.runId);
      return run && coversCurrentScope(run, ref.version) && !rows.some(other => other.id === run.id && other.revision > run.revision);
    });
  }

  /** Preserve the obligation across revisions of the same target. Never issue the old claim against new facts. */
  private rebindWaits(rows: Row[]) {
    let changed = false;
    const latest = new Map(latestTaskRuns(rows).map(run => [run.id,run]));
    for (const row of latest.values()) {
      const wait = row.wait;
      if (!wait || row.state === "stopped" || this.matches(wait,rows)) continue;
      const pending = row.deliveries?.some(item => item.key === "main-wait" && item.publishedAt === undefined && item.handled !== "covered");
      if (row.state !== "waiting" && !pending) continue;
      const targets = wait.refs.map(ref => latest.get(ref.id));
      const compatible = targets.every((run,index) => {
        const old = rows.find(source => source.runId === wait.refs[index].runId);
        return run && old && run.kind === old.kind && run.projectId === old.projectId &&
          (run.runId === old.runId || (run.workspace?.directoryId === old.workspace?.directoryId &&
            (old.kind !== "session" || run.sessionId === old.sessionId)));
      });
      const staleItems = row.deliveries?.filter(item => !item.handled && item.publishedAt === undefined) ?? [];
      for (const item of staleItems) item.handled = "obsolete";
      const reason = compatible ? "依赖已修订，后续事项转交最新范围。" : "依赖执行对象已变化，请核对后续工作范围。";
      if (row.state !== "attention" || row.error !== reason || staleItems.length) changed = true;
      row.state = "attention";
      row.error = reason;
      delete row.result;
      if (!compatible) continue;
      const refs = targets.map(run => ({id:run!.id,runId:run!.runId,version:requiredVersion(run!)}));
      const origins = new Set(targets.flatMap((run,index) => {
        const prior = wait.refs[index];
        return run && (run.runId !== prior.runId || !coversCurrentScope(run,prior.version)) ? [currentOrigin(run,rows)] : [];
      }));
      const mutedTaskIds = targets.filter(run => run?.muted).map(run => run!.id);
      rows.push({id:row.id,runId:randomUUID(),revision:row.revision+1,title:row.title,instruction:row.instruction,kind:"parent",state:"waiting",
        requestId:row.requestId,originRequestId:origins.size === 1 ? [...origins][0] ?? null : null,scheduleRunId:row.scheduleRunId,deliveries:[],
        wait:{...wait,refs,afterInput:undefined,mutedTaskIds:mutedTaskIds.length ? mutedTaskIds : undefined}});
      changed = true;
    }
    return changed;
  }

  private prepareWaits(rows: Row[], frontier?: InputFrontier) {
    let changed = this.rebindWaits(rows);
    for (const row of rows) {
      const wait = row.wait;
      if (!wait || row.state !== "waiting") continue;
      if (!this.matches(wait, rows)) {
        row.state = "attention";
        row.error = "依赖任务已修订，请核对后续安排。";
        changed = true;
        continue;
      }
      const inputs = wait.refs.map(ref => rows.find(run => run.runId === ref.runId)!);
      const evidence = evidenceForWait(row, inputs);
      const ready = wait.when === "results" ? evidence.length === inputs.length : evidence.length > 0;
      const exhausted = inputs.every(run => !openRun(run.state));
      if (!ready && !exhausted) continue;
      const previousCutoff = wait.afterInput;
      if (awaitingInput(wait,frontier)) {
        changed ||= wait.afterInput !== previousCutoff;
        continue;
      }
      changed = true;
      if (!ready && wait.when === "decision") {
        row.state = "result";
        row.result = "依赖执行已收口，没有待回答的决策问题。";
        continue;
      }
      row.scopedSynthesis = true;
      if (ready) {
        row.state = "running";
        if (wait.when === "decision") {
          row.triggerReports = inputs.flatMap(run => !decisionEligible(run.state) ? []
            : questionsForUser(run).map(event => ({runId:run.runId, key:event.key})));
          row.triggerRunIds = [...new Set(row.triggerReports.map(event => event.runId))];
        }
      } else {
        row.state = "attention";
        row.error = wait.requiresPassingTests ? "还缺必做验证的通过回执，尚不能按通过后的结果比较。"
          : wait.requiresTestRuns ? "还缺实际运行记录，尚不能按实测结果比较。" : "依赖执行已结束，等待条件未满足。";
      }
      // A condition can require private follow-up work even when the user muted publication.
      (row.deliveries ??= []).push({key:"main-wait",kind:"parent",version:version(row),
        order:nextDeliveryOrder(rows),text:"",afterInput:wait.afterInput});
    }
    return changed;
  }

  isLegacyParentRunning(runId: string) {
    const row = this.rows().find(run => run.runId === runId);
    return row?.state === "running" && !!row.wait && !row.deliveries?.some(item => item.key === "main-wait");
  }

  /** Reconcile the terminal text of a pre-upgrade parent journal as evidence. Never open that journal for a new turn. */
  finishParent(runId: string, result: string) {
    this.mutate(runId, (row,rows) => {
      if (row.state !== "running" || !row.wait || row.deliveries?.some(item => item.key === "main-wait")) return;
      row.state = "attention";
      if (!this.matches(row.wait,rows) || !claimedQuestionsStillOpen(row,rows)) {
        row.error = "旧汇总依赖已修订。";
        return;
      }
      row.error = "旧汇总已有回复，等待主助手核对。";
      (row.deliveries ??= []).push({key:"main-wait",kind:"parent",version:version(row),order:nextDeliveryOrder(rows),text:result});
    });
  }

  private eventApplicable(row: Row, item: Delivery, rows: Row[]) {
    if (rows.some(other => other.id === row.id && other.revision > row.revision) || !applicable(row,item)) return false;
    if (!row.wait) return !row.muted;
    return row.state !== "stopped" && this.matches(row.wait,rows) && claimedQuestionsStillOpen(row,rows);
  }

  private waitOwns(parent:Row, source:Row, item:Delivery, rows:Row[]) {
    const wait = parent.wait;
    if (!wait || parent.state === "stopped" || !this.matches(wait,rows) ||
        !wait.refs.some(ref => ref.runId === source.runId && coversCurrentScope(source,ref.version))) return false;
    if (wait.quietSources && source.muted !== false) return true;
    if (!wait.notify || !claimedQuestionsStillOpen(parent,rows)) return false;
    if (wait.when === "decision") return item.kind === "decision" &&
      (parent.state === "waiting" || !!parent.triggerReports?.some(ref => ref.runId === source.runId && ref.key === item.key));
    return ["final","incomplete","status"].includes(item.kind) &&
      (parent.state === "waiting" || parent.state === "running" ||
        parent.deliveries?.some(delivery => delivery.key === "main-wait" && !delivery.handled &&
          delivery.publishedAt === undefined));
  }

  private sourceHeld(row: Row, item: Delivery, rows: Row[]) {
    return rows.some(parent => this.waitOwns(parent,row,item,rows));
  }

  private event(row: Row, item: Delivery, rows: Row[]): MintBotMainEvent {
    const review = item.review!;
    const sources = deliverySources(row,item.version,id => rows.find(run => run.runId === id));
    const inputs = sources.map(ref => rows.find(run => run.runId === ref.runId)).filter((run): run is Row => !!run);
    const evidence = row.wait ? evidenceForWait(row,inputs) : [];
    if (row.wait && row.error) {
      evidence.push({title:row.title,text:row.error});
      for (const source of inputs) {
        const partial = [source.result && "执行端报告：" + source.result,source.error].filter(Boolean).join("\n");
        if (partial) evidence.push({title:source.title,text:partial});
      }
    }
    if (item.text) evidence.push({title:row.title,text:item.text});
    return {
      id:review.id, taskId:row.id, runId:row.runId, requestId:review.originRequestId,
      kind: row.wait && item.kind === "parent" ? (row.wait.when === "results" ? "wait-results" : "wait-decision")
        : item.kind as MintBotMainEvent["kind"],
      title:row.title, instruction:row.entries?.filter(entry => entry.kind==="scope").at(-1)?.text ?? row.instruction,
      sources, evidence, notify:row.wait ? willNotify(row.wait) : !row.muted,
      ...(row.kind==="dialogue"?{dialogue:true}:{}),
      ...(row.wait?.recheck ? {recheck:row.wait.recheck} : {}),
    };
  }

  claimMainEvent(frontier?: InputFrontier): MintBotMainEvent | undefined {
    const rows = this.rows();
    let changed = this.prepareWaits(rows,frontier);
    const pending = pendingDeliveries(rows);
    let activeClaim = false;
    for (const {row,item} of pending) {
      if (!item.review || item.review.interrupted || item.review.disposition) continue;
      if (this.eventApplicable(row,item,rows) && !this.sourceHeld(row,item,rows)) { activeClaim = true; continue; }
      item.handled = "obsolete";
      if (row.wait && row.state === "running") { row.state = "attention"; row.error = "原来领取的问题或依赖已经变化。"; }
      changed = true;
    }
    if (activeClaim) {
      if (changed) this.commit(rows);
      return;
    }
    const available = pending.filter(({item}) => !item.handled && !item.presentation && !item.review);
    available.sort((a,b) => Number(!!b.row.wait) - Number(!!a.row.wait));
    for (const {row,item} of available) {
      if (!this.eventApplicable(row,item,rows)) {
        item.handled = "obsolete";
        if (row.wait && row.state === "running") {
          row.state = "attention";
          row.error = "等待中的问题或依赖已经变化。";
        }
        changed = true;
        continue;
      }
      if (this.sourceHeld(row,item,rows)) continue;
      const previous = item.afterInput;
      if (awaitingInput(item,frontier)) {
        changed ||= item.afterInput !== previous;
        continue;
      }
      item.review = {id:randomUUID(), originRequestId:currentOrigin(row,rows)};
      const event = this.event(row,item,rows);
      this.commit(rows);
      return event;
    }
    if (changed) this.commit(rows);
  }

  unfinishedMainEvents(): MintBotMainEvent[] {
    const rows = this.rows();
    return pendingDeliveries(rows).filter(({item}) => item.review && !item.review.disposition && !item.review.interrupted)
      .map(({row,item}) => this.event(row,item,rows));
  }

  mainEventCurrent(id: string) {
    const rows = this.rows();
    const entry = findReview(rows,id);
    return !!entry && !entry.item.handled && !entry.item.review?.interrupted && !entry.item.review?.disposition &&
      this.eventApplicable(entry.row,entry.item,rows) && !this.sourceHeld(entry.row,entry.item,rows);
  }

  /** A Pi stop alone cannot commit an assignment. Only an explicit disposition from its claimed main turn can. */
  settleMainEvent(id: string, disposition: MintBotMainDisposition) {
    const rows = this.rows();
    const entry = findReview(rows,id);
    if (!entry) return false;
    const {row,item} = entry;
    const review = item.review!;
    const text = disposition.text?.trim() || undefined;
    if (review.disposition) return review.disposition.outcome === disposition.outcome && review.disposition.text === text;
    if (review.interrupted || item.handled || item.publishedAt !== undefined) return false;
    const advanced = rows.some(run => run.requestId === id || run.entries?.some(note => note.key.startsWith(id + "/")));
    if (disposition.outcome === "continued" && !advanced) throw new Error("继续处理需要本次主回合已登记的后续工作。");
    if ((!this.eventApplicable(row,item,rows) || this.sourceHeld(row,item,rows)) && !(advanced && disposition.outcome === "continued")) {
      item.handled = "obsolete";
      if (row.wait && row.state === "running") { row.state = "attention"; row.error = "处理期间依赖已变化。"; }
      this.commit(rows);
      return false;
    }
    if (disposition.outcome === "noted" && row.kind!=="dialogue" && item.kind !== "finding") throw new Error("只有阶段发现能静默记为已阅。");
    if (disposition.outcome !== "continued" && disposition.outcome !== "noted" && !text && !(disposition.outcome === "delivered" && item.kind === "final")) {
      throw new Error("请提供面向用户的结论、部分结果或待决定的问题。");
    }
    if (row.wait && row.state === "attention" && item.kind === "parent" && !item.text && disposition.outcome === "delivered") {
      throw new Error("登记的等待条件尚未取得证据，请说明缺口或继续核对。");
    }
    if (row.wait?.recheck && disposition.outcome === "delivered" && !verifiesRead(row.wait.recheck,disposition.observation)) {
      throw new Error("这项委托还缺本轮对原目标的复查回执。");
    }
    review.disposition = {outcome:disposition.outcome, ...(disposition.pinReply?{pinReply:true,pinReplyEdge:disposition.pinReplyEdge}:{}), ...(disposition.checklist?{checklist:disposition.checklist,checklistEdge:disposition.checklistEdge}:{}), ...(text ? {text} : {}),
      ...(disposition.observation ? {observation:disposition.observation} : {}),
      ...(disposition.projects ? {projects:[...new Set(disposition.projects)]} : {})};
    delete item.afterInput;
    if (row.wait) {
      for (const source of rows) for (const delivery of source.deliveries ?? []) {
        if (!delivery.handled && delivery.publishedAt === undefined && this.waitOwns(row,source,delivery,rows)) {
          delivery.handled = "covered";
        }
      }
      if (disposition.outcome === "continued") this.continueWait(row,rows,id);
      if (disposition.outcome === "delivered") {
        row.state = "result";
        row.result = text;
        delete row.error;
      } else {
        row.state = "attention";
        row.error = text ?? "主助手已登记后续工作。";
        delete row.result;
      }
    }
    if (disposition.outcome === "continued" || disposition.outcome === "noted" || row.wait && !willNotify(row.wait)) item.handled = "covered";
    this.commit(rows);
    return true;
  }

  /** A new execution can satisfy outstanding steps; keep their original task/verification binding until it returns. */
  private continueWait(row: Row, rows: Row[], eventId: string) {
    const wait = row.wait!;
    const replacement = rows.find(run => run.requestId === eventId && run.wait);
    if (replacement?.wait) {
      if (wait.recheck && replacement.wait.recheck && !verifiesRead(wait.recheck,replacement.wait.recheck)) {
        throw new Error("原事项仍有另一项复查需要接续。");
      }
      replacement.wait.recheck ??= wait.recheck;
      return;
    }
    const successors = latestTaskRuns(rows).filter(run => ownedTask(run) || run.trackedSession)
      .filter(run => run.requestId === eventId || run.entries?.some(entry => entry.key.startsWith(eventId + "/")));
    if (!successors.length) throw new Error("尚未找到承接原事项的后续执行。");
    const refs = successors.map(run => ({id:run.id,runId:run.runId,version:requiredVersion(run)}));
    rows.push({id:row.id,runId:randomUUID(),revision:row.revision+1,kind:"parent",state:"waiting",title:row.title,
      instruction:row.instruction,originRequestId:currentOrigin(row,rows),requestId:eventId,scheduleRunId:row.scheduleRunId,deliveries:[],
      wait:{...wait,refs,afterInput:undefined,when:"results"}});
  }

  interruptMainEvent(id: string, reason: string) {
    const rows = this.rows();
    const entry = findReview(rows,id);
    if (!entry || entry.item.handled || entry.item.review!.disposition || entry.item.review!.interrupted) return;
    entry.item.review!.interrupted = reason;
    if (entry.row.wait && entry.row.state !== "stopped") {
      entry.row.state = "attention";
      entry.row.error = reason;
    }
    this.commit(rows);
  }

  hasPublishedMainEvent(id:string) {
    return this.rows().some(row => row.deliveries?.some(item => item.review?.id === id && item.publishedAt !== undefined));
  }

  /** Read only: a Pi turn can finish before the task it dispatched. Follow its
   * original request through review, never the newest notice or raw worker text. */
  voiceTaskReports(requestIds: readonly string[]) {
    const reports = new Map<string, MintBotNotice | "pending" | "stopped">();
    if (!requestIds.length) return reports;
    const rows = this.rows(), wanted = new Set(requestIds);
    const published = new Map<number,{origin:string; decision:boolean}>();
    for (const row of latestTaskRuns(rows)) {
      if (!row.deliveries || row.scheduleRunId || row.muted || row.wait && !willNotify(row.wait)) continue;
      const origin = currentOrigin(row,rows);
      if (!origin || !wanted.has(origin)) continue;
      if (row.wait && !this.matches(row.wait,rows)) continue;
      if (!row.wait && row.muted !== false && rows.some(parent => parent.wait?.quietSources &&
          parent.state !== "stopped" && parent.wait.refs.some(ref => ref.runId === row.runId) && this.matches(parent.wait,rows))) continue;
      let pending = row.wait ? row.state === "waiting" : openRun(row.state);
      let stopped = row.state === "stopped";
      for (const item of row.deliveries) {
        if (item.handled || item.kind === "finding" || !applicable(row,item)) continue;
        if ((item.review && item.review.originRequestId !== origin) || (item.presentation && item.presentation.requestId !== origin)) continue;
        if (item.publishedAt !== undefined) {
          if (item.publishedSeq && (item.review?.disposition || item.presentation)) published.set(item.publishedSeq,
            {origin,decision:item.review?.disposition?.outcome === "needs_user" || item.kind === "decision"});
        } else if (item.review?.interrupted) stopped = true;
        else if (!this.sourceHeld(row,item,rows)) pending = true;
      }
      if (pending) reports.set(origin,"pending");
      else if (stopped && !reports.has(origin)) reports.set(origin,"stopped");
    }
    // A question for the user must be heard even if work is waiting for the answer.
    if (published.size) for (const notice of this.noticesFrom(rows)) {
      const match = published.get(notice.sequence);
      if (match && (match.decision || reports.get(match.origin) !== "pending")) reports.set(match.origin,notice);
    }
    return reports;
  }

  /** Publish only a main-session disposition or a foreground adoption. Raw worker reports remain evidence. */
  publishPending(frontier?: InputFrontier): number {
    const rows = this.rows();
    const pending = pendingDeliveries(rows);
    let changed = false, published = 0;
    let sequence: number | undefined;
    for (const {row,item} of pending) {
      if (!item.review?.disposition && !item.presentation) continue;
      if (!this.eventApplicable(row,item,rows) || this.sourceHeld(row,item,rows) || row.wait && !willNotify(row.wait)) {
        item.handled = "obsolete";
        if (row.wait && row.state === "result" && !this.eventApplicable(row,item,rows)) {
          row.state = "attention";
          row.error = "准备交付时依赖已变化。";
          delete row.result;
        }
      } else {
        const previous = item.afterInput;
        if (awaitingInput(item,frontier)) { changed ||= item.afterInput !== previous; continue; }
        sequence ??= this.noticesFrom(rows).at(-1)?.sequence ?? 0;
        item.publishedAt = Date.now();
        item.publishedSeq = ++sequence;
        published++;
      }
      changed = true;
    }
    if (changed) this.commit(rows);
    return published;
  }

  indexedFileRefs(sources: readonly {runId: string; version: number}[]) {
    const rows = sources.length ? new Map(this.rows().map(row => [row.runId, row])) : new Map<string, Row>();
    return new Map(sources.map(ref => [ref.runId + "/" + ref.version,
      reportFileRefs(rows.get(ref.runId), ref.runId, ref.version)]));
  }

  fileRefs(sources: readonly {runId: string; version: number}[]) {
    return [...this.indexedFileRefs(sources).values()].flat();
  }

  coveredFileRefs() {
    const result = new Map<string,{owner:string;version:number}[]>();
    for (const run of this.rows()) for (const delivery of run.deliveries ?? []) {
      if (delivery.coveredBy) {
        const refs = result.get(delivery.coveredBy) ?? [];
        refs.push(...reportFileRefs(run, run.runId, delivery.version));
        result.set(delivery.coveredBy,refs);
      }
    }
    return result;
  }

  notices(options?: { taskIds?: ReadonlySet<string>; limit?: number }): MintBotNotice[] {
    return this.noticesFrom(this.rows(),options);
  }

  companionActivity() {
    const rows = this.rows();
    const visible = latestTaskRuns(rows).filter(row => !row.muted);
    const waiting = visible.some(row => decisionEligible(row.state) && questionsForUser(row).length > 0);
    const working = visible.some(row => row.state === "running" && (ownedTask(row) || row.trackedSession));
    let notice: MintBotCompanionState["notice"];
    for (const row of rows) for (const delivery of row.deliveries ?? []) {
      if (delivery.publishedSeq === undefined || delivery.publishedSeq <= (notice?.sequence ?? 0)) continue;
      if (delivery.key === "status:failed" || delivery.key === "status:interrupted") {
        notice = {sequence:delivery.publishedSeq,outcome:"failed"};
      } else if ((delivery.kind === "final" || delivery.kind === "parent" && row.wait?.when === "results")
        && (delivery.review?.disposition?.outcome === "delivered" || delivery.presentation)) {
        notice = {sequence:delivery.publishedSeq,outcome:"completed"};
      }
    }
    return {waiting,working,notice};
  }

  private noticesFrom(rows:Row[], options?: { taskIds?: ReadonlySet<string>; limit?: number }): MintBotNotice[] {
    const byRun = new Map(rows.map(run => [run.runId, run]));
    const all = rows.flatMap(row => {
      const sources = deliverySources(row,version(row),id => byRun.get(id));
      const refs = sources.map(s => s.id);
      const notices: (MintBotNotice & { order: number })[] = [];
      const legacySynthesis = row.kind === "parent" && !row.scopedSynthesis;
      if (row.publishedAt && row.result) notices.push({ sequence:0, timestamp: row.publishedAt, order: 0, id: row.id, refs, sources, text: row.result, withFiles:true,
        ...(legacySynthesis ? {unscopedSynthesis:true} : {}) });
      for (const item of row.deliveries ?? []) {
        if (item.publishedAt === undefined) continue;
        const id = deliveryNoticeId(row,item);
        const presentation = item.review?.disposition ?? item.presentation;
        const projects = presentation?.text ? presentation.projects : undefined;
        const unscoped = (legacySynthesis && item.kind === "parent") || (presentation?.text && !projects);
        notices.push({ sequence:item.publishedSeq ?? 0, timestamp: item.publishedAt, order: item.order, id, refs,
          sources: row.wait ? sources : [{ id: row.id, runId: row.runId, version: item.version }], text: item.review?.disposition?.text ?? item.presentation?.text ?? item.text,
          ...(item.review?.disposition ? {mainEventId:item.review.id,pinReply:item.review.disposition.pinReply,checklist:item.review.disposition.checklist,pinReplyEdge:item.review.disposition.pinReplyEdge,checklistEdge:item.review.disposition.checklistEdge} : {}),
          ...(item.presentation ? {adoptedBy:item.presentation.requestId} : {}),
          withFiles:["final","parent","incomplete"].includes(item.kind) || !!item.review?.disposition,
          ...(projects ? {projects} : {}),
          ...(unscoped ? {unscopedSynthesis:true} : {}) });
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
