// Check the exact platform output before uploading it. Use the YAML reader
// already installed for packaging. Large installers are read one at a time.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { parse } = require("yaml");

const outputs = {
  darwin: ["latest-mac.yml", "macos", "dmg", "zip", "dmg.blockmap", "zip.blockmap"],
  win32: ["latest.yml", "windows", "exe", "zip", "exe.blockmap"],
  linux: ["latest-linux.yml", "linux", "AppImage", "deb", "tar.gz"],
};

async function verifyReleaseAssets(dir, platform, arch, version) {
  const [manifest, os, ...suffixes] = outputs[platform];
  const info = parse(fs.readFileSync(path.join(dir, manifest), "utf8"));
  if (info?.version !== version || !Array.isArray(info.files) || !info.files.length) {
    throw Error("Wrong version or empty file list in " + manifest);
  }
  const sizes = new Map();
  const assets = [manifest];
  for (const suffix of suffixes) {
    // electron-builder uses the target's architecture spelling for Linux packages.
    const artifactArch = platform === "linux" && arch === "x64"
      ? ({ AppImage: "x86_64", deb: "amd64" }[suffix] ?? arch)
      : arch;
    const name = `EasyMint-${os}-${artifactArch}-${version}.${suffix}`;
    const stat = fs.lstatSync(path.join(dir, name));
    if (!stat.isFile() || !stat.size) throw Error("Empty or invalid asset: " + name);
    assets.push(name);
    if (!suffix.endsWith(".blockmap")) sizes.set(name, stat.size);
  }
  const checked = new Map();
  for (const { url, sha512, size } of info.files) {
    if (!sizes.has(url) || checked.has(url)) throw Error("Unexpected or duplicate update asset: " + url);
    if (size !== undefined && size !== sizes.get(url)) throw Error("Wrong update size: " + url);
    const hash = createHash("sha512");
    for await (const chunk of fs.createReadStream(path.join(dir, url))) hash.update(chunk);
    if (hash.digest("base64") !== sha512) throw Error("Wrong update digest: " + url);
    checked.set(url, sha512);
  }
  const required = { darwin: ".zip", win32: ".exe", linux: ".AppImage" }[platform];
  if (![...checked.keys()].some(name => name.endsWith(required))) throw Error("Missing updater entry in " + manifest);
  if (!checked.has(info.path) || checked.get(info.path) !== info.sha512) {
    throw Error("Inconsistent primary update file in " + manifest);
  }
  return assets;
}

module.exports = { verifyReleaseAssets };
if (require.main === module) {
  verifyReleaseAssets("dist-electron", process.platform, process.arch, require("../package.json").version)
    .then(assets => {
      if (process.env.GITHUB_OUTPUT) {
        const files = assets.map(name => "dist-electron/" + name).join("\n");
        fs.appendFileSync(process.env.GITHUB_OUTPUT, "files<<FILES\n" + files + "\nFILES\n");
      }
      console.log("Verified", ...assets);
    })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
