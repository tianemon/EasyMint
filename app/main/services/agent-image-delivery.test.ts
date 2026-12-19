import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, expect, it, vi } from "vitest";
import { AgentService } from "./agent-service";
import { appEventBus } from "./app-event-bus";
import { entryAppendedEvent, eventWithoutImageData } from "./event-bridge";
import { viewedInlineImages } from "../../shared/inline-images";

const desktop = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false,
    webContents: { id: 1, isDestroyed: () => false, send: desktop.send } }] },
}));
vi.mock("./memory/service", () => ({ MemoryService: class {
  async initialize() {} frontActivity() {} frontIdle() {}
} }));

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); desktop.send.mockClear(); });
const temp = () => { const dir = mkdtempSync(path.join(os.tmpdir(), "em-image-delivery-")); dirs.push(dir); return dir; };

it("keeps queued image bytes desktop-only and preserves replay across a large attachment", async () => {
  const service = new AgentService({} as never);
  const internals = service as unknown as { activeChats: Map<string, unknown>; activePromptSessions: Set<string> };
  const steer = vi.fn(async () => {});
  internals.activeChats.set("chat", { chatId: "chat", sessionId: "queue", projectPath: "/project",
    abortController: new AbortController(), session: { isStreaming: true, steer } });
  internals.activePromptSessions.add("queue");
  const encoded = "a".repeat(3 * 1024 * 1024);
  const image = { type: "image" as const, mimeType: "image/png", data: encoded };
  const attachment = { kind: "image" as const, name: "shot.png", path: "/project/shot.png", dataUrl: `data:image/png;base64,${encoded}` };
  expect(service.enqueueChatMessage("queue", { text: "look", prompt: "look", attaches: [attachment], images: [image] })).toBe(true);
  const id = service.getChatQueue("queue")[0]!.id;
  const cursor = appEventBus.currentSequence();
  await service.actOnQueuedMessage("queue", id, "guide");
  expect(steer).toHaveBeenCalledWith("look", [image]);
  const local = desktop.send.mock.calls.find(([channel, event]) => channel === "agent:stream" && event.type === "user_message")?.[1];
  expect(local.details.queuedDraft.attaches[0].dataUrl).toBe(attachment.dataUrl);
  const events = appEventBus.eventsAfter(cursor);
  expect(events).not.toBeNull();
  const shared = events!.find(event => event.channel === "agent:stream")!.data as typeof local;
  expect(shared.details.queuedDraft.attaches[0]).not.toHaveProperty("dataUrl");
  expect(JSON.stringify(shared).length).toBeLessThan(1024);
});

it("uses SDK-normalized image blocks for the persisted event and reopened history", async () => {
  const imageProcessPath = path.resolve("node_modules/@earendil-works/pi-coding-agent/dist/utils/image-process.js");
  const { processImage } = await import(imageProcessPath) as { processImage: (bytes: Buffer, mime: string, options: unknown) => Promise<{ ok: boolean; data: string; mimeType: string }> };
  const original = readFileSync(path.resolve("assets/icon.png"));
  const processed = await processImage(original, "image/png", { resizeOptions: { maxWidth: 100, maxHeight: 100 } });
  expect(processed.ok).toBe(true);
  expect(processed.data).not.toBe(original.toString("base64"));
  const image = { type: "image" as const, mimeType: processed.mimeType, data: processed.data };
  const dir = temp(), manager = SessionManager.create(dir, dir);
  manager.appendMessage({ role: "user", timestamp: 1, content: [{ type: "text", text: "look" }, image] } as never);
  const entry = manager.getEntries().find(item => item.type === "message")!;
  const event = entryAppendedEvent(entry)!;
  expect(event.images).toEqual([image]);
  expect(eventWithoutImageData(event)).not.toHaveProperty("images");
  const reopened = SessionManager.open(manager.getSessionFile()!, dir, dir);
  const saved = reopened.getEntries().find(item => item.type === "message")!;
  if (saved.type !== "message" || saved.message.role !== "user") throw new Error("missing user message");
  expect(viewedInlineImages(saved.message)).toEqual([image]);
});

