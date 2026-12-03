import { expect, it } from "vitest";
import { getSessionManagerClass } from "../pi-sdk";
import { completedMemoryRounds } from "./source";

it("applies the current branch and context edits, retaining pending turns across compression", async () => {
  const SM = await getSessionManagerClass();
  const log = SM.inMemory();
  const user = log.appendMessage({ role: "user", content: "原要求", timestamp: 1 });
  const answer = log.appendMessage({
    role: "assistant", content: [{ type: "text", text: "结论" }], stopReason: "stop", timestamp: 2,
  } as never);
  log.appendCompaction("压缩", answer, 100);
  log.appendContextEdit(user, { content: "更正后的要求" });
  const [round] = await completedMemoryRounds(log.getEntries());
  expect(round).toMatchObject({ user: "更正后的要求", assistant: "结论", messageEntryIds: [user, answer] });
  log.appendContextEdit(answer, null);
  expect(await completedMemoryRounds(log.getEntries())).toEqual([]);
});

it("only collects final answers to actual turns", async () => {
  const SM = await getSessionManagerClass();
  const log = SM.inMemory();
  log.appendMessage({ role: "user", content: "用户输入", timestamp: 1 });
  log.appendMessage({ role: "assistant", content: [{ type: "text", text: "工具中间进度" }], stopReason: "toolUse", timestamp: 2 } as never);
  expect(await completedMemoryRounds(log.getEntries())).toEqual([]);
  log.appendMessage({ role: "assistant", content: [{ type: "text", text: "已取消的答案" }], stopReason: "aborted", timestamp: 3 } as never);
  expect(await completedMemoryRounds(log.getEntries())).toEqual([]);
});

it("keeps MiBo user rounds separate from host acknowledgements and task reviews", async () => {
  const SM = await getSessionManagerClass();
  const log = SM.inMemory();
  const assistant = (text: string, stopReason: "toolUse" | "stop", timestamp: number) =>
    log.appendMessage({ role: "assistant", content: [{ type: "text", text }], stopReason, timestamp } as never);
  log.appendCustomEntry("mintbot-input", "first");
  log.appendMessage({ role: "user", content: "查一下更新记录", timestamp: 1 });
  assistant("安排查询", "toolUse", 2);
  log.appendCustomMessageEntry("mintbot-ack", "我去查。", true);
  log.appendCustomEntry("mintbot-input-end", "first");
  log.appendCustomEntry("mintbot-event-start", "report");
  assistant("后台审查模型草稿", "stop", 3);
  log.appendCustomEntry("mintbot-event-end", "report");
  log.appendCustomEntry("mintbot-input", "second");
  const user = log.appendMessage({ role: "user", content: "以后文档统一用中文", timestamp: 4 });
  const answer = assistant("以后文档统一用中文。", "stop", 5);
  log.appendCustomEntry("mintbot-input-end", "second");
  expect(await completedMemoryRounds(log.getEntries(), true)).toMatchObject([
    { user: "以后文档统一用中文", assistant: "以后文档统一用中文。", messageEntryIds: [user, answer] },
  ]);
});
