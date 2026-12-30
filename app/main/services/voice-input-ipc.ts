import { BrowserWindow, ipcMain, type IpcMainInvokeEvent, type Session, type WebContents } from "electron";
import { z } from "zod";
import { broadcast } from "./ipc-broadcast";
import { canReuseOfficialDeepSeekKey, getOfficialDeepSeekKey } from "./deepseek-key";
import type { Store } from "./store";
import { transcribeVoiceInput } from "./voice-input";
import type { VoiceInputResult } from "../../shared/voice-input";
import { permitsMiBoLiveAudio } from "./mibo-live-desktop";
import { bindVoiceHoldShortcut } from "./voice-hold-shortcut";

export function registerVoiceInput(store: Store, session: Session, rendererEntry: string): void {
  const allowed = new URL(rendererEntry).href;
  const isDesktopPage = (raw: string | undefined) => {
    if (!raw) return false;
    const url = URL.parse(raw);
    if (!url) return false;
    url.hash = "";
    return url.href === allowed;
  };
  const requireDesktop = (event: IpcMainInvokeEvent) => {
    if (event.senderFrame !== event.sender.mainFrame || !isDesktopPage(event.senderFrame?.url)) {
      throw new Error("Voice input is only available from the desktop composer");
    }
  };
  // Media checks and requests are separate in Electron. Keep audio capture on the
  // trusted app page and retain Electron's default behavior for other permissions.
  session.setPermissionCheckHandler((contents, permission, _origin, details) => {
    if (permission !== "media") return true;
    return details.mediaType === "audio" && details.isMainFrame &&
      isDesktopPage(details.requestingUrl || contents?.getURL()) && (!!store.getVoiceInputKey() || permitsMiBoLiveAudio(contents));
  });
  session.setPermissionRequestHandler((contents, permission, done, details) => {
    if (permission !== "media") return done(true);
    const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes;
    return done(details.isMainFrame && types?.length === 1 && types[0] === "audio" &&
      isDesktopPage(details.requestingUrl || contents.getURL()) && (!!store.getVoiceInputKey() || permitsMiBoLiveAudio(contents)));
  });

  const running = new Map<number, { id: string; controller: AbortController }>();
  const holdShortcuts = new WeakMap<WebContents, () => void>();
  ipcMain.handle("voice-input:hold-shortcut-active", (event, enabled: unknown) => {
    requireDesktop(event);
    const active = z.boolean().parse(enabled);
    const contents = event.sender;
    if (process.platform !== "darwin" || contents.isDestroyed()) return;
    if (!active) holdShortcuts.get(contents)?.();
    else if (!holdShortcuts.has(contents)) {
      const window = BrowserWindow.fromWebContents(contents);
      if (window) holdShortcuts.set(contents, bindVoiceHoldShortcut(window, () => holdShortcuts.delete(contents)));
    }
  });
  const validateKey = z.string().trim().max(512).regex(/^[\x21-\x7e]*$/u);
  const saveKey = (key: string) => {
    store.saveVoiceInputKey(key);
    if (!key) for (const operation of running.values()) operation.controller.abort();
    broadcast("settings:voice-input-changed", !!key);
    return !!key;
  };
  ipcMain.handle("settings:voice-input-configured", (event) => {
    requireDesktop(event);
    return !!store.getVoiceInputKey();
  });
  ipcMain.handle("settings:voice-input-key-length", event => {
    requireDesktop(event);
    return store.getVoiceInputKey()?.length ?? 0;
  });
  ipcMain.handle("settings:voice-input-reveal-key", event => {
    requireDesktop(event);
    return store.getVoiceInputKey();
  });
  ipcMain.handle("settings:voice-input-save-key", (event, value: unknown) => {
    requireDesktop(event);
    return saveKey(validateKey.parse(value));
  });
  ipcMain.handle("settings:voice-input-can-reuse-deepseek-key", async (event) => {
    requireDesktop(event);
    return canReuseOfficialDeepSeekKey(store);
  });
  ipcMain.handle("settings:voice-input-use-deepseek-key", async (event) => {
    requireDesktop(event);
    const key = await getOfficialDeepSeekKey(store);
    return key ? saveKey(key) : false;
  });
  ipcMain.handle("voice-input:transcribe", async (event, requestId: unknown, audio: unknown): Promise<VoiceInputResult> => {
    requireDesktop(event);
    const id = z.uuid().parse(requestId);
    const sender = event.sender;
    const senderId = sender.id;
    if (running.has(senderId)) return { ok: false, reason: "busy" };
    const controller = new AbortController();
    const operation = { id, controller };
    const releaseSlot = () => {
      if (running.get(senderId) === operation) running.delete(senderId);
    };
    const abort = () => {
      releaseSlot();
      controller.abort();
    };
    const key = store.getVoiceInputKey();
    running.set(senderId, operation);
    sender.once("destroyed", abort);
    sender.once("did-navigate", abort);
    sender.once("render-process-gone", abort);
    try {
      return await transcribeVoiceInput(key, audio, controller.signal);
    } finally {
      sender.removeListener("destroyed", abort);
      sender.removeListener("did-navigate", abort);
      sender.removeListener("render-process-gone", abort);
      releaseSlot();
    }
  });
  ipcMain.handle("voice-input:cancel", (event, requestId: unknown) => {
    requireDesktop(event);
    const operation = running.get(event.sender.id);
    if (operation && operation.id === requestId) operation.controller.abort();
  });
}
