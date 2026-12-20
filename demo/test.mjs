import { preview } from "./serve.mjs";
import { existsSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
const dir = path.join(import.meta.dirname, "tests");
const server = await preview();
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const env = { ...process.env, EM_DEMO_URL: server.url };
if (!env.EM_CHROME && existsSync(chrome)) env.EM_CHROME = chrome;
try {
  for (const file of readdirSync(dir).sort()) {
    if (!/^verify.*\.cjs$/.test(file)) continue;
    console.log(file);
    const code = await new Promise((ok, fail) =>
      spawn(process.execPath, [path.join(dir, file)], { env, stdio: "inherit" })
        .once("error", fail)
        .once("exit", ok),
    );
    if (code !== 0) process.exitCode = 1;
  }
} finally {
  server.close();
}
