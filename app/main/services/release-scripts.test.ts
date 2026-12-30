import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { stringify } from "yaml";

const load = createRequire(path.resolve("package.json"));
const { releaseNotes } = load("./scripts/check-release-tag.cjs");
const { candidateRun, equivalentInputs } = load("./scripts/check-release-ci.cjs");
const { verifyReleaseAssets } = load("./scripts/verify-release-assets.cjs");

it("keeps the portable and ASAR probes out of ancestor dependency trees", () => {
  const { isolatedPackageDir } = load("./scripts/verify-packaged-mibo.cjs");
  const base = mkdtempSync(path.join(os.tmpdir(), "em-probe-"));
  const nested = path.join(base, "checkout", "tmp");
  try {
    mkdirSync(nested, { recursive: true });
    mkdirSync(path.join(base, "checkout", "node_modules"));
    expect(() => isolatedPackageDir("pkg-", [nested])).toThrow(/TMPDIR/);
    const independent = isolatedPackageDir("pkg-", [nested, base]);
    expect(path.basename(path.dirname(independent))).toBe(path.basename(base));
  } finally { rmSync(base, { recursive: true, force: true }); }
});

it("rejects unpatched Pi configuration in the packaged dependency", () => {
  const { verifyPackagedPi } = load("./scripts/after-pack.cjs");
  const base = mkdtempSync(path.join(os.tmpdir(), "em-pi-config-"));
  const file = path.join(base, "app.asar.unpacked/node_modules/@earendil-works/pi-coding-agent/package.json");
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ piConfig: { configDir: ".pi" } }));
    expect(() => verifyPackagedPi(base)).toThrow(/configDir/);
    writeFileSync(file, JSON.stringify({ piConfig: { configDir: ".easymint" } }));
    expect(() => verifyPackagedPi(base)).not.toThrow();
  } finally { rmSync(base, { recursive: true, force: true }); }
});

it("extracts just the exact desktop tag in both supported changelog formats", () => {
  const source = "## [v1.2.30] later\r\nlater\r\n## v1.2.3 title\r\n### Added\r\nworks\r\n## [v1.2.2]\r\nold";
  expect(releaseNotes("v1.2.3", source)).toBe("### Added\nworks");
  expect(releaseNotes("v1.2.2", source)).toBe("old");
  expect(() => releaseNotes("v1.2.3", "## [v1x2x3] wrong\nno")).toThrow();
  expect(() => releaseNotes("v1.2.3", "## [v1.2.3]\n\n## v1.2.2\nold")).toThrow();
});

it("ignores PR merge runs and checks the latest matching source, including a failed rerun", () => {
  const target = { id: 1, head_sha: "a", event: "push", head_repository: { full_name: "owner/project" }, conclusion: "success" };
  const later = { ...target, id: 2, conclusion: "failure" };
  const runs = [
    { ...target, id: 3, event: "pull_request" }, { ...target, id: 4, head_sha: "b" },
    { ...target, id: 5, head_repository: { full_name: "elsewhere/project" } },
  ];
  expect(candidateRun(runs, "a", "owner/project")).toBeUndefined();
  expect(candidateRun([...runs, later, target], "a", "owner/project")).toBe(later);
});

it("reuses documentation or version-only evidence without masking shipped Markdown or dependency drift", () => {
  const paths = ["CHANGELOG.md", "docs/index.html", "guides/workspace.md", "package.json", "package-lock.json"];
  const read = (ref: string, file: string, dependency = "1.0.0") => JSON.stringify({
    version: ref,
    ...(file === "package-lock.json" ? { packages: { "": { version: ref }, lib: { version: dependency } } } : {}),
  });
  expect(equivalentInputs(paths, read)).toBe(true);
  for (const file of ["resources/skills/a/SKILL.md", "resources/prompts/intro.md", "template/AGENTS.md", "app/main/index.ts"]) {
    expect(equivalentInputs([...paths, file], read)).toBe(false);
  }
  expect(equivalentInputs(paths, (ref: string, file: string) => read(ref, file, ref))).toBe(false);
});

