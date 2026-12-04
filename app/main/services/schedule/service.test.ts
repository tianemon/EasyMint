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

it("aborts the matching run on pause and records its actual outcome before resuming", async () => {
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
  expect(service.list()[0]).toMatchObject({ task: { state: "paused", nextAt: null }, runs: [{ state: "interrupted", result: null }] });
  expect(() => service.setState(task.id, task.revision, "resume")).toThrow("别处更新");
  expect(service.setState(task.id, paused.revision, "resume").nextAt).toBe(at + 3 * DAY);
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
