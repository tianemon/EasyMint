import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import * as sessions from "./pi-session";
import { getSubagentMessages } from "./session-service";

afterEach(() => vi.useRealTimers());

it("reads the original entry write time from an isolated session file", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "em-message-time-"));
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    const sent = Date.parse("2026-12-04T06:26:00Z");
    const started = Date.parse("2026-12-04T06:26:30Z");
    const finished = Date.parse("2026-12-04T06:28:00Z");
    vi.setSystemTime(sent);
    const manager = SessionManager.create(dir, dir);
    manager.appendMessage({ role: "user", content: "question", timestamp: sent });
    manager.appendThinkingLevelChange("high");
    vi.setSystemTime(finished);
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: started,
      created_at: started, stopReason: "stop", api: "fixture", provider: "fixture", model: "fixture",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as never);
    const file = manager.getSessionFile();
    expect(file).toBeTruthy();
    const messages = await getSubagentMessages(file!);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ type: "user", persisted_at: sent, message: { timestamp: sent } });
    expect(messages[1]).toMatchObject({ type: "assistant", created_at: started, persisted_at: finished, message: { timestamp: started, thinkingLevel: "high" } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each([null, 0, "", "0", "2026-12-04", "2026-02-30T06:00:00Z", "invalid"])("leaves a malformed entry time unknown: %s", async timestamp => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "em-message-time-invalid-"));
  try {
    const file = path.join(dir, "history.jsonl");
    const entries = [
      { type: "session", version: 3, id: "fixture", cwd: dir, timestamp: "2026-12-04T06:00:00.000Z" },
      { type: "message", id: "user", parentId: null, timestamp, message: { role: "user", content: "question" } },
      { type: "message", id: "assistant", parentId: "user", timestamp, message: { role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: 1 } },
    ];
    writeFileSync(file, entries.map(entry => JSON.stringify(entry)).join("\n") + "\n");
    const messages = await getSubagentMessages(file);
    expect(messages).toHaveLength(2);
    for (const message of messages) {
      expect(message.persisted_at).toBeUndefined();
      expect(message.created_at).toBeUndefined();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("reads a relocated child under the project, leaves empty files untouched and rejects broken or escaped logs", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "em-child-ref-"));
  const directory = vi.spyOn(sessions, "getPiSessionDir").mockReturnValue(root);
  try {
    const dir = path.join(root, "parent", "subagents");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "child.jsonl");
    const ref = "parent/subagents/child.jsonl";
    await expect(getSubagentMessages(ref, root)).resolves.toEqual([]);
    writeFileSync(file, "");
    await expect(getSubagentMessages(ref, root)).resolves.toEqual([]);
    expect(statSync(file).size).toBe(0);
    writeFileSync(file, "corrupted log");
    await expect(getSubagentMessages(ref, root)).rejects.toThrow();
    writeFileSync(file, [
      { type: "session", version: 3, id: "child", cwd: root, timestamp: "2026-12-04T06:00:00.000Z" },
      { type: "message", id: "user", parentId: null, timestamp: "2026-12-04T06:00:01.000Z", message: { role: "user", content: "fixture" } },
    ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
    await expect(getSubagentMessages(ref, root)).resolves.toMatchObject([{ message: { content: "fixture" } }]);
    await expect(getSubagentMessages(path.join(root, "old", ref), root)).resolves.toHaveLength(1);
    await expect(getSubagentMessages("../subagents/child.jsonl", root)).rejects.toThrow();
    if (process.platform !== "win32") {
      symlinkSync(file, path.join(dir, "link.jsonl"));
      await expect(getSubagentMessages("parent/subagents/link.jsonl", root)).rejects.toThrow();
    }
  } finally {
    directory.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
