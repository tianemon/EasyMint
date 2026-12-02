import { execFile } from "node:child_process";
import path from "node:path";
import { readFile } from "node:fs/promises";
import os from "node:os";
import { assetFormat } from "../../shared/chat-assets";
import { promisify } from "node:util";
import type { AssetOpener } from "../../shared/chat-assets";
const run = promisify(execFile);
// LaunchServices chooses per file. Pass the path as argv, never as executable script text.
const associations = [
  'ObjC.import("AppKit"); function run(argv) {',
  "const url=$.NSURL.fileURLWithPath(argv[0]), ws=$.NSWorkspace.sharedWorkspace;",
  "const current=ws.URLForApplicationToOpenURL(url), apps=ws.URLsForApplicationsToOpenURL(url);",
  "const preferred=current.isNil()?null:ObjC.unwrap(current.path), rows=[];",
  "for(let i=0;i<Number(apps.count);i++){const a=apps.objectAtIndex(i),id=ObjC.unwrap(a.path);",
  'rows.push({id:id,name:ObjC.unwrap(a.lastPathComponent).replace(/\\.app$/i,""),preferred:id===preferred});}',
  "return JSON.stringify(rows); }",
].join("\n");
// Ask the shell for the friendly name of the default application. Windows' own
// Open With dialog supplies the rest of the registered choices when requested.
const winAssociation = [
  "[Console]::OutputEncoding=[Text.UTF8Encoding]::new()",
  "Add-Type -Name ShellAssoc -Namespace EM -MemberDefinition '[System.Runtime.InteropServices.DllImport(\"shlwapi.dll\", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern int AssocQueryStringW(uint flags, uint kind, string ext, string verb, System.Text.StringBuilder output, ref uint length);'",
  "$buf=New-Object Text.StringBuilder 1024",
  "[uint32]$length=1024",
  "if([EM.ShellAssoc]::AssocQueryStringW(0,4,$env:EM_ASSOC_EXT,$null,$buf,[ref]$length) -eq 0){[Console]::Write($buf.ToString())}",
].join("; ");

async function linuxOpeners(file: string): Promise<AssetOpener[]> {
  const format = assetFormat(file);
  if (!format) return [];
  const { stdout } = await run("gio", ["mime", format[1]], {
    env: { ...process.env, LC_ALL: "C" },
    timeout: 2500,
  });
  const first = /^Default application.*?:\s*([^\r\n]+\.desktop)\s*$/m.exec(stdout)?.[1];
  const ids = new Set(
    [first, ...stdout.split("\n").map((line) => line.trim())].filter(
      (id): id is string => !!id && /^[\w.-]+\.desktop$/.test(id),
    ),
  );
  const roots = [
    process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"),
    ...(process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":"),
  ];
  const apps: AssetOpener[] = [];
  for (const id of ids) {
    for (const root of roots) {
      const desktop = path.join(root, "applications", id);
      const text = await readFile(desktop, "utf8").catch(() => null);
      if (!text) continue;
      const group = text.split("[Desktop Entry]")[1]?.split(/^\[/m)[0] || "";
      const name = /^Name=(.+)$/m.exec(group)?.[1]?.trim();
      if (name && !/^Hidden=true$/m.test(group)) apps.push({ id: desktop, name, preferred: id === first });
      break;
    }
  }
  return apps;
}
export async function fileOpeners(file: string): Promise<AssetOpener[]> {
  try {
    if (process.platform === "linux") return await linuxOpeners(file);
    if (process.platform === "win32") {
      const { stdout } = await run(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(winAssociation, "utf16le").toString("base64"),
        ],
        { env: { ...process.env, EM_ASSOC_EXT: path.extname(file) }, windowsHide: true, timeout: 4500 },
      );
      return stdout.trim() ? [{ id: "default", name: stdout.trim(), preferred: true }] : [];
    }
    if (process.platform !== "darwin") return [];
    const { stdout } = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", associations, file], {
      timeout: 2500,
      maxBuffer: 256 * 1024,
    });
    const rows = JSON.parse(stdout) as AssetOpener[];
    return rows
      .filter(
        (r) =>
          typeof r.id === "string" &&
          path.isAbsolute(r.id) &&
          r.id.endsWith(".app") &&
          typeof r.name === "string",
      )
      .sort((a, b) => Number(b.preferred) - Number(a.preferred));
  } catch {
    return [];
  }
}
