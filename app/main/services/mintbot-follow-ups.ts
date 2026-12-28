import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { getDefineToolFn } from "./pi-sdk";
import type { WatchChange, WatchCheckKind, WatchField, WatchListRow, WatchSettings, WatchSuggestion } from "../../shared/mintbot-watch";
import type { BotResearchEdit, BotResearchNote } from "./memory/bot-research";
import {concernKey,type AdoptedQuestion,type DiscoveryCandidate,type ExistingConcern,type PendingConcern} from "./mintbot-follow-up-proposals";

const day = 86_400_000;
const retryDelay = 6 * 3_600_000;
const noticeRetryDelays = [5_000, 30_000];
const minute = 60_000;
const consecutiveFailureThreshold = 3;
const suggestionCooldown = 2 * day;
const automaticWatch = "json_type(data, '$.automatic') = 'object'";
const adoptedDiscovery = "COALESCE(json_extract(data, '$.automatic.adopted'), 0)=1";
const eligibleCheck = `(json_type(data, '$.automatic') IS NULL OR ? OR (? AND ${adoptedDiscovery}))`;

export const mintBotFollowUpsSchema = `
CREATE TABLE IF NOT EXISTS mintbot_follow_ups (
  generation TEXT NOT NULL, id TEXT NOT NULL, due_at INTEGER, data TEXT NOT NULL,
  PRIMARY KEY(generation,id)
);
CREATE TABLE IF NOT EXISTS mintbot_watch_context (
  generation TEXT NOT NULL, watch_id TEXT NOT NULL, revision TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(generation,watch_id,revision)
);
CREATE TRIGGER IF NOT EXISTS mintbot_watch_context_delete AFTER DELETE ON mintbot_follow_ups
BEGIN
  DELETE FROM mintbot_watch_context WHERE generation=OLD.generation AND watch_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS mintbot_watch_context_reset AFTER UPDATE OF data ON mintbot_follow_ups
WHEN json_extract(OLD.data,'$.checked') IS NOT NULL AND json_extract(NEW.data,'$.checked') IS NULL
BEGIN
  DELETE FROM mintbot_watch_context WHERE generation=OLD.generation AND watch_id=OLD.id;
END;
CREATE INDEX IF NOT EXISTS mintbot_follow_up_due ON mintbot_follow_ups(generation,due_at);
CREATE TABLE IF NOT EXISTS mintbot_research_window (
  generation TEXT PRIMARY KEY, day TEXT NOT NULL, runs INTEGER NOT NULL, cycle TEXT NOT NULL, started_at INTEGER NOT NULL
);`;

type Evidence = { url: string; excerpt: string };
export type FollowUpResult =
  | { kind: "failed" | "deferred"; summary: string }
  | { kind: "unchanged"; summary: string; evidence: Evidence[] }
  | { kind: "progress"; summary: string; evidence: Evidence[]; fact: string; complete: boolean };

type PublicQuestion = { title: string; condition: string; baseline?: string; sources: string[] };
type AutomaticQuestion = PublicQuestion & { baseline: string; decision: string };
type Verified = { at: number; summary: string; evidence: Evidence[] };
type Notice = { id: string; kind?: "health" | "routine"; check?: Verified; reconcile?: boolean; fact: string; complete: boolean; state: "ready" | "claimed" | "interrupted"; failures?: number; retryAt?: number };
export type FollowUp = PublicQuestion & {
  id: string;
  origin: { requestId: string; operation: string };
  sourceRef?: string;
  topicId?: string;
  automatic?: { decision: string; adopted?:true; reportWhen?:string; stopWhen?:string };
  version: number;
  closed: boolean;
  nextAt: number | null;
  checkId?: string;
  checked?: { at: number; kind: FollowUpResult["kind"]; detail?: string };
  verified?: Verified;
  handledFact?: string;
  lastReported?: { at: number; fact: string };
  notice?: Notice;
  settings?: Partial<WatchSettings>;
  locks?: WatchField[];
  checks?: Array<{at: number; kind: WatchCheckKind}>;
  failureCount?: number;
  suggestions?: WatchSuggestion[];
  settingsChangedAt?: Partial<Record<WatchField, number>>;

};
export type FollowUpCheck = FollowUp & { checkId: string };
export type FollowUpNotice = FollowUp & { notice: Notice; verified: Verified };

