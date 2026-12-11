const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const dll = "mibo-windows-backdrop.dll";
const staging = (root, arch) => path.join(root, "temp", "runtime-resources", "windows", arch, "mibo-backdrop");

function buildWindowsMiBoBackdrop(root, arch = process.arch) {
  if (process.platform !== "win32" || !["x64", "arm64"].includes(arch)) return;
  const output = staging(root, arch);
  const source = path.join(root, "app", "main", "native", "mibo-windows-backdrop.cpp");
  const target = path.join(output, dll);
  try {
    if (fs.statSync(target, { throwIfNoEntry: false })?.mtimeMs >= fs.statSync(source).mtimeMs) return;
    const vswhere = path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
      "Microsoft Visual Studio", "Installer", "vswhere.exe");
    if (!fs.existsSync(vswhere)) return;
    const installs = execFileSync(vswhere, ["-latest", "-products", "*", "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"],
      { encoding: "utf8", windowsHide: true, timeout: 10000 }).trim();
    if (!installs) return;
    const vcvars = path.join(installs, "VC", "Auxiliary", "Build", "vcvarsall.bat");
    const targetEnv = arch === "arm64" ? (process.arch === "arm64" ? "arm64" : "amd64_arm64") : "amd64";
    fs.mkdirSync(output, { recursive: true });
    const command = path.join(output, "build.cmd");
    fs.writeFileSync(command, [
      "@echo off",
      `call "${vcvars.replaceAll("%", "%%")}" ${targetEnv} >nul`,
      "if errorlevel 1 exit /b 1",
      'cl /nologo /std:c++20 /EHsc /O2 /MT /LD "%~1" /Fe:mibo-windows-backdrop-new.dll user32.lib dwmapi.lib CoreMessaging.lib windowsapp.lib',
    ].join("\r\n"));
    execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", "build.cmd", source],
      { cwd: output, windowsHide: true, timeout: 90000, stdio: "pipe" });
    fs.renameSync(path.join(output, "mibo-windows-backdrop-new.dll"), target);
  } catch (error) {
    // No VS/SDK is needed to run or build the regular translucent fallback.
    console.warn("[MiBo] Windows backdrop not built:", String(error.stdout || error.message).trim());
  }
}
module.exports = { buildWindowsMiBoBackdrop, windowsMiBoBackdropStage: staging, windowsMiBoBackdropDll: dll };
