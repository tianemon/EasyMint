import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { Store } from "./store";
import { registerWebAccessSettings } from "./web-access-ipc";

const handlers = vi.hoisted(() => new Map<string, (event: unknown, input?: unknown) => unknown>());
const getNativeConfig = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({
  ipcMain: { handle: (name: string, handle: (event: unknown, input?: unknown) => unknown) => handlers.set(name, handle) },
}));
vi.mock("./native-config", () => ({ getNativeConfig }));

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
    expect(() => update(desktop, { action: "selectFetch", provider: "baidu" })).toThrow();
    update(desktop, { action: "saveKey", provider: "deepseek", key: "  fixture  " });
    expect(refresh).not.toHaveBeenCalled();
    update(desktop, { action: "select", provider: "deepseek" });
    expect(refresh).toHaveBeenCalledOnce();
    expect(get(desktop)).toEqual({
      provider: "deepseek", fetchProvider: "tavily",
      keys: { tavily: "", deepseek: "fixture", baidu: "", doubao: "" },
    });
    update(desktop, { action: "saveKey", provider: "tavily", key: "saved-inactive" });
    expect(refresh).toHaveBeenCalledTimes(2); // Enables fetch independently.
    update(desktop, { action: "select", provider: "tavily" });
    expect(refresh).toHaveBeenCalledTimes(2);
    update(desktop, { action: "selectFetch", provider: "off" });
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(get(desktop)).toMatchObject({ provider: "tavily", fetchProvider: "off" });
  } finally {
    handlers.clear();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("imports an official DeepSeek model key without changing the selected web service or the voice key", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-web-key-import-"));
  try {
    const store = new Store(dir);
    store.updateWebAccessSettings({ action: "saveKey", provider: "tavily", key: "tavily-fixture" });
    store.saveVoiceInputKey("voice-fixture");
    const root = "file:///test/index.html";
    const frame = { url: root + "#/onboarding" };
    const desktop = { sender: { mainFrame: frame }, senderFrame: frame };
    const provider = { model: "deepseek-flash", authType: "api_key", baseUrl: "https://gateway.example/v1" };
    const getAuth = vi.fn(async () => ({ auth: { apiKey: "model-fixture" } }));
    getNativeConfig.mockResolvedValue({
      view: () => ({ apiProviders: { configs: { deepseek: provider } } }),
      getRuntime: async () => ({ hasConfiguredAuth: () => true, getModel: () => undefined, getAuth }),
    });

    const refresh = vi.fn();
    registerWebAccessSettings(store, root, refresh);
    const canReuse = handlers.get("settings:web-access-can-reuse-deepseek-key")!;
    const reuse = handlers.get("settings:web-access-use-deepseek-key")!;
    await expect(canReuse(desktop)).resolves.toBe(false);
    await expect(reuse(desktop)).resolves.toBeNull();
    expect(getAuth).not.toHaveBeenCalled();

    provider.baseUrl = "https://api.deepseek.com/v1";
    await expect(canReuse(desktop)).resolves.toBe(true);
    expect(getAuth).not.toHaveBeenCalled();
    await expect(reuse({ ...desktop, senderFrame: { url: frame.url } })).rejects.toThrow("desktop app");
    await expect(reuse(desktop)).resolves.toEqual({
      provider: "tavily", fetchProvider: "tavily",
      keys: { tavily: "tavily-fixture", deepseek: "model-fixture", baidu: "", doubao: "" },
    });
    expect(new Store(dir).getWebAccessSettings().keys.deepseek).toBe("model-fixture");
    expect(store.getVoiceInputKey()).toBe("voice-fixture");
    expect(store.getSettings().apiKeys).toEqual({ TAVILY_API_KEY: "tavily-fixture" });
    expect(refresh).not.toHaveBeenCalled();
    expect(getAuth).toHaveBeenCalledExactlyOnceWith("deepseek");
  } finally {
    handlers.clear();
    getNativeConfig.mockReset();
    rmSync(dir, { recursive: true, force: true });
  }
});
