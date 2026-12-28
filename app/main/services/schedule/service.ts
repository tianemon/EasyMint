import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ScheduledRun, ScheduledSessionTarget, ScheduledTask, ScheduledTaskEntry } from "../../../shared/scheduled-tasks";
import { THINKING_ORDER } from "../../../shared/thinking-levels";
import { maskSecrets } from "../../utils/secret-mask";
import { sameProjectDirectory, type ProjectDirectory } from "../project-directory";
import { calendar } from "./calendar";
import { initializeScheduleResults, scheduleResultsFrom, scheduleResultText, storedScheduleResult } from "./result-storage";

const scheduleTime = z.object({
    repeat: z.enum(["once", "daily", "weekly", "interval"]),
    timeZone: z.string().min(1).max(100),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional(),
    date: z.string().regex(/^\d{4}-\d\d-\d\d$/).optional(),
    weekday: z.number().int().min(0).max(6).optional(),
    intervalMinutes: z.number().int().min(1).max(10_080).optional(),
    intervalAnchor: z.number().int().min(0).optional(),
}).strict();

const scheduleInput = z.object({
  title: z.string().trim().min(1),
  instructions: z.string().trim().min(1),
  kind: z.enum(["reminder", "agent"]),
  schedule: scheduleTime
    .refine(rule => rule.repeat === "interval" ? rule.intervalMinutes !== undefined : rule.time !== undefined,
      "间隔计划需要填写分钟数；其他计划需要填写时间。")
    .refine(rule => rule.repeat !== "weekly" || rule.weekday !== undefined, "每周任务需要指定星期。")
    .transform(({repeat, timeZone, time, date, weekday, intervalMinutes}) => ({
      repeat, timeZone, time: repeat === "interval" ? "00:00" : time!,
      date: repeat === "once" ? date : undefined,
      weekday: repeat === "weekly" ? weekday : undefined,
      intervalMinutes: repeat === "interval" ? intervalMinutes : undefined,
      intervalAnchor: undefined as number | undefined,
    })),
  projectId: z.string().min(1).optional(),
  notification: z.enum(["important", "all", "none"]).default("important"),
  reminderDelivery: z.enum(["notification", "conversation"]).optional(),
  newSession: z.boolean().optional(),
  model: z.object({ provider: z.string().min(1), id: z.string().min(1) }).strict().optional(),
  thinking: z.enum(THINKING_ORDER).optional(),
}).strict();

const schedulePatch = scheduleInput.pick({ title: true, instructions: true }).partial().extend({
  schedule: scheduleTime.partial().optional(),
  notification: z.enum(["important", "all", "none"]).optional(),
});

function setIntervalAnchor(rule: ScheduledTask["schedule"], old: ScheduledTask["schedule"] | undefined, now: number) {
  if (rule.repeat !== "interval") return;
  rule.intervalAnchor = old?.repeat === "interval" && old.intervalMinutes === rule.intervalMinutes
    ? old.intervalAnchor ?? now : now;
}

function sameTiming(a: ScheduledTask["schedule"], b: ScheduledTask["schedule"]) {
  if (a.repeat !== b.repeat || a.timeZone !== b.timeZone) return false;
  if (a.repeat === "interval") return a.intervalMinutes === b.intervalMinutes && a.intervalAnchor === b.intervalAnchor;
  return a.time === b.time && (a.repeat !== "once" || a.date === b.date) &&
    (a.repeat !== "weekly" || a.weekday === b.weekday);
}

export function scheduledDefinition(input: unknown) {
  const parsed = scheduleInput.parse(input);
  const now = Date.now();
  setIntervalAnchor(parsed.schedule, undefined, now);
  // Validate the display time zone even for elapsed-time schedules.
  new Intl.DateTimeFormat(undefined, { timeZone: parsed.schedule.timeZone });
  const nextAt = calendar(parsed.schedule).next(now);
  if (nextAt === null) throw new Error("请选择未来的有效触发时间。");
  return { parsed, nextAt };
}

