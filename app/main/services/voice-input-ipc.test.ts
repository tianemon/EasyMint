import { expect, it, vi } from "vitest";
import { registerVoiceInput } from "./voice-input-ipc";
import type { Store } from "./store";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown) => unknown>(),
  config: vi.fn(),
}));
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, handler: (event: unknown) => unknown) => mocks.handlers.set(name, handler) } }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
vi.mock("./native-config", () => ({ getNativeConfig: mocks.config }));

it("offers an existing official DeepSeek key and saves it only after confirmation", async () => {
  const entry = "file:///test/index.html";
  const provider = { model: "deepseek-flash", authType: "api_key", baseUrl: "https://api.deepseek.com/v1" };
  const getModel = vi.fn(() => ({ baseUrl: "https://api.deepseek.com" }));
  const getAuth = vi.fn(async () => ({ auth: { apiKey: "fixture-model-key" } }));
  mocks.config.mockResolvedValue({
    view: () => ({ apiProviders: { configs: { deepseek: provider } } }),
    getRuntime: async () => ({ hasConfiguredAuth: () => true, getModel, getAuth }),
  });
  const store = { getVoiceInputKey: vi.fn(), saveVoiceInputKey: vi.fn() };
  registerVoiceInput(store as unknown as Store, {
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(),
  } as unknown as Electron.Session, entry);
  const frame = { url: entry + "#/project/test" };
  const invoke = (name: string) => mocks.handlers.get("settings:voice-input-" + name)!({ sender: { mainFrame: frame }, senderFrame: frame });

  await expect(invoke("can-reuse-deepseek-key")).resolves.toBe(true);
  expect(getAuth).not.toHaveBeenCalled();
  expect(store.saveVoiceInputKey).not.toHaveBeenCalled();
  await expect(invoke("use-deepseek-key")).resolves.toBe(true);
  expect(store.saveVoiceInputKey).toHaveBeenCalledWith("fixture-model-key");

  provider.baseUrl = "https://gateway.example/v1";
  await expect(invoke("can-reuse-deepseek-key")).resolves.toBe(false);
  await expect(invoke("use-deepseek-key")).resolves.toBe(false);
  provider.baseUrl = "https://api.deepseek.com";
  getModel.mockReturnValue({ baseUrl: "https://gateway.example/v1" });
  await expect(invoke("use-deepseek-key")).resolves.toBe(false);
  expect(getAuth).toHaveBeenCalledTimes(1);
  expect(store.saveVoiceInputKey).toHaveBeenCalledTimes(1);
});
