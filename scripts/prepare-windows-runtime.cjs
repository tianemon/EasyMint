const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { execFileSync } = require("node:child_process");
const { prepareRuntimeDependencies } = require("./prepare-windows-dependencies.cjs");
const GIT = require("../app/shared/windows-runtime.json");
const TOOLS = require("../app/shared/windows-toolchain.json");
const ROOT = path.join(__dirname, "..");

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function download(url, destination) {
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok || !response.body) throw new Error(`Windows runtime download failed: HTTP ${response.status} (${url})`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(destination, { flags: "wx" }));
}

async function verifiedDownload(url, digest, file, downloadFn) {
  if (fs.existsSync(file) && await sha256(file) === digest) return;
  const partial = `${file}.${randomUUID()}.partial`;
  try {
    await downloadFn(url, partial);
    if (await sha256(partial) !== digest) throw new Error(`Windows runtime SHA-256 mismatch: ${path.basename(file)}`);
    fs.renameSync(partial, file);
  } finally {
    fs.rmSync(partial, { force: true });
  }
}

function extract(archive, target, entries = []) {
  const binary = require("7zip-bin").path7za;
  // The build-local 7za can lose its executable bits when installed from npm on Unix.
  if (process.platform !== "win32") fs.chmodSync(binary, fs.statSync(binary).mode | 0o111);
  execFileSync(binary, ["x", "-y", "-bd", `-o${target}`, archive, ...entries], {
    windowsHide: true, timeout: 60_000, stdio: "pipe",
  });
}

function assertArchitecture(arch) {
  if (arch !== "x64" && arch !== "arm64") throw new Error(`Unsupported Windows runtime architecture: ${arch}`);
  return arch;
}

function contextArchitecture(context) {
  return assertArchitecture(typeof context.arch === "string" ? context.arch : require("electron-builder").Arch[context.arch]);
}

function peMachine(file) {
  const fd = fs.openSync(file, "r");
  try {
    const header = Buffer.alloc(64), pe = Buffer.alloc(6);
    if (fs.readSync(fd, header, 0, header.length, 0) !== header.length || header.toString("ascii", 0, 2) !== "MZ"
      || fs.readSync(fd, pe, 0, pe.length, header.readUInt32LE(0x3c)) !== pe.length || pe.readUInt32LE(0) !== 0x4550) {
      throw new Error(`Invalid Windows executable: ${file}`);
    }
    return pe.readUInt16LE(4);
  } finally {
    fs.closeSync(fd);
  }
}

async function verifyWindowsToolchain(dir, arch, tools = TOOLS, git = GIT) {
  const machine = { x64: 0x8664, arm64: 0xaa64 }[assertArchitecture(arch)];
  const version = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  if (version.arch !== arch || version.node !== tools.node.version || version.git !== git.releaseTag) {
    throw new Error("Packaged Windows runtime manifest mismatch");
  }
  if (fs.existsSync(path.join(dir, "portable-git.7z.exe"))) throw new Error("PortableGit must be fetched on demand");
  for (const file of ["node/node.exe", "git/cmd/git.exe", "7za.exe"]) {
    if (peMachine(path.join(dir, file)) !== machine) throw new Error(`Windows runtime architecture mismatch: ${file}`);
  }
  if (await sha256(path.join(dir, "7za.exe")) !== git.extractor.archives[arch].sha256) {
    throw new Error("Packaged extractor SHA-256 mismatch");
  }
  for (const file of [
    "node/npm.cmd", "node/npx.cmd", "node/node_modules/npm/bin/npm-cli.js", "node/node_modules/npm/bin/npx-cli.js",
    "node/LICENSE", "git/LICENSE.txt", "NOTICE.txt", "7zip-LICENSE.txt", "7zip-README.txt",
  ]) {
    if (!fs.statSync(path.join(dir, file)).isFile()) throw new Error(`Packaged Windows runtime component missing: ${file}`);
  }
}

