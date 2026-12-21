import { app, BrowserWindow, shell } from "electron";
import { openWorkspaceLink } from "./workspace-links";
import { autoUpdater } from "electron-updater";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { gt, valid } from "semver";
import { prepareMacInstall, finishMacInstalls } from "./mac-installer";
import { atomicWrite } from "./native-config-storage";
import { isPendingMacArtifact, inspectInstallerCache, reclaimInstalledArtifact, clearInstallerDownloads, type InstallerState } from "./installer-cache";

/**
 * 自动更新 — 检测+下载（electron-updater）+ 安装（shell 脚本）
 * 不走 ShipIt，无需 Apple 开发者签名。
 */

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "no-update"
  | "error";

export interface UpdateStatusPayload {
  status: UpdateStatus;
  version?: string;
  percent?: number;
  transferred?: number;  // 已下载字节
  totalSize?: number;    // 安装包总字节
  errorMessage?: string;
  errorPhase?: "check" | "download";
}

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const INITIAL_DELAY_MS = 10 * 1000;
const RELEASES_URL = "https://github.com/tianemon/EasyMint/releases/latest";

let detectedVersion: string | null = null;      // update-available 时记录的版本号
let downloadedVersion: string | null = null;   // 已下载完成的版本号
let downloadedFile: string | null = null;      // electron-updater 下载到本地的文件路径
let macInstallInFlight = false;
let checking = false;                          // 防重入:检查请求进行中(自动/手动同时触发只发一次)
let downloading = false;                       // 防重入:发现更新后下载在途(available→downloaded,可能数分钟)
let manualCheckDone = false;                   // 用户手动点过「检查更新」→ 取消后续自动检查
let reachedDownload = false;                   // 是否已进入下载阶段(error 时据此区分「检测失败」/「下载失败」)

/** 下载状态持久化路径(userData,重启后红点/气泡仍在;安装后启动时自清) */
function persistPath(): string {
  return path.join(app.getPath("userData"), "update-downloaded.json");
}

function loadPersistedDownload(): { version: string; file: string | null } | null {
  try {
    if (!fs.existsSync(persistPath())) return null;
    const d = JSON.parse(fs.readFileSync(persistPath(), "utf-8")) as { version?: string; file?: string | null };
    return d?.version ? { version: d.version, file: d.file ?? null } : null;
  } catch { return null; }
}

function persistDownload(): void {
  if(!downloadedFile)return;
  try {
    atomicWrite(persistPath(), JSON.stringify({ version: downloadedVersion, file: downloadedFile }));
  } catch { /* 持久化失败不影响本次会话 */ }
}

function clearPersistedDownload(): boolean {
  try { fs.rmSync(persistPath(), { force: true }); return true; }
  catch { return false; }
}

function isStableUpgrade(version: unknown): version is string {
  const installed = valid(app.getVersion());
  return typeof version === "string" && /^\d+\.\d+\.\d+$/u.test(version)
    && valid(version) === version && !!installed && gt(version, installed);
}

function restorePersistedDownload(): void {
  const persisted = loadPersistedDownload();
  if (!persisted) return;
  if (!isStableUpgrade(persisted.version) || typeof persisted.file!=="string") {
    clearPersistedDownload();
  } else if (process.platform === "darwin") {
    // Other platforms must reattach their cached download through electron-updater.
    if(!isPendingMacArtifact(updaterCacheDir(),persisted.version,persisted.file)){clearPersistedDownload();return;}
    downloadedVersion = persisted.version;
    downloadedFile = persisted.file;
  }
}

function broadcast(payload: UpdateStatusPayload): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("app:update-status", payload);
  }
}

