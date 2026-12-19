import { expect, it, vi } from "vitest";
import { registerMintRules } from "./mint-rules-ipc";
import { registerMiBoWorkspace } from "./mibo-workspace";
import type { Store } from "./store";
import type { AgentService } from "./agent-service";

const { handlers, preview, snapshot } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  preview: vi.fn(), snapshot: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
  BrowserWindow: { fromWebContents: () => ({ id: 1, isDestroyed: () => false }) },
}));
vi.mock("./window-manager", () => ({ getWindowProjectId: () => "current" }));
vi.mock("./pi-session", () => ({ getMintSessionRules: snapshot }));
vi.mock("./mint-rules", () => ({ previewMintReference: preview }));

it("restricts settings to the desktop workspace main frame and snapshots to its own active project", () => {
  const renderer = "http://localhost:5173", frame = { url: renderer + "/#/project/current" };
  const sender = { mainFrame: frame } as Electron.WebContents;
  const event = { sender, senderFrame: frame };
  const store = { getProjects: () => [{ id: "current", path: "/current" }] } as Store;
  const findActiveChat = vi.fn().mockReturnValue({ projectPath: "/other", sessionId: "current-session", session: {} });
  registerMintRules(store, { findActiveChat } as unknown as AgentService, renderer);
  for (const handler of handlers.values()) expect(() => handler(event)).toThrow("Desktop workspace required");
  registerMiBoWorkspace(sender);
  const read = handlers.get("mint-rules:preview")!;
  expect(() => read({ ...event, senderFrame: { ...frame } }, "codex")).toThrow();
  frame.url = "https://untrusted.example/";
  expect(() => read(event, "codex")).toThrow();
  expect(preview).not.toHaveBeenCalled();
  frame.url = renderer + "/#/project/current";
  read(event, "claude");
  expect(preview).toHaveBeenCalledWith("claude");
  const inspect = handlers.get("mint-rules:session")!;
  expect(inspect(event, "current-session")).toBeNull();
  expect(inspect(event, "../wrong")).toBeNull();
  findActiveChat.mockReturnValue({ projectPath: "/current", sessionId: "current-session", session: {} });
  expect(inspect(event, "stale")).toBeNull();
  expect(snapshot).not.toHaveBeenCalled();
  snapshot.mockReturnValue({ pending: false, sources: [] });
  expect(inspect(event, "current-session")).toEqual({ pending: false, sources: [] });
});
