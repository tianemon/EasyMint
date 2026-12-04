import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { Store } from "./store";
import { registerWebAccessSettings } from "./web-access-ipc";

const handlers = vi.hoisted(() => new Map<string, (event: unknown, input?: unknown) => unknown>());
vi.mock("electron", () => ({
  ipcMain: { handle: (name: string, handle: (event: unknown, input?: unknown) => unknown) => handlers.set(name, handle) },
}));

it("limits credential access to the desktop page and refreshes tools only when availability changes", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-web-settings-"));
  try {
    const root = "file:///test/index.html";
    const frame = { url: root + "#/onboarding" };
    const desktop = { sender: { mainFrame: frame }, senderFrame: frame };
    const store = new Store(dir);
    const refresh = vi.fn();
    registerWebAccessSettings(store, root, refresh);
    const get = handlers.get("settings:web-access")!;
    const update = handlers.get("settings:web-access-update")!;

    expect(() => get({ ...desktop, senderFrame: { url: frame.url } })).toThrow("desktop app");
    const external = { url: "https://example.org" };
    expect(() => update({ sender: { mainFrame: external }, senderFrame: external }, {
      action: "select", provider: "deepseek",
    })).toThrow("desktop app");
    expect(() => update(desktop, { action: "select", provider: "other" })).toThrow();
    update(desktop, { action: "saveKey", provider: "deepseek", key: "  fixture  " });
    expect(refresh).not.toHaveBeenCalled();
    update(desktop, { action: "select", provider: "deepseek" });
    expect(refresh).toHaveBeenCalledOnce();
    expect(get(desktop)).toEqual({ provider: "deepseek", keys: { tavily: "", deepseek: "fixture" } });
    update(desktop, { action: "saveKey", provider: "tavily", key: "saved-inactive" });
    expect(refresh).toHaveBeenCalledOnce();
    update(desktop, { action: "select", provider: "tavily" });
    expect(refresh).toHaveBeenCalledOnce();
  } finally {
    handlers.clear();
    rmSync(dir, { recursive: true, force: true });
  }
});
