import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const load = createRequire(path.resolve("package.json"));
const { internalOptions } = load("./scripts/build-internal.cjs");
const { checkReleaseTag } = load("./scripts/check-release-tag.cjs");
const { verifyPackagedVersions } = load("./scripts/after-pack.cjs");

const state = vi.hoisted(() => ({ installed: "", data: "", updater: {} as unknown }));
vi.mock("electron", () => ({
  app: { getVersion: () => state.installed, getPath: () => state.data, isPackaged: true },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock("electron-updater", () => ({ get autoUpdater() { return state.updater; } }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  if (state.data) rmSync(state.data, { recursive: true, force: true });
  state.data = "";
});

it("allows only matching public vX.Y.Z tags, including both lockfile versions", () => {
  const pkg = { version: "1.10.2" };
  const lock = { ...pkg, packages: { "": pkg } };
  expect(() => checkReleaseTag("v1.10.2", pkg, lock)).not.toThrow();
  for (const tag of ["1.10.2", "v1.10.3", "v1.10.2-rc.1", "v1.10.2-dev.1", "v1.10.2+test"]) {
    expect(() => checkReleaseTag(tag, pkg, lock)).toThrow();
  }
  const rc = { version: "1.10.2-rc.1" };
  expect(() => checkReleaseTag("v1.10.2-rc.1", rc, { ...rc, packages: { "": rc } })).toThrow();
  expect(() => checkReleaseTag("v1.10.2", pkg, { ...lock, version: "1.10.1" })).toThrow();
  expect(() => checkReleaseTag("v1.10.2", pkg, { ...lock, packages: { "": rc } })).toThrow();
});

it("rejects stable versions, unknown channels, invalid IDs or passthrough publishing flags", () => {
  for (const arg of ["9.0.0", "9.0.0-alpha.1", "9.0.0-rc.0", "9.0.0-dev.01", "v9.0.0-dev.2", "9.0.0-dev.3+foo", "9.0.0-dev.9007199254740993"]) {
    expect(() => internalOptions([arg])).toThrow();
  }
  expect(() => internalOptions(["9.0.0-rc.1", "--publish=always"])).toThrow();
  expect(() => internalOptions(["9.0.0-rc.1", "--dry-run", "--publish"])).toThrow();
});

it("reserves local IDs by product, target and channel, without consuming previews or overwriting outputs", () => {
  const root = state.data = mkdtempSync(path.join(tmpdir(), "em-internal-"));
  const counter = path.join(root, ".easymint/internal-builds.json");
  const next = (...args: string[]) => {
    const { options, mibo } = internalOptions(args, { root, reserve: true });
    return [options.config.extraMetadata.version, mibo];
  };
  const base = load("./resources/mibo/release.json").version;
  vi.stubEnv("MIBO_BUILD_VERSION", base + "-dev");
  expect(next("9.0.0-dev", "--dry-run")).toEqual(["9.0.0-dev.1", base + "-dev.1"]);
  expect(existsSync(counter)).toBe(false);
  expect(next("9.0.0-dev")).toEqual(["9.0.0-dev.1", base + "-dev.1"]);
  expect(next("9.0.0-dev", "--dry-run")).toEqual(["9.0.0-dev.2", base + "-dev.2"]);
  expect(next("9.0.0-dev")).toEqual(["9.0.0-dev.2", base + "-dev.2"]);
  expect(next("9.0.0-rc")).toEqual(["9.0.0-rc.1", base + "-dev.3"]);
  vi.stubEnv("MIBO_BUILD_VERSION", base + "-rc.7");
  expect(next("9.0.0-dev.8")).toEqual(["9.0.0-dev.8", base + "-rc.7"]);
  vi.stubEnv("MIBO_BUILD_VERSION", base + "-rc");
  expect(() => next("9.0.0-dev.8")).toThrow(/reserved/);
  expect(next("9.0.0-dev")).toEqual(["9.0.0-dev.9", base + "-rc.8"]);
  vi.stubEnv("MIBO_BUILD_VERSION", undefined);
  expect(next("9.1.0-dev")).toEqual(["9.1.0-dev.1", base]);
  mkdirSync(path.join(root, "dist-electron/internal/9.1.0-dev.17"), { recursive: true });
  expect(next("9.1.0-dev")).toEqual(["9.1.0-dev.18", base]);
  const before = readFileSync(counter, "utf8");
  vi.stubEnv("MIBO_BUILD_VERSION", "0.0.0-dev");
  expect(() => next("9.1.0-dev")).toThrow(/MiBo/);
  expect(readFileSync(counter, "utf8")).toBe(before);
  expect(existsSync(counter + ".lock")).toBe(false);
  writeFileSync(counter + ".lock", "another process");
  expect(() => next("9.1.0-dev")).toThrow(/EEXIST/);
  expect(readFileSync(counter + ".lock", "utf8")).toBe("another process");
});

it.each(["9.0.0-dev.12", "9.0.0-rc.1"])("uses the installed builder's metadata transformer and reads the resulting ASAR (%s)", async version => {
  const { Packager, AppInfo } = load("electron-builder");
  const { createTransformer } = load("app-builder-lib/out/fileTransformer");
  const asar = load("@electron/asar");
  const pkg = readFileSync("package.json", "utf8");
  const lock = readFileSync("package-lock.json", "utf8");
  const { options } = internalOptions([version]);
  expect(options.publish).toBe("never");
  const packager = new Packager(options);
  await packager.validateConfig();
  const info = new AppInfo(packager, null);
  expect(info.version).toBe(version);
  expect(info.id).toBe(JSON.parse(pkg).build.appId);
  expect(packager.config.detectUpdateChannel).toBe(false);
  expect(packager.config.directories.output).toBe("dist-electron/internal/" + version);
  for (const platform of ["mac", "win", "linux"]) {
    expect(packager.config[platform].artifactName).toContain("${version}");
    expect(packager.config[platform].target).toEqual(JSON.parse(pkg).build[platform].target);
  }
  const transform = createTransformer(packager.appDir, packager.config, packager.config.extraMetadata, null);
  const transformed = await transform(path.join(packager.appDir, "package.json"));
  const dir = state.data = mkdtempSync(path.join(tmpdir(), "em-version-"));
  mkdirSync(path.join(dir, "app"));
  writeFileSync(path.join(dir, "app/package.json"), transformed);
  await asar.createPackage(path.join(dir, "app"), path.join(dir, "app.asar"));
  const folder = path.join(dir, "mibo-deploy");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "mibo-deploy.tar.gz"), "payload");
  const sha256 = createHash("sha256").update("payload").digest("hex");
  vi.stubEnv("MIBO_BUILD_VERSION", undefined);
  const {version:mibo,guardVersion} = load("./resources/mibo/release.json");
  const record = (v: string,g=guardVersion) => writeFileSync(path.join(folder, "mibo-release.json"), JSON.stringify({ schema: 2, version: v, sha256,guardVersion:g }));
  record(mibo,"9.0.0");
  expect(() => verifyPackagedVersions(dir, version)).toThrow(/MiBo/);
  record(mibo);
  expect(() => verifyPackagedVersions(dir, version)).not.toThrow();
  expect(() => verifyPackagedVersions(dir, "9.0.0")).toThrow(/desktop/);
  vi.stubEnv("MIBO_BUILD_VERSION", mibo + "-dev.2");
  expect(() => verifyPackagedVersions(dir, version)).toThrow(/MiBo/);
  record(mibo + "-dev.2");
  expect(() => verifyPackagedVersions(dir, version)).not.toThrow();
  const stable = path.join(dir, "stable");
  mkdirSync(stable);
  writeFileSync(path.join(dir, "app/package.json"), pkg);
  await asar.createPackage(path.join(dir, "app"), path.join(stable, "app.asar"));
  mkdirSync(path.join(stable, "mibo-deploy"));
  writeFileSync(path.join(stable, "mibo-deploy/mibo-release.json"), readFileSync(path.join(folder, "mibo-release.json")));
  expect(() => verifyPackagedVersions(stable, JSON.parse(pkg).version)).toThrow(/internal MiBo/);
  writeFileSync(path.join(folder, "mibo-deploy.tar.gz"), "changed");
  expect(() => verifyPackagedVersions(dir, version)).toThrow(/bundle/);
  expect(readFileSync("package.json", "utf8")).toBe(pkg);
  expect(readFileSync("package-lock.json", "utf8")).toBe(lock);
});

it.each([
  ["1.10.1", "1.10.2-dev.14", false],
  ["1.10.1", "1.10.2-rc.1", false],
  ["1.10.1", "1.10.2", true],
  ["1.10.2-dev.1", "1.10.2-rc.1", false],
  ["1.10.2-dev.1", "1.10.2", true],
  ["1.10.2-dev.15", "1.10.1", false],
  ["1.10.2-dev.15", "1.10.2-dev.16", false],
  ["1.10.2-dev.15", "1.10.2", true],
  ["1.10.2-rc.1", "1.10.1", false],
  ["1.10.2-rc.1", "1.10.2", true],
  ["1.10.2", "1.10.2", false],
])("real updater: %s -> %s, stable upgrade=%s", async (installed, candidate, available) => {
  vi.resetModules();
  // Use electron-updater's real eligibility and auto-download path; replace only network and I/O.
  const { AppUpdater } = load("electron-updater/out/AppUpdater");
  state.installed = installed;
  const updater = state.updater = new AppUpdater(null, { version: installed, isPackaged: true });
  updater.logger = null;
  const info = { version: candidate, files: [], minimumSystemVersion: "99999.0.0" };
  updater.getUpdateInfoAndProvider = async () => ({ info, provider: {} });
  updater.downloadUpdate = vi.fn(async () => []);
  const { autoUpdaterInternals, hasDownloadedUpdate } = await import("./auto-updater");
  autoUpdaterInternals.setupListeners();
  expect(updater.allowPrerelease).toBe(false);
  expect(updater.allowDowngrade).toBe(false);
  expect((await updater.checkForUpdates()).isUpdateAvailable).toBe(false);
  info.minimumSystemVersion = "";
  expect((await updater.checkForUpdates()).isUpdateAvailable).toBe(available);
  expect(updater.downloadUpdate).toHaveBeenCalledTimes(available ? 1 : 0);
  updater.emit("update-downloaded", { version: "9.0.0-rc.1" });
  expect(hasDownloadedUpdate()).toBe(false);
});

it("discards a cached preview before macOS can offer it", async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const dir = state.data = mkdtempSync(path.join(tmpdir(), "em-update-version-"));
  state.installed = "1.10.1";
  state.updater = { on: vi.fn(), isUpdateSupported: () => true };
  const cache = path.join(dir, "update-downloaded.json");
  writeFileSync(cache, JSON.stringify({ version: "1.10.2-dev.1", file: cache }));
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    const { startAutoUpdater, hasDownloadedUpdate } = await import("./auto-updater");
    startAutoUpdater();
    expect(hasDownloadedUpdate()).toBe(false);
    expect(existsSync(cache)).toBe(false);
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

it("only enables a next-patch MiBo development build with the explicit local flag", () => {
  const stable=load("./resources/mibo/release.json").version;
  const next=load("semver").inc(stable,"patch");
  const later=load("semver").inc(next,"patch");
  const {resolveMiBoVersion}=load("./scripts/package-mibo.cjs");
  vi.stubEnv("EASYMINT_LOCAL_NEXT_MIBO","0");
  expect(()=>resolveMiBoVersion(next+"-dev.1")).toThrow();
  vi.stubEnv("EASYMINT_LOCAL_NEXT_MIBO","1");
  expect(resolveMiBoVersion(next+"-dev.1")).toBe(next+"-dev.1");
  for(const invalid of [next,next+"-rc.1",later+"-dev.1",next+"-dev.0"]){
    expect(()=>resolveMiBoVersion(invalid)).toThrow();
  }
});

it("selects a real NSIS installer for a native Windows next-host DEV build without changing Mac targets", () => {
  const {nextMiBoBuildTarget} = load("./scripts/build-internal.cjs");
  expect(nextMiBoBuildTarget("1.10.3-dev.10","win32","x64"))
    .toEqual({platform:"WINDOWS",target:"nsis",arch:"x64"});
  expect(nextMiBoBuildTarget("1.10.3-dev","win32","arm64"))
    .toEqual({platform:"WINDOWS",target:"nsis",arch:"arm64"});
  expect(nextMiBoBuildTarget("1.10.3-dev.10","darwin","arm64"))
    .toEqual({platform:"MAC",target:"dir",arch:"arm64"});
  for(const version of ["1.10.3","1.10.3-rc.10",undefined])
    expect(()=>nextMiBoBuildTarget(version,"win32","x64")).toThrow(/DEV/);
  expect(()=>nextMiBoBuildTarget("1.10.3-dev.10","linux","x64")).toThrow(/native/);
});
