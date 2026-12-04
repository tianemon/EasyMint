import { expect, it, vi } from "vitest";
import { buildBlocks } from "./ChatBlocks";
import { mapSessionMessages, toolResultTarget, type ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";

vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "text", tokenizeLines: () => [] }));

it("routes a late tool result to its original assistant after a steer or history reload", () => {
  const call: StreamEntry = { kind: "tool_use", id: "read-1", name: "read", input: {}, timestamp: 1, collapsed: false };
  const messages: ChatMessage[] = [
    { id: 1, role: "ai", timestamp: 1, entries: [call] },
    { id: 2, role: "user", timestamp: 2, text: "new instruction" },
    { id: 3, role: "ai", timestamp: 3, entries: [] },
  ];
  expect(toolResultTarget(messages, "read-1", 0)?.id).toBe(1);
  expect(toolResultTarget(messages, "read-1", 3)?.id).toBe(1);
  expect(toolResultTarget(messages, "missing", 3)?.id).toBe(3);
  expect(toolResultTarget(messages, "missing", 0)).toBeUndefined();
});

it("retains later tool failures when an earlier result inserts an image card", () => {
  const entries: StreamEntry[] = [
    { kind: "tool_use", id: "read", name: "read", input: { path: "/shot.png" }, timestamp: 1, collapsed: false },
    { kind: "tool_use", id: "write", name: "write", input: { path: "/out.txt", content: "hello" }, timestamp: 1, collapsed: false },
    { kind: "tool_result", toolUseId: "read", content: "image", isError: false, timestamp: 2,
      images: [{ type: "image", mimeType: "image/png", data: "YWJj" }] },
    { kind: "tool_result", toolUseId: "write", content: "write failed", isError: true, timestamp: 3 },
  ];
  const blocks = buildBlocks(entries);
  expect(blocks.map(block => block.kind)).toEqual(["tool-group", "images"]);
  expect(blocks[0]).toMatchObject({ items: [
    { id: "read", result: "image", resultError: false },
    { id: "write", result: "write failed", resultError: true, pending: false },
  ] });
});

it("keeps attachments in history but does not claim a text-only model viewed them", () => {
  const image = { type: "image", mimeType: "image/png", data: "YWJj" };
  const messages = mapSessionMessages([
    { type: "user", message: { content: [{ type: "text", text: "look" }, image], emImageInputOmitted: true } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "read", name: "read", input: {} }] } },
    { type: "toolResult", message: { toolCallId: "read", content: [image], emImageInputOmitted: true } },
  ]);
  expect(messages[0]?.inputImages).toBeUndefined();
  expect(messages[0]?.attaches?.[0]?.dataUrl).toBe("data:image/png;base64,YWJj");
  expect(messages[1]?.entries?.find(entry => entry.kind === "tool_result")).not.toHaveProperty("images");
});
