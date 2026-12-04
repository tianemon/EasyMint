import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import { WEB_ACCESS_PROVIDERS, WEB_FETCH_PROVIDERS, type WebAccessChange } from "../../shared/web-access";
import { canReuseOfficialDeepSeekKey, getOfficialDeepSeekKey } from "./deepseek-key";
import type { Store } from "./store";

const provider = z.enum(WEB_ACCESS_PROVIDERS);
const changeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("select"), provider }).strict(),
  z.object({ action: z.literal("selectFetch"), provider: z.enum(WEB_FETCH_PROVIDERS) }).strict(),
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

  function update(change: WebAccessChange) {
    const { settings, availabilityChanged } = store.updateWebAccessSettings(change);
    if (availabilityChanged) onAvailabilityChanged();
    return settings;
  }

  ipcMain.handle("settings:web-access", (event) => {
    requireSettingsPage(event);
    return store.getWebAccessSettings();
  });
  ipcMain.handle("settings:web-access-update", (event, input: unknown) => {
    requireSettingsPage(event);
    return update(changeSchema.parse(input));
  });
  ipcMain.handle("settings:web-access-can-reuse-deepseek-key", (event) => {
    requireSettingsPage(event);
    return canReuseOfficialDeepSeekKey(store);
  });
  ipcMain.handle("settings:web-access-use-deepseek-key", async (event) => {
    requireSettingsPage(event);
    const key = await getOfficialDeepSeekKey(store);
    return key ? update({ action: "saveKey", provider: "deepseek", key }) : null;
  });
}
