import { broadcast } from "./ipc-broadcast";
import type { Store } from "./store";

/** Both the native checkbox and the Settings radios publish only after a successful write. */
export function saveCloseToTrayNoticeDismissed(store: Store, dismissed: boolean): void {
  store.saveSettings({ ...store.getSettings(), closeToTrayNoticeDismissed: dismissed });
  broadcast("settings:closeToTrayNoticeChanged", dismissed);
}
