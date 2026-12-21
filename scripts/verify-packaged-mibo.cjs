// Run the actual packaged host, not the source tree/test runner's copy of the SDK.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

function verifyPackagedMiBo(resources, electron) {
  const archive = path.join(resources, "app.asar");
  const unpacked = archive + ".unpacked";
  // Build outputs usually live below the checkout. Isolate the ASAR from its
  // ancestor node_modules; otherwise a missing production dependency can pass.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-packed-mibo-"));
  try {
    const isolated = path.join(dir, "app.asar");
    try { fs.linkSync(archive, isolated); } catch { fs.copyFileSync(archive, isolated, fs.constants.COPYFILE_FICLONE); }
    if (fs.existsSync(unpacked)) fs.symlinkSync(unpacked, isolated + ".unpacked", "junction");
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", EASYMINT_HOME: dir };
    for (const key of ["NODE_PATH", "NODE_OPTIONS", "ELECTRON_NO_ASAR"]) delete env[key];
    const output = execFileSync(electron, ["--no-global-search-paths",
      path.join(isolated, "app/main/dist/mibo-host.cjs"), "check-runtime", "--root", dir], {
      cwd: dir, env, encoding: "utf8", timeout: 45_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    if (!output.split(/\r?\n/).includes("mibo-channel-runtime: ok")) throw Error("MiBo runtime probe did not return its receipt");
    console.log("[after-pack] MiBo packaged MCP status/reply and formula rendering verified");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
module.exports = { verifyPackagedMiBo };
