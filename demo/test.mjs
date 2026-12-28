import { preview } from "./serve.mjs";
import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
const dir = path.join(import.meta.dirname, "tests");
const available = readdirSync(dir).filter((file) => /^verify.*\.cjs$/.test(file)).sort();
const selected = new Set(process.argv.slice(2).map((name) => name.endsWith(".cjs") ? name : name + ".cjs"));
for (const name of selected) {
  if (!available.includes(name)) throw Error("Unknown demo check: " + name);
}
const files = selected.size ? available.filter((file) => selected.has(file)) : available;
const server = await preview();
const env = { ...process.env, EM_DEMO_URL: server.url };
let browser, child;
let stopping = false;
function stop(signal) {
  stopping = true;
  process.exitCode = signal === "SIGINT" ? 130 : 143;
  child?.kill();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
try {
  if (files.length > 1) {
    // Keep the checks in separate Node processes, sharing only the headless
    // browser. Each Playwright connection owns its own contexts and pages.
    const { driver, launchSharedBrowser } = await import("./headless.mjs");
    if (!stopping) {
      browser = await launchSharedBrowser();
      env.EM_DEMO_DRIVER = driver;
      env.EM_DEMO_BROWSER = browser.wsEndpoint();
      env.EM_PLAYWRIGHT_MODULE = path.join(dir, "shared-browser.cjs");
    }
  }
  for (const file of files) {
    if (stopping) break;
    console.log(file);
    const code = await new Promise((ok, fail) => {
      child = spawn(process.execPath, [path.join(dir, file)], { env, stdio: "inherit", windowsHide: true });
      child.once("error", fail).once("exit", ok);
    });
    child = undefined;
    if (stopping) break;
    if (code !== 0) process.exitCode = 1;
    if (code === null) break; // The current check was terminated by a signal.
  }
} finally {
  server.close();
  if (browser) await browser.close();
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
}