function asNotice(item: FollowUp): FollowUpNotice | undefined {
  const evidence = item.notice?.check ?? item.verified;
  return item.notice && evidence ? { ...item, notice: item.notice, verified: evidence } : undefined;
}

const watchSettingsPatch = z.object({
  intervalMinutes: z.number().int().min(1).max(10_080).optional(),
  notification: z.enum(["changes", "all", "none"]).optional(),
}).strict();
const watchVersion = { id: z.uuid(), version: z.number().int().positive() };
export const watchChange = z.discriminatedUnion("action", [
  z.object({ ...watchVersion, action: z.literal("edit"), changes: watchSettingsPatch }).strict(),
  z.object({ ...watchVersion, action: z.enum(["approve", "dismiss"]), suggestionId: z.uuid() }).strict(),
]);

function watchSettings(item: FollowUp): WatchSettings {
  return { intervalMinutes: (item.automatic ? retryDelay : day) / minute, notification: "changes", ...item.settings };
}
function advanceSettingsRevision(item: FollowUp, now: number) {
  item.version++;
  if (item.checkId) { delete item.checkId; item.nextAt = now; }
  // The old publisher might already have journaled a delivery. Reclaim with the same id and reconcile first.
  if (item.notice?.state === "claimed") item.notice = { ...item.notice, state: "ready", reconcile: true };
}

function nextCheck(item: FollowUp, now: number, kind?: WatchCheckKind) {
  return now + (kind === "failed" && !item.automatic?.adopted ? Math.min(retryDelay, watchSettings(item).intervalMinutes * minute)
    : watchSettings(item).intervalMinutes * minute);
}
function settleNotice(item: FollowUp, notice: Notice, outcome: "reported" | "noted", at: number) {
  if (!notice.kind) {
    item.handledFact = notice.fact;
    if (outcome === "reported") item.lastReported = { at, fact: notice.fact };
  }
  item.closed = notice.complete;
  item.nextAt = item.closed ? null : nextCheck(item, at, notice.kind === "health" ? "failed" : undefined);
  delete item.notice;
}

function watchRow(item: FollowUp, automaticEnabled: boolean): WatchListRow {
  return { id: item.id, version: item.version, title: item.title, automatic: !!item.automatic,
    closed: item.closed,
    nextAt: item.automatic && !automaticEnabled ? null : item.nextAt,
    settings: watchSettings(item), locks: item.locks ?? [], suggestions: item.suggestions ?? [],
    checked: item.checked && { at: item.checked.at, kind: item.checked.kind }, consecutiveFailures: item.failureCount ?? 0 };
}

function normalized(text: string) { return text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase(); }

function eligibleToReport(item: FollowUp, automaticEnabled: boolean) {
  return !item.closed && (!item.automatic || automaticEnabled);
}

/** The Bot host owns writes. Each row update commits the check and any notification together. */
export class MintBotFollowUps {
  constructor(private use: <T>(action: (db: DatabaseSync) => T) => T, private generation: string) {}

  private get(db: DatabaseSync, id: string) {
    const row = db.prepare("SELECT data FROM mintbot_follow_ups WHERE generation=? AND id=?").get(this.generation, id);
    return row && JSON.parse(String(row.data)) as FollowUp;
  }

  private save(db: DatabaseSync, item: FollowUp) {
    db.prepare(`INSERT INTO mintbot_follow_ups (generation,id,due_at,data) VALUES (?,?,?,?)
      ON CONFLICT(generation,id) DO UPDATE SET due_at=excluded.due_at,data=excluded.data`)
      .run(this.generation, item.id, item.nextAt, JSON.stringify(item));
    return item;
  }

  private rows(db: DatabaseSync): FollowUp[] {
    return db.prepare("SELECT data FROM mintbot_follow_ups WHERE generation=? ORDER BY rowid DESC")
      .all(this.generation).map(row => JSON.parse(String(row.data)) as FollowUp);
  }

  list(query = "") {
    const key = query.trim().toLocaleLowerCase();
    return this.use(db => this.rows(db)).filter(item => !key || [item.title, item.condition].some(text => text.toLocaleLowerCase().includes(key)));
  }

  read(id: string) { return this.use(db => this.get(db, id)); }

  settingsList(automaticEnabled: boolean) {
    return this.list().map(item => watchRow(item, automaticEnabled));
  }

