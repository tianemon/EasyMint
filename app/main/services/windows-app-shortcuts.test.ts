import { describe, expect, it, vi } from "vitest";
import { isSelectedWindowsStartIcon, updateEasyMintShortcuts, windowsAppIconPaths } from "./windows-app-shortcuts";

const desktop = "C:\\Users\\Amon\\Desktop", programs = "C:\\Users\\Amon\\AppData\\Roaming\\Programs";
const exe = "C:\\EasyMint\\EasyMint.exe";
const current = "C:\\EasyMint\\resources\\EasyMint-icon-v3.ico";
const legacy = "C:\\EasyMint\\resources\\legacy-app-icon\\EasyMint-icon-legacy-light.ico";
const icons = windowsAppIconPaths(true, "C:\\EasyMint\\resources", "C:\\EasyMint\\assets");
const desktopFile = desktop + "\\EasyMint.lnk", startFile = programs + "\\EasyMint.lnk";
const appUserModelId = "com.easymint.app";

function shortcut(icon = exe, extra = {}) {
  return { target: exe, icon, iconIndex: 0, appUserModelId, args: "--resume", cwd: "C:\\Projects", ...extra };
}
function fixture(entries: Record<string, ReturnType<typeof shortcut>>) {
  return {
    exists: vi.fn((file: string) => !!entries[file]),
    read: vi.fn((file: string) => entries[file]!),
    write: vi.fn((_file: string, _details: { icon?: string; iconIndex?: number }) => true),
  };
}

