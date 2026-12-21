import { app, BrowserWindow, ipcMain, nativeImage, shell } from "electron";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { DesktopAppIconIssue, DesktopAppIconPreference, DesktopAppIconState } from "../../shared/desktop-app-icon";
import { emHome, getResourcesDir } from "../utils/paths";
import { dockIconPath, setDockAppIcon } from "../utils/dock-icon";
import { atomicWrite } from "./native-config-storage";
import { isMiBoRenderer } from "./mibo-desktop-settings";
import { isMiBoWorkspace } from "./mibo-workspace";
import { getWindowsShortcutFolders, isRegularShortcut, isSelectedWindowsStartIcon, notifyWindowsIconItems, updateEasyMintShortcuts, windowsAppIconPaths } from "./windows-app-shortcuts";

const assetsDirectory = () => path.join(__dirname, "..", "..", "..", "assets");
const windowsIconPaths = () => windowsAppIconPaths(app.isPackaged, getResourcesDir(), assetsDirectory());
const defaultPreference: DesktopAppIconPreference = { legacy: false, dark: false };
const currentPreference = (): DesktopAppIconPreference => state.supported ? { legacy: state.legacy, dark: state.dark } : defaultPreference;
const choiceSchema = z.object({ legacy: z.boolean().optional(), dark: z.boolean().optional() }).strict();

export function workspaceIconPath(preference = currentPreference()): string {
  const { legacy, dark } = preference;
  if (process.platform === "win32") {
    const icons = windowsIconPaths();
    return legacy ? (dark ? icons.legacyDark : icons.legacy) : (dark ? icons.currentDark : icons.current);
  }
  if (process.platform === "darwin") return dockIconPath(preference);
  if (legacy) return path.join(getResourcesDir(), "legacy-app-icon", `legacy-desktop-${dark ? "dark" : "light"}.png`);
  if (dark && app.isPackaged) return path.join(getResourcesDir(), "icon-dark.png");
  return path.join(assetsDirectory(), dark ? "icon-dark.png" : "icon.png");
}

let state: DesktopAppIconState = { supported: false };
let setting = false;
const preferenceFile = () => path.join(emHome(), "desktop-app-icon.json");
function broadcast() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed() && isMiBoWorkspace(win.webContents)) {
      win.webContents.send("app:icon-changed", state);
    }
  }
}
function rememberIssue(issue: DesktopAppIconIssue | undefined) {
  if (state.supported) { state = { ...state, issue }; broadcast(); }
}

const windowsNotifications = new Set<string>();
async function windowsShortcuts(preference: DesktopAppIconPreference): Promise<DesktopAppIconIssue | undefined> {
  if (!app.isPackaged) return;
  const icons = windowsIconPaths();
  const selected = workspaceIconPath(preference);
  if (nativeImage.createFromPath(selected).isEmpty()) throw new Error("Shortcut icon is unavailable");
  let folders: Awaited<ReturnType<typeof getWindowsShortcutFolders>> | undefined;
  try { folders = await getWindowsShortcutFolders(); } catch { /* still attempt the personal desktop */ }
  const result = updateEasyMintShortcuts({
    exists: isRegularShortcut,
    read: shell.readShortcutLink,
    // Electron types require a target even for "update"; at runtime its update
    // operation changes only supplied fields. Do not rewrite the existing target.
    write: (file, icon) => shell.writeShortcutLink(file, "update", icon as Electron.ShortcutDetails),
  }, [app.getPath("desktop"), ...(folders ? [folders.programs] : [])], "EasyMint", process.execPath,
  icons, selected, folders?.common);
  for (const file of result.affected) windowsNotifications.add(file);
  const sharedStartBlocked = result.issue === "commonStart" || result.issue === "commonStartDesktopApplied";
  if (windowsNotifications.size || sharedStartBlocked) {
    const startIcon = await notifyWindowsIconItems([...windowsNotifications], sharedStartBlocked);
    windowsNotifications.clear();
    // A shared .lnk can stay unchanged while the single Shell Start entry takes
    // its icon from a writable current-user shortcut. Confirm that binding before hiding the warning.
    if (folders && sharedStartBlocked && isSelectedWindowsStartIcon(startIcon, selected)) return;
  }
  return !folders ? "shortcuts" : result.issue;
}

