import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import source from "../../../shared/windows-runtime.json";
import tools from "../../../shared/windows-toolchain.json";
import pkg from "../../../../package.json";

const requireAtRoot = createRequire(path.join(process.cwd(), "package.json"));
type Arch = "x64" | "arm64";
type BuildFixture = ReturnType<typeof inputs>;
const pack = requireAtRoot("./scripts/prepare-windows-runtime.cjs") as {
  prepareWindowsRuntime(arch: string, options: BuildFixture): Promise<string>;
  verifyWindowsToolchain(dir: string, arch: Arch, toolVersions: typeof tools, git: typeof source): Promise<void>;
  contextArchitecture(context: { arch: string | number }): string;
  default(context: { electronPlatformName: string }): Promise<void>;
  applyPlatformFileFilters(config: object): void;
};

let root: string;
beforeEach(() => {
  root = path.join(process.cwd(), "temp/tests", `runtime-pack-${randomUUID()}`);
  fs.mkdirSync(root, { recursive: true });
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

function digest(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function stubPE(arch: Arch): Buffer {
  const bytes = Buffer.alloc(70);
  bytes.write("MZ");
  bytes.writeUInt32LE(64, 60);
  bytes.write("PE", 64);
  bytes.writeUInt16LE(arch === "x64" ? 0x8664 : 0xaa64, 68);
  return bytes;
}

function inputs(arch: Arch) {
  const pinnedGit = structuredClone(source);
  const pinnedTools = structuredClone(tools);
  const extractor = pinnedGit.extractor.archives[arch];
  const asset = pinnedTools.node.archives[arch];
  const gitAsset = pinnedTools.git.archives[arch];
  extractor.sha256 = digest(stubPE(arch));
  extractor.archiveSha256 = digest("extractor archive");
  asset.sha256 = digest("node archive");
  gitAsset.sha256 = digest("git archive");
  const download = vi.fn(async (url: string, target: string) => {
    const bytes = url === asset.url ? "node archive" : url === extractor.url ? "extractor archive" : "git archive";
    fs.writeFileSync(target, bytes);
  });
  const extract = (_archive: string, target: string, entries: string[] = []) => {
    const files = entries.length > 0 ? entries.flatMap(file => file.endsWith("/node_modules/npm")
      ? [file + "/bin/npm-cli.js", file + "/bin/npx-cli.js"] : [file]) : ["cmd/git.exe", "LICENSE.txt"];
    for (const file of files) {
      const at = path.join(target, file);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, file.endsWith(".exe") ? stubPE(arch) : "fixture");
    }
  };
  return { projectDir: root, source: pinnedGit, tools: pinnedTools, download, extract };
}

it.each(["x64", "arm64"] as const)("packages native tools for %s and leaves PortableGit to the explicit download", async arch => {
  const opts = inputs(arch);
  const dir = await pack.prepareWindowsRuntime(arch, opts);
  expect(opts.download).toHaveBeenCalledTimes(3);
  expect(opts.download.mock.calls.some(([url]) => url.includes("PortableGit"))).toBe(false);
  await expect(pack.verifyWindowsToolchain(dir, arch, opts.tools, opts.source)).resolves.toBeUndefined();
  expect(fs.existsSync(path.join(dir, "node/node_modules/npm/bin/npm-cli.js"))).toBe(true);
  expect(fs.existsSync(path.join(dir, "portable-git.7z.exe"))).toBe(false);
  await pack.prepareWindowsRuntime(arch, opts);
  expect(opts.download).toHaveBeenCalledTimes(3);

  fs.writeFileSync(path.join(dir, "git/cmd/git.exe"), stubPE(arch === "x64" ? "arm64" : "x64"));
  await expect(pack.verifyWindowsToolchain(dir, arch, opts.tools, opts.source)).rejects.toThrow("architecture mismatch");
});

it("rejects changed download contents before staging any executable", async () => {
  const opts = inputs("arm64");
  opts.download.mockImplementation(async (_url, file) => { fs.writeFileSync(file, "wrong"); });
  await expect(pack.prepareWindowsRuntime("arm64", opts)).rejects.toThrow("SHA-256 mismatch");
  expect(fs.readdirSync(path.join(root, "temp/runtime-resources/windows/arm64"))).toEqual([]);
});

it("does not prepare Windows payloads for other platforms", async () => {
  for (const electronPlatformName of ["linux", "darwin"]) {
    await expect(pack.default({ electronPlatformName })).resolves.toBeUndefined();
  }
  expect(pack.contextArchitecture({ arch: 1 })).toBe("x64");
  expect(pack.contextArchitecture({ arch: 3 })).toBe("arm64");
  expect(() => pack.contextArchitecture({ arch: 0 })).toThrow("Unsupported");
  await expect(pack.prepareWindowsRuntime("ia32", inputs("x64"))).rejects.toThrow("Unsupported");
  expect(fs.readdirSync(root)).toEqual([]);
});

it.each(["mac", "win", "linux"] as const)("selects only the intended runtime helpers for %s", platform => {
  const { getMainFileMatchers, getNodeModuleFileMatcher } = requireAtRoot("app-builder-lib/out/fileMatcher");
  const { doMergeConfigs } = requireAtRoot("app-builder-lib/out/util/config/config");
  const appDir = process.cwd();
  const vendor = "node_modules/@anthropic-ai/sandbox-runtime/vendor";
  const config = doMergeConfigs([structuredClone(pkg.build)]);
  pack.applyPlatformFileFilters(config);
  const info = { config, projectDir: appDir, buildResourcesDir: "build", debugLogger: { isEnabled: false } };
  for (const arch of ["x64", "arm64"]) {
    const expand = (value: string) => value.replaceAll("${arch}", arch);
    const main = getMainFileMatchers(appDir, appDir, expand, config[platform], { info }, path.join(appDir, "dist"), false);
    expect(main).toHaveLength(1);
    const files = main[0].createFilter();
    const modules = getNodeModuleFileMatcher(appDir, appDir, expand, config[platform], info).createFilter();
    const includes = (matcher: typeof files, name: string) => matcher(path.join(appDir, name), { isDirectory: () => false });
    expect(includes(files, "app/main/dist/main.cjs")).toBe(true);
    expect(includes(files, "temp/private-fixture.txt")).toBe(false);
    for (const file of ["windows-sandbox-worker.cjs", "windows-mxc-worker.cjs"]) {
      expect(includes(files, "app/main/dist/" + file)).toBe(platform === "win");
    }
    for (const bin of ["x64", "arm64"]) {
      expect(includes(modules, `${vendor}/srt-win/${bin}/srt-win.exe`)).toBe(platform === "win" && bin === arch);
      expect(includes(modules, `${vendor}/seccomp/${bin}/apply-seccomp`)).toBe(platform === "linux" && bin === arch);
    }
  }
});

it.each(["mac", "win", "linux"] as const)("ships the approved loose shortcut icon only on Windows (%s)", async platform => {
  const { getFileMatchers, copyFiles } = requireAtRoot("app-builder-lib/out/fileMatcher");
  const src = path.join(process.cwd(), "assets/icon.ico");
  const matchers: { from: string; to: string }[] = getFileMatchers(pkg.build, "extraResources", root, {
    defaultSrc: process.cwd(), macroExpander: (s: string) => s, customBuildOptions: pkg.build[platform], globalOutDir: root,
  });
  const icons = matchers.filter(m => m.from === src);
  expect(icons).toHaveLength(platform === "win" ? 1 : 0);
  if (platform !== "win") return;
  const name = path.basename(icons[0].to);
  expect(fs.readFileSync("scripts/installer.nsh", "utf8")).toContain(`$INSTDIR\\resources\\${name}`);
  await copyFiles(icons);
  expect(fs.readFileSync(icons[0].to)).toEqual(fs.readFileSync(src));
});
