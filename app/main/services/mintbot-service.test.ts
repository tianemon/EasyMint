import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ToolDefinition } from "./pi-sdk";
type Register = typeof import("./mintbot-service").registerMintBot;

const fixture = {
  directory: "",
  handlers: new Map<string, (event: { sender: { id: number } }, input?: unknown) => Promise<unknown>>(),
  create: vi.fn(),
  history: vi.fn(),
  open: vi.fn(),
};

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class Window extends Emitter {
    id = 2;
    webContents = Object.assign(new EventEmitter(), {
      id: 2, isDestroyed: () => false, send: vi.fn(), setWindowOpenHandler: vi.fn(),
    });
    isDestroyed = () => false;
    loadURL = vi.fn();
    static fromWebContents = (sender: { owner: unknown }) => sender.owner;
  }
  return { BrowserWindow: Window, ipcMain: { handle: (name: string, handler: never) => fixture.handlers.set(name, handler) } };
});
vi.mock("../utils/paths", () => ({ emHome: () => fixture.directory }));
vi.mock("./api-clients", () => ({ isToolEnabled: () => true }));
vi.mock("./app-event-bus", () => ({ appEventBus: { subscribe: vi.fn() } }));
vi.mock("./builtin-mcp", () => ({ createProductTools: async () => [{ name: "web_search" }, { name: "refresh_tasks" }] }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
vi.mock("./pi-init", () => ({ getActiveModel: async () => ({}), getModelRuntime: async () => ({}) }));
vi.mock("./pi-session", () => ({ disposePiSession: async () => {} }));
vi.mock("./pi-extension-ui", () => ({ bindPiExtensionWindow: vi.fn() }));
vi.mock("./window-manager", () => ({ getWindowProjectId: () => "project-a" }));
vi.mock("./session-service", () => ({ getSessionInfo: async () => ({}), getSessionMessages: (...args: unknown[]) => fixture.history(...args) }));
vi.mock("./pi-sdk", () => ({
  createAgentSession: (options: unknown) => fixture.create(options),
  getDefineToolFn: async () => (tool: ToolDefinition) => tool,
  getSessionManagerClass: async () => ({ open: fixture.open, create: () => ({ setSessionFile: vi.fn() }) }),
  getSettingsManagerClass: async () => ({ inMemory: vi.fn() }),
  getDefaultResourceLoaderClass: async () => class { reload = vi.fn(); },
}));

const owner = Object.assign(new EventEmitter(), {
  id: 1, isDestroyed: () => false,
  webContents: Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false }),
});
const call = async (name: string, input?: unknown, sender = { id: 2, owner }) =>
  fixture.handlers.get("mintbot:" + name)!({ sender }, input);
const sendMessage = vi.fn(async (_project: string, _message: string, sessionId: string) => ({
  sessionId, chatId: "chat",
}));
const busy = vi.fn(() => ({ busy: false }));
const taskFile = () => path.join(fixture.directory, "mintbot", "tasks.json");

beforeEach(async () => {
  fixture.directory = mkdtempSync(path.join(tmpdir(), "mintbot-test-"));
  mkdirSync(path.dirname(taskFile()));
  fixture.create.mockReset();
  fixture.history.mockReset();
  fixture.open.mockReset();
  busy.mockReturnValue({ busy: false });
  sendMessage.mockClear();
  const { registerMintBot } = await import("./mintbot-service");
  const requireSession = async () => ({
    project: { id: "project-a", path: "/project-a", name: "Project A" }, session: { title: "Test chat" },
  });
  registerMintBot({} as Parameters<Register>[0], { requireSession } as unknown as Parameters<Register>[1],
    { get: () => ({ exists: true, path: "/project-a" }) } as unknown as Parameters<Register>[2],
    { sendMessage, getBusyState: busy, findActiveChat: () => ({ session: { sessionId: "another-sdk-session" } }) } as unknown as Parameters<Register>[3], "http://test", "/preload");
  await call("open", "old-tab", { id: 1, owner });
});
afterEach(() => {
  owner.removeAllListeners();
  owner.webContents.removeAllListeners();
  rmSync(fixture.directory, { recursive: true, force: true });
});

