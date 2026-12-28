import { createRequire } from "node:module";

// Resolve the same optional driver as the standalone verification scripts.
const require = createRequire(new URL("./tests/verify.cjs", import.meta.url));
export const driver = require.resolve(process.env.EM_PLAYWRIGHT_MODULE || "playwright-core");
const { chromium } = require(driver);
const options = { headless: true, executablePath: process.env.EM_CHROME || undefined };

export function launchHeadless(args = []) {
  return chromium.launch({ ...options, args });
}

export function launchSharedBrowser() {
  return chromium.launchServer({
    ...options,
    host: "127.0.0.1",
    handleSIGINT: false,
    handleSIGTERM: false,
  });
}