function setupListeners(): void {
  // electron-updater enables prereleases for prerelease installations by default.
  // Restrict both feed selection and the manifest itself, retaining minimum-OS checks.
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  const supports = autoUpdater.isUpdateSupported;
  autoUpdater.isUpdateSupported = info => isStableUpgrade(info.version) && supports(info);

  autoUpdater.on("checking-for-update", () => {
    reachedDownload = false;   // 新一轮检测:下载阶段归零
    broadcast({ status: "checking" });
  });

  autoUpdater.on("update-available", (info) => {
    if (!isStableUpgrade(info.version)) return;
    detectedVersion = info.version;
    downloading = true; // 下载在途:后续检查请求直接忽略,避免重复触发导致界面状态闪烁
    // 此处只是「发现新版本」,下载尚未真正开始 —— 保持 false,失败仍归检测阶段
    reachedDownload = false;
    broadcast({ status: "available", version: detectedVersion ?? undefined });
    // autoDownload: true，electron-updater 自动开始下载
  });

  autoUpdater.on("download-progress", (progress) => {
    reachedDownload = true;   // 收到进度 ⇒ 下载已确实开始,此后的失败归下载阶段
    broadcast({
      status: "downloading",
      version: detectedVersion ?? undefined,
      percent: Math.round(progress.percent),
      transferred: progress.transferred,
      totalSize: progress.total,
    });
  });

  autoUpdater.on("update-downloaded", (info) => {
    if (!isStableUpgrade(info.version)) return;
    downloadedVersion = info.version;
    downloadedFile = info.downloadedFile ?? null;
    downloading = false;
    persistDownload(); // 持久化:重启后红点/气泡仍在
    broadcast({ status: "downloaded", version: downloadedVersion ?? undefined });
  });

  autoUpdater.on("update-not-available", () => {
    downloading = false;
    broadcast({ status: "no-update" });
  });

  autoUpdater.on("error", (err) => {
    const message = err instanceof Error ? err.message : String(err);
    downloading = false;
    // 已进过下载阶段 ⇒ 这次失败出在下载;否则归检测(含握手/元数据阶段)
    broadcast({ status: "error", errorMessage: message, errorPhase: reachedDownload ? "download" : "check" });
  });

  // electron-updater 负责下载（进度准），我们只接管安装
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
}

export function startAutoUpdater(): void {
  if (app.isPackaged === false || process.platform === "linux") return;
  restorePersistedDownload();
  setupListeners();
  // Only after a packaged launch confirms the downloaded target version. No network or full-disk scan.
  setTimeout(() => {
    if(process.platform==="darwin") void finishMacInstalls(updaterCacheDir(),macAppPath(),app.getVersion()).catch(()=>{});
    void runCacheMaintenance();
  }, 2000).unref();

  const checkOnce = () => {
    if (downloadedVersion) return;   // 已下载完成,不再检查
    if (manualCheckDone) return;     // 用户已手动点过「检查更新」→ 取消自动检查,不再打扰
    if (checking || downloading) return; // 检查请求在途 / 下载在途 → 忽略,防重复触发界面闪烁
    checking = true;
    autoUpdater.checkForUpdates().catch(() => {
      broadcast({ status: "error", errorMessage: "检测请求失败", errorPhase: "check" });
    }).finally(() => { checking = false; });
  };

  setInterval(checkOnce, CHECK_INTERVAL_MS);
  setTimeout(checkOnce, INITIAL_DELAY_MS);
}

