import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAgentSession, createWriteToolDefinition, defineTool, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, expect, it, vi } from "vitest";
import { AgentService } from "./agent-service";
import { createGuardedFileTool } from "./permission/structured-file-tools";
import { applyTurnFileChanges, beginDelegatedFileChanges, beginTurnFileChanges, finishDelegatedFileChanges, listTurnFileChanges, observeTurnFileWrite, type TurnFileChangeRun } from "./turn-file-changes";
import { createDelegation, finishDelegation, resetRegistry } from "./task/registry";
import * as piSession from "./pi-session";

const desktop = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false,
    webContents: { id: 1, isDestroyed: () => false, send: desktop.send } }] },
}));
vi.mock("./memory/service", () => ({ MemoryService: class {
  async initialize() {} async capture() {} async close() {} frontActivity() {} frontIdle() {}
} }));

const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); resetRegistry(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); desktop.send.mockClear(); });

it.each([false, true])("records an SDK tool write and restores it after reopening (failed=%s)", async failed => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-turn-integration-")));
  dirs.push(dir);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(dir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "turn-file-fixture", tokensPerSecond: 0, models: [{ id: "model" }] });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const settings = SettingsManager.inMemory({ compaction: { enabled: false }, cacheWarming: "off" });
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true });
  await loader.reload();
  const manager = SessionManager.create(dir, dir);
  const write = defineTool(createGuardedFileTool(createWriteToolDefinition, dir, async () => ({ behavior: "allow" })));
  const { session } = await createAgentSession({
    cwd: dir, agentDir: dir, modelRuntime: runtime, model: runtime.getModel("turn-file-fixture", "model"),
    resourceLoader: loader, settingsManager: settings, sessionManager: manager, noTools: "builtin", customTools: [write],
  });
  try {
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("write", { path: "result.txt", content: "first\nsecond\n" }, { id: "write-file" }), { stopReason: "toolUse" }),
      failed ? fauxAssistantMessage("", { stopReason: "error", errorMessage: "fixture failure" }) : fauxAssistantMessage("done"),
    ]);
    const store = { getProjects: () => [{ id: "project", path: dir }] };
    const service = new AgentService(store as never);
    const id = manager.getSessionId();
    const chat = { projectPath: dir, sessionId: id, chatId: "chat", session, abortController: new AbortController(), firstUsageLogged: true };
    const run = service as unknown as { promptAndBridge(session: unknown, sessionId: string, chatId: string, text: string, chat: unknown): Promise<boolean> };
    const result = await run.promptAndBridge(session, id, "chat", "write a file", chat);
    expect(result).toBe(!failed);
    if (failed) expect(manager.getBranch().some(entry => entry.type === "message" && entry.message.role === "assistant"
      && entry.message.stopReason === "error" && !entry.message.content.some(block => block.type === "text" && !!block.text))).toBe(true);
    const rows = listTurnFileChanges(manager);
    expect(rows).toHaveLength(1);
    const final = [...manager.getBranch()].reverse().find(entry => entry.type === "message" && entry.message.role === "assistant"
      && entry.message.content.some(block => block.type === "toolCall" || (block.type === "text" && !!block.text)));
    expect(rows[0]!.anchorEntryId).toBe(final?.id);
    expect(rows[0]!.files).toMatchObject([{ path: "result.txt", added: 2, removed: 0 }]);
    expect(desktop.send).toHaveBeenCalledWith("turn-file-changes:changed", { projectPath: dir, sessionId: id, filePaths: [path.join(dir, "result.txt")] });
    const reopened = SessionManager.open(manager.getSessionFile()!, dir, dir);
    await applyTurnFileChanges(reopened, dir, rows[0]!.id, "undo", () => {});
    expect(fs.existsSync(path.join(dir, "result.txt"))).toBe(false);
    await applyTurnFileChanges(reopened, dir, rows[0]!.id, "redo", () => {});
    expect(fs.readFileSync(path.join(dir, "result.txt"), "utf8")).toBe("first\nsecond\n");
  } finally { session.dispose(); }
});