export interface ScheduledExecutionResult {
  text: string;
  important?: boolean;
  sessionFile?: string;
  failed?: boolean;
  interrupted?: boolean;
  presentedInChat?: boolean;
}

export interface ScheduledExecution {
  id: string;
  at: number;
  late?: boolean;
  signal: AbortSignal;
  previous?: { at: number; text: string };
  started(): void;
}

export type RunScheduledChat = (task: ScheduledTask, run: ScheduledExecution) => Promise<ScheduledExecutionResult>;

type BotOrigin = Extract<ScheduledSessionTarget, { kind: "mintbot" }>;
type DevelopmentTarget = Extract<ScheduledSessionTarget, { kind: "development" }>;
type StoredTask = ScheduledTask & { workspace?: ProjectDirectory; sessionFile?: string; botOrigin?: BotOrigin; createdAt?: number };

interface SchedulerOptions {
  file: string;
  owner?: "desktop" | "mibo";
  workspace: (projectId?: string, sessionTarget?: ScheduledSessionTarget) => ProjectDirectory;
  interruption?: (origin: BotOrigin | undefined) => string | undefined;
  execute: (task: ScheduledTask, run: ScheduledExecution, target: () => ProjectDirectory, previousSession?: string) => Promise<ScheduledExecutionResult>;
  notify: (notice: { title: string; body: string; scheduledAt: number; timeZone: string; late: boolean }, publication?: string) => void;
  changed: () => void;
}

const DUE_GRACE = 60_000;

