const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { pipeline } = require("node:stream/promises");

const project = path.join(__dirname, "..");
const { version: stableVersion } = require("../resources/mibo/release.json");
const { valid } = require("semver");
const fixedDate = new Date(0);

// Only the service release file selects a stable target. Desktop versions never
// participate; an explicit numbered build can only dress that same target.
function resolveMiBoVersion(requested = process.env.MIBO_BUILD_VERSION) {
  const version = requested === undefined ? stableVersion : requested;
  if (typeof version !== "string" || version.length > 64 ||
      !/^\d+\.\d+\.\d+(?:-(?:dev|rc)\.[1-9]\d*)?$/u.test(version) ||
      valid(version) !== version || version.split("-")[0] !== stableVersion ||
      (version !== stableVersion && !Number.isSafeInteger(Number(version.split(".").at(-1))))) {
    throw new Error("Invalid MiBo release version: expected " + stableVersion + " or that target with -dev.N / -rc.N");
  }
  return version;
}

async function packageMiBo(entry = path.join(project, "app/main/dist/mibo-host.cjs"), requested) {
  const version = resolveMiBoVersion(requested);
  const { TarArchive } = await import("archiver");
  const files = [];
  function add(file, name, mode = 0o644) {
    files.push({ bytes: fs.readFileSync(file), name, mode });
  }
  function addDirectory(folder, prefix) {
    for (const name of fs.readdirSync(folder).sort()) {
      const file = path.join(folder, name);
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) addDirectory(file, `${prefix}/${name}`);
      else if (stat.isFile()) add(file, `${prefix}/${name}`, stat.mode & 0o111 ? 0o755 : 0o644);
    }
  }

  add(entry, "mibo-host.cjs");
  add(path.join(project, "resources/mibo/office-workbook.cjs"), "resources/mibo/office-workbook.cjs");
  // Use the desktop dependency lock, not its product identity or update settings.
  // Only mutate in-memory copies for the archive; never touch the checkout.
  for (const name of ["package.json", "package-lock.json"]) {
    const data = JSON.parse(fs.readFileSync(path.join(project, name), "utf8"));
    data.version = version;
    if (name === "package-lock.json") data.packages[""].version = version;
    else delete data.build;
    files.push({ bytes: Buffer.from(JSON.stringify(data) + "\n"), name, mode: 0o644 });
  }
  for (const name of ["patch-pi-config.cjs", "patch-pi-mcp.cjs", "patch-sandbox-runtime.cjs"]) {
    add(path.join(__dirname, name), `scripts/${name}`);
  }
  for (const folder of ["prompts", "skills"]) addDirectory(path.join(project, "resources", folder), `resources/${folder}`);
  for (const name of ["mibo", "install.sh"]) add(path.join(project, "resources", "mibo", name), name, 0o755);
  for (const name of ["install-runtime.cjs", "install-windows.ps1", "README.md"]) add(path.join(project, "resources", "mibo", name), name);
  files.push({ bytes: Buffer.from(version + "\n"), name: "version", mode: 0o644 });
  const hash = createHash("sha256");
  for (const { bytes, name, mode } of files) hash.update(JSON.stringify([name, mode, bytes.length])).update(bytes);
  files.push({ bytes: Buffer.from(`${version}-${hash.digest("hex").slice(0, 12)}\n`), name: "runtime-id", mode: 0o644 });

  const output = path.join(path.dirname(entry), "mibo-deploy.tar.gz");
  const staging = `${output}.${randomUUID()}.tmp`;
  const archive = new TarArchive({ gzip: true });
  const written = pipeline(archive, fs.createWriteStream(staging, { mode: 0o644 }));
  try {
    for (const { bytes, name, mode } of files) archive.append(bytes, { name, mode, date: fixedDate });
    await Promise.all([archive.finalize(), written]);
    const sha256 = createHash("sha256").update(fs.readFileSync(staging)).digest("hex");
    fs.renameSync(staging, output);
    fs.writeFileSync(staging, JSON.stringify({schema:2,version,sha256})+"\n", {mode:0o644});
    fs.renameSync(staging,path.join(path.dirname(entry),"mibo-release.json"));
    return output;
  } catch (error) {
    archive.destroy();
    await written.catch(() => {});
    throw error;
  } finally { fs.rmSync(staging, { force: true }); }
}

module.exports = { packageMiBo, resolveMiBoVersion };

if (require.main === module) {
  // Rebuild first: never relabel an existing dev/RC host as a stable release.
  require("./build.cjs").buildMiBoHost().then(() => console.log("app/main/dist/mibo-deploy.tar.gz")).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