  editSettings(request: WatchChange, automaticEnabled: boolean, now = Date.now()) {
    return this.use(db => {
      const current = this.get(db, request.id);
      if (!current || current.version !== request.version) throw new Error("关注事项已更新，请重开列表核对。");
      if (current.closed) throw new Error("这项关注已经结束。");
      let changes: Partial<WatchSettings>;
      if (request.action === "edit") changes = watchSettingsPatch.parse(request.changes);
      else {
        const suggestion = current.suggestions?.find(item => item.id === request.suggestionId);
        if (!suggestion) throw new Error("建议已失效，请重新查看。");
        current.suggestions = current.suggestions?.filter(item => item.id !== suggestion.id);
        if (request.action === "dismiss") {
          current.settingsChangedAt = { ...current.settingsChangedAt, [suggestion.field]: now };
          advanceSettingsRevision(current, now);
          return watchRow(this.save(db, current), automaticEnabled);
        }
        changes = { [suggestion.field]: suggestion.value };
      }
      const fields = Object.keys(changes) as WatchField[];
      if (!fields.length) return watchRow(current, automaticEnabled);
      if (changes.intervalMinutes !== undefined && current.automatic) {
        // Automatically discovered items remain subject to the bounded research budget.
        if (changes.intervalMinutes < retryDelay / minute) throw new Error("自动发现的事项最短间隔为 360 分钟。");
      }
      const previous = watchSettings(current);
      current.settings = { ...previous, ...changes };
      current.locks = [...new Set([...(current.locks ?? []), ...fields])];
      for (const field of fields) current.settingsChangedAt = { ...current.settingsChangedAt, [field]: now };
      current.suggestions = current.suggestions?.filter(item => !fields.includes(item.field));
      advanceSettingsRevision(current, now);
      if (current.notice && (changes.notification === "none" ||
        (changes.notification === "changes" && current.notice.kind === "routine"))) {
        settleNotice(current, current.notice, "noted", now);
      } else if (!current.notice && changes.intervalMinutes !== undefined && previous.intervalMinutes !== changes.intervalMinutes)
        current.nextAt = nextCheck(current, now);
      return watchRow(this.save(db, current), automaticEnabled);
    });
  }

  private propose(item: FollowUp, field: WatchField, value: number | string, reason: string, now: number) {
    if (item.closed) return;
    if (item.suggestions?.some(candidate => candidate.field === field) ||
      now - (item.settingsChangedAt?.[field] ?? -Infinity) < suggestionCooldown ||
      watchSettings(item)[field] === value) return;
    const suggestion = { id: randomUUID(), field, value, reason, at: now } as WatchSuggestion;
    item.suggestions = [...(item.suggestions ?? []), suggestion];
    return suggestion;
  }

  proposeSettings(id: string, version: number, changes: Partial<WatchSettings>, reason: string, now = Date.now()) {
    return this.use(db => {
      const item = this.get(db, id);
      if (!item || item.version !== version) throw new Error("关注事项已更新，请重新读取。");
      const { intervalMinutes, notification } = watchSettingsPatch.parse(changes);
      const proposals = [
        intervalMinutes !== undefined && (!item.automatic || intervalMinutes >= retryDelay / minute)
          && !(intervalMinutes > watchSettings(item).intervalMinutes && (item.failureCount ?? 0) > 0)
          ? this.propose(item, "intervalMinutes", intervalMinutes, reason, now) : undefined,
        notification !== undefined ? this.propose(item, "notification", notification, reason, now) : undefined,
      ].filter(Boolean);
      if (proposals.length) this.save(db, item);
      return proposals;
    });
  }

  add(question: PublicQuestion, origin: FollowUp["origin"], topicId?: string) {
    return this.use(db => {
      const rows=this.rows(db);
      const replay=rows.find(item=>item.origin.requestId===origin.requestId&&item.origin.operation===origin.operation);
      if(replay)return replay;
      const key=concernKey(question.title,question.condition),now=Date.now();
      const automatic=rows.find(item=>item.automatic&&!item.closed&&concernKey(item.title,item.condition)===key);
      return automatic??this.save(db,{...question,id:randomUUID(),origin,topicId,version:1,closed:false,nextAt:now});
    });
  }