it("delivers the same normalized image through a real SDK session, desktop event and JSONL", async () => {
  const dir = temp(), runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(dir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "image-fixture", tokensPerSecond: 0,
    models: [{ id: "vision", input: ["text", "image"], inputLimits: { images: { resize: { maxWidth: 100, maxHeight: 100 } } } }] });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true });
  await loader.reload();
  const manager = SessionManager.create(dir, dir);
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime,
    model: runtime.getModel("image-fixture", "vision"), resourceLoader: loader, settingsManager: settings, sessionManager: manager, noTools: "all" });
  try {
    let delivered: unknown;
    faux.setResponses([context => {
      delivered = context.messages.find(message => message.role === "user");
      return fauxAssistantMessage("done");
    }]);
    const original = readFileSync(path.resolve("assets/icon.png"));
    const image = { type: "image" as const, mimeType: "image/png", data: original.toString("base64") };
    const service = new AgentService({} as never);
    const run = service as unknown as { promptAndBridge(session: unknown, sid: string, chat: string, text: string, active: undefined, images: typeof image[]): Promise<boolean> };
    expect(await run.promptAndBridge(session, "sdk", "run", "look", undefined, [image])).toBe(true);
    const receipt = desktop.send.mock.calls.find(([channel, event]) => channel === "agent:stream" && event.type === "entry_appended" && event.entryRole === "user")?.[1];
    const saved = manager.getEntries().find(item => item.type === "message" && item.message.role === "user");
    if (!saved || saved.type !== "message" || saved.message.role !== "user") throw new Error("missing user message");
    const normalized = viewedInlineImages(saved.message);
    expect(normalized).toHaveLength(1);
    expect(normalized[0]!.data).not.toBe(image.data);
    expect(receipt.images).toEqual(normalized);
    expect(viewedInlineImages(delivered as { content: unknown })).toEqual(normalized);
  } finally { session.dispose(); }
});

it("delivers a queued image while a real SDK tool is running", async () => {
  const dir = temp(), runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(dir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "queue-image-fixture", tokensPerSecond: 0,
    models: [{ id: "vision", input: ["text", "image"], inputLimits: { images: { resize: { maxWidth: 100, maxHeight: 100 } } } }] });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true });
  await loader.reload();
  let entered!: () => void, release!: () => void;
  const toolEntered = new Promise<void>(resolve => { entered = resolve; });
  const toolGate = new Promise<void>(resolve => { release = resolve; });
  const manager = SessionManager.create(dir, dir);
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime,
    model: runtime.getModel("queue-image-fixture", "vision"), resourceLoader: loader, settingsManager: settings,
    sessionManager: manager, noTools: "builtin", customTools: [{ name: "wait", label: "Wait", description: "Fixture",
      parameters: { type: "object", properties: {} }, execute: async () => { entered(); await toolGate; return { content: [{ type: "text", text: "done" }], details: undefined }; } }] });
  try {
    let delivered: unknown;
    faux.setResponses([fauxAssistantMessage(fauxToolCall("wait", {}, { id: "wait" }), { stopReason: "toolUse" }), context => {
      delivered = context.messages.filter(message => message.role === "user").at(-1);
      return fauxAssistantMessage("done");
    }]);
    const service = new AgentService({} as never);
    const internals = service as unknown as { activeChats: Map<string, unknown>;
      promptAndBridge(session: unknown, sid: string, chat: string, text: string): Promise<boolean> };
    internals.activeChats.set("run", { chatId: "run", sessionId: "sdk-queue", projectPath: dir, abortController: new AbortController(), session });
    const running = internals.promptAndBridge(session, "sdk-queue", "run", "start");
    await toolEntered;
    const original = readFileSync(path.resolve("assets/icon.png")).toString("base64");
    const image = { type: "image" as const, mimeType: "image/png", data: original };
    const attachment = { kind: "image" as const, name: "shot.png", path: "/shot.png", dataUrl: `data:image/png;base64,${original}` };
    expect(service.enqueueChatMessage("sdk-queue", { text: "look", prompt: "look", attaches: [attachment], images: [image] })).toBe(true);
    await service.actOnQueuedMessage("sdk-queue", service.getChatQueue("sdk-queue")[0]!.id, "guide");
    release();
    expect(await running).toBe(true);
    const receipt = desktop.send.mock.calls.find(([channel, event]) => channel === "agent:stream" && event.type === "entry_appended" && event.imageCount === 1)?.[1];
    const normalized = viewedInlineImages(delivered as { content: unknown });
    expect(normalized).toHaveLength(1);
    expect(normalized[0]!.data).not.toBe(original);
    expect(receipt.images).toEqual(normalized);
    const saved = manager.getEntries().find(item => item.type === "message" && item.message.role === "user" && viewedInlineImages(item.message).length > 0);
    if (!saved || saved.type !== "message" || saved.message.role !== "user") throw new Error("missing queued user message");
    expect(viewedInlineImages(saved.message)).toEqual(normalized);
  } finally { release(); session.dispose(); }
});

