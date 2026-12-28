const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { miboHostOptions } = require("../build.cjs");
const { packageMiBo } = require("../package-mibo.cjs");

// Bootstrap may use the checkout. Candidates must install their own locked dependencies.
async function buildHost(dir, version, { guard, installed = false } = {}) {
  fs.mkdirSync(dir);
  const entry = path.join(dir, "mibo-host.cjs");
  const opts = miboHostOptions({ outfile: entry });
  opts.define.__MIBO_BUILD_VERSION__ = JSON.stringify(version);
  if (guard !== undefined) opts.define.__MIBO_GUARD_VERSION__ = JSON.stringify(guard);
  await require("esbuild").build(opts);
  if (installed) {
    fs.symlinkSync(path.resolve(__dirname, "../../node_modules"), path.join(dir, "node_modules"), "junction");
    return entry;
  }
  const archive = await packageMiBo(entry, version, guard);
  const bytes = fs.readFileSync(archive);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "mibo-release.json"), "utf8"));
  assert.equal(manifest.sha256, createHash("sha256").update(bytes).digest("hex"));
  return { archive, bytes, manifest: { ...manifest, size: bytes.length } };
}

function invitation(entry, data, env) {
  return execFileSync(process.execPath, [entry, "invite", "--root", data], {
    encoding: "utf8", env, windowsHide: true,
  }).trim();
}

async function pair(invoke, invite, label, platform) {
  const headers = platform ? { "x-easymint-platform": platform } : {};
  const response = await invoke("/pair", { label, invite }, headers);
  assert.equal(response.status, 200);
  return response.result;
}

async function stopHost(child, detached = false) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise(resolve => child.once("close", resolve));
  child.kill("SIGTERM");
  const timeout = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (detached && process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch { /* The fixture just exited. */ }
  }, 25_000);
  try { await closed; } finally { clearTimeout(timeout); }
}

function runRehearsal(main) {
  const incomplete = () => {
    console.error("FAIL: fixture event loop ended before completion");
    process.exitCode = 1;
  };
  process.once("beforeExit", incomplete);
  main().catch(() => { process.exitCode = 1; }).finally(() => process.off("beforeExit", incomplete));
}

module.exports = { buildHost, invitation, pair, stopHost, runRehearsal };
