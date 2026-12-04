import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import { WEB_ACCESS_PROVIDERS } from "../../shared/web-access";
import type { Store } from "./store";

const provider = z.enum(WEB_ACCESS_PROVIDERS);
const changeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("select"), provider }).strict(),
  z.object({
    action: z.literal("saveKey"), provider,
    key: z.string().trim().max(512).regex(/^[\x21-\x7e]*$/u),
  }).strict(),
]);

export function registerWebAccessSettings(store: Store, rendererEntry: string, onAvailabilityChanged: () => void): void {
  const allowed = new URL(rendererEntry).href;
  function requireSettingsPage(event: IpcMainInvokeEvent): void {
    const frame = event.senderFrame;
    const url = frame && URL.parse(frame.url);
    if (url) url.hash = "";
    if (frame !== event.sender.mainFrame || url?.href !== allowed) throw new Error("Web access settings require the desktop app");
  }

  ipcMain.handle("settings:web-access", (event) => {
    requireSettingsPage(event);
    return store.getWebAccessSettings();
  });
  ipcMain.handle("settings:web-access-update", (event, input: unknown) => {
    requireSettingsPage(event);
    const { settings, availabilityChanged } = store.updateWebAccessSettings(changeSchema.parse(input));
    if (availabilityChanged) onAvailabilityChanged();
    return settings;
  });
}