it("isolates background research and binds old-session dispatch to the UI-selected destination", async () => {
  const toolsSeen: string[][] = [];
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    toolsSeen.push(customTools.map(tool => tool.name));
    const messages: unknown[] = [];
    return {
      session: {
        messages, subscribe: () => () => {},
        prompt: async (input: string) => {
          if (input === "dispatch") {
            const tool = customTools.find(item => item.name === "dispatch_research")!;
            await tool.execute("research", { title: "Weather", instruction: "Check weather" }, undefined, undefined, {} as never);
          }
          if (input === "send to old session") {
            const tool = customTools.find(item => item.name === "send_to_window_session")!;
            await tool.execute("send", { instruction: "Continue", sessionId: "model-picked" }, undefined, undefined, {} as never);
          }
          messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Finished" }] });
        },
      },
    };
  });

  const requestId = randomUUID();
  await call("send", { text: "dispatch", requestId });
  await expect(call("send", { text: "dispatch", requestId })).resolves.toBe("recorded");
  expect(toolsSeen[0]).toContain("dispatch_research");
  expect(toolsSeen[0]).not.toContain("send_to_window_session");
  expect(toolsSeen[0]).not.toContain("web_search");
  await vi.waitFor(() => {
    expect(toolsSeen[1]).toEqual(["web_search"]);
    const records = JSON.parse(readFileSync(path.join(fixture.directory, "mintbot", "tasks.json"), "utf8"));
    expect(records[0]).toMatchObject({ kind: "research", state: "result", result: "Finished" });
  });
  expect(sendMessage).not.toHaveBeenCalled();

  await call("send", { text: "send to old session", destination: { projectId: "project-a", sessionId: "selected-by-user" } });
  expect(sendMessage).toHaveBeenCalledOnce();
  expect(sendMessage.mock.calls[0]?.[2]).toBe("selected-by-user");
});

it("recovers a completed legacy journal before marking missing executions interrupted", async () => {
  const id = randomUUID();
  const orphan = randomUUID();
  const corrupt = randomUUID();
  const row = { kind: "research", state: "running", title: "Research", instruction: "Read" };
  writeFileSync(taskFile(), JSON.stringify([id, orphan, corrupt].map(id => ({ ...row, id }))));
  for (const fileId of [id, corrupt]) writeFileSync(path.join(path.dirname(taskFile()), `research-${fileId}.jsonl`), "test");
  fixture.open.mockImplementation((file: string) => {
    if (file.includes(corrupt)) throw new Error("Invalid journal");
    return { getBranch: () => [{ type: "message", message: { role: "assistant", stopReason: "stop", content: "Saved result" } }] };
  });
  const rows = await call("tasks");
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ id, state: "result", revision: 1, runId: id }),
    expect.objectContaining({ id: orphan, state: "interrupted" }),
    expect.objectContaining({ id: corrupt, state: "uncertain" }),
  ]));
  expect(await call("task-runs", id)).toMatchObject([{ result: "Saved result" }]);
  expect(fixture.create).not.toHaveBeenCalled();
});

it("waits for SDK retries and skips compression notices without consuming the next user turn", async () => {
  const id = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id, projectId: "project-a", sessionId: "old-tab", instruction: "Check", state: "submitted" }]));
  const history = [
    { type: "user", message: { content: `[MintBot · ${id}]\nCheck` } },
    { type: "assistant", message: { stopReason: "error", errorMessage: "retryable" } },
    { type: "user", message: { customType: "system_message", details: { kind: "summary" }, content: "Compressed" } },
  ];
  fixture.history.mockResolvedValue(history);
  busy.mockReturnValue({ busy: true });
  expect(await call("tasks")).toMatchObject([{ state: "running" }]);
  fixture.history.mockResolvedValue([...history,
    { type: "assistant", message: { stopReason: "stop", content: "Correct result" } },
    { type: "user", message: { content: "Different job" } },
    { type: "assistant", message: { stopReason: "stop", content: "Unrelated result" } },
  ]);
  expect(await call("task-runs", id)).toMatchObject([{ state: "result", result: "Correct result" }]);
});

