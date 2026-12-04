import path from "node:path";
import type { BrowserWindow } from "electron";
import type { VoiceHoldShortcut } from "../../shared/voice-input";

type MacVoiceHoldShortcut = {
  watch(handle: Buffer, listener: (action: "press" | "release") => void): unknown;
  unwatch(token: unknown): void;
};

export function bindVoiceHoldShortcut(window: BrowserWindow, onDispose: () => void): () => void {
  const contents = window.webContents;
  const native = require(path.join(__dirname, "voice-hold-shortcut.node")) as MacVoiceHoldShortcut;
  let held = false;
  const release = (action: VoiceHoldShortcut) => {
    if (!held) return;
    held = false;
    if (!contents.isDestroyed()) contents.send("voice-input:hold-shortcut", action);
  };
  const token = native.watch(window.getNativeWindowHandle(), action => {
    if (action === "release") {
      release("release");
      return;
    }
    if (!held && !contents.isDestroyed()) {
      held = true;
      contents.send("voice-input:hold-shortcut", "press");
    }
  });
  const blur = () => release("cancel");
  const dispose = () => {
    native.unwatch(token);
    window.removeListener("blur", blur);
    contents.removeListener("blur", blur);
    contents.removeListener("did-navigate", dispose);
    contents.removeListener("render-process-gone", dispose);
    contents.removeListener("destroyed", dispose);
    onDispose();
  };
  window.on("blur", blur);
  contents.on("blur", blur);
  contents.once("did-navigate", dispose);
  contents.once("render-process-gone", dispose);
  contents.once("destroyed", dispose);
  return dispose;
}
