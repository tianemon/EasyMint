import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { readMiBoRelease } from "./mibo-host-update";
import { miBoGuardVersion, miBoWorkerIpcVersion, miBoGuardIpcCompatibility } from "./mibo-version";
import { miBoBundledRelease, miBoRuntimeComponents } from "../../shared/mibo-host-update";
import release from "../../../resources/mibo/release.json";

const load = createRequire(path.resolve("package.json"));
const { resolveMiBoVersion } = load("./scripts/package-mibo.cjs");
const { mainOptions, buildMiBoHost } = load("./scripts/build.cjs");

afterEach(() => vi.unstubAllEnvs());

it("takes only numbered MiBo previews for the independent service target", () => {
  vi.stubEnv("MIBO_BUILD_VERSION", undefined);
  expect(resolveMiBoVersion()).toBe(release.version);
  for (const suffix of ["-dev.1", "-rc.2"]) {
    vi.stubEnv("MIBO_BUILD_VERSION", release.version + suffix);
    expect(resolveMiBoVersion()).toBe(release.version + suffix);
    expect(JSON.parse(mainOptions().define.__MIBO_BUILD_VERSION__)).toBe(release.version + suffix);
  }
  for (const suffix of ["-dev.0", "-dev.01", "-rc.0", "-dev.9007199254740992", "-alpha.1", "+extra"]) {
    expect(() => resolveMiBoVersion(release.version + suffix)).toThrow();
  }
  for (const input of ["", "v"+release.version, release.version+".1", "99.99.99-rc.1"]) {
    expect(() => resolveMiBoVersion(input)).toThrow();
  }
});

it("uses the independent guardian release and keeps worker protocol 1 compatible", () => {
  expect(miBoGuardVersion).toBe(release.guardVersion);
  expect(miBoRuntimeComponents.parse({schema:1,workerVersion:release.version,guardVersion:miBoGuardVersion,
    workerIpc:miBoWorkerIpcVersion,guardWorkerIpc:miBoGuardIpcCompatibility})).toMatchObject({
    workerVersion:release.version,guardVersion:release.guardVersion,workerIpc:1,guardWorkerIpc:[1,1],
  });
  expect(miBoBundledRelease.safeParse({schema:2,version:release.version,guardVersion:miBoGuardVersion,
    sha256:"a".repeat(64),size:1}).success).toBe(true);
});
it("builds a matching host, archive and release manifest without editing desktop metadata", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-mibo-version-"));
  try {
    const inputs = ["package.json", "package-lock.json"];
    const initial = inputs.map(file => readFileSync(file, "utf8"));
    const version = release.version + "-dev.12";
    vi.stubEnv("MIBO_BUILD_VERSION", version);
    const outfile = path.join(dir, "mibo-host.cjs");
    await buildMiBoHost({ outfile, logLevel:"error" });
    const archive = path.join(dir, "mibo-deploy.tar.gz");
    const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
    expect(readMiBoRelease(path.join(dir,"mibo-release.json"),archive)).toEqual({schema:2,version,sha256,guardVersion:release.guardVersion});
    const entry = (name:string) => execFileSync("tar", ["-xOf",archive,name], {encoding:"utf8",maxBuffer:8*1024*1024}).trim();
    expect(entry("version")).toBe(version);
    expect(entry("runtime-id")).toMatch(version + "-");
    expect(JSON.parse(entry("runtime-components.json"))).toEqual({schema:1,workerVersion:version,guardVersion:release.guardVersion,
      workerIpc:release.workerIpc,guardWorkerIpc:release.guardWorkerIpc});
    expect(readFileSync(outfile,"utf8")).toContain(version);
    const manifest = JSON.parse(entry("package.json"));
    expect(manifest.version).toBe(version);
    const lock = JSON.parse(entry("package-lock.json"));
    expect([lock.version, lock.packages[""].version]).toEqual([version,version]);
    for (const dependency of ["@modelcontextprotocol/sdk", "@napi-rs/canvas"]) {
      expect(manifest.dependencies[dependency]).toBeTruthy();
      expect(lock.packages[""].dependencies[dependency]).toBe(manifest.dependencies[dependency]);
      expect(manifest.devDependencies?.[dependency]).toBeUndefined();
      expect(lock.packages[""].devDependencies?.[dependency]).toBeUndefined();
    }
    expect(inputs.map(file => readFileSync(file,"utf8"))).toEqual(initial);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}, 30_000);

it("rejects a packaged host missing MCP even when the checkout supplies the SDK", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-mibo-missing-mcp-"));
  try {
    const staging = path.join(dir, "app");
    const dist = path.join(staging, "app/main/dist");
    mkdirSync(dist, { recursive: true });
    const outfile = path.join(dir, "mibo-host.cjs");
    await buildMiBoHost({ outfile, logLevel: "error" });
    copyFileSync(outfile, path.join(dist, "mibo-host.cjs"));
    cpSync(path.dirname(load.resolve("zod/package.json")), path.join(staging, "node_modules/zod"), { recursive: true });
    const archive = path.join(dir, "app.asar");
    await load("@electron/asar").createPackage(staging, archive);
    // Deliberately make a broken output look healthy to an unisolated resolver.
    symlinkSync(path.resolve("node_modules"), path.join(dir, "node_modules"), "junction");
    const { verifyPackagedMiBo } = load("./scripts/verify-packaged-mibo.cjs");
    expect(() => verifyPackagedMiBo(dir, load("electron"))).toThrow(/Cannot find package '@modelcontextprotocol\/sdk'/);
  } finally {
    rmSync(dir, { recursive:true, force:true });
  }
}, 30_000);