it("keeps late completions in their own revision and rejects a stale stop or revision", async () => {
  const id = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id, kind: "research", state: "interrupted", instruction: "old", title: "Weather" }]));
  const pending: Array<() => void> = [];
  fixture.create.mockImplementation(async () => ({
    session: {
      messages: [{ role: "assistant", stopReason: "stop", content: "Late reply" }],
      abort: async () => {},
      prompt: (_text: string, options: { preflightResult: (value: string) => void }) => {
        options.preflightResult("started");
        return new Promise<void>(resolve => pending.push(resolve));
      },
    },
  }));
  await call("revise-task", { taskId: id, runId: id, instruction: "today" });
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  const second = (await call("tasks") as Array<{ runId: string }>)[0];
  await call("revise-task", { taskId: id, runId: second.runId, instruction: "tomorrow" });
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  const third = (await call("tasks") as Array<{ runId: string }>)[0];
  await expect(call("stop-task", { taskId: id, runId: second.runId })).rejects.toThrow("版本");
  await expect(call("revise-task", { taskId: id, runId: id, instruction: "wrong" })).rejects.toThrow("版本");
  await call("stop-task", { taskId: id, runId: third.runId });
  pending.reverse().forEach(finish => finish());
  await vi.waitFor(async () => expect(await call("task-runs", id)).toMatchObject([
    { revision: 3, state: "stopped", instruction: "tomorrow" },
    { revision: 2, state: "stopped", instruction: "today" },
    { revision: 1, state: "interrupted" },
  ]));
});

it("honours a persisted stop after process exit and ignores inherited results without a new answer", async () => {
  const id = randomUUID();
  const child = randomUUID();
  const row = { kind: "research", title: "Research", instruction: "Read", id };
  writeFileSync(taskFile(), JSON.stringify([
    { ...row, runId: id, revision: 1, state: "stopping" },
    { ...row, runId: child, parentRunId: id, revision: 2, state: "running" },
  ]));
  for (const run of [id, child]) writeFileSync(path.join(path.dirname(taskFile()), `research-${run}.jsonl`), "fixture");
  fixture.open.mockReturnValue({ getBranch: () => [
    { type: "message", message: { role: "assistant", content: "Parent reply", stopReason: "stop" } },
    { type: "custom", customType: "mintbot-run", data: child },
  ] });
  expect(await call("task-runs", id)).toMatchObject([
    { runId: child, state: "interrupted" }, { runId: id, state: "stopped" },
  ]);
  expect(fixture.create).not.toHaveBeenCalled();
});

it("does not confirm delivery to an SDK session with a different identity", async () => {
  // The real AgentService runs the handoff gate before launching the target prompt.
  const launched = vi.fn();
  sendMessage.mockImplementationOnce(async (...args) => {
    const ready = (args as unknown[]).at(-1) as () => void;
    ready();
    launched();
    return { sessionId: "selected-by-user", chatId: "chat" };
  });
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
    session: {
      messages: [], subscribe: () => () => {},
      prompt: async () => {
        const tool = customTools.find(item => item.name === "send_to_window_session")!;
        await tool.execute("send", { instruction: "Continue" }, undefined, undefined, {} as never);
      },
    },
  }));
  await call("send", { text: "send", destination: { projectId: "project-a", sessionId: "selected-by-user" } });
  expect(launched).not.toHaveBeenCalled();
  const saved = JSON.parse(readFileSync(taskFile(), "utf8"));
  expect(saved[0]).toMatchObject({ state: "failed", error: "目标会话未能恢复。" });
});

it("rejects sends from a stale source even when no old-session destination was selected", async () => {
  await expect(call("send", {
    text: "Read this conversation", source: { projectId: "project-a", sessionId: "other-tab" },
  })).rejects.toThrow("来源窗口已切换");
  expect(fixture.create).not.toHaveBeenCalled();
});
