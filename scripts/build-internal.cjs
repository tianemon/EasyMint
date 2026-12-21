// Local, manually distributed desktop builds. Never edit the source manifests or publish.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const semver = require("semver");
const { resolveMiBoVersion } = require("./package-mibo.cjs");
const projectDir = path.resolve(__dirname, "..");

function internalOptions(args, { root = projectDir, reserve = false } = {}) {
  const [requested, flag] = args;
  if (args.length > 2 || (flag !== undefined && flag !== "--dry-run") ||
      !/^\d+\.\d+\.\d+-(dev|rc)(?:\.[1-9]\d*)?$/u.test(requested) || semver.valid(requested) !== requested) {
    throw new Error("Usage: npm run build:internal -- X.Y.Z-dev[.N]|X.Y.Z-rc[.N] [--dry-run] (N starts at 1)");
  }
  if (semver.lt(requested.split("-")[0], require("../package.json").version)) {
    throw new Error("Desktop candidate targets an older release than package.json");
  }
  const { version, mibo } = selectVersions(root, requested, reserve && flag !== "--dry-run");
  return {
    mibo,
    options: {
      projectDir: root,
      publish: "never",
      config: {
        extraMetadata: { version },
        directories: { output: "dist-electron/internal/" + version },
        // A candidate can upgrade to stable; it should never request a dev/rc feed.
        detectUpdateChannel: false,
        mac: { identity: "-", artifactName: "${productName}-macos-${arch}-${version}.${ext}" },
        win: { artifactName: "${productName}-windows-${arch}-${version}.${ext}" },
        linux: { artifactName: "${productName}-linux-${arch}-${version}.${ext}" },
      },
    },
  };
}

// A single ignored ledger for both products. Reserve before building: failed builds
// may leave gaps, but removing build output cannot cause an automatic ID to repeat.
function selectVersions(root, requested, reserve) {
  const file = path.join(root, ".easymint", "internal-builds.json");
  const lock = file + ".lock";
  if (reserve) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
  }
  try {
    const counters = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    if (!counters || typeof counters !== "object" || Array.isArray(counters)) throw new Error("Invalid " + file);
    const out = path.join(root, "dist-electron", "internal");
    function number(product, input) {
      const match = /^(\d+\.\d+\.\d+-(?:dev|rc))(?:\.([1-9]\d*))?$/u.exec(input);
      if (!match) return input;
      const [, base, manual] = match;
      const key = product + ":" + base;
      let last = counters[key] ?? 0;
      if (!Number.isSafeInteger(last) || last < 0) throw new Error("Invalid counter: " + key);
      if (product === "desktop" && fs.existsSync(out)) {
        for (const entry of fs.readdirSync(out)) {
          const n = entry.startsWith(base + ".") ? entry.slice(base.length + 1) : "";
          if (/^[1-9]\d*$/u.test(n)) last = Math.max(last, Number(n));
        }
      }
      const n = manual ? Number(manual) : last + 1;
      if (!Number.isSafeInteger(n)) throw new Error("Invalid build number for " + key);
      if (reserve && product === "desktop" && n <= last) throw new Error("Desktop build number already reserved; omit .N or specify N > " + last);
      counters[key] = Math.max(last, n);
      return base + "." + n;
    }
    const version = number("desktop", requested);
    const mibo = resolveMiBoVersion(number("mibo", process.env.MIBO_BUILD_VERSION));
    if (reserve) {
      fs.writeFileSync(lock, JSON.stringify(counters, null, 2) + "\n");
      fs.renameSync(lock, file);
    }
    return { version, mibo };
  } catch (error) {
    if (reserve) fs.rmSync(lock, { force: true });
    throw error;
  }
}

function nextMiBoBuildTarget(version, platform = process.platform, arch = process.arch) {
  if (!/^\d+\.\d+\.\d+-dev(?:\.[1-9]\d*)?$/u.test(version))
    throw new Error("The local next-host candidate requires a DEV desktop build");
  if (platform === "darwin" && arch === "arm64") return { platform: "MAC", target: "dir", arch };
  if (platform === "win32" && (arch === "x64" || arch === "arm64")) return { platform: "WINDOWS", target: "nsis", arch };
  throw new Error("The local next-host candidate requires native Mac ARM64 or Windows x64/ARM64 packaging");
}

async function run(args) {
  const { AppInfo, Arch, Packager, Platform, build } = require("electron-builder");
  if (!process.env.npm_execpath && args[1] !== "--dry-run") throw new Error("Use npm run build:internal");
  const next = process.env.EASYMINT_LOCAL_NEXT_MIBO === "1" ? nextMiBoBuildTarget(args[0]) : undefined;
  const { options, mibo } = internalOptions(args, { reserve: true });
  if (next) options.targets = Platform[next.platform].createTarget(next.target, Arch[next.arch]);
  if (args[1] === "--dry-run") {
    const packager = new Packager(options);
    await packager.validateConfig();
    const info = new AppInfo(packager, null);
    console.log(JSON.stringify({
      appId: info.id, version: info.version, mibo, publish: options.publish, output: packager.config.directories.output,
    }));
    return;
  }
  console.log("EasyMint %s / MiBo %s", options.config.extraMetadata.version, mibo);
  process.env.MIBO_BUILD_VERSION = mibo;
  // Only fixed npm targets, not arbitrary arguments that could re-enable publishing.
  for (const step of ["build:mobile-web", "build:renderer", "build:main", "build:preload"]) {
    execFileSync(process.execPath, [process.env.npm_execpath, "run", step], { cwd: projectDir, stdio: "inherit" });
  }
  await build(options);
}

module.exports = { internalOptions, nextMiBoBuildTarget };
if (require.main === module) run(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
