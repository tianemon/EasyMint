const fs = require("node:fs");
const path = require("node:path");

// Validate the packaged app, including resources outside app.asar.
// Shell execution cannot use virtual ASAR paths; a Linux package must carry a real native helper.
function verifyPackagedLinuxSandbox(resources, arch) {
  const machine = { x64: 62, arm64: 183 }[arch];
  if (!machine) throw new Error(`Unsupported Linux sandbox architecture: ${arch}`);
  const helper = path.join(resources, "app.asar.unpacked/node_modules/@anthropic-ai/sandbox-runtime/vendor/seccomp", arch, "apply-seccomp");
  const stat = fs.statSync(helper);
  if (!stat.isFile() || !(stat.mode & 0o111)) throw new Error("Packaged Linux sandbox helper is not executable");
  const header = fs.readFileSync(helper).subarray(0, 20);
  if (header.length < 20 || header.toString("hex", 0, 4) !== "7f454c46" || header[5] !== 1 || header.readUInt16LE(18) !== machine) {
    throw new Error("Packaged Linux sandbox helper architecture mismatch");
  }
}
exports.verifyPackagedLinuxSandbox = verifyPackagedLinuxSandbox;

function verifyPlatformSandboxFiles(resources, platform, arch) {
  if (platform !== "win32" && ["windows-runtime", "windows-mxc"].some(dir => fs.existsSync(path.join(resources, dir)))) {
    throw new Error(`Unexpected Windows toolchain resources for ${platform}/${arch}`);
  }
  const archive = path.join(resources, "app.asar");
  if (!fs.existsSync(archive)) return;
  const asar = require("@electron/asar");
  const files = asar.listPackage(archive);
  for (const raw of files) {
    const file = raw.replaceAll("\\", "/");
    const windowsWorker = /\/app\/main\/dist\/windows-(?:sandbox|mxc)-worker\.cjs$/.test(file);
    const windowsArch = file.match(/\/vendor\/srt-win\/([^/]+)\/srt-win\.exe$/)?.[1];
    const linuxArch = file.match(/\/vendor\/seccomp\/([^/]+)\/apply-seccomp$/)?.[1];
    if ((windowsWorker && platform !== "win32")
      || (windowsArch && (platform !== "win32" || arch !== windowsArch))
      || (linuxArch && (platform !== "linux" || arch !== linuxArch))) {
      throw new Error(`Unexpected sandbox payload for ${platform}/${arch}: ${file}`);
    }
  }
  if (platform === "win32") {
    const entry = file => path.join("node_modules", "@anthropic-ai", "sandbox-runtime", "dist", "sandbox", file);
    const adapter = asar.extractFile(archive, entry("mxc-sandbox-utils.js")).toString("utf8");
    const manager = asar.extractFile(archive, entry("sandbox-manager.js")).toString("utf8");
    if (!adapter.includes("await sdk.probe(request)") || !manager.includes("await verifyMxcBackend(mxcSdk, probeRequest)")) {
      throw new Error("Packaged Windows MXC adapter lacks the asynchronous probe patch. Run npm run postinstall before packaging.");
    }
  }
}

// Verify the version Electron will actually read, not just the installer name.
function verifyPackagedVersions(resources, desktopVersion) {
  const archive = path.join(resources, "app.asar");
  const pkg = JSON.parse(require("@electron/asar").extractFile(archive, "package.json").toString("utf8"));
  if (pkg.version !== desktopVersion || !/^\d+\.\d+\.\d+(?:-(dev|rc)\.[1-9]\d*)?$/u.test(desktopVersion)
      || require("semver").valid(desktopVersion) !== desktopVersion) {
    throw new Error("Invalid or mismatched EasyMint desktop version");
  }
  const folder = path.join(resources, "mibo-deploy");
  const release = JSON.parse(fs.readFileSync(path.join(folder, "mibo-release.json"), "utf8"));
  const expected = require("./package-mibo.cjs").resolveMiBoVersion();
  const expectedGuard=require("./package-mibo.cjs").resolveMiBoGuardVersion();
  if (release.schema !== 2 || release.version !== expected || release.guardVersion!==expectedGuard ||
      (!desktopVersion.includes("-") && (expected.includes("-")||expectedGuard.includes("-")))) {
    throw new Error("Unexpected MiBo version or internal MiBo in a stable EasyMint installer");
  }
  const bundle = fs.readFileSync(path.join(folder, "mibo-deploy.tar.gz"));
  if (!bundle.length || release.sha256 !== require("node:crypto").createHash("sha256").update(bundle).digest("hex")) {
    throw new Error("The EasyMint installer has an invalid portable MiBo deployment bundle");
  }
}
exports.verifyPackagedVersions = verifyPackagedVersions;

