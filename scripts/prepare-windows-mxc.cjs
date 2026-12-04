const path = require("node:path");
const fs = require("node:fs");
const crossSpawn = require("cross-spawn");

function verifyWindowsMxc(root, arch) {
  const dll = path.join(root, "node_modules", "@microsoft", "mxc-sdk", "bin", arch, "mxc_ffi.dll");
  const bytes = fs.readFileSync(dll);
  const machine = { x64: 0x8664, arm64: 0xaa64 }[arch];
  const pe = bytes.readUInt32LE(0x3c);
  if (bytes.toString("ascii", 0, 2) !== "MZ"
    || bytes.toString("ascii", pe, pe + 4) !== "PE\0\0"
    || bytes.readUInt16LE(pe + 4) !== machine) {
    throw new Error("Packaged MXC DLL architecture mismatch");
  }
}

function prepareWindowsMxc(projectDir, arch) {
  const source = path.join(projectDir, "resources", "windows-mxc");
  const destination = path.join(projectDir, "temp", "runtime-resources", "windows", arch, "mxc-sdk");
  fs.mkdirSync(destination, { recursive: true });
  for (const name of ["package.json", "package-lock.json"]) {
    fs.copyFileSync(path.join(source, name), path.join(destination, name));
  }
  const args = ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--os=win32", "--cpu=" + arch];
  const npmCli = [process.env.npm_execpath, path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")]
    .find(file => file && path.basename(file) === "npm-cli.js" && fs.existsSync(file));
  const options = { cwd: destination, stdio: "inherit", windowsHide: true, timeout: 180_000 };
  // Use Node directly when npm's entry point is available, avoiding a dangling cmd.exe tree on timeout.
  const result = npmCli ? crossSpawn.sync(process.execPath, [npmCli, ...args], options) : crossSpawn.sync("npm", args, options);
  if (result.error || result.status !== 0) throw result.error ?? new Error("Windows MXC dependencies failed to prepare");
  verifyWindowsMxc(destination, arch);
  const unneededArch = arch === "x64" ? "arm64" : "x64";
  fs.rmSync(path.join(destination, "node_modules", "@microsoft", "mxc-sdk", "bin", unneededArch), { recursive: true, force: true });
}

module.exports = { prepareWindowsMxc, verifyWindowsMxc };
