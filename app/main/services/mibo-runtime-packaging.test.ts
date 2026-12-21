import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const require = createRequire(path.resolve("package.json"));
const { stageMiBoNpm, verifyPackagedMiBoNpm } = require("./scripts/prepare-mibo-npm.cjs");

it("does not unpack runtime tooling when its pinned bytes do not match", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-packaged-npm-"));
  try {
    await expect(stageMiBoNpm(dir, { download: async () => Buffer.from("not the pinned npm tarball") }))
      .rejects.toThrow(/archive integrity check/);
    expect(existsSync(path.join(dir, "mibo-npm"))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("installs locked runtime dependencies without inheriting an npm lifecycle allow-list", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-packaged-mibo-install-"));
  try {
    const installer = path.join(dir, "install-runtime.cjs"), npm = path.join(dir, "npm-cli.cjs");
    copyFileSync(path.resolve("resources/mibo/install-runtime.cjs"), installer);
    mkdirSync(path.join(dir, "scripts"));
    for (const name of ["patch-pi-config.cjs", "patch-sandbox-runtime.cjs", "patch-pi-mcp.cjs", "../mibo-host.cjs"]) {
      writeFileSync(path.resolve(dir, "scripts", name), "process.exit(0)\n");
    }
    writeFileSync(npm, `require("node:fs").writeFileSync("npm-observed.json", JSON.stringify({args:process.argv.slice(2),
      allow:Object.keys(process.env).filter(key=>/^npm_config_allow[-_]scripts$/i.test(key))}));`);
    execFileSync(process.execPath, [installer], { cwd: dir, env: {
      ...process.env, PATH: dir, EASYMINT_MIBO_NPM_CLI: npm, npm_config_allow_scripts: "fixture",
    }});
    expect(JSON.parse(readFileSync(path.join(dir, "npm-observed.json"), "utf8"))).toMatchObject({
      args: expect.arrayContaining(["ci", "--omit=dev", "--ignore-scripts"]), allow: [],
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32").each(["lib/node_modules", "share/nodejs", "libexec/lib/node_modules"])(
  "uses Node's %s npm from a service without an interactive PATH", prefix => {
    const dir = mkdtempSync(path.join(tmpdir(), "em-mibo-npm-layout-"));
    try {
      const node = path.join(dir, "bin/node"), npm = path.join(dir, prefix, "npm/bin/npm-cli.js");
      mkdirSync(path.dirname(node), { recursive: true });
      mkdirSync(path.dirname(npm), { recursive: true });
      symlinkSync(process.execPath, node);
      // A symlink alone leaves Node reporting its real binary. Rebase execPath only
      // in the installer process so its child executes the layout above.
      const preload = path.join(dir, "node-layout.cjs");
      writeFileSync(preload, `process.execPath = ${JSON.stringify(node)};\n`);
      writeFileSync(npm, 'require("node:fs").writeFileSync(process.env.MIBO_NPM_OBSERVED, process.argv[2]);\n');
      const observed = path.join(dir, "npm-called"), installer = path.resolve("resources/mibo/install-runtime.cjs");
      const env = { PATH: path.join(dir, "no-interactive-path"), MIBO_NPM_OBSERVED: observed };
      execFileSync(process.execPath, ["--require", preload, installer, "--check"], { env, stdio: "pipe" });
      expect(readFileSync(observed, "utf8")).toBe("--version");
      rmSync(npm);
      expect(() => execFileSync(process.execPath, ["--require", preload, installer, "--check"], { env, stdio: "pipe" })).toThrow(/npm is missing/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
);

it("awaits the real portable installation receipt and surfaces installation failures", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-mibo-verify-fixture-"));
  try {
    const cli = path.join(dir, "mibo-npm/bin/npm-cli.js");
    mkdirSync(path.dirname(cli), { recursive: true });
    writeFileSync(cli, 'console.log("11.19.1");');
    const archive = path.join(dir, "mibo-deploy/mibo-deploy.tar.gz");
    mkdirSync(path.dirname(archive));
    const installer = path.join(dir, "install-runtime.cjs");
    writeFileSync(installer, 'console.log("mibo-channel-runtime: ok");');
    execFileSync("tar", ["-czf", archive, "-C", dir, "install-runtime.cjs"]);
    await expect(verifyPackagedMiBoNpm(dir, "linux", process.execPath, true)).resolves.toBeUndefined();

    writeFileSync(installer, "process.exitCode = 7;");
    execFileSync("tar", ["-czf", archive, "-C", dir, "install-runtime.cjs"]);
    await expect(verifyPackagedMiBoNpm(dir, "linux", process.execPath, true)).rejects.toThrow(/exit 7/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
