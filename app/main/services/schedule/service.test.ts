import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import type { ScheduledTaskInput } from "../../../shared/scheduled-tasks";
import { calendar } from "./calendar";
import { ScheduledTasks } from "./service";

const DAY = 86_400_000;
const at = Date.parse("2026-12-06T01:00:00Z");
const reminder: ScheduledTaskInput = {
  title: "发布检查", instructions: "检查发版状态", kind: "reminder",
  schedule: { repeat: "daily", time: "09:00", timeZone: "Asia/Shanghai" },
};
const agent = (extra: Partial<ScheduledTaskInput> = {}): ScheduledTaskInput => ({ ...reminder, kind: "agent", ...extra });
const roots: string[] = [];
const services: ScheduledTasks[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.close();
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(at - 1_000);
  const root = mkdtempSync(path.join(os.tmpdir(), "em-schedule-"));
  roots.push(root);
  const file = path.join(root, "schedules.sqlite");
  const notify = vi.fn();
  const changed = vi.fn();
  const workspace = vi.fn(() => ({ cwd: root, directoryId: "fixture-id" }));
  const execute = vi.fn<ConstructorParameters<typeof ScheduledTasks>[0]["execute"]>(async (_task, run, target) => {
    target();
    run.started();
    return { text: "Agent 的完整回复", sessionFile: "session.jsonl" };
  });
  const open = () => {
    const service = new ScheduledTasks({ file, notify, changed, workspace, execute });
    services.push(service);
    service.start();
    return service;
  };
  return { file, notify, changed, workspace, execute, open };
}

it("uses local scheduled time through daylight-saving gaps and repeated hours", () => {
  const rule = calendar({ timeZone: "America/New_York", repeat: "weekly", weekday: 0, time: "02:30" });
  expect(rule.next(Date.parse("2026-03-07T12:00:00Z"))).toBe(Date.parse("2026-03-15T06:30:00Z"));
  const overlap = calendar({ timeZone: "America/New_York", repeat: "daily", time: "01:30" });
  expect(overlap.next(Date.parse("2026-11-01T00:00:00Z"))).toBe(Date.parse("2026-11-01T05:30:00Z"));
  expect(overlap.next(Date.parse("2026-11-01T05:30:00Z"))).toBe(Date.parse("2026-11-02T06:30:00Z"));
  expect(() => calendar({ repeat: "once", date: "2026-03-08", time: "02:30", timeZone: "America/New_York" }).next(0)).toThrow("没有这个时刻");
});

it("does not drift or backfill an interval reminder across pause and restart", async () => {
  const f = setup();
  f.execute.mockImplementation(async (task, run) => {
    run.started();
    return { text: task.instructions, presentedInChat: true };
  });
  const service = f.open();
  const origin = { kind: "mintbot", generation: "fixture", requestId: "original" } as const;
  const base = Date.now();
  const plan = service.createForBot({ ...reminder, reminderDelivery: "notification",
    schedule: { repeat: "interval", intervalMinutes: 1, timeZone: "Asia/Shanghai" } }, origin, "create-interval");
  expect(plan.nextAt).toBe(base + 60_000);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.notify).toHaveBeenCalledTimes(1);
  const renamed = service.patch(plan.id, { title: "改标题" }, "fixture", plan.revision).task;
  expect(renamed.nextAt).toBe(base + 120_000);
  const paused = service.setState(plan.id, renamed.revision, "pause", "fixture");
  await service.close();
  vi.setSystemTime(base + 195_000);
  const reopened = f.open();
  expect(reopened.list("fixture")[0].task.schedule.intervalAnchor).toBe(base);
  const resumed = reopened.setState(plan.id, paused.revision, "resume", "fixture");
  expect(resumed.nextAt).toBe(base + 240_000);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(f.notify).toHaveBeenCalledTimes(2);
  const changed = reopened.patch(plan.id, { schedule: { intervalMinutes: 2 } }, "fixture", resumed.revision).task;
  expect(changed.nextAt).toBe(base + 360_000);
  expect(() => reopened.patch(plan.id, { schedule: { intervalMinutes: 0.5 } }, "fixture")).toThrow();
});

