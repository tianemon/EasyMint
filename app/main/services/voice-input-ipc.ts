import { ipcMain, type IpcMainInvokeEvent, type Session } from "electron";
import { z } from "zod";
import { broadcast } from "./ipc-broadcast";
import type { Store } from "./store";
import { transcribeVoiceInput } from "./voice-input";
import type { VoiceInputResult } from "../../shared/voice-input";

export function registerVoiceInput(store: Store, session: Session, rendererEntry: string): void {
  const allowed = new URL(rendererEntry).href;
  const isDesktopPage = (raw: string | undefined) => {
    if (!raw) return false;
    const url = URL.parse(raw);
    if (!url || url.hash === "#/mintbot") return false;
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
      isDesktopPage(details.requestingUrl || contents?.getURL()) && !!store.getVoiceInputKey();
  });
  session.setPermissionRequestHandler((contents, permission, done, details) => {
    if (permission !== "media") return done(true);
    const types = (details as Electron.MediaAccessPermissionRequest).mediaTypes;
    return done(details.isMainFrame && types?.length === 1 && types[0] === "audio" &&
      isDesktopPage(details.requestingUrl || contents.getURL()) && !!store.getVoiceInputKey());
  });

  const running = new Map<number, { id: string; controller: AbortController }>();
  ipcMain.handle("settings:voice-input-configured", (event) => {
    requireDesktop(event);
    return !!store.getVoiceInputKey();
  });
  ipcMain.handle("settings:voice-input-save-key", (event, value: unknown) => {
    requireDesktop(event);
    const key = z.string().trim().max(512).regex(/^[\x21-\x7e]*$/u).parse(value);
    store.saveVoiceInputKey(key);
    if (!key) for (const operation of running.values()) operation.controller.abort();
    broadcast("settings:voice-input-changed", !!key);
    return !!key;
  });
  ipcMain.handle("voice-input:transcribe", async (event, requestId: unknown, audio: unknown): Promise<VoiceInputResult> => {
    requireDesktop(event);
    const id = z.uuid().parse(requestId);
    const sender = event.sender;
    const senderId = sender.id;
    if (running.has(senderId)) return { ok: false, reason: "busy" };
    const controller = new AbortController();
    const abort = () => controller.abort();
    const key = store.getVoiceInputKey();
    running.set(senderId, { id, controller });
    sender.once("destroyed", abort);
    try {
      return await transcribeVoiceInput(key, audio, controller.signal);
    } finally {
      sender.removeListener("destroyed", abort);
      running.delete(senderId);
    }
  });
  ipcMain.handle("voice-input:cancel", (event, requestId: unknown) => {
    requireDesktop(event);
    const operation = running.get(event.sender.id);
    if (operation && operation.id === requestId) operation.controller.abort();
  });
}
