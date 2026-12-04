// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { VoiceHoldShortcut } from "@shared/voice-input";
import { startVoiceCapture, type VoiceCapture } from "../lib/voice-capture";
import { VoiceInputButton } from "./VoiceInputButton";

vi.mock("../lib/voice-capture", () => ({ startVoiceCapture: vi.fn() }));
vi.mock("./settings/VoiceInputSettings", () => ({
  useVoiceInputConfigured: () => true,
  VoiceInputSettingsDialog: () => null,
}));

it("transcribes on release, cancels a hold released during permission, and retains the toggle shortcut", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let holdShortcut!: (action: VoiceHoldShortcut) => void;
  const unsubscribe = vi.fn();
  const setHoldShortcutActive = vi.fn(async () => {});
  const transcribe = vi.fn(async () => ({ ok: true, text: "语音草稿" }));
  vi.stubGlobal("electronAPI", {
    platform: "darwin",
    voiceInput: {
      onHoldShortcut: (callback: typeof holdShortcut) => { holdShortcut = callback; return unsubscribe; },
      setHoldShortcutActive,
      transcribe,
    },
  });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
  const stop = vi.fn(async () => new ArrayBuffer(46));
  const capture = { stop, level: () => 0 };
  const startCapture = vi.mocked(startVoiceCapture).mockResolvedValue(capture);
  const onText = vi.fn();
  const fixture = document.createElement("div");
  document.body.append(fixture);
  const root = createRoot(fixture);
  const hold = (action: VoiceHoldShortcut) => act(async () => holdShortcut(action));
  const toggle = () => act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyM", metaKey: true, shiftKey: true, cancelable: true }));
  });
  try {
    await act(async () => root.render(<VoiceInputButton active owner="composer" onText={onText} />));
    expect(setHoldShortcutActive).toHaveBeenLastCalledWith(true);

    await hold("press");
    expect(startCapture).toHaveBeenCalledOnce();
    expect(transcribe).not.toHaveBeenCalled();
    await hold("release");
    expect(transcribe).toHaveBeenCalledOnce();
    expect(onText).toHaveBeenCalledExactlyOnceWith("语音草稿");

    let allowCapture!: (capture: VoiceCapture) => void;
    startCapture.mockImplementationOnce(() => new Promise(resolve => { allowCapture = resolve; }));
    await hold("press");
    await hold("release");
    expect(startCapture.mock.lastCall?.[0].aborted).toBe(true);
    await act(async () => allowCapture(capture));
    expect(transcribe).toHaveBeenCalledOnce();

    await toggle();
    expect(startCapture).toHaveBeenCalledTimes(3);
    await hold("press");
    await hold("release");
    expect(transcribe).toHaveBeenCalledOnce();
    await toggle();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(transcribe).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    fixture.remove();
    vi.unstubAllGlobals();
  }
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(setHoldShortcutActive).toHaveBeenLastCalledWith(false);
});