it("shares identical results across old and new runs while preserving the comparison history", async () => {
  const f = setup();
  const db = new DatabaseSync(f.file);
  db.exec(`CREATE TABLE schedules (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL, next_at INTEGER,
    definition TEXT NOT NULL, session_file TEXT
  );
  CREATE TABLE schedule_runs (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES schedules(id),
    scheduled_at INTEGER NOT NULL, state TEXT NOT NULL, result TEXT,
    UNIQUE(task_id, scheduled_at)
  )`);
  const definition = { ...agent(), sessionTarget: { kind: "mintbot", generation: "fixture", requestId: "original" } };
  const body = "核对了已知来源，当前版本仍保持原样。".repeat(24);
  db.prepare("INSERT INTO schedules VALUES (?, ?, ?, NULL, ?, NULL)").run("legacy", 1, "ended", JSON.stringify(definition));
  const insert = db.prepare("INSERT INTO schedule_runs VALUES (?, 'legacy', ?, 'completed', ?)");
  insert.run("first", at - 2 * DAY, body);
  insert.run("second", at - DAY, body);
  db.close();

  const service = f.open();
  expect(service.read("legacy", "fixture")?.runs.map(run => run.result)).toEqual([body, body]);
  f.execute.mockImplementation(async (_task, run) => {
    expect(run.previous).toEqual({ at: at - DAY, text: body });
    run.started();
    return { text: body };
  });
  service.runNow("legacy", undefined, "fixture");
  await vi.advanceTimersByTimeAsync(0);
  await service.close();
  const restarted = f.open();
  expect(restarted.read("legacy", "fixture")?.runs.map(run => run.result)).toEqual([body, body, body]);
  const stored = new DatabaseSync(f.file);
  expect(stored.prepare("SELECT body FROM schedule_result_bodies").all()).toEqual([{ body }]);
  expect(stored.prepare("SELECT count(*) AS copies FROM schedule_runs WHERE result IS NULL AND result_body_id IS NOT NULL").get())
    .toEqual({ copies: 3 });
  stored.close();
});

it("claims a due reminder once across wake and restart, without invoking a model", async () => {
  const f = setup();
  const first = f.open();
  const task = first.save({ ...reminder, schedule: { ...reminder.schedule, repeat: "once", date: "2026-12-06" } });
  expect(task.nextAt).toBe(at);
  await vi.advanceTimersByTimeAsync(1_000);
  first.wake();
  await first.close();
  const rest = f.open();
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.notify).toHaveBeenCalledExactlyOnceWith({ title: "发布检查", body: "检查发版状态", late: false, scheduledAt: at, timeZone: "Asia/Shanghai" });
  expect(rest.list()[0]).toMatchObject({ task: { id: task.id, state: "ended", nextAt: null }, runs: [{ scheduledAt: at, state: "completed" }] });
});

it("checks the saved origin again before an agent run or a direct reminder", async () => {
  const f = setup();
  let allowed = true;
  const origin = { kind: "mintbot", generation: "fixture", requestId: "device-request" } as const;
  const service = new ScheduledTasks({ ...f, owner: "mibo", interruption: source =>
    allowed || source?.requestId !== origin.requestId ? undefined : "设备权限已撤销。" });
  services.push(service);
  const plan = service.createForBot(agent(), origin, "agent-operation");
  const notice = service.createForBot(reminder, origin, "notification-operation");
  service.start();
  allowed = false;
  await vi.advanceTimersByTimeAsync(1000);
  expect(service.read(plan.id, origin.generation)?.runs).toMatchObject([{ state: "interrupted", result: "设备权限已撤销。" }]);
  expect(service.read(notice.id, origin.generation)?.runs).toMatchObject([{ state: "interrupted", result: "设备权限已撤销。" }]);
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.notify).not.toHaveBeenCalled();
});