function operationId(parts: string[]) {
  const hash = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function sameWorkspace(a: ProjectDirectory | undefined, b: ProjectDirectory | undefined) {
  return !a && !b || !!a && !!b && sameProjectDirectory(a, b);
}

function sameExecutionTarget(a: StoredTask, b: Pick<StoredTask, "workspace" | "projectId" | "kind" | "model" | "newSession">) {
  return a.kind === b.kind && a.projectId === b.projectId && sameWorkspace(a.workspace, b.workspace) &&
    !!a.newSession === !!b.newSession && a.model?.provider === b.model?.provider && a.model?.id === b.model?.id;
}

function fixedBotReminder(task: Pick<StoredTask, "kind" | "sessionTarget" | "reminderDelivery">) {
  return task.kind === "reminder" && task.reminderDelivery === "notification" && task.sessionTarget?.kind === "mintbot"
    ? task.sessionTarget : undefined;
}

function conversationTarget(task: Pick<StoredTask, "kind" | "sessionTarget" | "newSession" | "botOrigin" | "reminderDelivery">) {
  const target = task.sessionTarget;
  if (task.kind === "agent") return task.newSession ? undefined : target;
  if (task.reminderDelivery === "notification") return fixedBotReminder(task);
  // A developer-created reminder normally uses the desktop. MiBo can explicitly direct one to a development session.
  if (target?.kind === "mintbot" || target?.kind === "development" && task.botOrigin) return target;
}

/** Single owner in the Electron main process. Claim a time slot and advance its plan in one transaction. */
export class ScheduledTasks {
  private db?: DatabaseSync;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private started = false;
  private sleeping = false;
  private running = new Map<string, { id: string; controller: AbortController; settled: Promise<void>; refresh?: boolean }>();

  constructor(private options: SchedulerOptions) {}

  private get database(): DatabaseSync {
    if (this.db) return this.db;
    if (this.closed) throw new Error("定时任务服务已经关闭。");
    mkdirSync(path.dirname(this.options.file), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.options.file);
    try {
      db.exec("PRAGMA busy_timeout=3000");
      db.exec(`
        CREATE TABLE IF NOT EXISTS schedules (
          id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL, next_at INTEGER,
          definition TEXT NOT NULL, session_file TEXT
        );
        CREATE TABLE IF NOT EXISTS schedule_runs (
          id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES schedules(id),
          scheduled_at INTEGER NOT NULL, state TEXT NOT NULL, result TEXT,
          UNIQUE(task_id, scheduled_at)
        );
      `);
      initializeScheduleResults(db);
      this.db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  private transaction<T>(execute: () => T): T {
    const db = this.database;
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = execute();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  private decode(row: Record<string, unknown>): StoredTask {
    return {
      ...JSON.parse(row.definition as string), id: row.id, revision: row.revision,
      state: row.state, nextAt: row.next_at, sessionFile: row.session_file ?? undefined,
    } as StoredTask;
  }

  private owns(task: Pick<StoredTask, "sessionTarget" | "botOrigin">) {
    const bot = Boolean(task.botOrigin) || task.sessionTarget?.kind === "mintbot";
    return !this.options.owner || (this.options.owner === "mibo") === bot;
  }

  private get(id: string) {
    const row = this.database.prepare("SELECT * FROM schedules WHERE id = ?").get(id);
    const task = row && this.decode(row);
    return task && this.owns(task) ? task : undefined;
  }

  private all(): StoredTask[] {
    return this.database.prepare("SELECT * FROM schedules ORDER BY rowid DESC").all().map(row => this.decode(row)).filter(task => this.owns(task));
  }

  private view(task: StoredTask): ScheduledTask {
    const { workspace: _workspace, sessionFile: _sessionFile, botOrigin: _botOrigin, createdAt: _createdAt, ...view } = task;
    return view;
  }

  private entry(task: StoredTask, limit = 15, kind: "history" | "status" = "history"): ScheduledTaskEntry {
    const runs = kind === "history"
      ? this.database.prepare(`SELECT r.id, r.scheduled_at AS scheduledAt, r.state, ${scheduleResultText} AS result
        ${scheduleResultsFrom} WHERE r.task_id = ? ORDER BY r.scheduled_at DESC LIMIT ?`)
      : this.database.prepare(`SELECT id, scheduled_at AS scheduledAt, state, NULL AS result
        FROM schedule_runs WHERE task_id = ? ORDER BY scheduled_at DESC LIMIT ?`);
    return { task: this.view(task), createdAt: task.createdAt, runs: runs.all(task.id, limit) as unknown as ScheduledRun[] };
  }

  list(generation?: string, kind: "history" | "status" = "history"): ScheduledTaskEntry[] {
    return this.all().filter(task => generation === undefined || this.belongsToBot(task, generation))
      .map(task => this.entry(task, kind === "status" ? 1 : 15, kind));
  }

  read(id: string, generation: string, limit = 15, kind: "history" | "status" = "history"): ScheduledTaskEntry | undefined {
    const task = this.get(id);
    return task && this.belongsToBot(task, generation) ? this.entry(task, limit, kind) : undefined;
  }

  readRuns(taskId: string, generation: string, options: {from?:number; until?:number; limit?:number}) {
    const task = this.get(taskId);
    if (!task || !this.belongsToBot(task, generation)) return;
    const rows = this.database.prepare(`SELECT r.id, r.scheduled_at AS scheduledAt, r.state, ${scheduleResultText} AS result
      ${scheduleResultsFrom} WHERE r.task_id = ? AND r.scheduled_at >= ? AND r.scheduled_at < ?
      ORDER BY r.scheduled_at DESC, r.id DESC LIMIT ?`).all(taskId, options.from ?? Number.MIN_SAFE_INTEGER,
        options.until ?? Number.MAX_SAFE_INTEGER, options.limit === undefined ? -1 : options.limit + 1) as unknown as ScheduledRun[];
    const hasMore = options.limit !== undefined && rows.length > options.limit;
    if (hasMore) rows.pop();
    return {runs:rows, hasMore};
  }

  /** Resolve only this owner-bound run, including runs outside the status page. */
  readRun(taskId:string, runId:string, generation:string): ScheduledRun | undefined {
    const task=this.get(taskId);
    if(!task||!this.belongsToBot(task,generation))return;
    return this.database.prepare(`SELECT r.id, r.scheduled_at AS scheduledAt, r.state, ${scheduleResultText} AS result
      ${scheduleResultsFrom} WHERE r.task_id = ? AND r.id = ?`).get(taskId,runId) as unknown as ScheduledRun|undefined;
  }

  originRequest(id: string, generation: string) {
    const task = this.get(id);
    if (!task || !this.belongsToBot(task, generation)) return;
    const origin = task.botOrigin ?? task.sessionTarget;
    return origin?.kind === "mintbot" ? origin.requestId : undefined;
  }

  createForBot(input: unknown, origin: BotOrigin, operation: string, target?: DevelopmentTarget) {
    const id = operationId(["mintbot-schedule", origin.generation, origin.requestId, operation]);
    const existing = this.get(id);
    if (existing) return this.view(this.requireCurrent(id, undefined, origin.generation));
    return this.save(input, undefined, target ?? origin, { id, botOrigin: origin });
  }

  save(input: unknown, previous?: { id: string; revision: number }, initialTarget?: ScheduledSessionTarget,
    creation?: { id: string; botOrigin: BotOrigin }): ScheduledTask {
    const parsed = scheduleInput.parse(input);
    const old = previous && this.requireCurrent(previous.id, previous.revision);
    if(old&&(old.botOrigin||old.sessionTarget?.kind==="mintbot")){
      // A plan's conversation is chosen once. Edits may omit the original mode.
      if(parsed.newSession===undefined)parsed.newSession=old.newSession;
      if(!!old.newSession!==!!parsed.newSession||old.kind!==parsed.kind||
          initialTarget!==undefined&&!isDeepStrictEqual(initialTarget,old.sessionTarget))
        throw Error("已创建的 MiBo 计划不能更换会话或执行方式。");
    }
    const now = Date.now();
    setIntervalAnchor(parsed.schedule, old?.schedule, now);
    new Intl.DateTimeFormat(undefined, { timeZone: parsed.schedule.timeZone });
    const sessionTarget = old?.sessionTarget ?? initialTarget;
    const botOrigin = old?.botOrigin ?? creation?.botOrigin;
    if (!this.owns({sessionTarget,botOrigin})) throw new Error("该计划属于另一个运行端。");
    if (creation && sessionTarget?.kind === "development" && parsed.newSession) {
      throw new Error("请选择已有会话或每次新建会话。");
    }
    const target = conversationTarget({ ...parsed, sessionTarget, botOrigin });
    if (target?.kind === "development") parsed.projectId = target.projectId;
    const needsWorkspace = target?.kind === "development" || parsed.kind === "agent" && target?.kind !== "mintbot" && this.options.owner!=="mibo";
    // 1.11.1 的 MiBo 独立计划已绑定工作区。普通编辑不能把它切换成新版 MiBo 会话。
    const legacyWorkspace = this.options.owner === "mibo" && parsed.kind === "agent" && parsed.newSession
      ? old?.workspace : undefined;
    const workspace = needsWorkspace ? this.options.workspace(parsed.projectId, target) : legacyWorkspace;
    const sameTarget = old && sameExecutionTarget(old, { ...parsed, workspace });
    const keepSession = sameTarget && !parsed.newSession;
    const timingChanged = !old || !sameTiming(old.schedule, parsed.schedule);
    const id = old?.id ?? creation?.id ?? randomUUID();
    const revision = old ? old.revision + 1 : 1;
    const state = !old || old.state === "ended" && timingChanged ? "active" : old.state;
    const nextAt = state !== "active" ? null : timingChanged ? calendar(parsed.schedule).next(now) : old.nextAt;
    if (timingChanged && state === "active" && nextAt === null) throw new Error("请选择未来的有效触发时间。");
    const createdAt = old?.createdAt ?? (!old ? now : undefined);
    const definition = JSON.stringify({ ...parsed, workspace, sessionTarget, botOrigin, createdAt });
    if (old) {
      this.database.prepare("UPDATE schedules SET revision = ?, state = ?, next_at = ?, definition = ?, session_file = ? WHERE id = ?")
        .run(revision, state, nextAt, definition, keepSession ? old.sessionFile ?? null : null, id);
      if (timingChanged || !sameTarget) this.withdrawQueued(id);
      else if (old.instructions !== parsed.instructions || old.thinking !== parsed.thinking || old.title !== parsed.title ||
        old.notification !== parsed.notification) this.refreshQueued(id);
    } else {
      this.database.prepare("INSERT INTO schedules VALUES (?, ?, ?, ?, ?, NULL)").run(id, revision, state, nextAt, definition);
    }
    this.options.changed();
    this.arm();
    return { ...parsed, sessionTarget, id, revision, state, nextAt };
  }

  patch(id: string, changes: unknown, generation: string, revision?: number, rearm = false): ScheduledTaskEntry {
    const task = this.requireCurrent(id, revision, generation);
    const { schedule, ...fields } = schedulePatch.parse(changes);
    const { id: _id, revision: _revision, state: _state, nextAt: _nextAt, sessionTarget, ...original } = this.view(task);
    const parsed = scheduleInput.parse({ ...original, ...fields, schedule: { ...task.schedule, ...schedule } });
    const now = Date.now();
    setIntervalAnchor(parsed.schedule, task.schedule, now);
    new Intl.DateTimeFormat(undefined, { timeZone: parsed.schedule.timeZone });
    const timingChanged = !sameTiming(parsed.schedule, task.schedule);
    const contentChanged = parsed.instructions !== task.instructions;
    if (!rearm && !timingChanged && !contentChanged && parsed.title === task.title && parsed.notification === task.notification) return this.entry(task);
    const state = rearm ? "active" : task.state;
    const next = timingChanged || rearm ? calendar(parsed.schedule).next(now) : task.nextAt;
    if ((timingChanged || rearm) && state === "active" && next === null) throw new Error("请选择未来的有效触发时间。");
    const nextAt = state === "active" ? next : null;
    const revisionToSave = task.revision + 1;
    this.database.prepare("UPDATE schedules SET revision = ?, state = ?, next_at = ?, definition = ? WHERE id = ?")
      .run(revisionToSave, state, nextAt, JSON.stringify({ ...parsed, workspace: task.workspace, sessionTarget, botOrigin: task.botOrigin, createdAt: task.createdAt }), id);
    if (timingChanged || rearm) this.withdrawQueued(id);
    else this.refreshQueued(id);
    this.options.changed();
    this.arm();
    return this.entry({ ...task, ...parsed, revision: revisionToSave, state, nextAt });
  }

  setState(id: string, revision: number | undefined, action: "pause" | "resume" | "end", generation?: string): ScheduledTask {
    const task = this.requireCurrent(id, revision, generation);
    const state = action === "pause" ? "paused" : action === "resume" ? "active" : "ended";
    if (task.state === state) {
      if (state !== "active") this.withdrawQueued(id);
      return this.view(task);
    }
    const nextAt = state === "active" ? calendar(task.schedule).next(Date.now()) : null;
    if (state === "active" && nextAt === null) throw new Error("这项计划的时间已过，请编辑触发时间。");
    const nextRevision = task.revision + 1;
    this.database.prepare("UPDATE schedules SET revision = ?, state = ?, next_at = ? WHERE id = ?").run(nextRevision, state, nextAt, id);
    if (state !== "active") this.withdrawQueued(id);
    this.options.changed();
    this.arm();
    return { ...this.view(task), revision: nextRevision, state, nextAt };
  }

  private withdrawQueued(id: string) {
    const launch = this.running.get(id);
    if (!launch) return;
    launch.refresh = false;
    if (this.database.prepare("UPDATE schedule_runs SET state = 'interrupted' WHERE id = ? AND state = 'queued'").run(launch.id).changes) {
      launch.controller.abort();
    }
  }

  private refreshQueued(id: string) {
    const launch = this.running.get(id);
    if (!launch || !this.database.prepare("SELECT 1 FROM schedule_runs WHERE id = ? AND state = 'queued'").get(launch.id)) return;
    // The due slot has been claimed but has not started. Keep its receipt when refreshing the plan.
    launch.refresh = true;
    launch.controller.abort();
  }

  stopRun(runId: string, generation?: string) {
    const record = this.database.prepare("SELECT task_id AS taskId, state FROM schedule_runs WHERE id = ?").get(runId);
    if (!record) throw new Error("找不到这次定时执行。");
    const task = this.requireCurrent(String(record.taskId), undefined, generation);
    const launch = this.running.get(task.id);
    if (launch?.id !== runId) return { id: task.id, runId, runState: record.state, stopRequested: false };
    launch.refresh = false;
    launch.controller.abort();
    return { id: task.id, runId, runState: record.state, stopRequested: true };
  }

  runNow(id: string, revision?: number, generation?: string, operation?: string): ScheduledTask & { runId: string; alreadyRunning?: true } {
    if (!this.started || this.closed || this.sleeping) throw new Error("定时任务当前不可执行。");
    const task = this.requireCurrent(id, revision, generation);
    if (task.kind !== "agent") throw new Error("只有执行计划可以再次运行。");
    const runId = operation === undefined ? randomUUID() : operationId(["schedule-run", id, operation]);
    if (operation !== undefined && this.database.prepare("SELECT 1 FROM schedule_runs WHERE id=? AND task_id=?").get(runId, id)) {
      return { ...this.view(task), runId };
    }
    const active = this.running.get(id);
    if (active) return { ...this.view(task), runId: active.id, alreadyRunning: true };
    const run = { id: runId, at: Date.now() };
    const insert = this.database.prepare("INSERT OR IGNORE INTO schedule_runs (id,task_id,scheduled_at,state) VALUES (?,?,?,'queued')");
    // Two requests in the same clock millisecond still have distinct execution receipts.
    while (insert.run(run.id, id, run.at).changes === 0) run.at++;
    this.launch(task, run);
    return { ...this.view(task), runId: run.id };
  }

  private belongsToBot(task: StoredTask, generation: string) {
    const origin = task.botOrigin ?? task.sessionTarget;
    return origin?.kind === "mintbot" && origin.generation === generation;
  }

  private requireCurrent(id: string, revision?: number, generation?: string) {
    const task = this.get(id);
    if (!task || generation !== undefined && !this.belongsToBot(task, generation)) throw new Error("找不到此定时计划。");
    if (revision !== undefined && task.revision !== revision) {
      const timing = task.schedule.repeat === "interval" ? `每 ${task.schedule.intervalMinutes} 分钟` : `${task.schedule.time} (${task.schedule.timeZone})`;
      throw new Error(`计划已更新，当前版本 ${task.revision}，状态 ${task.state}，时间 ${timing}。`);
    }
    return task;
  }

  start(sleeping = false): void {
    if (this.started || this.closed) return;
    this.transaction(() => {
      const interrupt = this.database.prepare("UPDATE schedule_runs SET state = 'interrupted' WHERE task_id = ? AND state IN ('queued', 'running')");
      const end = this.database.prepare("UPDATE schedules SET state = 'ended', revision = revision + 1 WHERE id = ? AND state = 'active' AND next_at IS NULL");
      for (const task of this.all()) {
        // A fixed chat reminder is safe to resume with the same run ID after a host interruption.
        if (task.state === "active" && fixedBotReminder(task)) continue;
        interrupt.run(task.id);
        end.run(task.id);
      }
    });
    this.started = true;
    this.sleeping = sleeping;
    if (!sleeping) this.wake();
    this.options.changed();
  }

  sleep(): void {
    this.sleeping = true;
    clearTimeout(this.timer);
  }

  wake(): void {
    this.sleeping = false;
    this.tick(true);
  }

  private arm(): void {
    clearTimeout(this.timer);
    if (!this.started || this.closed || this.sleeping) return;
    const times = this.all().flatMap(task => task.state === "active" && task.nextAt !== null && !this.running.has(task.id) ? [task.nextAt] : []);
    if (times.length === 0) return;
    const delay = Math.max(0, Math.min(2_147_483_647, Math.min(...times) - Date.now()));
    this.timer = setTimeout(() => this.tick(false), delay);
    this.timer.unref?.();
  }

  private tick(recovering: boolean): void {
    if (!this.started || this.closed || this.sleeping) return;
    try {
      const now = Date.now();
      for (const task of this.all()) {
        if (task.state !== "active" || this.running.has(task.id)) continue;
        if (recovering && fixedBotReminder(task)) {
          const pending = this.database.prepare("SELECT id, scheduled_at FROM schedule_runs WHERE task_id = ? AND state IN ('queued', 'running') ORDER BY scheduled_at LIMIT 1").get(task.id);
          if (pending) {
            const at = Number(pending.scheduled_at);
            this.launch(task, { id: String(pending.id), at, late: at < now });
            continue;
          }
        }
        if (task.nextAt === null || task.nextAt > now) continue;
        const recurrence = calendar(task.schedule);
        const at = recurrence.latest(now) ?? task.nextAt;
        const late = at < now && (recovering || now - task.nextAt >= DUE_GRACE);
        const run = { id: randomUUID(), at, late, nextAt: recurrence.next(now) };
        const claimed = this.transaction(() => {
          const added = this.database.prepare("INSERT OR IGNORE INTO schedule_runs (id,task_id,scheduled_at,state) VALUES (?,?,?,'queued')")
            .run(run.id, task.id, at);
          this.database.prepare("UPDATE schedules SET next_at = ? WHERE id = ?").run(run.nextAt, task.id);
          if (added.changes === 0 && run.nextAt === null) this.endOneOff(task);
          return added.changes !== 0;
        });
        if (!claimed) continue;
        if (task.kind === "reminder" && !conversationTarget(task)) {
          const reason = this.options.interruption?.(task.botOrigin);
          if (reason) this.finish(task, run.id, "interrupted", { text: reason });
          else {
            this.finish(task, run.id, "completed", { text: task.instructions });
            this.notify(task, task.instructions, at, late);
          }
        } else if (task.kind === "agent" && late) {
          this.finish(task, run.id, "missed");
        } else {
          this.launch(task, run);
        }
      }
      this.arm();
    } catch (error) {
      // A transient storage error should neither exit EasyMint nor cause a zero-delay retry loop.
      console.warn("[schedule]", (error as Error).message);
      this.timer = setTimeout(() => this.tick(true), DUE_GRACE);
      this.timer.unref?.();
    }
  }

  private launch(task: StoredTask, run: Pick<ScheduledExecution, "id" | "at" | "late">): void {
    const controller = new AbortController();
    const settled = this.run(task, run, controller.signal).catch(error => console.warn("[schedule]", (error as Error).message));
    this.running.set(task.id, { id: run.id, controller, settled });
  }

  private async run(task: StoredTask, run: Pick<ScheduledExecution, "id" | "at" | "late">, signal: AbortSignal): Promise<void> {
    let state: ScheduledRun["state"] = "completed";
    let result: ScheduledExecutionResult | undefined;
    let current: StoredTask | undefined;
    try {
      // Register the run first, including when target resolution fails synchronously.
      await Promise.resolve();
      signal.throwIfAborted();
      this.options.changed();
      const sessionTarget = conversationTarget(task);
      const origin = task.botOrigin ?? (task.sessionTarget?.kind === "mintbot" ? task.sessionTarget : undefined);
      const reason = this.options.interruption?.(origin);
      if (reason) {
        state = "interrupted";
        result = { text: reason };
        return;
      }
      const workspace = () => {
        signal.throwIfAborted();
        const current = this.options.workspace(task.projectId, sessionTarget);
        if (!task.workspace || !sameProjectDirectory(task.workspace, current)) {
          throw new Error(this.options.owner === "mibo" && task.newSession
            ? "原计划的工作区目录已变化，请核对后重新创建定时计划。"
            : "目标项目目录已变化，请重新保存定时计划。");
        }
        return current;
      };
      const previous = task.kind === "agent" && sessionTarget?.kind === "mintbot"
        ? this.database.prepare(`SELECT r.scheduled_at AS at, ${scheduleResultText} AS text ${scheduleResultsFrom}
          WHERE r.task_id = ? AND r.state = 'completed' AND ${scheduleResultText} IS NOT NULL ORDER BY r.scheduled_at DESC LIMIT 1`).get(task.id)
        : undefined;
      // Only plans created without a workspace use the new MiBo dialogue runner.
      const executionTarget = this.options.owner === "mibo" && task.kind === "agent" && task.newSession && !task.workspace
        ? origin : sessionTarget;
      result = await this.options.execute({ ...this.view(task), sessionTarget:executionTarget }, {
        ...run, signal,
        previous: previous ? { at: Number(previous.at), text: String(previous.text) } : undefined,
        started: () => {
          signal.throwIfAborted();
          this.database.prepare("UPDATE schedule_runs SET state = 'running' WHERE id = ? AND state = 'queued'").run(run.id);
          this.options.changed();
        },
      }, workspace, task.newSession ? undefined : task.sessionFile);
      signal.throwIfAborted();
      if (result.interrupted) state = "interrupted";
      else if (result.failed) state = "failed";
      else if (task.kind === "reminder" && sessionTarget?.kind === "mintbot" && !result.presentedInChat) {
        state = "failed";
        result = { text: "本次提醒没有送入 MiBo 对话。" };
      }
    } catch (error) {
      state = signal.aborted ? "interrupted" : "failed";
      result = signal.aborted ? undefined : { text: maskSecrets((error as Error).message) };
    } finally {
      const refresh = this.running.get(task.id)?.refresh;
      this.running.delete(task.id);
      if (refresh && this.started && !this.closed) current = this.get(task.id);
      if (current) this.launch(current, run);
      else if (this.started || !signal.aborted || !fixedBotReminder(task)) {
        this.finish(task, run.id, state, result);
        this.arm();
      }
    }
    if (current || state === "interrupted") return;
    const fixedTarget = fixedBotReminder(task);
    if (fixedTarget) {
      if (state === "completed" && result?.presentedInChat && task.notification !== "none") {
        this.notify(task, task.instructions, run.at, run.late ?? false, fixedTarget.generation + "/schedule/" + run.id);
      }
      return;
    }
    if (result?.presentedInChat) return;
    if (task.kind === "reminder") {
      const body = state === "completed" ? result?.text ?? task.instructions : task.instructions;
      this.notify(task, body, run.at, run.late ?? false);
    } else if (task.notification !== "none" && result && (state === "failed" || task.notification === "all" || result.important)) {
      this.notify(task, result.text, run.at, false);
    }
  }

  private endOneOff(task: StoredTask): void {
    this.database.prepare("UPDATE schedules SET state = 'ended', revision = revision + 1 WHERE id = ? AND state = 'active' AND next_at IS NULL")
      .run(task.id);
  }

  private finish(task: StoredTask, runId: string, state: ScheduledRun["state"], result?: ScheduledExecutionResult): void {
    this.transaction(() => {
      const [inline, bodyId] = storedScheduleResult(this.database, result?.text);
      this.database.prepare("UPDATE schedule_runs SET state = ?, result = ?, result_body_id = ? WHERE id = ?")
        .run(state, inline, bodyId, runId);
      if (result?.sessionFile && !task.newSession) {
        const current = this.get(task.id);
        if (current && sameExecutionTarget(task, current)) {
          this.database.prepare("UPDATE schedules SET session_file = ? WHERE id = ? AND revision = ?").run(result.sessionFile, task.id, current.revision);
        }
      }
      if (task.schedule.repeat === "once") this.endOneOff(task);
    });
    this.options.changed();
  }

  private notify(task: ScheduledTask, body: string, scheduledAt: number, late: boolean, publication?: string): void {
    try {
      const notice = { title: task.title, body, scheduledAt, late, timeZone: task.schedule.timeZone };
      if (publication) this.options.notify(notice, publication);
      else this.options.notify(notice);
    }
    catch (error) { console.warn("[schedule] 通知未显示：", (error as Error).message); }
  }

  async close(): Promise<void> {
    this.started = false;
    clearTimeout(this.timer);
    for (const run of this.running.values()) run.controller.abort();
    await Promise.all([...this.running.values()].map(run => run.settled));
    this.closed = true;
    this.db?.close();
    this.db = undefined;
  }
}