export function registerDesktopAppIcon(rendererEntry: string, applyTrayIcon?: (icon: Electron.NativeImage) => void) {
  const platform = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "windows" :
    process.platform === "linux" ? "linux" : undefined;
  let startup: Promise<void> | undefined;
  if (platform) {
    let preference = defaultPreference;
    let issue: "save" | undefined;
    try {
      const saved: unknown = JSON.parse(readFileSync(preferenceFile(), "utf8"));
      // Older installations persisted only the legacy-icon boolean.
      if (typeof saved === "boolean") preference = { legacy: saved, dark: false };
      else {
        const parsed = choiceSchema.safeParse(saved);
        if (parsed.success) preference = { legacy: parsed.data.legacy ?? false, dark: parsed.data.dark ?? false };
        else issue = "save";
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        issue = "save";
        console.error("[appearance] Cannot read application icon preference");
      }
    }
    state = { supported: true, platform, ...preference, issue };
    if (platform === "mac") {
      try {
        if (!setDockAppIcon(preference)) throw new Error("Dock icon unavailable");
      } catch {
        try { setDockAppIcon(defaultPreference); } catch { /* signed bundle icon remains */ }
        rememberIssue("window");
      }
    } else if (platform === "windows" && app.isPackaged) {
      startup = windowsShortcuts(preference).then(result => {
        if (result) rememberIssue(result);
      }, () => rememberIssue("shortcuts"));
    }
  }

  function assertWorkspace(event: Electron.IpcMainInvokeEvent) {
    if (!isMiBoWorkspace(event.sender) || !isMiBoRenderer(event, rendererEntry)) throw new Error("Inactive EasyMint workspace");
  }
  ipcMain.handle("app:icon-get", event => { assertWorkspace(event); return state; });
  ipcMain.handle("app:icon-set", async (event, raw: unknown) => {
    assertWorkspace(event);
    const change = choiceSchema.parse(typeof raw === "boolean" ? { legacy: raw } : raw);
    if (!state.supported) throw new Error("Invalid application icon selection");
    if (setting) throw new Error("Application icon update already running");
    setting = true;
    try {
      if (startup) await startup;
      const before = state;
      if (!before.supported) throw new Error("Invalid application icon selection");
      const preference = { legacy: change.legacy ?? before.legacy, dark: change.dark ?? before.dark };
      const icon = nativeImage.createFromPath(workspaceIconPath(preference));
      if (icon.isEmpty()) { rememberIssue("window"); return state; }
      try { atomicWrite(preferenceFile(), JSON.stringify(preference)); }
      catch { rememberIssue("save"); return state; }
      state = { ...before, ...preference, issue: undefined };
      let failed = false;
      if (before.platform === "mac") {
        try {
          if (!setDockAppIcon(preference)) throw new Error("Dock icon unavailable");
        } catch {
          try { atomicWrite(preferenceFile(), JSON.stringify({legacy:before.legacy,dark:before.dark})); state = before; }
          catch { /* state reflects the saved choice */ }
          rememberIssue("window");
          return state;
        }
      } else {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed() && !win.webContents.isDestroyed() && isMiBoWorkspace(win.webContents)) {
            try { win.setIcon(icon); } catch { failed = true; }
          }
        }
      }
      try { applyTrayIcon?.(icon); } catch { failed = true; }
      broadcast(); // Running icons do not wait for the Windows Shell.
      let shortcutIssue: DesktopAppIconIssue | undefined;
      if (before.platform === "windows") {
        try { shortcutIssue = await windowsShortcuts(preference); } catch { shortcutIssue = "shortcuts"; }
      }
      if (failed || shortcutIssue) rememberIssue(failed ? "window" : shortcutIssue);
      return state;
    } finally { setting = false; }
  });
}