it("serializes file restoration with session activation and retains state after the next message", async () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-turn-activation-")));
  dirs.push(dir);
  const manager = SessionManager.create(dir, path.join(dir, "sessions"));
  const anchor = manager.appendMessage({ role: "user", content: [{ type: "text", text: "first" }], timestamp: Date.now() });
  const running = beginTurnFileChanges(manager, dir);
  const file = path.join(dir, "created.txt"), finish = running.run.observe(file)!;
  fs.writeFileSync(file, "created\n"); finish(true);
  await running.run.commit(manager, anchor); running.release();
  const id = listTurnFileChanges(manager)[0]!.id;
  const sessionFile = manager.getSessionFile()!;
  const live = SessionManager.open(sessionFile);
  const service = new AgentService({ getProjects: () => [{ id: "project", path: dir }] } as never);
  const internals = service as unknown as { activeChats: Map<string, unknown> };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const session = { sessionManager: live, isCompacting: false };
  vi.spyOn(service, "activateSession").mockImplementation(async () => {
    await gate;
    internals.activeChats.set("chat", { chatId: "chat", sessionId: manager.getSessionId(), projectPath: dir, session });
    return "chat";
  });
  try {
    const restoring = service.applyRecordedFileChanges(manager.getSessionId(), dir, id, "undo", () => {});
    expect(await service.rewindToNode(manager.getSessionId(), "other")).toMatchObject({ ok: false, error: expect.stringContaining("另一项操作") });
    release();
    await restoring;
    expect(fs.existsSync(file)).toBe(false);
    live.appendMessage({ role: "user", content: [{ type: "text", text: "next" }], timestamp: Date.now() });
    expect(listTurnFileChanges(SessionManager.open(sessionFile))[0]!.files[0]!.state).toBe("reverted");
    await service.applyRecordedFileChanges(manager.getSessionId(), dir, id, "redo", () => {});
    expect(fs.readFileSync(file, "utf8")).toBe("created\n");
  } finally { release(); vi.restoreAllMocks(); }
});

it.each([false, true])("persists late child edits after a newer active turn settles (detached=%s)", async detached => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-turn-child-")));
  dirs.push(dir);
  const manager = SessionManager.create(dir, path.join(dir, "sessions"));
  const first = manager.appendMessage({ role: "user", content: [{ type: "text", text: "first" }], timestamp: Date.now() });
  const anchor = manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "delegated" }],
    api: "openai-responses", provider: "fixture", model: "fixture", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
  const parent = beginTurnFileChanges(manager, dir);
  expect(beginDelegatedFileChanges(manager.getSessionId(), "delegation")).toBe(true);
  await parent.run.commit(manager, anchor); parent.release();
  if (detached) manager.branch(first);
  manager.appendMessage({ role: "user", content: [{ type: "text", text: "new unrelated turn" }], timestamp: Date.now() });
  const unrelated = beginTurnFileChanges(manager, dir);
  const file = path.join(dir, "child.txt"), finish = observeTurnFileWrite("child", "delegation", file, "child\n")!;
  fs.writeFileSync(file, "child\n"); finish(true);
  const late = finishDelegatedFileChanges("delegation")!;
  expect(unrelated.run.changedPaths()).toEqual([]);
  const service = new AgentService({ getProjects: () => [{ id: "project", path: dir }] } as never);
  const internals = service as unknown as {
    activeChats: Map<string, unknown>; activePromptSessions: Set<string>;
    persistDelegatedFileChanges(id: string, root: string, changes: TurnFileChangeRun, anchor?: string): Promise<void>;
  };
  const id = manager.getSessionId();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  internals.activeChats.set("chat", { chatId: "chat", sessionId: id, projectPath: dir,
    session: { sessionManager: manager, isCompacting: false }, promptDone: gate });
  internals.activePromptSessions.add(id);
  const commit = vi.spyOn(late.run, "commit");
  try {
    const saving = internals.persistDelegatedFileChanges(id, dir, late.run, late.anchorEntryId);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(commit).not.toHaveBeenCalled();
    unrelated.release();
    internals.activePromptSessions.delete(id);
    release();
    await saving;
    expect(listTurnFileChanges(manager)).toMatchObject([{ anchorEntryId: anchor, source: "delegated",
      ...(detached ? { detached: true } : {}), files: [{ path: "child.txt" }] }]);
    expect(desktop.send).toHaveBeenCalledWith("turn-file-changes:changed", { projectPath: dir, sessionId: id, filePaths: [file] });
  } finally { unrelated.release(); internals.activePromptSessions.delete(id); release(); vi.restoreAllMocks(); }
});

