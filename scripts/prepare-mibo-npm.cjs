const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync, spawn } = require("node:child_process");

// Match npm in the project's verified Windows Node distribution. npm 12
// rejects the existing lock's mirror-hosted tarballs by default; do not
// work around that by granting a broader remote install policy.
const npmVersion = "11.19.1";
const integrity = "ztsxKxt/kkIaAs+2i0GU6I+DRmUdrNasxTZKJe9TCdSjKxlhah/4r/hl5ygMD6XAg1qZ9c2TNomR4qgOydp10g==";
let npmArchive;

// Git Bash can put GNU tar ahead of Windows tar.exe. Passing D:\... to -f
// makes GNU tar contact a host named D. Keep both drive paths out of argv.
function unpackArchive(bytes, target, extra = []) {
  execFileSync("tar", ["-xzf", "-", ...extra], {
    cwd: target, input: bytes, timeout: 30_000, windowsHide: true,
  });
}

async function downloadNpm() {
  const response = await fetch(`https://registry.npmjs.org/npm/-/npm-${npmVersion}.tgz`, {
    redirect: "error", signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Packaged MiBo npm download failed: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function stageMiBoNpm(resources, { download } = {}) {
  const bytes = await (download ? download() : npmArchive ??= downloadNpm());
  if (createHash("sha512").update(bytes).digest("base64") !== integrity) {
    throw new Error("Packaged MiBo npm failed its immutable archive integrity check");
  }
  const stage = fs.mkdtempSync(path.join(resources, ".mibo-npm-"));
  try {
    const target = path.join(stage, "npm");
    fs.mkdirSync(target);
    unpackArchive(bytes, target, ["--strip-components=1"]);
    if (JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")).version !== npmVersion) {
      throw new Error("Packaged MiBo npm version does not match the pinned artifact");
    }
    fs.renameSync(target, path.join(resources, "mibo-npm"));
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

// The verification runs npm and other child processes. On Windows, terminate
// the whole verification tree before attempting to remove its working directory.
function runPortableInstall(electron, installer, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(electron, ["--no-global-search-paths", installer], {
      ...options, stdio: ["ignore", "pipe", "inherit"], windowsHide: true,
    });
    let output = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      output += chunk;
      process.stdout.write(chunk);
    });
    const timeout = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32" && child.pid) {
        try {
          execFileSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
            windowsHide: true, stdio: "ignore", timeout: 30_000,
          });
          return;
        } catch (error) {
          console.warn("[after-pack] Could not terminate the verification process tree:", error.message);
        }
      }
      child.kill("SIGKILL");
    }, process.platform === "win32" ? 600_000 : 180_000);
    child.once("error", error => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timeout);
      if (timedOut) reject(new Error("Packaged MiBo dependency installation exceeded its timeout"));
      else if (code !== 0) reject(new Error(`Packaged MiBo dependency installation failed (exit ${code}, signal ${signal})`));
      else resolve(output);
    });
  });
}

async function verifyPackagedMiBoNpm(resources, platform, electron, fullInstall = false) {
  const cli = platform === "win32" ? path.join(resources, "windows-runtime/node/node_modules/npm/bin/npm-cli.js")
    : path.join(resources, "mibo-npm/bin/npm-cli.js");
  const scratch = require("./verify-packaged-mibo.cjs").isolatedPackageDir("em-packaged-npm-");
  let verificationError;
  try {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", npm_config_userconfig: path.join(scratch, "npmrc"), npm_config_cache: scratch };
    for (const key of ["NODE_PATH", "NODE_OPTIONS", "ELECTRON_NO_ASAR"]) delete env[key];
    const actual = execFileSync(electron, ["--no-global-search-paths", cli, "--version"], {
      cwd: scratch, env, timeout: 30_000, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (!/^\d+\.\d+\.\d+$/u.test(actual) || (platform !== "win32" && actual !== npmVersion)) {
      throw new Error("Packaged MiBo npm did not return its expected version");
    }
    console.log(`[after-pack] Embedded MiBo npm ${actual} verified`);
    if (fullInstall) {
      const deploy = path.join(scratch, "deploy");
      fs.mkdirSync(deploy);
      unpackArchive(fs.readFileSync(path.join(resources, "mibo-deploy", "mibo-deploy.tar.gz")), deploy);
      // Do not let a system node/npm or an ancestor dependency mask a broken desktop payload.
      for (const key of Object.keys(env)) if (key.toLowerCase() === "path") delete env[key];
      env.PATH = scratch;
      env.EASYMINT_MIBO_NPM_CLI = cli;
      // Reuse the packaging account's existing npm cache. Its default is
      // %LocalAppData%\npm-cache on Windows, not the Unix ~/.npm directory.
      for (const key of Object.keys(env)) if (key.toLowerCase() === "npm_config_cache") delete env[key];
      const cache = Object.entries(process.env).find(([key]) => key.toLowerCase() === "npm_config_cache");
      if (cache) env.npm_config_cache = cache[1];
      const receipt = await runPortableInstall(electron, path.join(deploy, "install-runtime.cjs"), { cwd: deploy, env });
      if (!receipt.split(/\r?\n/).includes("mibo-channel-runtime: ok")) {
        throw new Error("Packaged MiBo npm could not prepare the actual portable host");
      }
      console.log("[after-pack] MiBo embedded fallback installed and exercised the real deployment bundle without system Node/npm");
    }
  } catch (error) {
    verificationError = error;
    throw error;
  } finally {
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    } catch (cleanupError) {
      if (!verificationError) throw cleanupError;
      console.warn("[after-pack] Temporary MiBo verification directory could not be removed:", cleanupError.message);
    }
  }
}

module.exports = { stageMiBoNpm, verifyPackagedMiBoNpm };
