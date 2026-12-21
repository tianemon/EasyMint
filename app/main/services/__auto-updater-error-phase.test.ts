import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerWorkspaceLinks } from "./workspace-links";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 自动更新的失败阶段归因。
 *
 * 背景：`UpdateStatusPayload` 早就带了 `errorMessage` / `errorPhase`，但后端**从来只填 "check"**
 * （下载阶段出错也写死 check），前端也因此拿不到可用信息、只显示一句固定文案。这组用例钉住
 * 「按是否已进过下载阶段归因」这条链路，避免它再次静默退化。
 */

const mocks = vi.hoisted(() => {
  const sent: Array<Record<string, unknown>> = [];
  const handlers: Record<string, Array<(arg?: unknown) => void>> = {};
  const emitter = {
    on: (name: string, fn: (arg?: unknown) => void): void => { (handlers[name] ||= []).push(fn); },
    emit: (name: string, arg?: unknown): void => { for (const fn of handlers[name] ?? []) fn(arg); },
    autoDownload: false,
    autoInstallOnAppQuit: false,
    quitAndInstall: vi.fn(),
    checkForUpdates: vi.fn(async () => null),
  };
  const reset = (): void => {
    for (const key of Object.keys(handlers)) delete handlers[key];
    sent.length = 0;
  };
  return { sent, emitter, reset, userData: "/tmp/em-updater-phase-test", openExternal: vi.fn(async () => {}) };
});

vi.mock("electron", () => ({
  app: { isPackaged: true, getVersion: () => "0.0.0", getPath: () => mocks.userData },
  BrowserWindow: {
    getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: { send: (_channel: string, payload: Record<string, unknown>) => { mocks.sent.push(payload); } },
    }],
  },
  shell: { openPath: () => {}, openExternal: mocks.openExternal },
}));

vi.mock("electron-updater", () => ({ autoUpdater: mocks.emitter }));

import { autoUpdaterInternals, installUpdate, clearUpdateCache, getUpdateCacheSummary, hasDownloadedUpdate, checkForUpdatesManually } from "./auto-updater";

describe("自动更新失败的阶段归因", () => {
  beforeEach(() => { mocks.reset(); });

  it("检测阶段失败 ⇒ errorPhase 为 check，且带上失败原因", () => {
    autoUpdaterInternals.setupListeners();
    mocks.emitter.emit("checking-for-update");
    mocks.emitter.emit("error", new Error("ENOTFOUND registry.example.com"));

    expect(mocks.sent.at(-1)).toMatchObject({
      status: "error",
      errorPhase: "check",
      errorMessage: "ENOTFOUND registry.example.com",
    });
  });

  it("已进过下载阶段后失败 ⇒ errorPhase 为 download（修复前这里恒为 check）", () => {
    autoUpdaterInternals.setupListeners();
    mocks.emitter.emit("checking-for-update");
    mocks.emitter.emit("update-available", { version: "9.9.9" });
    mocks.emitter.emit("download-progress", { percent: 12, transferred: 1, total: 8 });
    mocks.emitter.emit("error", new Error("socket hang up"));

    expect(mocks.sent.at(-1)).toMatchObject({ status: "error", errorPhase: "download" });
  });

  it("只发现新版本、尚未开始下载时失败 ⇒ 仍归检测阶段", () => {
    autoUpdaterInternals.setupListeners();
    mocks.emitter.emit("checking-for-update");
    mocks.emitter.emit("update-available", { version: "9.9.9" });
    mocks.emitter.emit("error", new Error("metadata fetch failed"));

    expect(mocks.sent.at(-1)).toMatchObject({ errorPhase: "check" });
  });

  it("新一轮检测会把阶段归零（上一轮的下载不污染本轮）", () => {
    autoUpdaterInternals.setupListeners();
    mocks.emitter.emit("checking-for-update");
    mocks.emitter.emit("update-available", { version: "9.9.9" });
    mocks.emitter.emit("download-progress", { percent: 12, transferred: 1, total: 8 });
    mocks.emitter.emit("checking-for-update");
    mocks.emitter.emit("error", new Error("boom"));

    expect(mocks.sent.at(-1)).toMatchObject({ errorPhase: "check" });
  });

  it("Linux opens the release download page without starting an installer", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    try {
      autoUpdaterInternals.setupListeners();
      mocks.emitter.emit("update-downloaded", { version: "9.9.9" });
      const sender = Object.assign(new EventEmitter(), {isDestroyed:()=>false}) as Electron.WebContents;
      const route = vi.fn(() => undefined);
      registerWorkspaceLinks(sender, route);
      installUpdate(sender);
      expect(route).toHaveBeenCalledWith("https://github.com/tianemon/EasyMint/releases/latest", false);
      expect(mocks.openExternal).not.toHaveBeenCalled();
      expect(mocks.emitter.quitAndInstall).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(mocks.sent.at(-1)).toMatchObject({ status: "idle" }));
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });
});

it("lets a user abandon a downloaded update and resets the actual update UI state",async()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"em-user-clear-updater-"));
  const originalPlatform=Object.getOwnPropertyDescriptor(process,"platform")!;
  const originalUserData=mocks.userData;
  try{
    Object.defineProperty(process,"platform",{...originalPlatform,value:"win32"});
    vi.stubEnv("LOCALAPPDATA",home);
    mocks.userData=path.join(home,"userdata");
    fs.mkdirSync(mocks.userData);
    const pending=path.join(home,"easymint-updater","pending");
    fs.mkdirSync(pending,{recursive:true});
    const file=path.join(pending,"an-update.exe");
    fs.writeFileSync(file,"downloaded");
    fs.writeFileSync(path.join(home,"easymint-updater","installer.exe"),"diff");
    mocks.reset();
    autoUpdaterInternals.setupListeners();
    mocks.emitter.emit("update-available",{version:"9.9.9"});
    mocks.emitter.emit("update-downloaded",{version:"9.9.9",downloadedFile:file});
    expect(hasDownloadedUpdate()).toBe(true);
    expect(fs.existsSync(path.join(mocks.userData,"update-downloaded.json"))).toBe(true);
    expect(getUpdateCacheSummary()).toMatchObject({active:false,reclaimable:0});
    expect((await clearUpdateCache()).errors).toEqual([]);
    expect(getUpdateCacheSummary().total).toBe(0);
    expect(hasDownloadedUpdate()).toBe(false);
    expect(fs.existsSync(path.join(mocks.userData,"update-downloaded.json"))).toBe(false);
    expect(mocks.sent).toContainEqual({status:"idle"});
    mocks.emitter.checkForUpdates.mockClear();
    checkForUpdatesManually();
    expect(mocks.emitter.checkForUpdates).toHaveBeenCalledOnce();
    await Promise.resolve();
  }finally{
    mocks.userData=originalUserData;
    Object.defineProperty(process,"platform",originalPlatform);
    vi.unstubAllEnvs();
    fs.rmSync(home,{recursive:true,force:true});
  }
});