describe("desktop icon changes on Windows", () => {
  it("requires a positive Shell Start icon binding, not just delivery or a path with another icon index", () => {
    expect(isSelectedWindowsStartIcon(undefined, legacy)).toBe(false);
    expect(isSelectedWindowsStartIcon({ file: current, index: 0 }, legacy)).toBe(false);
    expect(isSelectedWindowsStartIcon({ file: legacy, index: 1 }, legacy)).toBe(false);
    expect(isSelectedWindowsStartIcon({ file: legacy.toUpperCase(), index: 0 }, legacy)).toBe(true);
  });

  it("uses both light and dark packaged paths with a project asset fallback in dev", () => {
    const resources = "C:\\EasyMint\\resources", assets = "C:\\EasyMint\\assets";
    expect(windowsAppIconPaths(true, resources, assets)).toEqual({
      current, legacy, currentDark: resources + "\\EasyMint-icon-v3-dark.ico",
      legacyDark: resources + "\\legacy-app-icon\\EasyMint-icon-legacy.ico",
      previousCurrent: resources + "\\EasyMint-icon-v2.ico",
    });
    expect(windowsAppIconPaths(false, resources, assets)).toMatchObject({
      current: assets + "\\icon.ico", currentDark: assets + "\\icon-dark.ico", legacy,
    });
  });

  it("sends only icon and iconIndex for matching desktop/start shortcuts; restores the exact current resource", () => {
    const access = fixture({ [desktopFile]: shortcut(exe.toLowerCase()), [startFile]: shortcut(current) });
    const before = access.read(desktopFile);
    expect(updateEasyMintShortcuts(access, [desktop, programs], "EasyMint", exe, icons, legacy))
      .toEqual({ affected: [desktopFile, startFile], issue: undefined });
    expect(access.write.mock.calls).toEqual([[desktopFile, { icon: legacy, iconIndex: 0 }], [startFile, { icon: legacy, iconIndex: 0 }]]);
    expect(before).toMatchObject({ args: "--resume", cwd: "C:\\Projects", appUserModelId });
    const back = fixture({ [desktopFile]: shortcut(legacy) });
    updateEasyMintShortcuts(back, [desktop, programs], "EasyMint", exe, icons, current);
    expect(back.write).toHaveBeenCalledExactlyOnceWith(desktopFile, { icon: current, iconIndex: 0 });
  });

  it("never changes a missing link, a custom icon/slot, another target/AUMID, or a taskbar-pin location", () => {
    for (const custom of [shortcut("C:\\custom.ico"), shortcut(exe, { iconIndex: 2 }),
      shortcut(exe, { target: "D:\\Other\\EasyMint.exe" }), shortcut(exe, { appUserModelId: "other.app" })]) {
      const pin = "C:\\Users\\Amon\\AppData\\Roaming\\TaskBar\\EasyMint.lnk";
      const access = fixture({ [desktopFile]: custom, [pin]: shortcut() });
      expect(updateEasyMintShortcuts(access, [desktop, programs], "EasyMint", exe, icons, legacy))
        .toEqual({ affected: [], issue: undefined });
      expect(access.read).toHaveBeenCalledExactlyOnceWith(desktopFile);
      expect(access.write).not.toHaveBeenCalled();
    }
  });

  it("switches the actual public desktop and personal Start link even if common Start denies writing", () => {
    const commonDesktop = "C:\\Users\\Public\\Desktop";
    const commonPrograms = "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs";
    const commonDesktopFile = commonDesktop + "\\EasyMint.lnk";
    const commonStartFile = commonPrograms + "\\EasyMint.lnk";
    const data = {
      [startFile]: shortcut(current), [commonDesktopFile]: shortcut(current), [commonStartFile]: shortcut(current),
    };
    const access = fixture(data);
    access.write.mockImplementation((file, details) => {
      if (file === commonStartFile) return false;
      Object.assign(data[file]!, details);
      return true;
    });
    // A machine-wide install can have no current-user desktop shortcut at all.
    expect(updateEasyMintShortcuts(access, [desktop, programs], "EasyMint", exe, icons, legacy,
      { desktop: commonDesktop, programs: commonPrograms })).toEqual({ affected: [startFile, commonDesktopFile], issue: "commonStartDesktopApplied" });
    expect(data[commonDesktopFile]?.icon).toBe(legacy);
    expect(data[startFile]?.icon).toBe(legacy);
    expect(data[commonStartFile]?.icon).toBe(current);
    // App restart reads the already-saved selection and never needs to recreate a link.
    access.write.mockClear();
    expect(updateEasyMintShortcuts(access, [desktop, programs], "EasyMint", exe, icons, legacy,
      { desktop: commonDesktop, programs: commonPrograms })).toEqual({ affected: [], issue: "commonStartDesktopApplied" });
    expect(access.write).toHaveBeenCalledExactlyOnceWith(commonStartFile, { icon: legacy, iconIndex: 0 });
    access.write.mockClear();
    expect(updateEasyMintShortcuts(access, [desktop, programs], "EasyMint", exe, icons, current,
      { desktop: commonDesktop, programs: commonPrograms })).toEqual({ affected: [startFile, commonDesktopFile], issue: undefined });
    expect(access.write.mock.calls).toEqual([[startFile, { icon: current, iconIndex: 0 }], [commonDesktopFile, { icon: current, iconIndex: 0 }]]);
  });

  it("does not overwrite deliberate shared customizations and deduplicates overlapping known folders", () => {
    const access = fixture({ [desktopFile]: shortcut("D:\\icons\\custom.ico"), [startFile]: shortcut(current) });
    expect(updateEasyMintShortcuts(access, [programs], "EasyMint", exe, icons, legacy,
      { desktop, programs })).toEqual({ affected: [startFile], issue: undefined });
    expect(access.write).toHaveBeenCalledExactlyOnceWith(startFile, { icon: legacy, iconIndex: 0 });
  });

  it("reports only a blocked shared Start link if no desktop shortcut was switched", () => {
    const access = fixture({ [startFile]: shortcut(current) });
    access.write.mockImplementation(() => { throw Error("Windows denied write"); });
    expect(updateEasyMintShortcuts(access, [desktop], "EasyMint", exe, icons, legacy,
      { desktop: "C:\\Users\\Public\\Desktop", programs })).toEqual({ affected: [], issue: "commonStart" });
  });

  it("does not rewrite or notify already selected and default links", () => {
    const access = fixture({ [desktopFile]: shortcut(current), [startFile]: shortcut(exe) });
    expect(updateEasyMintShortcuts(access, [desktop, programs], "EasyMint", exe, icons, current))
      .toEqual({ affected: [], issue: undefined });
    expect(access.write).not.toHaveBeenCalled();
  });

  it("reports a real write error, and default light skips an already-equivalent embedded shortcut", () => {
    const access = fixture({ [desktopFile]: shortcut(legacy), [startFile]: shortcut(exe) });
    access.write.mockReturnValue(false);
    expect(updateEasyMintShortcuts(access, [desktop, programs], "EasyMint", exe, icons, current))
      .toEqual({ affected: [], issue: "shortcuts" });
    expect(access.write).toHaveBeenCalledExactlyOnceWith(desktopFile, { icon: current, iconIndex: 0 });
  });
  it("migrates the previous M icon, and switches the new and legacy light/dark variants without changing custom links",()=>{
    const data = {
      [desktopFile]: shortcut(icons.previousCurrent),
      [startFile]: shortcut(icons.legacyDark),
    };
    const access=fixture(data);
    access.write.mockImplementation((file, details)=>{Object.assign(data[file]!,details);return true;});
    for(const selected of [icons.current,icons.currentDark,icons.legacyDark,icons.legacy,icons.current]){
      expect(updateEasyMintShortcuts(access,[desktop,programs],"EasyMint",exe,icons,selected).affected)
        .toEqual([desktopFile,startFile]);
      expect(data[desktopFile].icon).toBe(selected);
      expect(data[startFile].icon).toBe(selected);
    }
  });

});
