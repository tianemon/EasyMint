import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ScheduledRun, ScheduledSessionTarget, ScheduledTask, ScheduledTaskEntry } from "../../../shared/scheduled-tasks";
import { THINKING_ORDER } from "../../../shared/thinking-levels";
import { maskSecrets } from "../../utils/secret-mask";
import { sameProjectDirectory, type ProjectDirectory } from "../project-directory";
import { calendar } from "./calendar";

const scheduleInput = z.object({
  title: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(20_000),
  kind: z.enum(["reminder", "agent"]),
  schedule: z.object({
    repeat: z.enum(["once", "daily", "weekly"]),
    timeZone: z.string().min(1).max(100),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    date: z.string().regex(/^\d{4}-\d\d-\d\d$/).optional(),
    weekday: z.number().int().min(0).max(6).optional(),
  }).strict().refine(schedule => schedule.repeat !== "weekly" || schedule.weekday !== undefined, "每周任务需要指定星期。"),
  projectId: z.string().min(1).optional(),
  notification: z.enum(["important", "all", "none"]).default("important"),
  newSession: z.boolean().optional(),
  model: z.object({ provider: z.string().min(1), id: z.string().min(1) }).strict().optional(),
  thinking: z.enum(THINKING_ORDER).optional(),
}).strict();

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
  signal: AbortSignal;
  previous?: { at: number; text: string };
  started(): void;
}

export type RunScheduledChat = (task: ScheduledTask, run: ScheduledExecution) => Promise<ScheduledExecutionResult>;

type StoredTask = ScheduledTask & { workspace?: ProjectDirectory; sessionFile?: string };

interface SchedulerOptions {
  file: string;
  workspace: (projectId?: string, sessionTarget?: ScheduledSessionTarget) => ProjectDirectory;
  execute: (task: ScheduledTask, run: ScheduledExecution, target: () => ProjectDirectory, previousSession?: string) => Promise<ScheduledExecutionResult>;
  notify: (notice: { title: string; body: string; scheduledAt: number; timeZone: string; late: boolean }) => void;
  changed: () => void;
}

const DUE_GRACE = 60_000;

/** Single owner in the Electron main process. Claim a time slot and advance its plan in one transaction. */
export class ScheduledTasks {
  private db?: DatabaseSync;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private started = false;
  private sleeping = false;
  private running = new Map<string, { controller: AbortController; settled: Promise<void> }>();

  constructor(private options: SchedulerOptions) {}

