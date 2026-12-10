import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { Store } from "./store";
import { saveCloseToTrayNoticeDismissed } from "./close-to-tray-notice";
import { broadcast } from "./ipc-broadcast";

vi.mock("electron", () => ({app: {isPackaged: false, getPath: () => os.tmpdir()}}));
vi.mock("./ipc-broadcast", () => ({broadcast: vi.fn()}));

it("stores one persistent preference for the native dialog and the general settings page, then notifies open windows", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-tray-notice-"));
  try {
    expect(new Store(dir).getSettings().closeToTrayNoticeDismissed).toBe(false);
    for (const dismissed of [true, false]) {
      saveCloseToTrayNoticeDismissed(new Store(dir), dismissed);
      expect(new Store(dir).getSettings().closeToTrayNoticeDismissed).toBe(dismissed);
      const raw = JSON.parse(fs.readFileSync(path.join(dir, "em-settings.json"), "utf8"));
      expect(raw.appearance.closeToTrayNoticeDismissed).toBe(dismissed);
      expect(raw.closeToTrayNoticeDismissed).toBeUndefined();
      expect(broadcast).toHaveBeenLastCalledWith("settings:closeToTrayNoticeChanged", dismissed);
    }
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
