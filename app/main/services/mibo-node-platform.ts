import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";

// Build adapter for shared services that also serve the desktop. No windows,
// dialogs or app-controlled privileges are available in the service process.
const resources = process.env.EASYMINT_MIBO_RESOURCES;
if (resources) Object.defineProperty(process, "resourcesPath", { value: resources });

export const app = Object.assign(new EventEmitter(), {
  isPackaged: Boolean(resources),
  isReady: () => false,
  getLocale: () => Intl.DateTimeFormat().resolvedOptions().locale,
  getVersion: () => process.env.EASYMINT_MIBO_VERSION ?? "dev",
  getAppPath: () => resources ? path.dirname(resources) : process.cwd(),
  getPath(name: string) {
    if (name === "temp") return os.tmpdir();
    if (name === "home") return os.homedir();
    if (name === "userData") return process.env.EASYMINT_HOME ?? path.join(os.homedir(), ".easymint");
    if (name === "documents") return path.join(process.env.EASYMINT_HOME ?? os.homedir(), "documents");
    throw new Error("该桌面路径在 MiBo 服务中不可用。");
  },
});

export const BrowserWindow = { getAllWindows: () => [], fromWebContents: () => undefined, fromId: () => undefined };
const noDesktop = () => { throw new Error("此动作需要 EasyMint 桌面。"); };
// Shared desktop code checks support before trying to show a native notification.
export class Notification {
  static isSupported() { return false; }
  show = noDesktop;
}
export const dialog = { showOpenDialog: noDesktop, showMessageBox: noDesktop };
export const Menu = { buildFromTemplate: noDesktop };
export const clipboard = { writeText: noDesktop };
export const shell = { openExternal: noDesktop, openPath: noDesktop, showItemInFolder: noDesktop };
export const ipcMain = { handle: noDesktop };
export const powerMonitor = new EventEmitter();
export const safeStorage = { isEncryptionAvailable: () => false, decryptString: noDesktop, encryptString: noDesktop };
export const net = { fetch: globalThis.fetch };
