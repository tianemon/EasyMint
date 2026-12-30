import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vitest";
import type { AgentSession } from "./pi-sdk";
import { configureChatCompaction, requestChatCompaction, clearChatCompactionRequest } from "./chat-compaction";

it("uses the current model and live setting, including equality at the threshold", () => {
  const settings = SettingsManager.inMemory({ compaction: { enabled: false, keepRecentTokens: 20000 } });
  const session = { settingsManager: settings, model: { contextWindow: 100000 } } as AgentSession;
  let threshold = 80;
  configureChatCompaction(session, () => threshold);
  const due = (tokens: number) => {
    const policy = settings.getCompactionSettings();
    return policy.enabled && tokens > session.model!.contextWindow - policy.reserveTokens;
  };
  expect(due(79999)).toBe(false);
  expect(due(80000)).toBe(true);
  threshold = 85;
  expect(due(80000)).toBe(false);
  session.model!.contextWindow = 10000;
  expect(due(8500)).toBe(true);
  expect(settings.getCompactionSettings().keepRecentTokens).toBeLessThan(8500);
  requestChatCompaction(session);
  expect(due(1000)).toBe(true);
  clearChatCompactionRequest(session);
  expect(due(1000)).toBe(false);
});

it.each(["automatic", "confirmed"] as const)("uses %s compaction between tool batches without aborting", async mode => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "em-chat-compact-"));
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(dir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "chat-compact-fixture", tokensPerSecond: 0,
    models: [{ id: "model", contextWindow: 32000, maxTokens: 4096 }] });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const settings = SettingsManager.inMemory({ compaction: { enabled: false, keepRecentTokens: 512 }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true });
  await loader.reload();
  const manager = SessionManager.create(dir, dir);
  const order: string[] = [];
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime,
    model: runtime.getModel("chat-compact-fixture", "model"), resourceLoader: loader, settingsManager: settings,
    sessionManager: manager, noTools: "builtin", customTools: [{ name: "read_fixture", label: "Read", description: "Fixture",
      parameters: { type: "object", properties: {} }, execute: async () => {
        order.push("tool");
        if (mode === "confirmed" && order.length === 2) requestChatCompaction(session);
        return { content: [{ type: "text", text: "a".repeat(mode === "automatic" ? 52000 : 5000) }], details: undefined };
      } }] });
  try {
    configureChatCompaction(session, () => 80);
    const abort = vi.spyOn(session, "abort");
    session.subscribe(event => {
      if (event.type === "compaction_start") clearChatCompactionRequest(session);
      if (event.type === "compaction_start" || event.type === "compaction_end") order.push(event.type);
    });
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read_fixture", {}, { id: "read" }), { stopReason: "toolUse" }),
      fauxAssistantMessage(fauxToolCall("read_fixture", {}, { id: "read2" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("Summary of earlier work."),
      () => { order.push("continue"); return fauxAssistantMessage("finished"); },
    ]);
    await session.prompt("Read and finish the task.");
    expect(order).toEqual(["tool", "tool", "compaction_start", "compaction_end", "continue"]);
    expect(session.getLastAssistantText()).toBe("finished");
    expect(manager.getEntries().filter(entry => entry.type === "compaction")).toHaveLength(1);
    expect(abort).not.toHaveBeenCalled();
  } finally {
    session.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
