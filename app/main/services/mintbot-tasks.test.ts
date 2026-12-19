import { expect, it } from "vitest";
import { taskInstructionDates } from "./mintbot-tasks";

it("exposes recorded origin day without interpreting filenames or date words", () => {
  const instruction = "检查 明天计划.md 的标题\n  保留缩进";
  const task = {instruction, receivedDay:"2026-12-18"};
  const dates = taskInstructionDates(task)!;
  expect(JSON.parse(dates.split("\n")[1])).toEqual({requestDay:"2026-12-18"});
  expect(dates).not.toMatch(/2026-12-19|明天/);
  expect(task.instruction).toBe(instruction);
});

it("keeps separately dated requirements and follow-up distinct", () => {
  const parts = [{start:0,end:4,day:"2026-12-18"},{start:5,end:9,day:"2026-12-20"}];
  const dates = taskInstructionDates({receivedDay:"2026-12-18",instructionDays:parts,followUp:"今晚先给我摘要",followUpDay:"2026-12-21"})!;
  expect(JSON.parse(dates.split("\n")[1])).toEqual({requestParts:parts,followUpDay:"2026-12-21"});
  expect(taskInstructionDates({})).toBeUndefined();
});
