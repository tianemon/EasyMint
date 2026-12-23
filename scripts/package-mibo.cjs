const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { pipeline } = require("node:stream/promises");

const project = path.join(__dirname, "..");
const { version: stableVersion, guardVersion:stableGuardVersion, workerIpc, guardWorkerIpc } = require("../resources/mibo/release.json");
const { valid } = require("semver");
const fixedDate = new Date(0);

// Only the service release file selects a stable target. Desktop versions never
// participate. Only an explicitly local internal build can target the next patch.
function resolveMiBoVersion(requested = process.env.MIBO_BUILD_VERSION) {
  const version = requested === undefined ? stableVersion : requested;
  const localNext = process.env.EASYMINT_LOCAL_NEXT_MIBO === "1" &&
    typeof version === "string" && /^\d+\.\d+\.\d+-dev\.[1-9]\d*$/.test(version) &&
    version.split("-")[0] === require("semver").inc(stableVersion, "patch");
  if (typeof version !== "string" || version.length > 64 ||
      !/^\d+\.\d+\.\d+(?:-(?:dev|rc)\.[1-9]\d*)?$/u.test(version) ||
      valid(version) !== version || (!localNext && version.split("-")[0] !== stableVersion) ||
      (version !== stableVersion && !Number.isSafeInteger(Number(version.split(".").at(-1))))) {
    throw new Error("Invalid MiBo release version: expected " + stableVersion + " or that target with -dev.N / -rc.N");
  }
  return version;
}

function resolveMiBoGuardVersion(requested=process.env.MIBO_GUARD_BUILD_VERSION){
  const version=requested??stableGuardVersion;
  if(version===stableGuardVersion)return version;
  const next=require("semver").inc(stableGuardVersion,"patch");
  if(process.env.EASYMINT_LOCAL_NEXT_MIBO==="1"&&typeof version==="string"&&
    version.startsWith(next+"-dev.")&&/^\d+\.\d+\.\d+-dev\.[1-9]\d*$/u.test(version)&&valid(version)===version)return version;
  throw new Error("Invalid MiBo guard DEV version: "+version);
}

async function packageMiBo(entry = path.join(project, "app/main/dist/mibo-host.cjs"), requested, guardVersion=resolveMiBoGuardVersion(), reuse) {
  const version = resolveMiBoVersion(requested);
  if(valid(guardVersion)!==guardVersion||!/^\d+\.\d+\.\d+(?:-(?:dev|rc)\.[1-9]\d*)?$/u.test(guardVersion))throw new Error("Invalid MiBo guard build version");
  const files = [];
  function add(file, name, mode = 0o644) {
    const bytes = mode === 0o755 && (name === "mibo" || name === "install.sh")
      ? Buffer.from(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")) : fs.readFileSync(file);
    files.push({ bytes, name, mode });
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
  files.push({ bytes: Buffer.from(JSON.stringify({schema:1,workerVersion:version,guardVersion,workerIpc,guardWorkerIpc})+"\n"),
    name:"runtime-components.json",mode:0o644 });
  const hash = createHash("sha256");
  for (const { bytes, name, mode } of files) hash.update(JSON.stringify([name, mode, bytes.length])).update(bytes);
  const inputHash = hash.digest("hex");
  files.push({ bytes: Buffer.from(`${version}-${inputHash.slice(0, 12)}\n`), name: "runtime-id", mode: 0o644 });

  const output = path.join(path.dirname(entry), "mibo-deploy.tar.gz");
  if (reuse) {
    // Use the actual archive inputs, including executable modes, generated
    // manifests, nested resources and deletions. Validate both outputs.
    const { filesHash } = require("./build-cache.cjs");
    await reuse("mibo-archive", [inputHash, process.version, filesHash([__filename])],
      [output, path.join(path.dirname(entry), "mibo-release.json")], () => writeArchive(files, output, version, guardVersion));
  } else await writeArchive(files, output, version, guardVersion);
  return output;
}

async function writeArchive(files, output, version, guardVersion) {
  const { TarArchive } = await import("archiver");
  const staging = `${output}.${randomUUID()}.tmp`;
  const archive = new TarArchive({ gzip: true });
  const written = pipeline(archive, fs.createWriteStream(staging, { mode: 0o644 }));
  try {
    for (const { bytes, name, mode } of files) archive.append(bytes, { name, mode, date: fixedDate });
    await Promise.all([archive.finalize(), written]);
    const sha256 = createHash("sha256").update(fs.readFileSync(staging)).digest("hex");
    fs.renameSync(staging, output);
    fs.writeFileSync(staging, JSON.stringify({schema:2,version,sha256,guardVersion})+"\n", {mode:0o644});
    fs.renameSync(staging,path.join(path.dirname(output),"mibo-release.json"));
  } catch (error) {
    archive.destroy();
    await written.catch(() => {});
    throw error;
  } finally { fs.rmSync(staging, { force: true }); }
}

module.exports = { packageMiBo, resolveMiBoVersion, resolveMiBoGuardVersion };

if (require.main === module) {
  // Rebuild first: never relabel an existing dev/RC host as a stable release.
  require("./build.cjs").buildMiBoHost().then(() => console.log("app/main/dist/mibo-deploy.tar.gz")).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