async function prepareWindowsRuntime(arch, options = {}) {
  assertArchitecture(arch);
  const tools = options.tools ?? TOOLS;
  const git = options.source ?? GIT;
  const downloadFn = options.download ?? download;
  const extractFn = options.extract ?? extract;
  const base = path.join(options.projectDir ?? ROOT, "temp", "runtime-resources");
  const target = path.join(base, "windows", arch, "toolchain");
  const downloads = path.join(base, "downloads");
  fs.mkdirSync(downloads, { recursive: true });
  fs.mkdirSync(path.dirname(target), { recursive: true });

  const node = tools.node.archives[arch], minGit = tools.git.archives[arch], extractor = git.extractor.archives[arch];
  const upstream = `https://github.com/git-for-windows/git/releases/download/${git.releaseTag}`;
  const nodeArchive = path.join(downloads, node.fileName);
  const gitArchive = path.join(downloads, minGit.fileName);
  const extraArchive = path.join(downloads, `7zip-${git.extractor.version}-extra.7z`);
  const results = await Promise.allSettled([
    verifiedDownload(node.url, node.sha256, nodeArchive, downloadFn),
    verifiedDownload(`${upstream}/${minGit.fileName}`, minGit.sha256, gitArchive, downloadFn),
    verifiedDownload(extractor.url, extractor.archiveSha256, extraArchive, downloadFn),
  ]);
  for (const result of results) if (result.status === "rejected") throw result.reason;

  const stage = fs.mkdtempSync(path.join(path.dirname(target), ".toolchain-"));
  try {
    const nodeName = node.fileName.replace(/\.zip$/, "");
    const nodeFiles = ["node.exe", "npm", "npm.cmd", "npx", "npx.cmd", "LICENSE", "node_modules/npm"];
    extractFn(nodeArchive, stage, nodeFiles.map(file => `${nodeName}/${file}`));
    fs.renameSync(path.join(stage, nodeName), path.join(stage, "node"));
    extractFn(gitArchive, path.join(stage, "git"));
    const extra = path.join(stage, ".extractor");
    extractFn(extraArchive, extra, [extractor.entry, "License.txt", "readme.txt"]);
    fs.renameSync(path.join(extra, extractor.entry), path.join(stage, "7za.exe"));
    fs.renameSync(path.join(extra, "License.txt"), path.join(stage, "7zip-LICENSE.txt"));
    fs.renameSync(path.join(extra, "readme.txt"), path.join(stage, "7zip-README.txt"));
    fs.rmSync(extra, { recursive: true, force: true });

    fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify({ arch, node: tools.node.version, git: git.releaseTag }) + "\n");
    fs.writeFileSync(path.join(stage, "NOTICE.txt"), [
      `Node.js ${tools.node.version} (${arch}) with npm: https://nodejs.org/en/download/archive/v${tools.node.version}`,
      `MinGit ${git.version} (${arch}): https://github.com/git-for-windows/git/releases/tag/${git.releaseTag}`,
      "Git for Windows build sources: https://github.com/git-for-windows/build-extra",
      `7-Zip ${git.extractor.version}: https://github.com/ip7z/7zip/releases/tag/${git.extractor.version}`,
      "Upstream license files are included with the tools.",
      "",
    ].join("\n"));
    await verifyWindowsToolchain(stage, arch, tools, git);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(stage, target);
    console.log(`[windows-runtime] verified Node.js ${tools.node.version} and MinGit ${git.version} (${arch})`);
    return target;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function applyPlatformFileFilters(config) {
  if (!Array.isArray(config.files)) return;
  // electron-builder normalizes the shared list into a FileSet. Restore its root
  // patterns so platform-specific rules are appended to the same matcher.
  config.files = config.files.flatMap(file =>
    typeof file === "object" && file.from == null && file.to == null && Array.isArray(file.filter) ? file.filter : [file]);
}

function verifyPlaywrightMcp(root) {
  for (const file of ["node_modules/@playwright/mcp/cli.js", "node_modules/playwright/index.js", "node_modules/playwright-core/lib/entry/mcp.js"]) {
    if (!fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()) {
      throw new Error("Packaged Playwright MCP component missing: " + file);
    }
  }
}

function preparePlaywrightMcp(projectDir, target) {
  // All three locked Playwright packages are JavaScript. Install no browsers
  // or lifecycle scripts into this bundle.
  prepareRuntimeDependencies(path.join(projectDir, "resources", "playwright-mcp"), target);
  fs.rmSync(path.join(target, "node_modules", ".bin"), { recursive: true, force: true });
  verifyPlaywrightMcp(target);
}

function macosPlaywrightStage(context) {
  return path.join(context.packager.projectDir, "temp", "runtime-resources", "macos", String(context.arch), "playwright-mcp");
}

exports.default = async function (context) {
  if (context.packager) applyPlatformFileFilters(context.packager.config);
  if (context.electronPlatformName === "darwin") {
    preparePlaywrightMcp(context.packager.projectDir, macosPlaywrightStage(context));
    return;
  }
  if (context.electronPlatformName !== "win32") return;
  const arch = contextArchitecture(context);
  const projectDir = context.packager.projectDir;
  const toolchain = await prepareWindowsRuntime(arch, { projectDir });
  preparePlaywrightMcp(projectDir, path.join(toolchain, "playwright-mcp"));
  require("./prepare-windows-mxc.cjs").prepareWindowsMxc(projectDir, arch);
  require("./build-windows-mibo-backdrop.cjs").buildWindowsMiBoBackdrop(projectDir, arch);
};
exports.prepareWindowsRuntime = prepareWindowsRuntime;
exports.verifyWindowsToolchain = verifyWindowsToolchain;
exports.verifyPlaywrightMcp = verifyPlaywrightMcp;
exports.macosPlaywrightStage = macosPlaywrightStage;
exports.contextArchitecture = contextArchitecture;
exports.applyPlatformFileFilters = applyPlatformFileFilters;

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== "--arch") {
    console.error("Usage: node scripts/prepare-windows-runtime.cjs --arch <x64|arm64>");
    process.exitCode = 1;
  } else {
    prepareWindowsRuntime(args[1]).catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
