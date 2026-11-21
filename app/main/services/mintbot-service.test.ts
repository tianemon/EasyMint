import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { ToolDefinition } from "./pi-sdk";
type Register = typeof import("./mintbot-service").registerMintBot;

const fixture = {
  directory: "",
  handlers: new Map<string, (event: { sender: { id: number } }, input?: unknown) => Promise<unknown>>(),
  create: vi.fn(),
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
vi.mock("./session-service", () => ({ getSessionInfo: vi.fn(), getSessionMessages: vi.fn() }));
vi.mock("./pi-sdk", () => ({
  createAgentSession: (options: unknown) => fixture.create(options),
  getDefineToolFn: async () => (tool: ToolDefinition) => tool,
  getSessionManagerClass: async () => ({ create: () => ({ setSessionFile: vi.fn() }) }),
  getSettingsManagerClass: async () => ({ inMemory: vi.fn() }),
  getDefaultResourceLoaderClass: async () => class { reload = vi.fn(); },
}));

it("isolates background research and binds old-session dispatch to the UI-selected destination", async () => {
  fixture.directory = mkdtempSync(path.join(tmpdir(), "mintbot-test-"));
  const { registerMintBot } = await import("./mintbot-service");
  const sendMessage = vi.fn(async (_project: string, _message: string, _sessionId: string) => ({ sessionId: "selected-by-user", chatId: "chat" }));
  const requireSession = vi.fn(async () => ({
    project: { id: "project-a", path: "/project-a" },
    session: { title: "Selected by user" },
  }));
  const owner = Object.assign(new EventEmitter(), {
    id: 1, isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false }),
  });
  const call = (name: string, input?: unknown, sender = { id: 2, owner }) =>
    fixture.handlers.get("mintbot:" + name)!({ sender }, input);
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

  try {
    registerMintBot({} as Parameters<Register>[0], { requireSession } as unknown as Parameters<Register>[1],
      {} as Parameters<Register>[2], {
        sendMessage, getBusyState: () => ({ busy: false }),
      } as unknown as Parameters<Register>[3], "http://test", "/preload");
    await call("open", "old-tab", { id: 1, owner });
    await call("send", { text: "dispatch" });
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
  } finally {
    rmSync(fixture.directory, { recursive: true, force: true });
  }
});