it.each(["all", "none"] as const)("publishes a fixed MiBo reminder before optional notification (%s)", async notification => {
  const f = setup();
  const service = f.open();
  const origin = { kind: "mintbot", generation: "fixture", requestId: "original" } as const;
  const task = service.createForBot({ ...reminder, reminderDelivery: "notification", notification }, origin, "fixed");
  const published: string[] = [];
  f.execute.mockImplementation(async (task, run) => {
    expect(task.sessionTarget).toEqual(origin);
    expect(f.notify).not.toHaveBeenCalled();
    run.started();
    published.push(run.id);
    return { text: task.instructions, presentedInChat: true };
  });
  f.notify.mockImplementation((_notice, publication) => {
    expect(service.read(task.id, origin.generation)?.runs).toMatchObject([{ state: "completed" }]);
    expect(publication).toBe("fixture/schedule/" + published[0]);
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(published).toHaveLength(1);
  expect(f.notify).toHaveBeenCalledTimes(notification === "none" ? 0 : 1);
  expect(f.workspace).not.toHaveBeenCalled();
});

it("retrieves an exact schedule run only for its owning plan and conversation generation", async () => {
  const f=setup();
  const open=f.open();
  const origin={kind:"mintbot",generation:"fixture",requestId:"original"} as const;
  const task=open.createForBot({...reminder,schedule:{...reminder.schedule,repeat:"once",date:"2026-12-06"}},origin,"read-exact");
  const other=open.createForBot({...reminder,schedule:{...reminder.schedule,repeat:"once",date:"2026-12-06"}},origin,"other");
  const database=new DatabaseSync(f.file);
  database.prepare("INSERT INTO schedule_runs (id,task_id,scheduled_at,state) VALUES (?,?,?,'running')").run("exact-run",task.id,at);
  database.close();
  expect(open.readRun(task.id,"exact-run",origin.generation)).toMatchObject({id:"exact-run",state:"running"});
  expect(open.readRun(other.id,"exact-run",origin.generation)).toBeUndefined();
  expect(open.readRun(task.id,"exact-run","other-generation")).toBeUndefined();
  await open.close();
});

it("recovers a fixed reminder with the same run ID after a lost scheduler receipt", async () => {
  const f = setup();
  const open = f.open();
  const origin = { kind: "mintbot", generation: "fixture", requestId: "original" } as const;
  const task = open.createForBot({ ...reminder, reminderDelivery: "notification",
    schedule: { ...reminder.schedule, repeat: "once", date: "2026-12-06" } }, origin, "recovery");
  await open.close();
  const database = new DatabaseSync(f.file);
  database.prepare("UPDATE schedules SET next_at = NULL WHERE id = ?").run(task.id);
  database.prepare("INSERT INTO schedule_runs (id,task_id,scheduled_at,state) VALUES (?,?,?,'running')").run("original-run", task.id, at);
  database.close();
  f.execute.mockImplementation(async (task, run) => {
    expect(run.id).toBe("original-run");
    run.started();
    return { text: task.instructions, presentedInChat: true };
  });
  vi.setSystemTime(at + 500);
  const restart = f.open();
  await vi.advanceTimersByTimeAsync(0);
  expect(restart.read(task.id, origin.generation)?.runs).toMatchObject([{ id: "original-run", state: "completed" }]);
  await restart.close();
  f.open();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.notify).toHaveBeenCalledOnce();
});

it("does not notify or report delivery when the fixed MiBo chat write fails", async () => {
  const f = setup();
  const service = f.open();
  const origin = { kind: "mintbot", generation: "fixture", requestId: "original" } as const;
  const task = service.createForBot({ ...reminder, reminderDelivery: "notification" }, origin, "failure");
  f.execute.mockRejectedValueOnce(new Error("原 MiBo 对话记录不可写。"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(service.read(task.id, origin.generation)?.runs).toMatchObject([{ state: "failed", result: "原 MiBo 对话记录不可写。" }]);
  expect(f.notify).not.toHaveBeenCalled();
});

it("recovers only the latest missed reminder, records missed executions and advances the schedule", async () => {
  const f = setup();
  const before = f.open();
  const reminderTask = before.save(reminder);
  const execution = before.save(agent());
  await before.close();
  vi.setSystemTime(at + 2 * DAY + 500);
  const after = f.open();
  after.wake();
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ late: true, scheduledAt: at + 2 * DAY }));
  expect(after.list()).toMatchObject([
    { task: { id: execution.id, nextAt: at + 3 * DAY }, runs: [{ scheduledAt: at + 2 * DAY, state: "missed" }] },
    { task: { id: reminderTask.id, nextAt: at + 3 * DAY }, runs: [{ scheduledAt: at + 2 * DAY, state: "completed" }] },
  ]);
});