it.each([false, true])("saves a late child change during shutdown (abort failure=%s)", async abortFailure => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-turn-shutdown-")));
  dirs.push(dir);
  const manager = SessionManager.create(dir, path.join(dir, "sessions"));
  manager.appendMessage({ role: "user", content: [{ type: "text", text: "first" }], timestamp: Date.now() });
  const anchor = manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "delegated" }],
    api: "openai-responses", provider: "fixture", model: "fixture", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
  const id = manager.getSessionId(), record = createDelegation(id, [{ task: "child" }], id, dir);
  const parent = beginTurnFileChanges(manager, dir);
  expect(beginDelegatedFileChanges(id, record.delegationId)).toBe(true);
  await parent.run.commit(manager, anchor); parent.release();
  const file = path.join(dir, "child.txt"), finish = observeTurnFileWrite("child", record.delegationId, file, "child\n")!;
  fs.writeFileSync(file, "child\n"); finish(true);
  const service = new AgentService({ getProjects: () => [{ id: "project", path: dir }] } as never);
  const internals = service as unknown as {
    activeChats: Map<string, unknown>;
    trackDelegatedFileChanges(id: string, root: string, changes: TurnFileChangeRun, anchor?: string): Promise<void>;
  };
  const dispose = vi.fn();
  const session = { sessionId: id, sessionManager: manager, isCompacting: false, abort: async () => { if (abortFailure) throw new Error("fixture abort failure"); },
    extensionRunner: { hasHandlers: () => false }, dispose };
  internals.activeChats.set("chat", { chatId: "chat", sessionId: id, projectPath: dir, session,
    abortController: new AbortController(), promptDone: Promise.resolve() });
  let saving: Promise<void> | undefined;
  record.completion.then(() => {
    const late = finishDelegatedFileChanges(record.delegationId)!;
    saving = internals.trackDelegatedFileChanges(id, dir, late.run, late.anchorEntryId);
  });
  const closing = service.shutdown();
  const result = abortFailure ? expect(closing).rejects.toThrow("fixture abort failure") : expect(closing).resolves.toBeUndefined();
  expect(dispose).not.toHaveBeenCalled();
  finishDelegation(record, "aborted");
  await result;
  await saving;
  if (!abortFailure) expect(dispose).toHaveBeenCalledOnce();
  expect(listTurnFileChanges(SessionManager.open(manager.getSessionFile()!))).toMatchObject([
    { anchorEntryId: anchor, source: "delegated", files: [{ path: "child.txt" }] },
  ]);
});

it("saves a late child change at shutdown even after the parent chat has closed", async () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "em-turn-closed-parent-")));
  dirs.push(dir);
  const sessions = path.join(dir, "sessions"), manager = SessionManager.create(dir, sessions);
  manager.appendMessage({ role: "user", content: [{ type: "text", text: "first" }], timestamp: Date.now() });
  const anchor = manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "delegated" }],
    api: "openai-responses", provider: "fixture", model: "fixture", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() });
  const id = manager.getSessionId(), record = createDelegation(id, [{ task: "child" }], id, dir);
  const parent = beginTurnFileChanges(manager, dir);
  expect(beginDelegatedFileChanges(id, record.delegationId)).toBe(true);
  await parent.run.commit(manager, anchor); parent.release();
  const file = path.join(dir, "child.txt"), finish = observeTurnFileWrite("child", record.delegationId, file, "child\n")!;
  fs.writeFileSync(file, "child\n"); finish(true);
  vi.spyOn(piSession, "listPiSessions").mockResolvedValue([{ id, path: manager.getSessionFile()! }] as never);
  vi.spyOn(piSession, "getPiSessionDir").mockReturnValue(sessions);
  const service = new AgentService({ getProjects: () => [{ id: "project", path: dir }] } as never);
  const internals = service as unknown as { trackDelegatedFileChanges(id: string, root: string, changes: TurnFileChangeRun, anchor?: string): Promise<void> };
  let saving: Promise<void> | undefined;
  record.completion.then(() => {
    const late = finishDelegatedFileChanges(record.delegationId)!;
    saving = internals.trackDelegatedFileChanges(id, dir, late.run, late.anchorEntryId);
  });
  const closing = service.shutdown();
  finishDelegation(record, "aborted");
  await closing;
  await saving;
  expect(listTurnFileChanges(SessionManager.open(manager.getSessionFile()!))).toMatchObject([
    { anchorEntryId: anchor, source: "delegated", files: [{ path: "child.txt" }] },
  ]);
});
