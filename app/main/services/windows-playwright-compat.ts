import fs from "node:fs";
import path from "node:path";

export function findWindowsSystemEdge(): string | undefined {
  const roots = new Set([process.env["ProgramFiles(x86)"], process.env.ProgramW6432, process.env.ProgramFiles]);
  for (const root of roots) {
    if (!root || !path.win32.isAbsolute(root)) continue;
    const candidate = path.win32.join(root, "Microsoft", "Edge", "Application", "msedge.exe");
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      const actual = fs.realpathSync.native(candidate);
      if (path.win32.relative(candidate, actual) === "") return actual;
    } catch { /* Try the next system installation root. */ }
  }
  return undefined;
}

export function windowsPlaywrightEnvironment(temp: string): NodeJS.ProcessEnv {
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(systemroot|systemdrive|windir|programfiles(?:\(x86\))?|programw6432|programdata|pathext|comspec|os|processor_architecture)$/i.test(name)));
  return {
    ...environment,
    PATH: [path.win32.join(system, "System32"), system].join(";"),
    TMP: temp,
    TEMP: temp,
    TMPDIR: temp,
  };
}
