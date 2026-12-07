import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { getDefineToolFn } from "./pi-sdk";
import type { BotResearchEdit, BotResearchNote } from "./memory/bot-research";

const day = 86_400_000;
const retryDelay = 6 * 3_600_000;
const noticeRetryDelays = [5_000, 30_000];
const automaticLifetime = 7 * day;
const automaticExpiry = "json_extract(data, '$.automatic.expiresAt')";
const eligibleCheck = `(${automaticExpiry} IS NULL OR (? AND ${automaticExpiry} > MAX(due_at, ?)))`;

export const mintBotFollowUpsSchema = `
CREATE TABLE IF NOT EXISTS mintbot_follow_ups (
  generation TEXT NOT NULL, id TEXT NOT NULL, due_at INTEGER, data TEXT NOT NULL,
  PRIMARY KEY(generation,id)
);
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
type Notice = { id: string; fact: string; complete: boolean; state: "ready" | "claimed" | "interrupted"; failures?: number; retryAt?: number };
export type FollowUp = PublicQuestion & {
  id: string;
  origin: { requestId: string; operation: string };
  sourceRef?: string;
  topicId?: string;
  automatic?: { decision: string; expiresAt: number };
  version: number;
  closed: boolean;
  nextAt: number | null;
  checkId?: string;
  checked?: { at: number; kind: FollowUpResult["kind"]; detail?: string };
  verified?: Verified;
  handledFact?: string;
  lastReported?: { at: number; fact: string };
  notice?: Notice;
};
export type FollowUpCheck = FollowUp & { checkId: string };
export type FollowUpNotice = FollowUp & { notice: Notice; verified: Verified };

function asNotice(item: FollowUp): FollowUpNotice | undefined {
  return item.notice && item.verified ? { ...item, notice: item.notice, verified: item.verified } : undefined;
}

function normalized(text: string) { return text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase(); }

function automaticExpired(item: FollowUp, now: number) {
  return !!item.automatic && item.automatic.expiresAt <= now;
}

function eligibleToReport(item: FollowUp, automaticEnabled: boolean, now: number) {
  return !item.closed && (!item.automatic || automaticEnabled && !automaticExpired(item, now));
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

  add(question: PublicQuestion, origin: FollowUp["origin"], topicId?: string) {
    return this.use(db => {
      const existing = this.rows(db).find(item => item.origin.requestId === origin.requestId && item.origin.operation === origin.operation);
      return existing ?? this.save(db, { ...question, id: randomUUID(), origin, topicId, version: 1, closed: false, nextAt: Date.now() });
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
      if (existing && (existing.closed || !sourceRef || !automaticExpired(existing, now))) return { item: existing, created: false };
      const item = this.save(db, { ...question, id: randomUUID(), origin, topicId, sourceRef, version: 1, closed: false,
        automatic: { decision, expiresAt: now + automaticLifetime }, nextAt: sourceRef ? now : now + day,
        handledFact: existing?.handledFact, lastReported: existing?.lastReported });
      return { item, created: true };
    });
  }

  researchNotes(): BotResearchNote[] {
    const now = Date.now();
    return this.list().flatMap(item => !item.closed && !automaticExpired(item, now)
      ? [{ id: item.id, version: item.version, title: item.title, condition: item.condition,
        sources: item.sources, baseline: item.verified?.summary ?? item.baseline ?? "", decision: item.automatic?.decision ?? "",
        automatic: !!item.automatic }]
      : []);
  }

  applyResearch(edits: BotResearchEdit[]) {
    const changed: string[] = [];
    for (const edit of edits) {
      if (!edit.existing) {
        if (edit.action === "track") this.observe(edit.subject,
          { requestId: edit.sourceRef, operation: "memory:" + normalized(edit.subject.condition) }, undefined, Date.now(), edit.sourceRef);
        continue;
      }
      const { id, version } = edit.existing;
      const current = this.read(id);
      if (!current?.automatic || current.closed || current.version !== version || automaticExpired(current, Date.now())) continue;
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
      const due = db.prepare(`SELECT MIN(due_at) AS at FROM mintbot_follow_ups WHERE generation=? AND ${automaticExpiry} > MAX(due_at, ?)`)
        .get(this.generation, now)?.at as number | null;
      return due == null ? undefined : Math.max(due, this.researchWindow(db, now, cycle).next);
    });
  }

  claimResearch(now: number, cycle: string): FollowUpCheck[] {
    return this.use(db => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const { dayKey, runs, next } = this.researchWindow(db, now, cycle);
        const rows = next > now ? [] : db.prepare(`SELECT data FROM mintbot_follow_ups WHERE generation=? AND due_at<=? AND ${automaticExpiry}>? ORDER BY due_at,rowid LIMIT 2`)
          .all(this.generation, now, now);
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
      if ((action === "close" && current.closed) || (action === "resume" && !current.closed && !automaticExpired(current, Date.now()))) return current;
      const candidate = { ...current, ...question };
      const changedScope = candidate.condition !== current.condition || candidate.baseline !== current.baseline ||
        JSON.stringify(candidate.sources) !== JSON.stringify(current.sources);
      if (action === "update" && !changedScope) return this.save(db, candidate);
      const closed = action === "close" || (action === "update" && current.closed);
      const updated = { ...current, ...question, version: current.version + 1, closed,
        nextAt: closed ? null : Date.now(), checkId: undefined, notice: undefined };
      if (action === "resume" && current.automatic) {
        updated.automatic = { ...current.automatic, expiresAt: Date.now() + automaticLifetime };
      }
      if (action === "update" && changedScope) {
        updated.checked = updated.verified = updated.handledFact = updated.lastReported = undefined;
      }
      return this.save(db, updated);
    });
  }

  nextCheckAt(automaticEnabled = false, now = Date.now()): number | undefined {
    return this.use(db => db.prepare(`SELECT MIN(due_at) AS at FROM mintbot_follow_ups WHERE generation=? AND ${eligibleCheck}`)
      .get(this.generation, Number(automaticEnabled), now)?.at as number | null) ?? undefined;
  }

  claimCheck(now: number, automaticEnabled = false): FollowUpCheck | undefined {
    return this.use(db => {
      const row = db.prepare(`SELECT data FROM mintbot_follow_ups WHERE generation=? AND due_at<=? AND ${eligibleCheck} ORDER BY due_at,rowid LIMIT 1`)
        .get(this.generation, now, Number(automaticEnabled), now);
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
      if (automaticExpired(item, now)) {
        item.nextAt = null;
        this.save(db, item);
        return false;
      }
      item.nextAt = now + (result ? item.automatic || result.kind === "failed" ? retryDelay : day : 0);
      if (result) {
        item.checked = { at: now, kind: result.kind, ...(!("evidence" in result) && { detail: result.summary }) };
        if ("evidence" in result) item.verified = { at: now, summary: result.summary, evidence: result.evidence };
        if (result.kind === "progress") {
          const fact = normalized(result.fact);
          if (item.handledFact !== fact && item.lastReported?.fact !== fact) {
            item.notice = { id: check.checkId, fact, complete: result.complete, state: "ready" };
            item.nextAt = null;
          } else if (result.complete) {
            item.closed = true;
            item.nextAt = null;
          }
        }
      }
      this.save(db, item);
      return !!item.notice;
    });
  }

  claimNotice(automaticEnabled = false, now = Date.now()): FollowUpNotice | undefined {
    return this.use(db => {
      const ready = this.rows(db).filter(item => item.notice?.state === "ready" && (item.notice.retryAt ?? 0) <= now && eligibleToReport(item, automaticEnabled, now))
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
      return item.notice?.state === "ready" && retryAt !== undefined && eligibleToReport(item, automaticEnabled, Math.max(now, retryAt))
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
      current.notice = { ...current.notice, failures: failures + 1, state: delay === undefined ? "interrupted" : "ready",
        retryAt: delay === undefined ? undefined : now + delay };
      this.save(db, current);
    });
  }

  currentNotice(item: FollowUpNotice, automaticEnabled = false) {
    const current = this.read(item.id);
    return !!current && current.version === item.version && current.notice?.id === item.notice.id && eligibleToReport(current, automaticEnabled, Date.now());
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
      current.handledFact = item.notice.fact;
      if (outcome === "reported") current.lastReported = { at, fact: item.notice.fact };
      current.closed = item.notice.complete;
      current.nextAt = current.closed ? null : at + (current.automatic ? retryDelay : day);
      delete current.notice;
      this.save(db, current);
    });
  }

  recover(completed: ReadonlyMap<string, { replyId?: string; publishedAt?: number }> | undefined) {
    const items = this.list();
    for (const item of items) {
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

  relatedContext(topicId: string, cutoff: number): string | undefined {
    const notes = this.list().filter(item => item.topicId === topicId && item.checked && item.checked.at <= cutoff).slice(0, 2);
    if (!notes.length) return;
    return "后台关注核查（供本轮参考）\n" + JSON.stringify(notes.map(item => ({
      id: item.id, title: item.title, checked: { ...item.checked, detail: item.checked?.detail?.slice(0, 180) },
      summary: item.verified?.summary.slice(0, 360),
    })));
  }
}

const actions = ["record", "read", "update", "close", "resume", "delete"] as const;
const toolsInput = z.object({
  action: z.enum(actions),
  id: z.uuid().optional(), version: z.number().int().positive().optional(),
  title: z.string().trim().min(1).max(120).optional(), condition: z.string().trim().min(1).max(1200).optional(),
  baseline: z.string().trim().max(1200).optional(), sources: z.array(z.url({ protocol: /^https?$/ })).max(3).optional(),
  query: z.string().trim().max(200).optional(),
}).strict();

export async function createFollowUpTool(store: MintBotFollowUps, requestId: string, topic: () => string | undefined,
  changed: (id: string) => void, signal: AbortSignal, automaticEnabled: () => boolean) {
  const define = await getDefineToolFn();
  return define({
    name: "mintbot_follow_up", label: "管理关注事项", executionMode: "sequential",
    description: "record 保存用户交代的持续关注。read 按 id 读最近核查和证据，或按标题查找。已有 id 可直接 update、close、resume 或 delete，version 仅在必须基于指定版本时填写。固定时间的提醒用定时任务。保存后在聊天里回复已安排的内容。",
    parameters: { type: "object", additionalProperties: false, required: ["action"], properties: {
      action: { type: "string", enum: [...actions] },
      id: { type: "string" }, version: { type: "integer" }, query: { type: "string" },
      title: { type: "string" }, condition: { type: "string" }, baseline: { type: "string" },
      sources: { type: "array", items: { type: "string" } },
    } },
    async execute(callId, raw) {
      signal.throwIfAborted();
      const { action, id, version, title, condition, baseline, sources, query } = toolsInput.parse(raw);
      const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: undefined });
      const paused = !automaticEnabled(), now = Date.now();
      const timing = (item: FollowUp) => {
        if (!item.automatic) return { nextAt: item.nextAt };
        const expired = automaticExpired(item, now);
        return { automaticPaused: paused, expired, nextAt: paused || expired ? null : item.nextAt };
      };
      if (action === "read") {
        if (id) {
          const item = store.read(id);
          if (!item) throw new Error("找不到这项关注。");
          const { origin: _origin, checkId, notice, ...record } = item;
          return reply({ ...record, checking: !!checkId, pendingReport: notice && { state: notice.state, retryAt: notice.retryAt }, ...timing(item) });
        }
        return reply(store.list(query).slice(0, 12).map(item => ({ id: item.id, version: item.version, title: item.title,
          condition: item.condition, closed: item.closed, checked: item.checked, automatic: !!item.automatic, ...timing(item) })));
      }
      if (action === "record") {
        if (!title || !condition) throw new Error("请填写关注事项的标题和可以核查的条件。");
        const item = store.add({ title, condition, baseline, sources: sources ?? [] }, { requestId, operation: callId }, topic());
        changed(item.id);
        return reply({ id: item.id, version: item.version, title: item.title, condition: item.condition, closed: item.closed, ...timing(item) });
      }
      if (!id) throw new Error("请给出要修改的关注事项 ID。");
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
