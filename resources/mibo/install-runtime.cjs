const { execFileSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const path = require("node:path");

function runNpm(args, stdio = "inherit") {
  const options = { cwd: __dirname, stdio, windowsHide: true };
  if (process.platform === "win32") {
    const npmCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
    if (existsSync(npmCli)) execFileSync(process.execPath, [npmCli, ...args], options);
    else execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", "npm.cmd " + args.join(" ")], options);
  } else {
    execFileSync("npm", args, options);
  }
}

const checkOnly = process.argv[2] === "--check";

function install() {
  try {
    require("node:sqlite");
  } catch {
    throw new Error("MiBo requires a Node.js installation with node:sqlite support.");
  }

  if (checkOnly) {
    try { runNpm(["--version"], "ignore"); }
    catch { throw new Error("npm is missing or cannot start in the target account's environment."); }
    return;
  }

  runNpm(["ci", "--omit=dev", "--ignore-scripts", "--prefer-offline", "--engine-strict", "--no-audit", "--no-fund"]);
  const options = { cwd: __dirname, stdio: "inherit", windowsHide: true };
  for (const name of ["patch-pi-config.cjs", "patch-sandbox-runtime.cjs", "patch-pi-mcp.cjs"]) {
    execFileSync(process.execPath, [path.join(__dirname, "scripts", name)], options);
  }
  execFileSync(process.execPath, [path.join(__dirname, "mibo-host.cjs"), "check-runtime"], options);
}

try { install(); }
catch (error) {
  console.error(checkOnly ? error.message : `Preparing MiBo's locked dependencies failed. ${error.message}`);
  process.exitCode = 1;
}
