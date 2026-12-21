const { execFileSync } = require("node:child_process");
const { statSync } = require("node:fs");
const path = require("node:path");

function npmCliForNode() {
  const bin = path.dirname(process.execPath);
  const prefixes = process.platform === "win32" ? ["node_modules"] : [
    "../lib/node_modules", // Official Node tarballs, including nvm.
    "../share/nodejs", // Distribution-packaged npm on Debian/Ubuntu.
    "../libexec/lib/node_modules", // Homebrew's Node formula.
  ];
  return prefixes.map(prefix => path.resolve(bin, prefix, "npm", "bin", "npm-cli.js"))
    .find(file => statSync(file, { throwIfNoEntry: false })?.isFile());
}

function runNpm(args, stdio = "inherit") {
  // npm run exports local user config as env. The locked runtime does not
  // execute lifecycle scripts; npm rejects a cli/env allow-list for npm ci.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_allow[-_]scripts$/i.test(key)));
  const options = { cwd: __dirname, stdio, windowsHide: true, env };
  const configured = process.env.EASYMINT_MIBO_NPM_CLI;
  if (configured && (!path.isAbsolute(configured) || !statSync(configured, { throwIfNoEntry: false })?.isFile())) {
    throw new Error("The MiBo runtime cannot find its packaged npm CLI.");
  }
  // systemd can launch the Node saved in node-path without loading the account's
  // interactive shell setup. Use that Node's npm CLI rather than expecting a PATH shim.
  const npmCli = configured || npmCliForNode();
  if (npmCli) execFileSync(process.execPath, [npmCli, ...args], options);
  else if (process.platform === "win32") execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", "npm.cmd " + args.join(" ")], options);
  else execFileSync("npm", args, options);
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
