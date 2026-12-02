import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { readPendingRound } from "./source-reader";
import { completedMemoryRounds } from "./source";

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-source-"));
  directories.push(root);
  const sessionFile = path.join(root, "session.jsonl");
  const timestamp = new Date().toISOString();
  const append = (...items: unknown[]) => fs.appendFileSync(sessionFile, items.map(item => JSON.stringify(item)).join("\n") + "\n");
  append(
    { type: "session", version: 3, id: "s", cwd: root, timestamp },
    { type: "message", id: "u", parentId: null, timestamp, message: {
      role: "user", content: [{ type: "text", text: "用户决定" }, { type: "image", data: "PRIVATE_IMAGE".repeat(100_000) }],
    } },
    { type: "message", id: "tool", parentId: "u", timestamp, message: {
      role: "toolResult", toolName: "bash", content: [{ type: "text", text: "PRIVATE_TOOL_OUTPUT" }],
    } },
    { type: "message", id: "a", parentId: "tool", timestamp, message: {
      role: "assistant", stopReason: "stop", content: [{ type: "thinking", thinking: "PRIVATE_THOUGHTS" }, { type: "text", text: "确认结论" }],
    } },
  );
  return { root: fs.realpathSync(root), append, timestamp, pointer: { sessionId: "s", sessionFile, entryId: "a", messageEntryIds: ["u", "a"] } };
}

it("reopens a closed chat by pointer and reads only relevant text from its current branch", async () => {
  const { pointer, root, append, timestamp } = fixture();
  const entries = await readPendingRound(pointer, root);
  expect(JSON.stringify(entries)).not.toContain("PRIVATE_");
  expect(await completedMemoryRounds(entries)).toMatchObject([{ user: "用户决定", assistant: "确认结论" }]);
  append({ type: "context_edit", id: "edit", parentId: "a", timestamp, targetId: "u", replacement: { content: "已更正决定" } });
  expect(await completedMemoryRounds(await readPendingRound(pointer, root))).toMatchObject([{ user: "已更正决定" }]);
  append({ type: "custom", id: "rewind", parentId: "u", timestamp, customType: "branch-selected" });
  expect(await readPendingRound(pointer, root)).toEqual([]);
});

it("rejects a pending pointer outside the owning project’s session root", async () => {
  const { pointer, root } = fixture();
  await expect(readPendingRound(pointer, path.join(root, "other"))).rejects.toThrow("越出");
});
