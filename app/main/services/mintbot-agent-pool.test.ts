import { expect, it } from "vitest";
import { addressedSession } from "./mintbot-agent-pool";

it("routes only the uniquely addressed chat, including overlapping and duplicate titles", () => {
  const chats = [{ title: "导出", sessionId: "a" }, { title: "导出排查", sessionId: "b" }];
  expect(addressedSession("发给导出排查：继续", chats)).toBe("b");
  expect(addressedSession("发给「导出」，请排查", chats)).toBe("a");
  expect(addressedSession("请新建一个会话，不要用当前会话", chats, "a")).toBeUndefined();
  expect(addressedSession("发给导出排查", [...chats, { title: "导出排查", sessionId: "c" }])).toBeUndefined();
  expect(addressedSession("把更新交给当前会话", chats, "b")).toBe("b");
});
