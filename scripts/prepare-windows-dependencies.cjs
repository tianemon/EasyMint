const fs = require("node:fs");
const path = require("node:path");
const crossSpawn = require("cross-spawn");

function prepareRuntimeDependencies(source, destination, platformArgs = []) {
  fs.mkdirSync(destination, { recursive: true });
  for (const name of ["package.json", "package-lock.json"]) {
    fs.copyFileSync(path.join(source, name), path.join(destination, name));
  }
  const args = ["ci", "--ignore-scripts", "--no-audit", "--no-fund", ...platformArgs];
  const npmCli = [process.env.npm_execpath, path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")]
    .find(file => file && path.basename(file) === "npm-cli.js" && fs.existsSync(file));
  const options = { cwd: destination, stdio: "inherit", windowsHide: true, timeout: 180_000 };
  // Use Node directly when npm's entry point is available, avoiding a dangling cmd.exe tree on timeout.
  const result = npmCli ? crossSpawn.sync(process.execPath, [npmCli, ...args], options) : crossSpawn.sync("npm", args, options);
  if (result.error || result.status !== 0) throw result.error ?? new Error("Failed to prepare runtime dependencies from " + source);
}

function prepareWindowsDependencies(source, destination, arch) {
  prepareRuntimeDependencies(source, destination, ["--os=win32", "--cpu=" + arch]);
}

module.exports = { prepareRuntimeDependencies, prepareWindowsDependencies };