  observe({ decision, ...question }: AutomaticQuestion, origin: FollowUp["origin"], topicId?: string, now = Date.now(), sourceRef?: string) {
    return this.use(db => {
      const title = normalized(question.title), condition = normalized(question.condition);
      const rows = this.rows(db);
      const replay = rows.find(item => item.origin.requestId === origin.requestId && item.origin.operation === origin.operation);
      if (replay) return { item: replay, created: false };
      const existing = rows.find(item => normalized(item.condition) === condition &&
        (normalized(item.title) === title || (!!topicId && item.topicId === topicId)));
      if (existing) return { item: existing, created: false };
      const item = this.save(db, { ...question, id: randomUUID(), origin, topicId, sourceRef, version: 1, closed: false,
        automatic: { decision }, nextAt: sourceRef ? now : now + day });
      return { item, created: true };
    });
  }

  existingForDiscovery():ExistingConcern[]{
    return this.list()
      .map(row=>({id:row.id,title:row.title,condition:row.condition,closed:row.closed}));
  }

  /** Called only from the proposal-resolution transaction. No change to an
   * existing explicit, scheduled, stopped or adopted concern on a match. */
  adoptDiscovery(db:DatabaseSync,candidate:DiscoveryCandidate,question:AdoptedQuestion,now:number){
    const {decision,firstCheckInHours=0,reportWhen,stopWhen,...details}=question;
    const key=concernKey(details.title,details.condition);
    const duplicate=this.rows(db).find(item=>item.origin.operation==="discovery:"+candidate.id||
      concernKey(item.title,item.condition)===key);
    if(duplicate)return;
    const item=this.save(db,{...details,id:randomUUID(),version:1,closed:false,
      origin:{requestId:candidate.origin.requestId,operation:"discovery:"+candidate.id},
      automatic:{decision,adopted:true,reportWhen,stopWhen},
      settings:{intervalMinutes:day/minute,notification:"changes"},nextAt:now+firstCheckInHours*3_600_000});
    return item.id;
  }

  fromDiscovery(id:string){
    return this.use(db=>this.rows(db).find(row=>row.origin.operation==="discovery:"+id));
  }

  closeDiscovery(db:DatabaseSync,id:string){
    const item=this.rows(db).find(row=>row.origin.operation==="discovery:"+id);
    if(!item)return;
    if(!item.closed)this.save(db,{...item,version:item.version+1,closed:true,nextAt:null,checkId:undefined,notice:undefined});
    return item.id;
  }

  researchNotes(): BotResearchNote[] {
    return this.list().flatMap(item => !item.closed
      ? [{ id: item.id, version: item.version, title: item.title, condition: item.condition,
        sources: item.sources, baseline: item.verified?.summary ?? item.baseline ?? "", decision: item.automatic?.decision ?? "",
        automatic: !!item.automatic }]
      : []);
  }

  applyResearch(edits: BotResearchEdit[]) {
    const changed: string[] = [];
    for (const edit of edits) {
      if (!edit.existing) {
        if (edit.action === "track") {
          const result=this.observe(edit.subject,
            { requestId: edit.sourceRef, operation: "memory:" + normalized(edit.subject.condition) }, undefined, Date.now(), edit.sourceRef);
          if(result.created)changed.push(result.item.id);
        }
        continue;
      }
      const { id, version } = edit.existing;
      const current = this.read(id);
      if (!current?.automatic || current.closed || current.version !== version) continue;
      if (edit.action === "close") this.manage(id, version, "close");
      else {
        const { decision, ...question } = edit.subject;
        // Summarizing a new turn about the same question must preserve already checked evidence.
        const sameQuestion = normalized(current.condition) === normalized(question.condition) &&
          JSON.stringify(current.sources) === JSON.stringify(question.sources);
        const automatic = { ...current.automatic, decision };
        if (sameQuestion) this.use(db => this.save(db, { ...current, title: question.title, automatic }));
        else {
          const updated = this.manage(id, version, "update", question);
          if (updated) this.use(db => this.save(db, { ...updated, sourceRef: edit.sourceRef, automatic }));
        }
      }
      changed.push(id);
    }
    return changed;
  }