  private get database(): DatabaseSync {
    if (this.db) return this.db;
    if (this.closed) throw new Error("定时任务服务已经关闭。");
    mkdirSync(path.dirname(this.options.file), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.options.file);
    try {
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

  private all(): StoredTask[] {
    return this.database.prepare("SELECT * FROM schedules ORDER BY rowid DESC").all().map(row => ({
      ...JSON.parse(row.definition as string), id: row.id, revision: row.revision,
      state: row.state, nextAt: row.next_at, sessionFile: row.session_file ?? undefined,
    } as StoredTask));
  }

  private view(task: StoredTask): ScheduledTask {
    const { workspace: _workspace, sessionFile: _sessionFile, ...view } = task;
    return view;
  }

  list(): ScheduledTaskEntry[] {
    const runs = this.database.prepare("SELECT id, scheduled_at AS scheduledAt, state, result FROM schedule_runs WHERE task_id = ? ORDER BY scheduled_at DESC LIMIT 15");
    return this.all().map(task => ({ task: this.view(task), runs: runs.all(task.id) as unknown as ScheduledRun[] }));
  }

  save(input: unknown, previous?: { id: string; revision: number }, origin?: ScheduledSessionTarget): ScheduledTask {
    const parsed = scheduleInput.parse(input);
    const nextAt = calendar(parsed.schedule).next(Date.now());
    if (nextAt === null) throw new Error("请选择未来的有效触发时间。");
    const old = previous && this.requireCurrent(previous.id, previous.revision);
    const sessionTarget = parsed.kind === "agent" ? old?.sessionTarget ?? origin : undefined;
    const target = parsed.newSession ? undefined : sessionTarget;
    if (target?.kind === "development") parsed.projectId = target.projectId;
    const workspace = parsed.kind === "agent" && target?.kind !== "mintbot" ? this.options.workspace(parsed.projectId, target) : undefined;
    const keepSession = old?.workspace && workspace && old.projectId === parsed.projectId &&
      sameProjectDirectory(old.workspace, workspace) && !parsed.newSession && !old.newSession &&
      old.model?.provider === parsed.model?.provider && old.model?.id === parsed.model?.id;
    const id = old?.id ?? randomUUID();
    const revision = old ? old.revision + 1 : 1;
    const state = old?.state === "paused" ? "paused" : "active";
    const definition = JSON.stringify({ ...parsed, workspace, sessionTarget });
    if (old) {
      this.database.prepare("UPDATE schedules SET revision = ?, state = ?, next_at = ?, definition = ?, session_file = ? WHERE id = ?")
        .run(revision, state, nextAt, definition, keepSession ? old.sessionFile ?? null : null, id);
      this.running.get(id)?.controller.abort();
    } else {
      this.database.prepare("INSERT INTO schedules VALUES (?, ?, ?, ?, ?, NULL)").run(id, revision, state, nextAt, definition);
    }
    this.options.changed();
    this.arm();
    return { ...parsed, sessionTarget, id, revision, state, nextAt };
  }

  setState(id: string, revision: number, action: "pause" | "resume" | "end"): ScheduledTask {
    const task = this.requireCurrent(id, revision);
    const state = action === "pause" ? "paused" : action === "resume" ? "active" : "ended";
    if (task.state === state) {
      if (action === "end") this.running.get(id)?.controller.abort();
      return this.view(task);
    }
    const nextAt = state === "active" ? calendar(task.schedule).next(Date.now()) : null;
    if (state === "active" && nextAt === null) throw new Error("这项计划的时间已过，请编辑触发时间。");
    this.database.prepare("UPDATE schedules SET revision = ?, state = ?, next_at = ? WHERE id = ?").run(revision + 1, state, nextAt, id);
    if (state !== "active") this.running.get(id)?.controller.abort();
    this.options.changed();
    this.arm();
    return { ...this.view(task), revision: revision + 1, state, nextAt };
  }

  runNow(id: string, revision: number): ScheduledTask {
    if (!this.started || this.closed || this.sleeping) throw new Error("定时任务当前不可执行。");
    const task = this.requireCurrent(id, revision);
    if (task.kind !== "agent") throw new Error("只有执行计划可以再次运行。");
    if (this.running.has(id)) return this.view(task);
    const run = { id: randomUUID(), at: Date.now() };
    const insert = this.database.prepare("INSERT OR IGNORE INTO schedule_runs (id,task_id,scheduled_at,state) VALUES (?,?,?,'queued')");
    // Two requests in the same clock millisecond still have distinct execution receipts.
    while (insert.run(run.id, id, run.at).changes === 0) run.at++;
    this.launch(task, run);
    return this.view(task);
  }

  private requireCurrent(id: string, revision: number) {
    const task = this.all().find(item => item.id === id);
    if (!task || task.revision !== revision) throw new Error("计划已在别处更新，请刷新后重试。");
    return task;
  }

  start(): void {
    if (this.started || this.closed) return;
    this.transaction(() => {
      this.database.prepare("UPDATE schedule_runs SET state = 'interrupted' WHERE state IN ('queued', 'running')").run();
      this.database.prepare("UPDATE schedules SET state = 'ended', revision = revision + 1 WHERE state = 'active' AND next_at IS NULL").run();
    });
    this.started = true;
    this.wake();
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
        if (task.state !== "active" || task.nextAt === null || task.nextAt > now || this.running.has(task.id)) continue;
        const recurrence = calendar(task.schedule);
        const at = recurrence.latest(now) ?? task.nextAt;
        const late = at < now && (recovering || now - task.nextAt >= DUE_GRACE);
        const run = { id: randomUUID(), at, nextAt: recurrence.next(now) };
        const claimed = this.transaction(() => {
          const added = this.database.prepare("INSERT OR IGNORE INTO schedule_runs (id,task_id,scheduled_at,state) VALUES (?,?,?,'queued')")
            .run(run.id, task.id, at);
          this.database.prepare("UPDATE schedules SET next_at = ? WHERE id = ?").run(run.nextAt, task.id);
          if (added.changes === 0 && run.nextAt === null) this.endOneOff(task);
          return added.changes !== 0;
        });
        if (!claimed) continue;
        if (task.kind === "reminder") {
          this.finish(task, run.id, "completed", { text: task.instructions });
          this.notify(task, task.instructions, at, late);
        } else if (late) {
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

  private launch(task: StoredTask, run: { id: string; at: number }): void {
    const controller = new AbortController();
    const settled = this.run(task, run, controller.signal).catch(error => console.warn("[schedule]", (error as Error).message));
    this.running.set(task.id, { controller, settled });
  }

  private async run(task: StoredTask, run: { id: string; at: number }, signal: AbortSignal): Promise<void> {
    let state: ScheduledRun["state"] = "completed";
    let result: ScheduledExecutionResult | undefined;
    try {
      // Register the run first, including when target resolution fails synchronously.
      await Promise.resolve();
      signal.throwIfAborted();
      this.options.changed();
      const workspace = () => {
        signal.throwIfAborted();
        const current = this.options.workspace(task.projectId, task.newSession ? undefined : task.sessionTarget);
        if (!task.workspace || !sameProjectDirectory(task.workspace, current)) throw new Error("目标项目目录已变化，请重新保存定时计划。");
        return current;
      };
      const previous = task.sessionTarget?.kind === "mintbot" && !task.newSession
        ? this.database.prepare("SELECT scheduled_at AS at, result AS text FROM schedule_runs WHERE task_id = ? AND state = 'completed' AND result IS NOT NULL ORDER BY scheduled_at DESC LIMIT 1").get(task.id)
        : undefined;
      result = await this.options.execute(this.view(task), {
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
    } catch (error) {
      state = signal.aborted ? "interrupted" : "failed";
      result = signal.aborted ? undefined : { text: maskSecrets((error as Error).message) };
    } finally {
      this.running.delete(task.id);
      this.finish(task, run.id, state, result);
      this.arm();
    }
    if (state === "interrupted" || task.notification === "none" || result?.presentedInChat) return;
    if (result && (state === "failed" || task.notification === "all" || result.important)) {
      this.notify(task, result.text, run.at, false);
    }
  }

  private endOneOff(task: StoredTask): void {
    this.database.prepare("UPDATE schedules SET state = 'ended', revision = revision + 1 WHERE id = ? AND revision = ? AND state = 'active' AND next_at IS NULL")
      .run(task.id, task.revision);
  }

  private finish(task: StoredTask, runId: string, state: ScheduledRun["state"], result?: ScheduledExecutionResult): void {
    this.transaction(() => {
      this.database.prepare("UPDATE schedule_runs SET state = ?, result = ? WHERE id = ?").run(state, result?.text ?? null, runId);
      if (result?.sessionFile && !task.newSession) {
        this.database.prepare("UPDATE schedules SET session_file = ? WHERE id = ? AND revision = ?").run(result.sessionFile, task.id, task.revision);
      }
      if (task.schedule.repeat === "once") this.endOneOff(task);
    });
    this.options.changed();
  }

  private notify(task: ScheduledTask, body: string, scheduledAt: number, late: boolean): void {
    try { this.options.notify({ title: task.title, body, scheduledAt, late, timeZone: task.schedule.timeZone }); }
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