it.each([true, false])("persists tool image visibility through a real SDK session when image support=%s", async (supportsImages) => {
  const dir = temp(), runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(dir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "tool-image-fixture", tokensPerSecond: 0,
    models: [{ id: "model", input: supportsImages ? ["text", "image"] : ["text"] }] });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true });
  await loader.reload();
  const manager = SessionManager.create(dir, dir), image = { type: "image" as const, mimeType: "image/png", data: "YWJj" };
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime,
    model: runtime.getModel("tool-image-fixture", "model"), resourceLoader: loader, settingsManager: settings,
    sessionManager: manager, noTools: "builtin", customTools: [{ name: "screenshot", label: "Screenshot", description: "Fixture",
      parameters: { type: "object", properties: {} }, execute: async () => ({ content: [image], details: undefined }) }] });
  try {
    faux.setResponses([fauxAssistantMessage(fauxToolCall("screenshot", {}, { id: "shot" }), { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
    const service = new AgentService({} as never);
    const run = service as unknown as { promptAndBridge(session: unknown, sid: string, chat: string, text: string): Promise<boolean> };
    expect(await run.promptAndBridge(session, "sdk-tool", "run", "capture")).toBe(true);
    const event = desktop.send.mock.calls.find(([channel, value]) => channel === "agent:stream" && value.type === "tool_result")?.[1];
    expect(event.images ?? []).toEqual(supportsImages ? [image] : []);
    const entry = manager.getEntries().find(item => item.type === "message" && item.message.role === "toolResult");
    if (!entry || entry.type !== "message" || entry.message.role !== "toolResult") throw new Error("missing tool result");
    expect(viewedInlineImages(entry.message)).toEqual(supportsImages ? [image] : []);
    expect(entry.message.content).toContainEqual(image);
  } finally { session.dispose(); }
});

it.each([true, false])("records image delivery for a model with image support=%s", async (supportsImages) => {
  const dir = temp(), manager = SessionManager.create(dir, dir), service = new AgentService({} as never);
  const image = { type: "image", mimeType: "image/png", data: "YWJj" };
  const message = { role: "user", timestamp: Date.now(), content: [{ type: "text", text: "look" }, image] };
  const toolMessage = { role: "toolResult", timestamp: Date.now(), toolCallId: "read", toolName: "read", isError: false, content: [image] };
  let listener: (event: unknown) => void = () => {};
  const session = {
    model: { input: supportsImages ? ["text", "image"] : ["text"] },
    sessionManager: manager, getContextUsage: () => null, getLastAssistantText: () => "",
    subscribe: (callback: (event: unknown) => void) => { listener = callback; return () => {}; },
    prompt: async () => {
      listener({ type: "message_start", message });
      listener({ type: "message_end", message });
      manager.appendMessage(message as never);
      await Promise.resolve();
      listener({ type: "message_start", message: toolMessage });
      listener({ type: "message_end", message: toolMessage });
      manager.appendMessage(toolMessage as never);
    },
  };
  const run = service as unknown as { promptAndBridge(session: unknown, sessionId: string, chatId: string, text: string): Promise<boolean> };
  await run.promptAndBridge(session, "images", "chat", "look");
  const receipt = desktop.send.mock.calls.find(([channel, event]) => channel === "agent:stream" && event.type === "entry_appended")?.[1];
  expect(receipt.images).toEqual(supportsImages ? [image] : []);
  const tool = desktop.send.mock.calls.find(([channel, event]) => channel === "agent:stream" && event.type === "tool_result")?.[1];
  expect(tool.images ?? []).toEqual(supportsImages ? [image] : []);
  const reopened = SessionManager.open(manager.getSessionFile()!, dir, dir);
  const saved = reopened.getEntries().find(item => item.type === "message")!;
  if (saved.type !== "message" || saved.message.role !== "user") throw new Error("missing user message");
  expect(viewedInlineImages(saved.message)).toEqual(supportsImages ? [image] : []);
  expect((saved.message as { content: unknown[] }).content).toContainEqual(image);
  const savedTool = reopened.getEntries().find(item => item.type === "message" && item.message.role === "toolResult");
  if (!savedTool || savedTool.type !== "message" || savedTool.message.role !== "toolResult") throw new Error("missing tool result");
  expect(viewedInlineImages(savedTool.message)).toEqual(supportsImages ? [image] : []);
});

it.each(["deliver", "stop"] as const)("handles native follow-up using the real Pi queue: %s", async outcome => {
  const dir = temp(), runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(dir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "queue-image-fixture", tokensPerSecond: 0,
    models: [{ id: "vision", input: ["text", "image"], inputLimits: { images: { resize: { maxWidth: 100, maxHeight: 100 } } } }] });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true });
  await loader.reload();
  let entered!: () => void, release!: () => void;
  const toolEntered = new Promise<void>(resolve => { entered = resolve; });
  const toolGate = new Promise<void>(resolve => { release = resolve; });
  const manager = SessionManager.create(dir, dir);
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime,
    model: runtime.getModel("queue-image-fixture", "vision"), resourceLoader: loader, settingsManager: settings,
    sessionManager: manager, noTools: "builtin", customTools: [{ name: "wait", label: "Wait", description: "Fixture",
      parameters: { type: "object", properties: {} }, execute: async () => { entered(); await toolGate; return { content: [{ type: "text", text: "done" }], details: undefined }; } }] });
  try {
    let delivered: unknown;
    const lastUserTexts: string[] = [];
    const userText = (message: { content: unknown } | undefined) => typeof message?.content === "string"
      ? message.content : Array.isArray(message?.content) ? message.content.find(part => part.type === "text")?.text?.split("\n")[0] : "";
    faux.setResponses([fauxAssistantMessage(fauxToolCall("wait", {}, { id: "wait" }), { stopReason: "toolUse" }), context => {
      const user = context.messages.filter(message => message.role === "user").at(-1);
      lastUserTexts.push(userText(user));
      return fauxAssistantMessage("steer handled");
    }, context => {
      delivered = context.messages.filter(message => message.role === "user").at(-1);
      lastUserTexts.push(userText(delivered as { content: unknown }));
      return fauxAssistantMessage("follow-up handled");
    }]);
    const service = new AgentService({} as never);
    const internals = service as unknown as { activeChats: Map<string, unknown>; activePromptSessions: Set<string>;
      promptAndBridge(session: unknown, sid: string, chat: string, text: string): Promise<boolean> };
    internals.activeChats.set("run", { chatId: "run", sessionId: "sdk-queue", projectPath: dir, abortController: new AbortController(), session });
    const running = internals.promptAndBridge(session, "sdk-queue", "run", "A");
    internals.activePromptSessions.add("sdk-queue");
    await toolEntered;
    const original = readFileSync(path.resolve("assets/icon.png")).toString("base64");
    const image = { type: "image" as const, mimeType: "image/png", data: original };
    const attachment = { kind: "image" as const, name: "shot.png", path: "/shot.png", dataUrl: `data:image/png;base64,${original}` };
    expect(await service.enqueueNativeFollowUp("sdk-queue", { text: "C", prompt: "C", attaches: [attachment], images: [image] })).toBe(true);
    expect(service.getChatQueue("sdk-queue")).toMatchObject([{ text: "C", filenames: ["shot.png"], nativeFollowUp: true }]);
    const pending = service.getChatQueue("sdk-queue")[0]!;
    expect(await service.actOnQueuedMessage("sdk-queue", pending.id, "guide")).toBe(false);
    await service.steer("sdk-queue", "B");
    expect(lastUserTexts).toEqual([]);
    if (outcome === "stop") {
      const stopped = service.abort("sdk-queue", { clearQueue: true });
      expect(service.getChatQueue("sdk-queue")).toEqual([]);
      expect(session.getFollowUpMessages()).toEqual([]);
      expect(session.getSteeringMessages()).toEqual([]);
      release();
      expect(await stopped).toEqual({ rewound: false });
      await running;
      expect(lastUserTexts).toEqual([]);
      expect(manager.getEntries().filter(entry => entry.type === "message" && entry.message.role === "user")).toHaveLength(1);
      const reopened = SessionManager.open(manager.getSessionFile()!, dir, dir);
      expect(reopened.getEntries().filter(entry => entry.type === "message" && entry.message.role === "user")).toHaveLength(1);
      return;
    }
    release();
    expect(await running).toBe(true);
    expect(lastUserTexts).toEqual(["B", "C"]);
    expect(service.getChatQueue("sdk-queue")).toEqual([]);
    const localBubbles = desktop.send.mock.calls.filter(([channel, event]) => channel === "agent:stream" && event.type === "user_message" && event.text === "C");
    expect(localBubbles).toHaveLength(1);
    expect(localBubbles[0]![1].details.queuedDraft.attaches[0].dataUrl).toBe(attachment.dataUrl);
    const persisted = manager.getEntries().flatMap(item => item.type === "message" && item.message.role === "user"
      ? (typeof item.message.content === "string" ? [item.message.content] : item.message.content.flatMap(part => part.type === "text" ? [part.text.split("\n")[0]] : []))
      : []);
    expect(persisted).toEqual(["A", "B", "C"]);
    const reopened = SessionManager.open(manager.getSessionFile()!, dir, dir);
    expect(reopened.getEntries().filter(entry => entry.type === "message" && entry.message.role === "user")).toHaveLength(3);
    const receipt = desktop.send.mock.calls.find(([channel, event]) => channel === "agent:stream" && event.type === "entry_appended" && event.imageCount === 1)?.[1];
    const normalized = viewedInlineImages(delivered as { content: unknown });
    expect(normalized).toHaveLength(1);
    expect(normalized[0]!.data).not.toBe(original);
    expect(receipt.images).toEqual(normalized);
    const saved = manager.getEntries().find(item => item.type === "message" && item.message.role === "user" && viewedInlineImages(item.message).length > 0);
    if (!saved || saved.type !== "message" || saved.message.role !== "user") throw new Error("missing queued user message");
    expect(viewedInlineImages(saved.message)).toEqual(normalized);
  } finally { release(); session.dispose(); }
});
