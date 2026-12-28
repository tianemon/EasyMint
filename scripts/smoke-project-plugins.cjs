// Run with node. Compiles the production plugin host and protocol, launches a
// hidden clean Electron profile and exercises a real sandboxed guest + worker.
const { buildSync } = require("esbuild");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const temp = fs.mkdtempSync(path.join(root, "node_modules", ".em-plugin-smoke-"));
try {
  const entry = path.join(temp, "run.cjs");
  buildSync({
    stdin: {
      contents: `const {app,BrowserWindow,session}=require("electron");
    const assert=require("node:assert/strict");
    const path=require("node:path");
    const {randomUUID}=require("node:crypto");
    const {ProjectPlugins}=require("./app/main/services/project-plugins/host");
    const {registerAssetScheme,installAssetProtocol,leasePluginPage,assetResponse,releaseAsset}=require("./app/main/services/chat-asset-stream");
    const {packageRef,packageBridge,parseGuest}=require("./app/shared/mibo-package");
    (${run.toString()})();`,
      resolveDir: root,
    },
    platform: "node",
    format: "cjs",
    bundle: true,
    packages: "external",
    outfile: entry,
  });
  const result = spawnSync(require("electron"), [entry, "--user-data-dir=" + path.join(temp, "profile")], {
    env: { ...process.env, EASYMINT_HOME: temp, PI_CODING_AGENT_DIR: temp },
    cwd: temp,
    stdio: "inherit",
    windowsHide: true,
    timeout: 45000,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

async function run() {
  app.disableHardwareAcceleration();
  app.dock?.hide();
  registerAssetScheme();
  const timeout = setTimeout(() => {
    console.error("Plugin smoke test timed out");
    app.exit(1);
  }, 30000);
  let host, window;
  const check = { check() {}, manage() {} };
  try {
    await app.whenReady();
    session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_, done) =>
      done({ cancel: true }),
    );
    installAssetProtocol();
    window = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    window.setIgnoreMouseEvents(true);
    const folder = process.cwd();
    host = new ProjectPlugins(path.join(folder, "data"), folder, () => {});
    const bundle = {
      manifest: {
        schema: 1,
        id: "probe",
        title: "Probe",
        version: "1.0.0",
        targets: ["easymint.project"],
        operations: [
          {
            id: "run",
            entry: "code.ts#run",
            input: { type: "object", properties: { n: { type: "number" } }, required: ["n"] },
          },
        ],
        commands: [{ id: "open", openView: "page" }],
        views: [{ id: "page", entry: "page.html", operations: ["run"] }],
        placements: [{ slot: "em.project", command: "open" }],
      },
      files: {
        "code.ts": "export const run=({n},ctx)=>({n:n+1,root:ctx.projectRoot})",
        "page.html": `<script>em.ready().then(()=>em.call("run",{n:6})).then(receipt=>parent.postMessage({receipt,safe:!window.require&&!window.electronAPI},"*"))</script>`,
      },
    };
    const { digest } = await host.packages.admin({ action: "import", bundle }, check);
    await host.packages.admin({ action: "install", digest }, check);
    const row = host.packages.store.get("probe");
    const ref = packageRef(row),
      command = "open";
    const page = await host.request({ action: "page", ref, command }, check);
    const owner = window.webContents.id;
    const url = leasePluginPage(page.html, { owner, valid: () => host.packages.store.get("probe")?.enabled });
    const frameListen = `const frame=document.querySelector("iframe");
      const post=value=>frame.contentWindow.postMessage({...value,channel:${JSON.stringify(packageBridge)}},"*");
      let receive,resolve;
      const next=new Promise(ok=>receive=ok),done=new Promise(ok=>resolve=ok);
      window.addEventListener("message",e=>{
        if(e.source!==frame.contentWindow||e.origin!=="null")return;
        if(e.data.type==="ready")post({type:"init",context:{},online:true,locale:"en",dark:false});
        if(e.data.type==="call")receive(e.data);
        if(e.data.receipt)resolve(e.data);
      });
      frame.src=${JSON.stringify(url)};next`;
    const html =
      '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; frame-src em-asset:"><iframe sandbox="allow-scripts"></iframe>';
    const win = window.webContents;
    await window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    const request = parseGuest(await win.executeJavaScript(frameListen));
    assert.equal(request.type, "call");
    const result = await host.request(
      {
        action: "invoke",
        ref,
        command,
        requestId: randomUUID(),
        operation: request.operation,
        input: request.input,
      },
      check,
    );
    const received = await win.executeJavaScript(
      `post(${JSON.stringify({ type: "result", id: request.id, value: result })});done`,
    );
    assert.deepEqual(received, { receipt: { n: 7, root: folder }, safe: true });
    host.packages.store.edit(row.id, row.revision, { enabled: false });
    assert.equal((await assetResponse(new Request(url))).status, 403);
    releaseAsset(owner, url);
    console.log("PASS Electron plugin page, sandbox origin, isolated Node operation, receipt, revocation");
    process.exitCode = 0;
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    await host?.close();
    window?.destroy();
    app.exit(process.exitCode);
  }
}