export function checkForUpdatesManually(sender?: Electron.WebContents): void {
  // 用户主动检查过 → 取消后续自动检查（自动检查不再打扰）
  manualCheckDone = true;
  if (process.platform === "linux") {
    try {
      const host = sender ?? BrowserWindow.getFocusedWindow()?.webContents;
      if (!host) throw new Error("没有可用的窗口");
      openWorkspaceLink(host, RELEASES_URL);
      broadcast({status:"idle"});
    } catch (error) {
      broadcast({ status: "error", errorPhase: "check", errorMessage: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  if (app.isPackaged === false) {
    broadcast({ status: "no-update" });
    return;
  }
  if (downloadedVersion) {
    broadcast({ status: "downloaded", version: downloadedVersion });
    return;
  }
  if (checking || downloading) return;  // 检查请求/下载在途,手动点击忽略(界面已有对应状态)
  checking = true;
  autoUpdater.checkForUpdates().catch(() =>
    broadcast({ status: "error", errorMessage: "检测请求失败", errorPhase: "check" })
  ).finally(() => { checking = false; });
}

function macAppPath(){return path.dirname(path.dirname(path.dirname(app.getPath("exe"))));}

/** Windows 委托 NSIS，macOS 使用 ZIP 替换，Linux 提供发行包下载入口。 */
export function installUpdate(sender?: Electron.WebContents): void {
  if (process.platform === "linux") { checkForUpdatesManually(sender); return; }
  if (!downloadedVersion) return;

  if (process.platform === "win32") {
    autoUpdater.quitAndInstall(false, true);
    return;
  }

  // macOS: shell 脚本解压 zip → 替换 app → 重启
  if (!downloadedFile || !isPendingMacArtifact(updaterCacheDir(),downloadedVersion,downloadedFile)) {
    // A stale badge cannot pin the UI forever. Keep the files; SDK validates/reuses or reacquires them on retry.
    downloadedVersion=null;downloadedFile=null;clearPersistedDownload();
    broadcast({status:"error",errorPhase:"download",errorMessage:"更新包记录无效，请重新检查更新。"});
    return;
  }

  if(macInstallInFlight)return;
  const {script}=prepareMacInstall(updaterCacheDir(),macAppPath(),downloadedFile,downloadedVersion);
  macInstallInFlight=true;
  const installer=spawn("/bin/bash",[script],{detached:true,stdio:"ignore"});
  installer.once("spawn",()=>{installer.unref();app.quit();});
  installer.once("error",error=>{macInstallInFlight=false;broadcast({status:"error",errorMessage:error.message});});

}

export function hasDownloadedUpdate(): boolean {
  return downloadedVersion !== null;
}

export function getDownloadedVersion(): string | null {
  return downloadedVersion;
}

/** electron-updater 缓存目录，不同平台位置不同 */
function updaterCacheDir(): string {
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Caches", "easymint-updater");
  if (process.platform === "win32") return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "easymint-updater");
  return path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "easymint-updater"); // linux
}

function installerState():InstallerState {
  return {root:updaterCacheDir(),version:app.getVersion(),platform:process.platform,arch:process.arch,
    packaged:app.isPackaged===true,downloading:()=>downloading,busy:()=>downloading||macInstallInFlight};
}
let currentMaintenance:ReturnType<typeof reclaimInstalledArtifact> | undefined;
function notifyCacheChanged(){
  for(const win of BrowserWindow.getAllWindows())if(!win.isDestroyed())win.webContents.send("app:update-cache-changed");
}
function runCacheMaintenance() {
  if(currentMaintenance)return currentMaintenance;
  currentMaintenance=reclaimInstalledArtifact(installerState()).then(result=>{
    if(result.cleaned.length)notifyCacheChanged();
    return result;
  }).finally(()=>{currentMaintenance=undefined;});
  return currentMaintenance;
}
export async function clearUpdateCache(){
  // Let the existing automatic checksum read finish before deleting the files.
  if(currentMaintenance)await currentMaintenance;
  const state=installerState();
  if(state.busy())return {cleaned:[],errors:["Update is in progress"]};
  const result=clearInstallerDownloads(state);
  downloadedVersion=null;
  downloadedFile=null;
  detectedVersion=null;
  reachedDownload=false;
  if(!clearPersistedDownload())result.errors.push("Could not clear the update status record");
  broadcast({status:"idle"});
  notifyCacheChanged();
  return result;
}
export function getUpdateCacheSummary(){return inspectInstallerCache(installerState());}
export function getUpdateCacheSize(){return getUpdateCacheSummary().total;}

/** 打开更新缓存目录 */
export function openUpdateCacheDir(): void {
  const dir = updaterCacheDir();
  if (fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) void shell.openPath(dir);
}

/** 仅供测试：直接驱动事件监听，绕开 startAutoUpdater 的定时器 */
export const autoUpdaterInternals = { setupListeners };
