import { expect, it } from "vitest";
import { ChatMessageQueue } from "./chat-message-queue";

const draft = (text: string) => ({ text, prompt: text, attaches: [] });

it("uses message identity for editing and deletion and reserves the remaining entries in order", () => {
  const queue = new ChatMessageQueue();
  const first = queue.add("chat", "/project", draft("same text"));
  const second = queue.add("chat", "/project", draft("same text"));
  const third = queue.add("chat", "/project", draft("third"));
  queue.add("elsewhere", "/project", draft("separate"));

  expect(queue.take("chat", second.id)).toBe(second);
  expect(queue.take("chat", second.id)).toBeUndefined();
  expect(queue.reserve("chat")).toBe(first);
  expect(queue.reserve("chat", third.id)).toBeUndefined();
  expect(queue.settle("chat", first, false)).toBe(true);
  expect(queue.list("chat").map(item => item.id)).toEqual([first.id, third.id]);

  expect(queue.reserve("chat")).toBe(first);
  expect(queue.settle("chat", first, true)).toBe(true);
  expect(queue.reserve("chat")).toBe(third);
  expect(queue.list("elsewhere").map(item => item.text)).toEqual(["separate"]);
});

it("prevents a stopped dispatch from consuming or restoring items in a later queue", () => {
  const queue = new ChatMessageQueue();
  const stopped = queue.add("chat", "/project", draft("old"));
  expect(queue.reserve("chat")).toBe(stopped);
  expect(queue.clear("chat")).toEqual(["old"]);
  const next = queue.add("chat", "/project", draft("new"));
  expect(queue.reserve("chat")).toBe(next);
  expect(queue.settle("chat", stopped, true)).toBe(false);
  expect(queue.owns("chat", next)).toBe(true);
  expect(queue.settle("chat", next, false)).toBe(true);
  expect(queue.list("chat").map(item => item.id)).toEqual([next.id]);
});
