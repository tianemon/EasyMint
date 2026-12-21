import { lstatSync } from "node:fs";
import { win32 as path } from "node:path";
import { execFile } from "node:child_process";
import type { ShortcutDetails } from "electron";

export function windowsAppIconPaths(packaged: boolean, resources: string, assets: string) {
  return {
    current: packaged ? path.join(resources, "EasyMint-icon-v3.ico") : path.join(assets, "icon.ico"),
    currentDark: packaged ? path.join(resources, "EasyMint-icon-v3-dark.ico") : path.join(assets, "icon-dark.ico"),
    legacy: path.join(resources, "legacy-app-icon", "EasyMint-icon-legacy-light.ico"),
    legacyDark: path.join(resources, "legacy-app-icon", "EasyMint-icon-legacy.ico"),
    previousCurrent: path.join(resources, "EasyMint-icon-v2.ico"),
  };
}
export type WindowsAppIconPaths = ReturnType<typeof windowsAppIconPaths>;

const appUserModelId = "com.easymint.app";
type CommonFolders = { desktop: string; programs: string };
type ShellIconLocation = { file: string; index: number };

export type ShortcutAccess = {
  exists(file: string): boolean;
  read(file: string): Pick<ShortcutDetails, "target" | "icon" | "iconIndex" | "appUserModelId">;
  write(file: string, details: Pick<ShortcutDetails, "icon" | "iconIndex">): boolean;
};
const same = (a: string, b: string) => path.isAbsolute(a) && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export function isRegularShortcut(file: string) {
  try { return lstatSync(file).isFile(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

/** Update only installer-owned links, including shared ones when the current user has write permission. */
export function updateEasyMintShortcuts(access: ShortcutAccess, folders: string[], appName: string,
  executable: string, icons: WindowsAppIconPaths, destination: string, common?: CommonFolders) {
  const affected: string[] = [];
  let incomplete = false;
  let commonStartBlocked = false;
  let desktopApplied = false;
  const managed = Object.values(icons);
  const folderKey = (folder: string) => path.resolve(folder).toLowerCase();
  const desktopKeys = new Set([folders[0], common?.desktop].flatMap(folder => folder ? [folderKey(folder)] : []));
  const commonStartKey = common && folderKey(common.programs);
  const unique = new Map([...folders, ...(common ? [common.desktop, common.programs] : [])]
    .filter(folder => path.isAbsolute(folder)).map(folder => [folderKey(folder), folder]));
  for (const [key, folder] of unique) {
    const file = path.join(folder, appName + ".lnk");
    try {
      if (!access.exists(file)) continue;
      const shortcut = access.read(file);
      if (!same(shortcut.target, executable) || (shortcut.appUserModelId && shortcut.appUserModelId !== appUserModelId)) continue;
      const icon = shortcut.icon ?? "";
      if ((shortcut.iconIndex ?? 0) !== 0) continue;
      const embeddedDefault = !icon || same(icon, executable);
      // Only icon paths shipped by EasyMint may be replaced. The embedded
      // installer icon now uses the same white default as icons.current.
      if (!embeddedDefault && !managed.some(managedIcon => same(icon, managedIcon))) continue;
      if (!same(icon, destination) && !(embeddedDefault && same(destination, icons.current))) {
        let updated: boolean;
        try { updated = access.write(file, { icon: destination, iconIndex: 0 }); }
        catch { updated = false; }
        if (!updated) {
          if (key === commonStartKey) commonStartBlocked = true;
          else incomplete = true;
          continue;
        }
        affected.push(file);
      }
      if (desktopKeys.has(key)) desktopApplied = true;
    } catch { incomplete = true; }
  }
  return {
    affected,
    issue: incomplete ? "shortcuts" as const
      : commonStartBlocked ? (desktopApplied ? "commonStartDesktopApplied" as const : "commonStart" as const) : undefined,
  };
}

const notifyScript = `
$ErrorActionPreference = 'Stop'
$items = @(ConvertFrom-Json $env:EASYMINT_ICON_CHANGE_ITEMS)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace EasyMint {
  public static class IconNotice {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    public static extern void SHChangeNotify(int @event, uint flags, string file, IntPtr unused);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    public static extern int SHParseDisplayName(string name, IntPtr context, out IntPtr pidl, uint mask, out uint attrs);
    [DllImport("shell32.dll")]
    static extern int SHBindToParent(IntPtr pidl, ref Guid iid, out IShellFolder folder, out IntPtr child);

    [ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellFolder {
      // Unused vtable entries preceding GetUIObjectOf.
      void ParseDisplayName(); void EnumObjects(); void BindToObject(); void BindToStorage();
      void CompareIDs(); void CreateViewObject(); void GetAttributesOf();
      [PreserveSig] int GetUIObjectOf(IntPtr window, uint count, IntPtr children, ref Guid iid,
        IntPtr reserved, out IExtractIcon icon);
    }
    [ComImport, Guid("000214FA-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IExtractIcon {
      [PreserveSig] int GetIconLocation(uint flags, [Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder location,
        uint capacity, out int index, out uint iconFlags);
    }

    public static string ReadIcon(IntPtr pidl, out int index) {
      index = -1;
      var iid = typeof(IShellFolder).GUID;
      IShellFolder folder; IntPtr child;
      if (SHBindToParent(pidl, ref iid, out folder, out child) != 0 || folder == null) return null;
      IntPtr children = Marshal.AllocCoTaskMem(IntPtr.Size);
      try {
        Marshal.WriteIntPtr(children, child);
        iid = typeof(IExtractIcon).GUID;
        IExtractIcon icon;
        if (folder.GetUIObjectOf(IntPtr.Zero, 1, children, ref iid, IntPtr.Zero, out icon) != 0 || icon == null) return null;
        try {
          var text = new StringBuilder(520);
          uint flags;
          // Read the Shell's current icon binding without extracting or mutating its image list.
          return icon.GetIconLocation(2, text, (uint)text.Capacity, out index, out flags) == 0 ? text.ToString() : null;
        } finally { Marshal.ReleaseComObject(icon); }
      } finally {
        Marshal.FreeCoTaskMem(children);
        Marshal.ReleaseComObject(folder);
      }
    }
  }
}
'@
foreach ($item in $items) {
  [EasyMint.IconNotice]::SHChangeNotify(0x2000, 0x2005, $item, [IntPtr]::Zero)
}
if ($env:EASYMINT_ICON_READ_START -ne '1') { return }
$pidl = [IntPtr]::Zero
[uint32]$attributes = 0
try {
  if ([EasyMint.IconNotice]::SHParseDisplayName($env:EASYMINT_ICON_APP_ITEM, [IntPtr]::Zero, [ref]$pidl, 0, [ref]$attributes) -eq 0 -and $pidl -ne [IntPtr]::Zero) {
    $index = -1
    $icon = [EasyMint.IconNotice]::ReadIcon($pidl, [ref]$index)
    if ($icon) { @{ file = $icon; index = $index } | ConvertTo-Json -Compress }
  }
} catch {
  # Missing AppsFolder support or an unreadable icon leaves the physical notifications intact.
} finally {
  if ($pidl -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::FreeCoTaskMem($pidl) }
}
`;
function systemPowerShell(script: string, extraEnv: NodeJS.ProcessEnv = {}): Promise<string> {
  const root = process.env.SystemRoot;
  if (!root || !path.isAbsolute(root)) return Promise.reject(new Error("Windows system directory unavailable"));
  const program = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => execFile(program,
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    { windowsHide: true, timeout: 8_000, env: {...process.env, ...extraEnv} },
    (error, stdout) => error ? reject(error) : resolve(stdout)));
}

export async function getWindowsShortcutFolders(): Promise<{ programs: string; common: CommonFolders }> {
  // Known folders honor relocation. Use Base64 to preserve non-ASCII profile paths.
  const encoded = await systemPowerShell(`$folders = @('Programs', 'CommonDesktopDirectory', 'CommonPrograms') |
    ForEach-Object { [Environment]::GetFolderPath($_) }
    [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes((ConvertTo-Json -InputObject @($folders) -Compress)))`);
  const folders: unknown = JSON.parse(Buffer.from(encoded.trim(), "base64").toString("utf16le"));
  if (!Array.isArray(folders) || folders.length !== 3 ||
      !folders.every((folder): folder is string => typeof folder === "string" && path.isAbsolute(folder))) {
    throw new Error("Windows shortcut folders unavailable");
  }
  const [programs, desktop, commonPrograms] = folders;
  return { programs: programs!, common: { desktop: desktop!, programs: commonPrograms! } };
}

export async function notifyWindowsIconItems(items: string[], readStartIcon: boolean): Promise<ShellIconLocation | undefined> {
  if (!items.length && !readStartIcon) return;
  const output = await systemPowerShell(notifyScript, {
    EASYMINT_ICON_CHANGE_ITEMS: JSON.stringify(items),
    EASYMINT_ICON_APP_ITEM: `shell:AppsFolder\\${appUserModelId}`,
    EASYMINT_ICON_READ_START: readStartIcon ? "1" : "0",
  });
  if (!readStartIcon || !output.trim()) return;
  try {
    const { file, index } = JSON.parse(output) as Partial<ShellIconLocation>;
    if (typeof file === "string" && path.isAbsolute(file) && Number.isInteger(index)) return { file, index: index! };
  } catch { /* unresolved shell item */ }
}

export function isSelectedWindowsStartIcon(icon: ShellIconLocation | undefined, selected: string): boolean {
  return icon?.index === 0 && same(icon.file, selected);
}
