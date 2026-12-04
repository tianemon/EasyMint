import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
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
    vi.setSystemTime(finished);
    manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "answer" }], timestamp: started,
      created_at: started, stopReason: "stop", api: "fixture", provider: "fixture", model: "fixture",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as never);
    const file = manager.getSessionFile();
    expect(file).toBeTruthy();
    const messages = await getSubagentMessages(file!);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ type: "user", persisted_at: sent, message: { timestamp: sent } });
    expect(messages[1]).toMatchObject({ type: "assistant", created_at: started, persisted_at: finished, message: { timestamp: started } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
