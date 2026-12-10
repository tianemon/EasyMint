import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { expect, it } from "vitest";
it("captures once before child launch, erases ambient secrets and keeps lazy host access", () => {
  const module = pathToFileURL(path.resolve("app/main/services/google-ai-ultra-env.ts")).href;
  const code = `
    const m = await import(${JSON.stringify(module)});
    const {execFileSync}=await import('node:child_process');
    const first=m.googleAiUltraHostEnvironment();
    const child=execFileSync(process.execPath,['-e','process.stdout.write(String(process.env.EASYMINT_GOOGLE_AI_ULTRA_CLIENT_SECRET))'],{encoding:'utf8'});
    const again=(await import(${JSON.stringify(module)})).googleAiUltraHostEnvironment();
    process.stdout.write(JSON.stringify({captured:first.EASYMINT_GOOGLE_AI_ULTRA_CLIENT_SECRET==='sentinel-only',child,stable:again.EASYMINT_GOOGLE_AI_ULTRA_CLIENT_SECRET===first.EASYMINT_GOOGLE_AI_ULTRA_CLIENT_SECRET}));
  `;
  const result = JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code], {
    encoding: "utf8", env: { ...process.env, EASYMINT_GOOGLE_AI_ULTRA_CLIENT_SECRET: "sentinel-only" },
  }));
  expect(result).toEqual({ captured: true, child: "undefined", stable: true });
  for (const entry of ["app/main/index.ts", "app/main/mibo-host-entry.ts"]) {
    expect(readFileSync(entry, "utf8").split("\n")[0]).toBe('import "./services/google-ai-ultra-env";');
  }
  expect(readFileSync("app/main/utils/user-path.ts", "utf8")).toContain('"ZDOTDIR", ...GOOGLE_AI_ULTRA_ENV_KEYS');
});
