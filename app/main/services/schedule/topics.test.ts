import { expect, it } from "vitest";
import type { ScheduledTaskEntry } from "../../../shared/scheduled-tasks";
import { scheduledTopic } from "./topics";

it("uses one stable virtual topic and mirrors schedule state without exposing execution content", () => {
  const task: ScheduledTaskEntry["task"] = {
    id: "fixture", title: "关灯提醒", instructions: "private instructions", kind: "reminder",
    revision: 1, state: "active", schedule: { repeat: "once", date: "2026-12-09", time: "20:00", timeZone: "Asia/Shanghai" },
    nextAt: 1796817600000,
  };
  const createdAt = 1796783188000;
  const starting = scheduledTopic({ task, runs: [], createdAt });
  expect(starting).toMatchObject({ id: task.id, scheduleId: task.id, state: "waiting", updatedAt: createdAt });
  expect(starting.summary).toContain("下次");
  const stopped = scheduledTopic({ task: { ...task, state: "paused", nextAt: null }, runs: [] });
  expect(stopped.summary).toContain("已暂停");
  const finished = scheduledTopic({ task: { ...task, state: "ended", nextAt: null }, runs: [
    { id: "run", scheduledAt: task.nextAt!, state: "completed", result: "private result" },
  ] });
  expect(finished).toMatchObject({ id: task.id, state: "completed", progress: [{ id: "run", text: "已完成" }] });
  expect(JSON.stringify(finished)).not.toContain("private");
});
