const path = require("node:path");
const fs = require("node:fs");
const { prepareWindowsDependencies } = require("./prepare-windows-dependencies.cjs");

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
  prepareWindowsDependencies(source, destination, arch);
  verifyWindowsMxc(destination, arch);
  const unneededArch = arch === "x64" ? "arm64" : "x64";
  fs.rmSync(path.join(destination, "node_modules", "@microsoft", "mxc-sdk", "bin", unneededArch), { recursive: true, force: true });
}

module.exports = { prepareWindowsMxc, verifyWindowsMxc };
