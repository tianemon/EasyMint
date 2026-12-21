import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { IpcMainInvokeEvent } from "electron";

const native = vi.hoisted(() => {
  const desktop = "C:\\Users\\Amon\\Desktop";
  const programs = "C:\\Users\\Amon\\AppData\\Roaming\\Programs";
  const common = { desktop: "C:\\Users\\Public\\Desktop", programs: "C:\\ProgramData\\Programs" };
  const resources = "C:\\Program Files\\EasyMint\\resources";
  const live = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn() }, setIcon: vi.fn() };
  const skipped = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn() }, setIcon: vi.fn() };
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const images = vi.fn((file: string) => ({ file, isEmpty: () => false }));
  return {
    desktop, programs, common, resources, handlers, live, skipped, images, writeConfig: vi.fn(), iconNotice: vi.fn(), saved: undefined as unknown, dock: vi.fn(() => true),
    existing: new Map<string, { target: string; icon: string; iconIndex: number }>(),
  };
});

vi.mock("electron", () => ({
  app: { isPackaged: true, getPath: () => native.desktop },
  BrowserWindow: { getAllWindows: () => [native.live, native.skipped] },
  ipcMain: { handle: (name: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => native.handlers.set(name, handler) },
  nativeImage: { createFromPath: native.images },
  shell: {
    readShortcutLink: (file: string) => native.existing.get(file),
    writeShortcutLink: (file: string, _operation: string, edit: { icon: string; iconIndex: number }) => {
      if (file.startsWith(native.common.programs)) return false;
      Object.assign(native.existing.get(file)!, edit);
      return true;
    },
  },
}));
vi.mock("node:fs", () => ({
  readFileSync: () => { if(native.saved===undefined)throw Object.assign(new Error("no settings"), { code: "ENOENT" });return JSON.stringify(native.saved); },
}));
vi.mock("../utils/paths", () => ({ emHome: () => "/test-profile", getResourcesDir: () => native.resources }));
vi.mock("../utils/dock-icon", () => ({
  dockIconPath: ({legacy,dark}:{legacy:boolean;dark:boolean})=>`/fixture/${legacy?"legacy":"appicon"}-${dark?"dark":"light"}.png`,
  setDockAppIcon: native.dock,
}));
vi.mock("./mibo-desktop-settings", () => ({ isMiBoRenderer: () => true }));
vi.mock("./mibo-workspace", () => ({ isMiBoWorkspace: (contents: unknown) => contents === native.live.webContents }));
vi.mock("./native-config-storage", () => ({ atomicWrite: native.writeConfig }));
vi.mock("./windows-app-shortcuts", async (original) => ({
  ...(await original<typeof import("./windows-app-shortcuts")>()),
  getWindowsShortcutFolders: async () => ({ programs: native.programs, common: native.common }),
  isRegularShortcut: (file: string) => native.existing.has(file),
  notifyWindowsIconItems: native.iconNotice,
}));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
beforeEach(()=>{
  vi.resetModules();
  native.saved=undefined;native.existing.clear();native.handlers.clear();
  native.writeConfig.mockClear();native.iconNotice.mockReset().mockResolvedValue(undefined);
  native.live.setIcon.mockClear();native.skipped.setIcon.mockClear();native.dock.mockClear();
});
afterEach(() => Object.defineProperty(process, "platform", platform));

it("uses the same selected packaged image for running and newly opened workspace windows, the tray and managed links", async () => {
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  const { registerDesktopAppIcon, workspaceIconPath } = await import("./desktop-app-icon");
  const icon = native.resources + "\\EasyMint-icon-v3.ico";
  const legacy = native.resources + "\\legacy-app-icon\\EasyMint-icon-legacy-light.ico";
  const publicLink = native.common.desktop + "\\EasyMint.lnk", publicStart = native.common.programs + "\\EasyMint.lnk";
  const start = native.programs + "\\EasyMint.lnk";
  for (const file of [publicLink, publicStart, start]) native.existing.set(file, { target: process.execPath, icon, iconIndex: 0 });
  const tray = vi.fn();
  registerDesktopAppIcon("/test-renderer", tray);
  const sender = { sender: native.live.webContents } as unknown as IpcMainInvokeEvent;
  const set = (change: boolean | { legacy?:boolean; dark?:boolean }) => native.handlers.get("app:icon-set")!(sender, change);
  expect(workspaceIconPath()).toBe(icon);
  expect(native.handlers.get("app:icon-get")!(sender)).toMatchObject({ legacy: false, dark: false });
  const other = { sender: native.skipped.webContents } as unknown as IpcMainInvokeEvent;
  await expect(native.handlers.get("app:icon-set")!(other, true)).rejects.toThrow("Inactive EasyMint workspace");
  expect(native.writeConfig).not.toHaveBeenCalled();
  // A Shell notification failure must not undo real writes or leave retry thinking
  // there was nothing to notify just because the shortcut already has the correct path.
  native.iconNotice.mockRejectedValueOnce(Error("temporary Shell failure"));
  expect(await set(true)).toMatchObject({ legacy: true, issue: "shortcuts" });
  expect(workspaceIconPath()).toBe(legacy);
  expect(native.live.setIcon).toHaveBeenLastCalledWith({ file: legacy, isEmpty: expect.any(Function) });
  expect(tray.mock.lastCall?.[0]).toBe(native.live.setIcon.mock.lastCall?.[0]);
  expect(native.skipped.setIcon).not.toHaveBeenCalled();
  expect(native.existing.get(publicLink)?.icon).toBe(legacy);
  expect(native.existing.get(start)?.icon).toBe(legacy);
  expect(native.existing.get(publicStart)?.icon).toBe(icon);
  expect(await set(true)).toMatchObject({ legacy: true, issue: "commonStartDesktopApplied" });
  expect(native.iconNotice.mock.calls).toEqual([[[start, publicLink], true], [[start, publicLink], true]]);
  native.iconNotice.mockResolvedValueOnce({ file: icon, index: 0 });
  expect(await set(true)).toMatchObject({ legacy: true, issue: "commonStartDesktopApplied" });
  expect(native.iconNotice).toHaveBeenLastCalledWith([], true);
  native.iconNotice.mockResolvedValueOnce({ file: legacy.toLowerCase(), index: 0 });
  expect(await set(true)).toMatchObject({ legacy: true, issue: undefined });
  expect(native.iconNotice).toHaveBeenLastCalledWith([], true);
  expect(native.existing.get(publicStart)?.icon).toBe(icon);
  expect(await set(false)).toMatchObject({ legacy: false, issue: undefined });
  expect(workspaceIconPath()).toBe(icon);
  expect(native.existing.get(publicLink)?.icon).toBe(icon);
  expect(native.live.setIcon).toHaveBeenLastCalledWith({ file: icon, isEmpty: expect.any(Function) });
  expect(tray.mock.lastCall?.[0]).toBe(native.live.setIcon.mock.lastCall?.[0]);
  expect(native.writeConfig).toHaveBeenLastCalledWith("/test-profile/desktop-app-icon.json", '{"legacy":false,"dark":false}');
  await set({dark:true});
  expect(workspaceIconPath()).toBe(native.resources + "\\EasyMint-icon-v3-dark.ico");
  await set({legacy:true});
  expect(workspaceIconPath()).toBe(native.resources + "\\legacy-app-icon\\EasyMint-icon-legacy.ico");
  expect(native.handlers.get("app:icon-get")!(sender)).toMatchObject({legacy:true,dark:true});
  await set({dark:false});
  expect(workspaceIconPath()).toBe(legacy);
  expect(native.handlers.get("app:icon-get")!(sender)).toMatchObject({legacy:true,dark:false});
  expect(native.existing.get(publicLink)?.icon).toBe(legacy);
});

it.each(["darwin","linux"] as const)("uses the independent palette on %s, including old boolean preferences and runtime tray",async platformName=>{
  Object.defineProperty(process,"platform",{...platform,value:platformName});
  // The old opt-in legacy icon must now start with the light palette.
  native.saved=true;
  const {registerDesktopAppIcon,workspaceIconPath}=await import("./desktop-app-icon");
  const tray=vi.fn();
  registerDesktopAppIcon("/test-renderer",tray);
  const sender={sender:native.live.webContents} as unknown as IpcMainInvokeEvent;
  const set=(change:{legacy?:boolean;dark?:boolean})=>native.handlers.get("app:icon-set")!(sender,change);
  expect(native.handlers.get("app:icon-get")!(sender)).toMatchObject({supported:true,legacy:true,dark:false});
  expect(workspaceIconPath()).toMatch(/legacy-(?:desktop-)?light\.png$/);
  await set({dark:true});
  expect(workspaceIconPath()).toMatch(/legacy-(?:desktop-)?dark\.png$/);
  expect(tray.mock.lastCall?.[0]).toMatchObject({file:workspaceIconPath()});
  if(platformName==="darwin")expect(native.dock).toHaveBeenLastCalledWith({legacy:true,dark:true});
  else expect(native.live.setIcon).toHaveBeenLastCalledWith(tray.mock.lastCall?.[0]);
  await set({legacy:false});
  expect(native.handlers.get("app:icon-get")!(sender)).toMatchObject({legacy:false,dark:true});
  expect(workspaceIconPath()).toMatch(/(?:appicon|icon)-dark\.png$/);
  await set({dark:false});
  expect(native.handlers.get("app:icon-get")!(sender)).toMatchObject({legacy:false,dark:false});
  expect(workspaceIconPath()).toMatch(/(?:appicon-light|icon)\.png$/);
  expect(native.iconNotice).not.toHaveBeenCalled();
  const saved=native.writeConfig.mock.lastCall?.[1];
  expect(saved).toBe('{"legacy":false,"dark":false}');
});

it.each(["win32","darwin","linux"] as const)("restores a persisted dark preference on %s",async platformName=>{
  Object.defineProperty(process,"platform",{...platform,value:platformName});
  native.saved={legacy:true,dark:true};
  const {registerDesktopAppIcon,workspaceIconPath}=await import("./desktop-app-icon");
  registerDesktopAppIcon("/test-renderer");
  const sender={sender:native.live.webContents} as unknown as IpcMainInvokeEvent;
  const status=native.handlers.get("app:icon-get")!(sender);
  expect(status).toMatchObject({supported:true,legacy:true,dark:true});
  if(platformName==="win32"){
    expect(workspaceIconPath()).toBe(native.resources+"\\legacy-app-icon\\EasyMint-icon-legacy.ico");
    // Finish the initial shortcut sync before resetting the mocked platform.
    await native.handlers.get("app:icon-set")!(sender,{legacy:true,dark:true});
  }else{
    expect(workspaceIconPath()).toMatch(/legacy-(?:desktop-)?dark\.png$/);
  }
});
