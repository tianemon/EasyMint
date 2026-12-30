import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { VoiceInputResult } from "../../shared/voice-input";
import { registerVoiceInput } from "./voice-input-ipc";
import type { Store } from "./store";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  config: vi.fn(),
  transcribe: vi.fn(),
}));
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) } }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
vi.mock("./native-config", () => ({ getNativeConfig: mocks.config }));
vi.mock("./voice-input", () => ({ transcribeVoiceInput: mocks.transcribe }));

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
  const length = mocks.handlers.get("settings:voice-input-key-length")!;
  expect(length({ sender: { mainFrame: frame }, senderFrame: frame })).toBe("fixture-voice-key".length);
  expect(() => length({ sender: { mainFrame: frame }, senderFrame: { url: frame.url } })).toThrow("desktop composer");
  const reveal = mocks.handlers.get("settings:voice-input-reveal-key")!;
  expect(reveal({ sender: { mainFrame: frame }, senderFrame: frame })).toBe("fixture-voice-key");
  expect(() => reveal({ sender: { mainFrame: frame }, senderFrame: { url: frame.url } })).toThrow("desktop composer");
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

it.each(["did-navigate", "render-process-gone"])("releases the transcription slot on %s before the old request settles", async (eventName) => {
  const entry = "file:///test/index.html";
  const sender = Object.assign(new EventEmitter(), { id: 1, mainFrame: { url: entry + "#/mintbot" } });
  const signals: AbortSignal[] = [];
  const finish: ((result: VoiceInputResult) => void)[] = [];
  mocks.transcribe.mockReset().mockImplementation((_key: string, _audio: unknown, signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<VoiceInputResult>(resolve => finish.push(resolve));
  });
  registerVoiceInput({ getVoiceInputKey: () => "fixture-voice-key" } as unknown as Store, {
    setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(),
  } as unknown as Electron.Session, entry);
  const transcribe = () => mocks.handlers.get("voice-input:transcribe")!(
    { sender, senderFrame: sender.mainFrame }, randomUUID(), new ArrayBuffer(46),
  );

  const oldRequest = transcribe();
  sender.emit("did-navigate-in-page");
  expect(signals[0]?.aborted).toBe(false);
  sender.emit(eventName);
  expect(signals[0]?.aborted).toBe(true);

  sender.mainFrame = { url: entry + "#/mintbot" };
  const newRequest = transcribe();
  expect(mocks.transcribe).toHaveBeenCalledTimes(2);
  finish[0]!({ ok: false, reason: "cancelled" });
  await expect(oldRequest).resolves.toEqual({ ok: false, reason: "cancelled" });
  await expect(transcribe()).resolves.toEqual({ ok: false, reason: "busy" });
  expect(signals[1]?.aborted).toBe(false);
  finish[1]!({ ok: true, text: "新版页面的转写" });
  await expect(newRequest).resolves.toEqual({ ok: true, text: "新版页面的转写" });
  expect(sender.eventNames()).toEqual([]);
});
