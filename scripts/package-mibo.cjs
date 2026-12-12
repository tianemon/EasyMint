const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { pipeline } = require("node:stream/promises");

const project = path.join(__dirname, "..");
const { version: desktopVersion } = require("../package.json");
const fixedDate = new Date(0);

async function packageMiBo(entry = path.join(project, "app/main/dist/mibo-host.cjs"), version = desktopVersion) {
  if (!/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/u.test(version) || require("semver").valid(version)!==version) throw new Error("Invalid MiBo release version");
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
  for (const name of ["package.json", "package-lock.json"]) add(path.join(project, name), name);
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
    fs.writeFileSync(staging, JSON.stringify({schema:1,version,sha256})+"\n", {mode:0o644});
    fs.renameSync(staging,path.join(path.dirname(entry),"mibo-release.json"));
    return output;
  } catch (error) {
    archive.destroy();
    await written.catch(() => {});
    throw error;
  } finally { fs.rmSync(staging, { force: true }); }
}

module.exports = { packageMiBo };

if (require.main === module) {
  packageMiBo().then(output => console.log(path.relative(project, output))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
