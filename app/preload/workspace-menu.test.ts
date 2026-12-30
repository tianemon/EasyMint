import { expect, it, vi } from "vitest";
import { contextBridge, ipcRenderer } from "electron";

vi.mock("electron", async () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: new (await import("node:events")).EventEmitter(),
}));

it("delivers an early Settings request once when the workspace mounts", async () => {
  const argv = process.argv;
  try {
    process.argv = [...argv, "--em-workspace-window"];
    await import("./index");
  } finally {
    process.argv = argv;
  }
  const api = vi.mocked(contextBridge.exposeInMainWorld).mock.calls[0]![1] as {
    win: { onShowSettings(callback: () => void): () => void };
  };
  ipcRenderer.emit("win:show-settings");
  ipcRenderer.emit("win:show-settings");
  const first = vi.fn();
  const off = api.win.onShowSettings(first);
  expect(first).toHaveBeenCalledOnce();
  off();
  const second = vi.fn();
  api.win.onShowSettings(second);
  expect(second).not.toHaveBeenCalled();
  ipcRenderer.emit("win:show-settings");
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledOnce();
});
