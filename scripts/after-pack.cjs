const fs = require("node:fs");
const path = require("node:path");

/**
 * electron-builder afterPack 钩子:
 * 在生成最终安装包 (AppImage / dmg / nsis) 前，
 * 将 asar.unpacked 下的 @earendil-works/pi-coding-agent 的 package.json 预先写入 .easymint。
 * 避免在 Linux AppImage 等只读挂载文件系统运行时触发 EROFS 写入失败。
 *
 * 2026-10-26 起 `@earendil-works/**` 默认打进 app.asar（只解包 native/wasm），
 * 所以解包路径常常不存在——那时改从 asar 里读出来核对。真源是 postinstall 的
 * scripts/patch-pi-config.cjs，这里只负责「打包产物里到底带没带上」的验收，不再改写 asar。
 */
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

exports.default = async function (context) {
  const { appOutDir } = context;
  const arch = typeof context.arch === "string" ? context.arch : require("electron-builder").Arch[context.arch];
  const macResources = path.join(appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources");
  const resources = context.electronPlatformName === "darwin" ? macResources : path.join(appOutDir, "resources");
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
  const resourcesDirs = [
    path.join(appOutDir, "resources"),
    macResources,
  ];

  const readPackedPackageJson = (resources) => {
    const archive = path.join(resources, "app.asar");
    if (!fs.existsSync(archive)) return null;
    try {
      // 按需加载：缺包时不要连带把整个打包打挂，降级成「校验跳过」
      const asar = require("@electron/asar");
      return JSON.parse(
        asar.extractFile(archive, path.join("node_modules", "@earendil-works", "pi-coding-agent", "package.json")).toString("utf-8"),
      );
    } catch {
      return null;
    }
  };

  for (const resources of resourcesDirs) {
    if (!fs.existsSync(resources)) continue;
    verifyPlatformSandboxFiles(resources, context.electronPlatformName, arch);

    // ① 解包形态：直接改写（保留原有行为——只读文件系统上运行时改不了）
    let patched = false;
    const unpackedPath = path.join(
      resources, "app.asar.unpacked", "node_modules", "@earendil-works", "pi-coding-agent", "package.json",
    );
    if (fs.existsSync(unpackedPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(unpackedPath, "utf-8"));
        if (pkg.piConfig?.configDir !== ".easymint") {
          pkg.piConfig = { ...pkg.piConfig, configDir: ".easymint" };
          fs.writeFileSync(unpackedPath, JSON.stringify(pkg, null, 2));
          console.log("[after-pack] 已成功在打包产物中注入 piConfig.configDir: .easymint ->", unpackedPath);
        }
        patched = true;
      } catch (e) {
        console.warn("[after-pack] 注入失败:", e.message);
      }
    }
    if (patched) continue;

    // ② 打进 asar 的形态：只核对，不改写
    const pkg = readPackedPackageJson(resources);
    if (!pkg) {
      console.warn("[after-pack] 未找到 pi-coding-agent/package.json（解包与 asar 内都没有），跳过 piConfig 校验");
    } else if (pkg.piConfig?.configDir !== ".easymint") {
      console.error(
        "[after-pack] ⚠️ asar 内的 pi SDK 未定制 configDir（期望 .easymint，实际",
        pkg.piConfig?.configDir ?? "未设置",
        "）：用户新建项目会落在 .pi/。打包前请执行 node scripts/patch-pi-config.cjs",
      );
    } else {
      console.log("[after-pack] asar 内 piConfig.configDir 校验通过: .easymint");
    }
  }
};