it.each([
  ["darwin", "latest-mac.yml", ["macos-x64.zip", "macos-x64.dmg", "macos-x64.zip.blockmap", "macos-x64.dmg.blockmap"]],
  ["win32", "latest.yml", ["windows-x64.exe", "windows-x64.zip", "windows-x64.exe.blockmap"]],
  ["linux", "latest-linux.yml", ["linux-x86_64.AppImage", "linux-amd64.deb", "linux-x64.tar.gz"]],
] as const)("checks the actual %s payload, not just the primary filename", async (platform, manifest, artifacts) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "em-release-"));
  const version = "1.2.3";
  try {
    const assets = artifacts.map(name => "EasyMint-" + name.replace(".", "-" + version + "."));
    for (const file of assets) writeFileSync(path.join(dir, file), file);
    const files = assets.slice(0, 2).map(url => ({
      url, size: Buffer.byteLength(url), sha512: createHash("sha512").update(url).digest("base64"),
    }));
    const info = { version, path: files[0].url, sha512: files[0].sha512, files };
    const write = (overrides = {}) => writeFileSync(path.join(dir, manifest), stringify({ ...info, ...overrides }));
    const verify = () => verifyReleaseAssets(dir, platform, "x64", version);
    write();
    expect((await verify()).sort()).toEqual([manifest, ...assets].sort());
    write({ path: files[1].url, sha512: files[1].sha512, files: [files[1]] });
    await expect(verify()).rejects.toThrow(/Missing updater entry/);
    write({ path: files[1].url });
    await expect(verify()).rejects.toThrow(/primary/);
    write({ files: [files[0], { ...files[1], url: "../elsewhere" }] });
    await expect(verify()).rejects.toThrow(/Unexpected/);
    write({ files: [files[0], { ...files[1], size: 0 }] });
    await expect(verify()).rejects.toThrow(/size/);
    write();
    writeFileSync(path.join(dir, assets[1]), "x".repeat(files[1].size));
    await expect(verify()).rejects.toThrow(/digest/);
    rmSync(path.join(dir, assets.at(-1)!));
    await expect(verify()).rejects.toThrow(/ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("publishes only the verified draft and creates no tag when an uploaded installer differs", async () => {
  const { publish } = load("./scripts/publish-desktop.cjs");
  const { version } = load("./package.json");
  const sha = "a".repeat(40);
  const tag = "v" + version;
  const candidate = { GITHUB_SHA: sha, GITHUB_REPOSITORY: "org/project", GITHUB_REF: "refs/heads/main", RELEASE_TAG: tag, RELEASE_NOTES: "release" };
  const dir = mkdtempSync(path.join(os.tmpdir(), "em-draft-"));
  const files: string[] = [];
  let damaged = true;
  let draft = false;
  const operations: string[] = [];
  function gh(...args: string[]) {
    const [kind, action] = args;
    if (kind === "api") {
      if (action.includes("/git/ref/")) return JSON.stringify({ object: { sha } });
      if (action === "--method") operations.push("tag");
      return "";
    }
    if (action === "create") draft = true;
    if (action === "edit") draft = false;
    if (action === "upload") {
      files.push(...args.slice(args.indexOf("--clobber") + 1).map(file => path.basename(file)));
    }
    if (action === "view") return JSON.stringify({
      isDraft: draft, isPrerelease: false, targetCommitish: sha, tagName: tag,
      assets: files.map(name => ({
        name, state: "uploaded", size: 1,
        digest: "sha256:" + createHash("sha256").update(damaged && name.endsWith(".exe") ? "z" : "x").digest("hex"),
      })),
    });
    operations.push(action);
    return "";
  }
  try {
    await publish(candidate, true, gh, dir);
    expect(operations).toEqual([]);
    await expect(publish(candidate, false, gh, dir)).rejects.toThrow();
    expect(operations).toEqual([]);
    const { platformFiles } = load("./scripts/verify-release-assets.cjs");
    for (const platform of ["darwin", "linux", "win32"]) {
      const arch = platform === "darwin" ? "arm64" : "x64";
      for (const file of platformFiles(platform, arch, version)) writeFileSync(path.join(dir, file), "x");
    }
    await expect(publish(candidate, false, gh, dir)).rejects.toThrow(/digest/);
    expect(operations).toEqual(["create", "upload"]);
    expect(files).toHaveLength(13);
    damaged = false;
    operations.length = files.length = 0;
    await publish(candidate, false, gh, dir);
    expect(operations).toEqual(["create", "upload", "tag", "edit"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