  private researchWindow(db: DatabaseSync, now: number, cycle: string) {
    const local = new Date(now);
    const dayKey = local.toLocaleDateString("sv-SE");
    const row = db.prepare("SELECT runs, cycle, started_at FROM mintbot_research_window WHERE generation=? AND day=?")
      .get(this.generation, dayKey);
    const runs = Number(row?.runs ?? 0);
    const tomorrow = local.setHours(24, 0, 0, 0);
    const next = !runs ? now : runs === 1 && row?.cycle === cycle
      ? Math.min(tomorrow, Math.max(now, Number(row.started_at) + retryDelay)) : tomorrow;
    return { dayKey, runs, next };
  }

  nextResearchAt(now: number, cycle: string) {
    return this.use(db => {
      const due = db.prepare(`SELECT MIN(due_at) AS at FROM mintbot_follow_ups WHERE generation=? AND NOT (${adoptedDiscovery}) AND ${automaticWatch}`)
        .get(this.generation)?.at as number | null;
      return due == null ? undefined : Math.max(due, this.researchWindow(db, now, cycle).next);
    });
  }

  claimResearch(now: number, cycle: string): FollowUpCheck[] {
    return this.use(db => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const { dayKey, runs, next } = this.researchWindow(db, now, cycle);
        const rows = next > now ? [] : db.prepare(`SELECT data FROM mintbot_follow_ups WHERE generation=? AND due_at<=? AND NOT (${adoptedDiscovery}) AND ${automaticWatch} ORDER BY due_at,rowid LIMIT 2`)
          .all(this.generation, now);
        const checks = rows.map(row => {
          const item = JSON.parse(String(row.data)) as FollowUp;
          const claimed = { ...item, checkId: randomUUID(), nextAt: null };
          this.save(db, claimed);
          return claimed;
        });
        if (checks.length) db.prepare(`INSERT INTO mintbot_research_window VALUES (?,?,?,?,?) ON CONFLICT(generation)
          DO UPDATE SET day=excluded.day, runs=excluded.runs, cycle=excluded.cycle, started_at=excluded.started_at`)
          .run(this.generation, dayKey, runs + 1, cycle, now);
        db.exec("COMMIT");
        return checks;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  manage(id: string, version: number | undefined, action: "update" | "close" | "resume" | "delete", question?: Partial<PublicQuestion>) {
    return this.use(db => {
      const current = this.get(db, id);
      if (!current) throw new Error("找不到这项关注。");
      if (version !== undefined && current.version !== version) throw new Error("这项关注已更新，请核对条件与版本。");
      if (action === "delete") {
        db.prepare("DELETE FROM mintbot_follow_ups WHERE generation=? AND id=?").run(this.generation, id);
        return;
      }
      if ((action === "close" && current.closed) || (action === "resume" && !current.closed)) return current;
      const candidate = { ...current, ...question };
      const changedScope = candidate.condition !== current.condition || candidate.baseline !== current.baseline ||
        JSON.stringify(candidate.sources) !== JSON.stringify(current.sources);
      if (action === "update" && !changedScope) return this.save(db, candidate);
      const closed = action === "close" || (action === "update" && current.closed);
      const updated = { ...current, ...question, version: current.version + 1, closed,
        nextAt: closed ? null : Date.now(), checkId: undefined, notice: undefined };
      if (action === "update" && changedScope) {
        updated.checked = updated.verified = updated.handledFact = updated.lastReported = undefined;
        updated.checks = updated.failureCount = updated.suggestions = undefined;
      }
      return this.save(db, updated);
    });
  }

  nextCheckAt(automaticEnabled = false, _now = Date.now(),includeAdopted=false): number | undefined {
    return this.use(db => db.prepare(`SELECT MIN(due_at) AS at FROM mintbot_follow_ups WHERE generation=? AND ${eligibleCheck}`)
      .get(this.generation, Number(automaticEnabled), Number(includeAdopted))?.at as number | null) ?? undefined;
  }

  claimCheck(now: number, automaticEnabled = false,includeAdopted=false): FollowUpCheck | undefined {
    return this.use(db => {
      const row = db.prepare(`SELECT data FROM mintbot_follow_ups WHERE generation=? AND due_at<=? AND ${eligibleCheck} ORDER BY due_at,rowid LIMIT 1`)
        .get(this.generation, now, Number(automaticEnabled), Number(includeAdopted));
      if (!row) return;
      const item = JSON.parse(String(row.data)) as FollowUp;
      const claimed = { ...item, checkId: randomUUID(), nextAt: null };
      this.save(db, claimed);
      return claimed;
    });
  }

  finishCheck(check: FollowUpCheck, result: FollowUpResult | undefined, now: number) {
    return this.use(db => {
      const item = this.get(db, check.id);
      if (!item || item.version !== check.version || item.checkId !== check.checkId) return false;
      delete item.checkId;
      item.nextAt = result ? nextCheck(item, now, result.kind) : now;
      if (result) {
        item.checks = [...(item.checks ?? []).slice(-4), { at: now, kind: result.kind }];
        item.failureCount = result.kind === "failed" ? (item.failureCount ?? 0) + 1
          : result.kind === "deferred" ? item.failureCount : 0;
        const policy = watchSettings(item).notification;
        const interval = watchSettings(item).intervalMinutes;
        if (result.kind === "unchanged" && item.checks.length === 5 &&
          item.checks.every(check => check.kind === "unchanged" || check.kind === "progress") &&
          item.checks.filter(check => check.kind === "unchanged").length >= 4 && interval < 10_080) {
          this.propose(item, "intervalMinutes", Math.min(interval * 2, 10_080), "最近 5 次里有至少 4 次查实无变化。", now);
        } else if (result.kind === "failed") {
          // Failed fetches invalidate an outstanding suggestion to decrease polling frequency.
          item.suggestions = item.suggestions?.filter(suggestion => suggestion.field !== "intervalMinutes" || suggestion.value <= interval);
        }
        item.checked = { at: now, kind: result.kind, ...(!("evidence" in result) && { detail: result.summary }) };
        if ("evidence" in result) item.verified = { at: now, summary: result.summary, evidence: result.evidence };
        if (result.kind === "progress") {
          const fact = normalized(result.fact);
          if (item.handledFact !== fact && item.lastReported?.fact !== fact) {
            if (policy !== "none") {
              item.notice = { id: check.checkId, fact, complete: result.complete, state: "ready" };
              item.nextAt = null;
            } else {
              item.handledFact = fact;
              item.closed = result.complete;
              if (item.closed) item.nextAt = null;
            }
          } else if (result.complete) {
            item.closed = true;
            item.nextAt = null;
          }
        }
      }
      if (result?.kind === "failed" && item.failureCount === consecutiveFailureThreshold && watchSettings(item).notification !== "none") {
        item.notice = { id: check.checkId, kind: "health", fact: "watch-source-unavailable", complete: false, state: "ready",
          check: { at: now, summary: result.summary, evidence: [] } };
        item.nextAt = null;
      } else if (result?.kind === "unchanged" && watchSettings(item).notification === "all") {
        item.notice = { id: check.checkId, kind: "routine", fact: "watch-unchanged", complete: false, state: "ready",
          check: { at: now, summary: result.summary, evidence: result.evidence } };
        item.nextAt = null;
      }
      this.save(db, item);
      return !!item.notice;
    });
  }

  claimNotice(automaticEnabled = false, now = Date.now()): FollowUpNotice | undefined {
    return this.use(db => {
      const ready = this.rows(db).filter(item => item.notice?.state === "ready" && (item.notice.retryAt ?? 0) <= now && eligibleToReport(item, automaticEnabled))
        .sort((a, b) => (a.checked?.at ?? 0) - (b.checked?.at ?? 0))[0];
      const item = ready && asNotice(ready);
      if (!item) return;
      item.notice.state = "claimed";
      this.save(db, item);
      return item;
    });
  }

  noticeRetrySchedule(automaticEnabled: boolean, now: number) {
    const times = this.use(db => this.rows(db)).flatMap(item => {
      const retryAt = item.notice?.retryAt;
      return item.notice?.state === "ready" && retryAt !== undefined && eligibleToReport(item, automaticEnabled)
        ? [retryAt] : [];
    });
    return { due: times.some(at => at <= now), next: Math.min(...times.filter(at => at > now)) };
  }

  retryNotice(item: FollowUpNotice, now = Date.now()) {
    this.use(db => {
      const current = this.get(db, item.id);
      if (!current || current.version !== item.version || current.notice?.id !== item.notice.id || current.notice.state !== "claimed") return;
      const failures = current.notice.failures ?? 0;
      const delay = noticeRetryDelays[failures];
      if (delay === undefined && current.notice.kind) {
        current.nextAt = nextCheck(current, now, current.notice.kind === "health" ? "failed" : undefined);
        delete current.notice;
      } else {
        current.notice = { ...current.notice, failures: failures + 1, state: delay === undefined ? "interrupted" : "ready",
          retryAt: delay === undefined ? undefined : now + delay };
      }
      this.save(db, current);
    });
  }

  currentNotice(item: FollowUpNotice, automaticEnabled = false) {
    const current = this.read(item.id);
    return !!current && current.version === item.version && current.notice?.id === item.notice.id && eligibleToReport(current, automaticEnabled);
  }

  releaseNotice(item: FollowUpNotice) {
    this.use(db => {
      const current = this.get(db, item.id);
      if (!current || current.version !== item.version || current.notice?.id !== item.notice.id) return;
      current.notice.state = "ready";
      this.save(db, current);
    });
  }

  finishNotice(item: FollowUpNotice, outcome: "reported" | "noted", at = Date.now()) {
    return this.use(db => {
      const current = this.get(db, item.id);
      if (!current || current.closed || current.version !== item.version || current.notice?.id !== item.notice.id) return;
      settleNotice(current, current.notice, outcome, at);
      this.save(db, current);
    });
  }

  recover(completed: ReadonlyMap<string, { replyId?: string; publishedAt?: number }> | undefined) {
    const items = this.list();
    for (const item of items) {
      // Old builds could leave expired, otherwise open watches without a due date.
      if(item.automatic && "expiresAt" in item.automatic){
        delete item.automatic.expiresAt;
        if(!item.closed && !item.checkId && !item.notice && item.nextAt===null)item.nextAt=Date.now();
        this.use(db=>this.save(db,item));
      }
      if (item.checkId) this.finishCheck({ ...item, checkId: item.checkId }, undefined, Date.now());
      const notice = asNotice(item);
      if (!notice || !completed) continue;
      const receipt = completed.get(notice.notice.id);
      if (receipt) {
        this.finishNotice(notice, receipt.replyId ? "reported" : "noted", receipt.publishedAt);
      } else if (notice.notice.state === "claimed") {
        notice.notice.state = "ready";
        this.use(db => this.save(db, notice));
      }
    }
  }

  relatedContext(topicId: string, cutoff: number) {
    const notes = this.list().filter(item => item.topicId === topicId && item.checked && item.checked.at <= cutoff);
    if (!notes.length) return;
    const latest = notes.map(item => ({
      id: item.id, title: item.title, checked: item.checked, summary: item.verified?.summary,
    }));
    const current=this.use(db=>{
      const insert=db.prepare("INSERT OR IGNORE INTO mintbot_watch_context VALUES (?,?,?,?)");
      return latest.map(note=>{
        const body=JSON.stringify(note);
        const revision=createHash("sha256").update(body).digest("hex");
        insert.run(this.generation,note.id,revision,body);
        return revision;
      });
    });
    return {
      text:"后台关注核查（供本轮参考）\n"+JSON.stringify(latest), current,
      resolve:()=>this.use(db=>{
        const rows=db.prepare(`SELECT c.revision,c.body FROM mintbot_watch_context c
          JOIN mintbot_follow_ups w ON w.generation=c.generation AND w.id=c.watch_id
          WHERE c.generation=? AND json_extract(w.data,'$.topicId')=?`).all(this.generation,topicId);
        return new Map(rows.map(row=>[String(row.revision),String(row.body)]));
      }),
    };
  }
}

const actions = ["record", "read", "update", "close", "resume", "delete", "propose_settings"] as const;
const toolsInput = z.object({
  action: z.enum(actions),
  id: z.union([z.uuid(),z.string().regex(/^[a-f0-9]{64}$/u)]).optional(), version: z.number().int().positive().optional(),
  title: z.string().trim().min(1).optional(), condition: z.string().trim().min(1).optional(),
  baseline: z.string().trim().optional(), sources: z.array(z.url({ protocol: /^https?$/ })).optional(),
  query: z.string().trim().optional(),
  settings: watchSettingsPatch.optional(), reason: z.string().trim().min(1).optional(),
}).strict();

export async function createFollowUpTool(store: MintBotFollowUps, requestId: string, topic: () => string | undefined,
  changed: (id: string) => void, signal: AbortSignal, automaticEnabled: () => boolean,
  discovery?:{allowed:()=>boolean;list:(query?:string,id?:string)=>PendingConcern[];withdraw:(id:string)=>{id:string;closed:boolean;watchId?:string}}) {
  const define = await getDefineToolFn();
  return define({
    name: "mintbot_follow_up", label: "管理关注事项", executionMode: "sequential",
    description:"管理用户委托的持续关注。record 新建，read 查最近核实结果和证据，已有 id 可直接 update、close、resume 或 delete。私人对话可按候选编号 close，审核中或刚采用时也只停止该项。propose_settings 提议调整频率或通知，需 id、version、settings 和 reason，用户确认后生效。",
    parameters: { type: "object", additionalProperties: false, required: ["action"], properties: {
      action: { type: "string", enum: [...actions] },
      id: { type: "string" }, version: {description:"指定修订号，普通修改省略则不限版本", type: "integer" }, query: {description:"按关注标题查找", type: "string" },
      title: { type: "string" }, condition: {description:"要持续核实的变化或结果", type: "string" }, baseline: {description:"已知状态，供后续比较", type: "string" },
      sources: { type: "array", items: { type: "string" } },
      settings: { type: "object", properties: { intervalMinutes: { type: "integer", minimum: 1, maximum: 10_080 },
        notification: {description:"changes 仅变化时通知，all 每次通知，none 不通知", type: "string", enum: ["changes", "all", "none"] } }, additionalProperties: false },
      reason: { type: "string" },
    } },
    async execute(callId, raw) {
      signal.throwIfAborted();
      const { action, id, version, title, condition, baseline, sources, query, settings, reason } = toolsInput.parse(raw);
      const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: undefined });
      const paused = !automaticEnabled();
      const timing = (item: FollowUp) => {
        if (!item.automatic) return { nextAt: item.nextAt };
        return { automaticPaused: paused, nextAt: paused ? null : item.nextAt };
      };
      const pending=discovery?.allowed()?discovery:undefined;
      const proposalId=id&&id.length===64?id:undefined;
      if(proposalId&&(!pending||!["read","close","delete"].includes(action)))
        throw new Error("当前不能处理这个自动关注候选。");
      if(proposalId&&pending&&(action==="close"||action==="delete")){
        const result=pending.withdraw(proposalId);
        changed(result.watchId??result.id);
        return reply(result);
      }
      if (action === "read") {
        if (id) {
          const proposal=proposalId&&pending?.list(undefined,proposalId)[0];
          if(proposal)return reply(proposal);
          const item=proposalId?store.fromDiscovery(proposalId):store.read(id);
          if (!item) throw new Error("找不到这项关注。");
          const { origin: _origin, checkId, notice, ...record } = item;
          return reply({ ...record, checking: !!checkId, pendingReport: notice && { state: notice.state, retryAt: notice.retryAt }, ...timing(item) });
        }
        return reply([...store.list(query).map(item=>({id:item.id,version:item.version,title:item.title,
          condition:item.condition,closed:item.closed,checked:item.checked,automatic:!!item.automatic,...timing(item)})),
          ...(pending?.list(query)??[])]);
      }
      if (action === "record") {
        if (!title || !condition) throw new Error("请填写关注事项的标题和可以核查的条件。");
        const item = store.add({ title, condition, baseline, sources: sources ?? [] }, { requestId, operation: callId }, topic());
        changed(item.id);
        return reply({ id: item.id, version: item.version, title: item.title, condition: item.condition, closed: item.closed, ...timing(item) });
      }
      if (!id) throw new Error("请给出要修改的关注事项 ID。");
      if (action === "propose_settings") {
        if (!version || !settings || !reason) throw new Error("请先读取关注的版本，再填写建议改动和理由。");
        const suggestions = store.proposeSettings(id, version, settings, reason);
        if (suggestions.length) changed(id);
        return reply({ status: suggestions.length ? "awaiting_confirmation" : "not_proposed", suggestions });
      }
      const changes = { ...(title && { title }), ...(condition && { condition }),
        ...(baseline !== undefined && { baseline }), ...(sources && { sources }) };
      if (version !== undefined) {
        const current = store.read(id);
        if (!current) throw new Error("找不到这项关注。");
        if (current.version !== version) return reply({ status: "conflict", id, version: current.version, title: current.title, condition: current.condition, closed: current.closed });
      }
      const item = store.manage(id, version, action, changes);
      changed(id);
      return reply(item ? { id, version: item.version, closed: item.closed, ...timing(item) } : { id, deleted: true });
    },
  });
}
