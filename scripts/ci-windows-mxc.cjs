// Manual Windows runner only. Launch the production MXC worker without opening the UI.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { build } = require("esbuild");

function isRunning(pid) {
  try {
    process.kill(pid, 0); // Probe existence without sending a signal.
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

async function verifyCancellation(run, cwd, alive = isRunning) {
  const ready = path.join(cwd, "cancel-ready.txt");
  const controller = new AbortController();
  const child = await run(`
    $ErrorActionPreference = 'Stop'
    Set-Content -LiteralPath ./cancel-ready.txt -Value 'ready' -Encoding ascii
    Start-Sleep -Seconds 30
    exit 0
  `, controller.signal);
  let timer;
  try {
    assert.ok(Number.isSafeInteger(child.pid) && child.pid > 0, "Missing MXC command PID");
    const startBy = performance.now() + 10_000;
    while (!fs.existsSync(ready)) {
      assert.ok(alive(child.pid), "MXC command exited before reaching the cancellation point");
      assert.ok(performance.now() < startBy, "MXC command did not reach the cancellation point");
      await delay(25);
    }
    assert.ok(alive(child.pid), "MXC command exited before cancellation");

    // wait(signal) can throw AbortError even after a normal exit. Check the
    // unmasked result and the workload PID well before the sleep can finish.
    const wait = child.wait(controller.signal);
    controller.abort();
    const stopTimeout = 5_000;
    const stopBy = performance.now() + stopTimeout;
    const [, code] = await Promise.race([
      Promise.all([assert.rejects(wait, { name: "AbortError" }), child.exited]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("MXC cancellation timed out")), stopTimeout);
      }),
    ]);
    assert.ok(Number.isInteger(code) && code !== 0, "MXC command completed normally or has no exit status");
    while (alive(child.pid)) {
      assert.ok(performance.now() < stopBy, "MXC command still running after cancellation");
      await delay(25);
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function check() {
  if (process.platform !== "win32") throw Error("Windows is required for the MXC smoke check");
  const root = path.resolve(__dirname, "..");
  // --dev exercises the current development toolchain without staging release assets.
  if (!process.argv.includes("--dev")) await require("./prepare-windows-runtime.cjs").prepareWindowsRuntime(process.arch);
  require("./prepare-windows-mxc.cjs").ensureWindowsDevMxc(root);
  const tmp = fs.mkdtempSync(path.join(root, "temp", "mxc-smoke-"));
  const bin = path.join(tmp, "bin"); // Same depth as app/main/dist for getResourcesDir().
  const cwd = path.join(tmp, "workspace");
  const outside = path.join(tmp, "outside.txt");
  process.env.EASYMINT_HOME = path.join(tmp, "profile");
  let api;
  try {
    fs.mkdirSync(cwd);
    await build(require("./build.cjs").windowsMxcWorkerOptions({
      outfile: path.join(bin, "windows-mxc-worker.cjs"),
    }));
    // Only the dev installation layout is simulated. Probe, policy, launcher
    // and workload all use the real app modules and the pinned native SDK.
    const entry = path.join(bin, "host.cjs");
    const stub = path.join(tmp, "electron.cjs");
    fs.writeFileSync(stub, "exports.app={isPackaged:false};");
    await build({
      stdin: { resolveDir: path.join(root, "app/main/services"), contents: `
        export * from "./sandbox/windows-mxc";
        export { usesWindowsMxc } from "./sandbox/windows-mxc-mode";
        export { createExecutionContext } from "./permission/execution-context";
      ` },
      outfile: entry, bundle: true, platform: "node", format: "cjs", packages: "external",
      alias: { electron: stub },
    });
    api = require(entry);
    assert.ok(api.usesWindowsMxc(process.platform, "standard"));
    const result = await api.checkWindowsMxc();
    assert.ok(result.ok && result.toolsVersion, result.reason || result.toolsReason);
    const context = api.createExecutionContext(cwd, "standard", {}, path.join(tmp, "runtimes"));
    console.log(result.shellVersion, result.toolsVersion);
    const run = (command, signal, policy = context) => api.startWindowsMxc(
      policy, { shell: "powershell", command }, context.environment, cwd, randomUUID(), signal,
    );
    const signal = AbortSignal.timeout(60000);
    const checkWrites = await run(`
      $ErrorActionPreference = 'Stop'
      Set-Content -LiteralPath ./inside.txt -Value 'ok' -Encoding ascii
      try { Set-Content -LiteralPath ../outside.txt -Value 'must not be written' -ErrorAction Stop }
      catch [System.UnauthorizedAccessException] { exit 0 }
      exit 1
    `, signal);
    assert.equal(await checkWrites.wait(signal), 0);
    assert.equal(fs.readFileSync(path.join(cwd, "inside.txt"), "utf8").trim(), "ok");
    assert.equal(fs.existsSync(outside), false);
    const sibling = fs.mkdtempSync(path.join(tmp, "extra workspace-"));
    const permitted = { ...context, workspaceRoots: [sibling] };
    const file = path.join(sibling, "result.txt");
    const psPath = file.replaceAll("'", "''");
    const command = `
      $ErrorActionPreference = 'Stop'
      Set-Content -LiteralPath '${psPath}' -Value "a b" -Encoding ascii
      Write-Output 'ok'
      [Console]::Error.WriteLine("diagnostic")
      exit 7
    `;
    const multi = await run(command, signal, permitted);
    let stderr = "";
    multi.stderr.on("data", chunk => { stderr += chunk; });
    assert.equal(await multi.wait(signal), 7);
    assert.match(stderr, /diagnostic/);
    assert.doesNotMatch(stderr, /#< CLIXML/);
    assert.equal(fs.readFileSync(file, "utf8").trim(), "a b");
    const revoked = await run(`
      try { Set-Content -LiteralPath '${psPath}' -Value 'changed' -ErrorAction Stop }
      catch [System.UnauthorizedAccessException] { exit 0 }
      exit 1
    `, signal);
    assert.equal(await revoked.wait(signal), 0);
    assert.equal(fs.readFileSync(file, "utf8").trim(), "a b");
    await verifyCancellation(run, cwd);
    console.log("Windows MXC: probe, toolchain, write boundary, extra root, revocation, PowerShell output and cancellation passed");
  } finally {
    try { await api?.resetWindowsMxc(); }
    finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); }
  }
}

module.exports = { verifyCancellation };
if (require.main === module) check().catch(error => { console.error(error); process.exitCode = 1; });