it("hands a late MiBo reminder to its conversation and falls back to a desktop reminder if it was not delivered", async () => {
  const f = setup();
  const before = f.open();
  const origin = { kind: "mintbot", generation: "fixture", requestId: "reminder-request" } as const;
  const reminderTask = before.save(reminder, undefined, origin);
  await before.close();
  f.execute.mockImplementation(async (task, run) => {
    expect(task.sessionTarget).toEqual(origin);
    expect(run.late).toBe(true);
    run.started();
    return { text: "本轮未发布提醒。" };
  });
  vi.setSystemTime(at + 2 * DAY + 500);
  const after = f.open();
  await vi.advanceTimersByTimeAsync(0);
  after.wake();
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.workspace).not.toHaveBeenCalled();
  expect(f.notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: reminder.instructions, late: true, scheduledAt: at + 2 * DAY }));
  expect(after.list()[0]).toMatchObject({
    task: { id: reminderTask.id, nextAt: at + 3 * DAY },
    runs: [{ scheduledAt: at + 2 * DAY, state: "failed", result: "本次提醒没有送入 MiBo 对话。" }],
  });
});

it("reuses the plan's own session, keeps separate sessions on request, and applies notification settings", async () => {
  const f = setup();
  const service = f.open();
  const reused = service.save(agent({ notification: "all" }));
  const isolated = service.save(agent({ newSession: true }));
  await vi.advanceTimersByTimeAsync(1_000 + DAY);
  const previous = (id: string) => f.execute.mock.calls.filter(([task]) => task.id === id).map(([, , , old]) => old);
  expect(previous(reused.id)).toEqual([undefined, "session.jsonl"]);
  expect(previous(isolated.id)).toEqual([undefined, undefined]);
  expect(f.notify).toHaveBeenCalledTimes(2);
  expect(service.list().flatMap(entry => entry.runs.map(run => run.result))).toEqual(Array(4).fill("Agent 的完整回复"));
});

it("keeps the session received from a running execution when its next time is edited", async () => {
  const f = setup();
  const service = f.open();
  let finish!: () => void;
  f.execute.mockImplementationOnce(async (_task, run) => new Promise(resolve => {
    run.started();
    finish = () => resolve({ text: "已经完成", sessionFile: "first-execution.jsonl" });
  }));
  const plan = service.save(agent());
  await vi.advanceTimersByTimeAsync(1_000);
  const updated = service.save(agent({ schedule: { ...reminder.schedule, time: "10:00" } }), plan);
  expect(service.list()[0].runs[0].state).toBe("running");
  finish();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(updated.nextAt! - Date.now());
  expect(f.execute.mock.calls.map(([, , , file]) => file)).toEqual([undefined, "first-execution.jsonl"]);
});

