import { expect, it } from "vitest";
import { addressedSession, requestsFreshSession } from "./mintbot-agent-pool";

it("routes only the uniquely addressed chat, including overlapping and duplicate titles", () => {
  const chats = [{ title: "导出", sessionId: "a" }, { title: "导出排查", sessionId: "b" }];
  expect(addressedSession("发给导出排查：继续", chats)).toBe("b");
  expect(addressedSession("发给「导出」，请排查", chats)).toBe("a");
  expect(addressedSession("请新建一个会话，不要用当前会话", chats, "a")).toBeUndefined();
  expect(() => addressedSession("发给导出排查", [...chats, { title: "导出排查", sessionId: "c" }])).toThrow("多个会话");
  expect(() => addressedSession("发给「导出归档」", chats)).toThrow("完整标题");
  expect(requestsFreshSession("新开一个项目会话，不要沿用之前的")).toBe(true);
  expect(requestsFreshSession("不要新建会话，交给当前会话")).toBe(false);
  expect(addressedSession("把更新交给当前会话", chats, "b")).toBe("b");
});