// The postinstall patch belongs to the source dependency. A packaging check
// must surface a missing or unpatched SDK, not silently ship a second profile.
function verifyPackagedPi(resources) {
  const file = path.join("node_modules", "@earendil-works", "pi-coding-agent", "package.json");
  const unpacked = path.join(resources, "app.asar.unpacked", file);
  const contents = fs.existsSync(unpacked)
    ? fs.readFileSync(unpacked)
    : require("@electron/asar").extractFile(path.join(resources, "app.asar"), file);
  if (JSON.parse(contents.toString("utf8")).piConfig?.configDir !== ".easymint") {
    throw new Error("Packaged Pi has the wrong configDir. Run scripts/patch-pi-config.cjs before packaging.");
  }
}
exports.verifyPackagedPi = verifyPackagedPi;

exports.default = async function (context) {
  const { appOutDir } = context;
  const arch = typeof context.arch === "string" ? context.arch : require("electron-builder").Arch[context.arch];
  const macResources = path.join(appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources");
  const resources = context.electronPlatformName === "darwin" ? macResources : path.join(appOutDir, "resources");
  if(context.electronPlatformName==="darwin")require("./prepare-easytier.cjs").prepareEasyTier(arch,resources);
  verifyPackagedVersions(resources, context.packager.appInfo.version);
  // Native CI runs the candidate executable itself. Cross-packaging can still
  // exercise the same packaged JS with the build host's matching Electron.
  const name = context.packager.appInfo.productFilename;
  const exe = context.electronPlatformName === "darwin" ? path.join(macResources, "../MacOS", name)
    : path.join(appOutDir, context.electronPlatformName === "win32" ? name + ".exe" : context.packager.executableName);
  const native = process.platform === context.electronPlatformName && process.arch === arch;
  require("./verify-packaged-mibo.cjs").verifyPackagedMiBo(resources, native ? exe : require("electron"));
  if (context.electronPlatformName === "linux") {
    verifyPackagedLinuxSandbox(resources, arch);
  }
  if (context.electronPlatformName === "win32") {
    const { verifyWindowsToolchain, contextArchitecture } = require("./prepare-windows-runtime.cjs");
    const arch = contextArchitecture(context);
    // Both trees contain runtime node_modules that extraResources would omit.
    const staging = path.join(context.packager.projectDir, "temp", "runtime-resources", "windows", arch);
    const toolchain = path.join(resources, "windows-runtime");
    fs.cpSync(path.join(staging, "toolchain"), toolchain, { recursive: true });
    await verifyWindowsToolchain(toolchain, arch);
    const sdk = path.join(resources, "windows-mxc");
    fs.cpSync(path.join(staging, "mxc-sdk"), sdk, { recursive: true });
    require("./prepare-windows-mxc.cjs").verifyWindowsMxc(sdk, arch);
    const { windowsMiBoBackdropStage, windowsMiBoBackdropDll } = require("./build-windows-mibo-backdrop.cjs");
    const backdrop = path.join(windowsMiBoBackdropStage(context.packager.projectDir, arch), windowsMiBoBackdropDll);
    if (fs.existsSync(backdrop)) fs.copyFileSync(backdrop, path.join(resources, windowsMiBoBackdropDll));
  } else {
    await require("./prepare-mibo-npm.cjs").stageMiBoNpm(resources);
  }
  await require("./prepare-mibo-npm.cjs").verifyPackagedMiBoNpm(resources, context.electronPlatformName,
    native ? exe : require("electron"), native && process.env.EASYMINT_VERIFY_PACKAGED_MIBO_INSTALL === "1");
  verifyPlatformSandboxFiles(resources, context.electronPlatformName, arch);
  verifyPackagedPi(resources);
};
