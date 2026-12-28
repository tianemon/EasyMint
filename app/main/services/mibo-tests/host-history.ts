import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { MintBotHandoff } from "../mintbot-handoff";
import { MintBotInputs } from "../mintbot-inputs";
import { botSessionFile, botTaskFile } from "../mintbot-generation";
import { MintBotTimeline } from "../mintbot-timeline";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerHistory({ fixtureGeneration }: HostFixture) {
  it("does not count a queued turn's visible acknowledgement as a final answer", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "mibo-history-reply-boundary-"));
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.parse("2026-12-06T01:00:00Z"), firstId = randomUUID(), followupId = randomUUID();
    const file = botSessionFile(root, fixtureGeneration);
    const inputs = new MintBotInputs(root, fixtureGeneration);
    const ledger = new MintBotHandoff(botTaskFile(root, fixtureGeneration), () => {});
    const journal = SessionManager.create(root, root);
    journal.setSessionFile(file);
    try {
      vi.setSystemTime(start);
      inputs.accept({ id: firstId, text: "核对报告。", files: [] });
      inputs.claimNext();
      journal.appendCustomEntry("mintbot-input", firstId);
      journal.appendMessage({ role: "user", content: "核对报告。", timestamp: Date.now() });
      vi.setSystemTime(start + 100);
      journal.appendMessage(fauxAssistantMessage([{ type: "text", text: "我先核对。" }, fauxToolCall("read", { path: "fixture" })], { stopReason: "toolUse" }));
      vi.setSystemTime(start + 200);
      inputs.accept({ id: followupId, text: "结论出来了吗？", files: [] });
      vi.setSystemTime(start + 300);
      journal.appendMessage(fauxAssistantMessage("报告符合要求。"));
      journal.appendCustomEntry("mintbot-input-end", firstId);
      inputs.finish(firstId, "done");
      const tool = await new MintBotTimeline(file, root, fixtureGeneration, inputs, ledger).tool(followupId, start + 200, 0, () => {});
      const result = await tool.execute("probe-latest", { action: "latest" }, undefined, undefined, {} as never);
      const latest = JSON.parse((result.content[0] as { text: string }).text);
      expect(latest.messages.map((message: { text: string }) => message.text)).toEqual(["核对报告。", "我先核对。"]);
      expect(latest.answered).toBe(false);
    } finally {
      vi.useRealTimers();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