it("pauses future triggers while preserving the active run, which can be stopped by run ID", async () => {
  const f = setup();
  f.execute.mockImplementation(async (_task, run) => new Promise(resolve => {
    run.started();
    run.signal.addEventListener("abort", () => resolve({ text: "旧结果", important: true }), { once: true });
  }));
  const service = f.open();
  const task = service.save(agent({ notification: "all" }));
  await vi.advanceTimersByTimeAsync(1_000);
  const paused = service.setState(task.id, task.revision, "pause");
  await vi.advanceTimersByTimeAsync(2 * DAY);
  expect(f.execute).toHaveBeenCalledTimes(1);
  expect(f.notify).not.toHaveBeenCalled();
  expect(service.list()[0]).toMatchObject({ task: { state: "paused", nextAt: null }, runs: [{ state: "running", result: null }] });
  const runId = service.list()[0].runs[0].id;
  expect(service.stopRun(runId)).toMatchObject({ stopRequested: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(service.list()[0].runs[0]).toMatchObject({ state: "interrupted", result: null });
  expect(() => service.setState(task.id, task.revision, "resume")).toThrow("当前版本");
  expect(service.setState(task.id, paused.revision, "resume").nextAt).toBe(at + 3 * DAY);
});

it("withdraws a queued run on plan cancellation without cancelling a different plan", async () => {
  const f = setup();
  f.execute.mockImplementation(async (_task, run) => new Promise(resolve => {
    run.signal.addEventListener("abort", () => resolve({ text: "未执行" }), { once: true });
  }));
  const service = f.open();
  const queued = service.save(agent());
  const other = service.save(agent());
  await vi.advanceTimersByTimeAsync(1_000);
  expect(service.list().find(entry => entry.task.id === queued.id)?.runs[0].state).toBe("queued");
  service.setState(queued.id, undefined, "end");
  await vi.advanceTimersByTimeAsync(0);
  expect(service.list().find(entry => entry.task.id === queued.id)).toMatchObject({ task: { state: "ended" }, runs: [{ state: "interrupted" }] });
  expect(service.list().find(entry => entry.task.id === other.id)?.runs[0].state).toBe("queued");
});

it.each([false, true])("refreshes a queued one-off in the same slot unless the plan is cancelled while it drains (%s)", async cancel => {
  const f = setup();
  const service = f.open();
  const origin = { kind: "mintbot", generation: "fixture", requestId: "reminder-request" } as const;
  const plan = service.createForBot({ ...reminder, schedule: { ...reminder.schedule, repeat: "once", date: "2026-12-06" } }, origin, "create");
  f.execute.mockImplementation(async (task, run) => {
    run.started();
    return { text: task.instructions, presentedInChat: true };
  });
  f.execute.mockImplementationOnce(async (_task, run) => new Promise(resolve => {
    run.signal.addEventListener("abort", () => resolve({ text: "尚未开始", interrupted: true }), { once: true });
  }));
  await vi.advanceTimersByTimeAsync(1_000);
  const runId = service.list()[0].runs[0].id;
  expect(service.list()[0].runs[0].state).toBe("queued");
  service.patch(plan.id, { instructions: "只检查正式版" }, origin.generation);
  if (cancel) service.setState(plan.id, undefined, "end", origin.generation);
  await vi.advanceTimersByTimeAsync(0);
  expect(service.list()[0].runs).toMatchObject([cancel
    ? { id: runId, scheduledAt: at, state: "interrupted" }
    : { id: runId, scheduledAt: at, state: "completed", result: "只检查正式版" }]);
  expect(f.execute).toHaveBeenCalledTimes(cancel ? 1 : 2);
});

it("stops one execution without ending or moving its recurring plan", async () => {
  const f = setup();
  f.execute.mockImplementationOnce(async (_task, run) => new Promise(resolve => {
    run.started();
    run.signal.addEventListener("abort", () => resolve({ text: "已中断" }), { once: true });
  }));
  const service = f.open();
  service.save(agent());
  await vi.advanceTimersByTimeAsync(1_000);
  service.stopRun(service.list()[0].runs[0].id);
  await vi.advanceTimersByTimeAsync(0);
  expect(service.list()[0]).toMatchObject({ task: { state: "active", nextAt: at + DAY }, runs: [{ state: "interrupted" }] });
  await vi.advanceTimersByTimeAsync(DAY);
  expect(f.execute).toHaveBeenCalledTimes(2);
});

it("reuses a retried creation call and patches a known plan without claiming a past time or another owner's plan", () => {
  const f = setup();
  const service = f.open();
  const origin = { kind: "mintbot", generation: "current", requestId: "request" } as const;
  const original = service.createForBot(reminder, origin, "tool-call");
  expect(service.createForBot(reminder, origin, "tool-call").id).toBe(original.id);
  expect(service.list()).toHaveLength(1);
  expect(() => service.patch(original.id, { schedule: { time: "16:00" } }, "different")).toThrow("找不到此定时计划");
  const { task } = service.patch(original.id, { schedule: { time: "16:00" } }, origin.generation);
  expect(task).toMatchObject({ id: original.id, revision: 2, schedule: { time: "16:00", repeat: "daily", timeZone: "Asia/Shanghai" } });
  const ended = service.setState(task.id, task.revision, "end");
  expect(service.patch(task.id, { title: "改个标题" }, origin.generation, ended.revision).task).toMatchObject({ state: "ended", nextAt: null });
});

it("runs an ended one-off again without changing its schedule, including within the same clock tick", async () => {
  const f = setup();
  const service = f.open();
  const input = agent({ schedule: { ...reminder.schedule, repeat: "once", date: "2026-12-06" } });
  service.save(input);
  await vi.advanceTimersByTimeAsync(1_000);
  const { task, runs: [first] } = service.list()[0];
  service.runNow(task.id, task.revision);
  await vi.advanceTimersByTimeAsync(0);
  expect(service.list()[0]).toMatchObject({ task: { state: "ended", nextAt: null }, runs: [{ state: "completed" }, { id: first.id }] });
  expect(f.execute.mock.calls.map(([, , , session]) => session)).toEqual([undefined, "session.jsonl"]);
});

it("retains the MiBo owner and development target across edits and restart", async () => {
  const f = setup();
  const service = f.open();
  const origin = { kind: "mintbot", generation: "current", requestId: "origin" } as const;
  const target = { kind: "development", projectId: "project-b", sessionId: "session-b", cwd: "/fixture/b" } as const;
  const plan = service.createForBot(agent(), origin, "create", target);
  const updated = service.patch(plan.id, { instructions: "只核对本次导出。" }, origin.generation).task;
  const { id, revision, state: _state, nextAt: _nextAt, sessionTarget: _target, ...input } = updated;
  service.save({ ...input, title: "核对导出" }, { id, revision });
  await service.close();
  const reopened = f.open();
  expect(reopened.list("different")).toEqual([]);
  expect(() => reopened.runNow(plan.id, undefined, "different")).toThrow("找不到此定时计划");
  expect(reopened.read(plan.id, origin.generation)?.task).toMatchObject({ title: "核对导出", sessionTarget: target });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(f.execute).toHaveBeenCalledOnce();
  expect(f.execute.mock.calls[0]?.[0]).toMatchObject({ sessionTarget: target, instructions: "只核对本次导出。" });
  expect(reopened.read(plan.id, origin.generation)?.runs[0]).toMatchObject({ state: "completed" });
});

it("returns the same run for a retried tool invocation after that run completed", async () => {
  const f = setup();
  const service = f.open();
  const origin = { kind: "mintbot", generation: "current", requestId: "origin" } as const;
  const plan = service.createForBot(agent(), origin, "create");
  const run = service.runNow(plan.id, undefined, origin.generation, "run-invocation");
  await vi.advanceTimersByTimeAsync(0);
  expect(service.runNow(plan.id, undefined, origin.generation, "run-invocation").runId).toBe(run.runId);
  expect(f.execute).toHaveBeenCalledOnce();
});

it("flags a changed project directory before work and does not replay an interrupted run", async () => {
  const f = setup();
  const first = f.open();
  const task = first.save(agent({ projectId: "project" }));
  f.workspace.mockReturnValue({ cwd: "/different", directoryId: "new" });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(first.list()[0].runs[0]).toMatchObject({ state: "failed", result: expect.stringContaining("目标项目目录已变化") });
  await first.close();
  // Simulate an unclean shutdown after the atomic insertion, before finishing the run.
  const db = new DatabaseSync(f.file);
  db.prepare("UPDATE schedule_runs SET state='running' WHERE task_id=?").run(task.id);
  db.close();
  const restored = f.open();
  expect(restored.list()[0].runs[0].state).toBe("interrupted");
  expect(f.execute).toHaveBeenCalledTimes(1);
});

it("lists every owned schedule and selects its history by count, interval or run ID",async()=>{
  vi.doMock("electron",()=>({app:{},ipcMain:{},BrowserWindow:{}}));
  const {createAssistantScheduleReadTool}=await import("./tool");
  const f=setup(), service=f.open();
  const origin={kind:"mintbot",generation:"fixture",requestId:"source"} as const;
  const plan=service.createForBot({...reminder,schedule:{repeat:"interval",intervalMinutes:1,timeZone:"Asia/Shanghai"}},origin,"repeat");
  await vi.advanceTimersByTimeAsync(4*60_000);
  for(let i=0;i<16;i++)service.createForBot({...reminder,title:"清单 "+i},origin,"other-"+i);
  const tool=await createAssistantScheduleReadTool(service,origin.generation);
  const read=async(params:object)=>{
    const result=await tool.execute("read",params,undefined,undefined,{} as never);
    return JSON.parse((result.content[0] as {text:string}).text);
  };
  const id=plan.id;
  expect(await read({})).toHaveLength(17);
  expect(await read({query:"清单"})).toHaveLength(16);
  expect(await read({id})).toMatchObject({hasMore:true,runs:[expect.anything(),expect.anything(),expect.anything()]});
  const {runs}=await read({id,all:true});
  expect(runs).toHaveLength(4);
  expect((await read({id,limit:1})).runs).toEqual(runs.slice(0,1));
  expect((await read({id,runId:runs[3].id})).runs).toEqual([runs[3]]);
  expect((await read({id,from:new Date(runs[3].scheduledAt).toISOString(),until:new Date(runs[1].scheduledAt).toISOString()})).runs).toEqual(runs.slice(2));
  expect(service.readRuns(id,"foreign",{})).toBeUndefined();
});

it("keeps a MiBo destination fixed on partial edits, replacement saves and restarts",async()=>{
 const f=setup(),s=f.open();
 const origin={kind:"mintbot" as const,generation:"gen",requestId:"req",agentSessionId:"original"};
 const input=agent({newSession:false});
 const plan=s.createForBot(input,origin,"p");
 for(const change of [{target:{sessionId:"other"}},{sessionTarget:{...origin,agentSessionId:"other"}},{newSession:true}]){
  expect(()=>s.patch(plan.id,change,"gen",plan.revision)).toThrow();
 }
 expect(()=>s.save({...input,newSession:true},plan)).toThrow();
 expect(()=>s.save(input,plan,{...origin,agentSessionId:"other"})).toThrow();
 expect(s.read(plan.id,"gen")?.task).toEqual(plan);
 const edit=s.patch(plan.id,{title:"新标题",instructions:"新工作",schedule:{time:"14:30"}},"gen",plan.revision);
 await s.close();
 expect(f.open().read(plan.id,"gen")?.task).toMatchObject({title:"新标题",instructions:"新工作",sessionTarget:origin,revision:edit.task.revision});
});

it("keeps the 1.11.1 MiBo workspace after edit and restart, separate from new plans", async () => {
  const f = setup();
  const origin = { kind: "mintbot", generation: "current", requestId: "origin" } as const;
  const input = agent({ newSession: true });
  // 1.11.1 wrote the same bound workspace as the desktop independent runner.
  const old = f.open();
  const legacy = old.createForBot(input, origin, "old");
  await old.close();
  const service = new ScheduledTasks({ ...f, owner: "mibo" });
  services.push(service);
  service.save({ ...input, title: "旧计划改名" }, legacy);
  const fresh = service.createForBot(input, origin, "fresh");
  await service.close();
  f.execute.mockImplementation(async (task, run, validate) => {
    if (!task.sessionTarget) validate();
    run.started();
    return { text: "secret: false" };
  });
  const reopened = new ScheduledTasks({ ...f, owner: "mibo" });
  services.push(reopened);
  reopened.start();
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.execute.mock.calls.find(([t]) => t.id === legacy.id)?.[0]).toMatchObject({ sessionTarget: undefined });
  expect(f.execute.mock.calls.find(([t]) => t.id === fresh.id)?.[0].sessionTarget).toEqual(origin);
  expect(reopened.read(legacy.id, origin.generation)?.runs[0]).toMatchObject({ state: "completed", result: "secret: false" });
  f.workspace.mockReturnValue({ cwd: "/changed", directoryId: "different" });
  await vi.advanceTimersByTimeAsync(DAY);
  expect(reopened.read(legacy.id, origin.generation)?.runs[0]).toMatchObject({ state: "failed", result: expect.stringContaining("目录已变化") });
  expect(reopened.read(fresh.id, origin.generation)?.runs[0].state).toBe("completed");
});
