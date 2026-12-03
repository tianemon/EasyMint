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

it("enables voice input for the trusted MiBo window without opening audio access to other frames", () => {
  const entry = "file:///test/index.html";
  const registerCheck = vi.fn();
  const registerRequest = vi.fn();
  registerVoiceInput({ getVoiceInputKey: () => "fixture-voice-key" } as unknown as Store, {
    setPermissionCheckHandler: registerCheck, setPermissionRequestHandler: registerRequest,
  } as unknown as Electron.Session, entry);
  const frame = { url: entry + "#/mintbot" };
  const configured = mocks.handlers.get("settings:voice-input-configured")!;
  expect(configured({ sender: { mainFrame: frame }, senderFrame: frame })).toBe(true);
  expect(() => configured({ sender: { mainFrame: frame }, senderFrame: { url: frame.url } })).toThrow("desktop composer");
  const external = { url: "https://example.com/#/mintbot" };
  expect(() => configured({ sender: { mainFrame: external }, senderFrame: external })).toThrow("desktop composer");

  const details = { requestingUrl: frame.url, isMainFrame: true, mediaType: "audio", mediaTypes: ["audio"] };
  const check = registerCheck.mock.calls[0]![0];
  const request = registerRequest.mock.calls[0]![0];
  expect(check(null, "media", "", details)).toBe(true);
  expect(check(null, "media", "", { ...details, isMainFrame: false })).toBe(false);
  const done = vi.fn();
  request(null, "media", done, details);
  request(null, "media", done, { ...details, mediaTypes: ["audio", "video"] });
  expect(done.mock.calls).toEqual([[true], [false]]);
});
