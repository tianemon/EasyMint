import { makeSamples } from "../plugin-samples.mjs";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  readFileSync,
  writeFileSync,
  statSync,
} from "node:fs";
import path from "node:path";
import versions from "../versions.json" with { type: "json" };

// Stage a test-only JS bundle. This deliberately has no signing or device access.
const mobile = path.resolve(
  process.env.EM_MOBILE_REPO ||
    path.join(import.meta.dirname, "../../../EasyMintMobile"),
);
if (!process.env.EM_MOBILE_OUT)
  throw Error(
    "Set EM_MOBILE_OUT to an empty staging directory outside the checkouts",
  );
const out = path.resolve(process.env.EM_MOBILE_OUT),
  src = path.join(out, "source");
for (const base of [mobile, path.resolve(import.meta.dirname, "../..")])
  if (out === base || out.startsWith(base + path.sep))
    throw Error("Use an output directory outside the repositories");
if (existsSync(src)) throw Error("Staging directory already exists");
const modules = path.join(mobile, "node_modules"),
  exe = path.join(modules, "expo/bin/cli");
if (!existsSync(exe)) throw Error("Install EasyMintMobile dependencies first");
const htmlPreview = process.argv.includes("--html");
const portraits = process.argv.includes("--portraits");
const ref = process.env.EM_MOBILE_REF || (portraits ? versions.androidPortraits : process.argv.includes("--network") ? versions.androidNetwork : htmlPreview ? versions.androidHtml : process.argv.includes("--voice") ? versions.androidVoice : process.argv.includes("--plugins") ? versions.androidPlugins : process.argv.includes("--paper") ? versions.androidPaper : versions.android);
const git = (args) =>
  execFileSync("git", args, { cwd: mobile, maxBuffer: 96 * 1024 * 1024 });
const sha = git([
  "rev-parse",
  "--verify",
  "--end-of-options",
  ref + "^{commit}",
])
  .toString()
  .trim();
mkdirSync(src, { recursive: true });
execFileSync("tar", ["-xf", "-", "-C", src], {
  input: git([
    "archive",
    sha,
    "src",
    "assets",
    "modules",
    "scripts",
    "package.json",
    "app.json",
    "index.ts",
    "tsconfig.json",
    "App.tsx",
  ]),
});
symlinkSync(modules, path.join(src, "node_modules"), "junction");
for (const f of ["fixture.js", "sensor.js", "voice-store.js", "metro.config.cjs"])
  copyFileSync(
    path.join(import.meta.dirname, f),
    path.join(src, path.basename(f)),
  );
await makeSamples(src,path.resolve(import.meta.dirname,"../../app/main/services/mibo-packages/examples.ts"));
copyFileSync(path.join(import.meta.dirname,"../guide/plugins.js"),path.join(src,"plugins.js"));
copyFileSync(path.join(import.meta.dirname,"../guide/paper.js"),path.join(src,"paper.js"));
const scenario = process.argv.includes("--gufa") ? "gufa" : "bakery";
const sample = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, "../guide", scenario + ".json"),
    "utf8",
  ),
);
if(process.argv.includes("--plugins"))sample.plugins=true;
if(portraits)sample.portraits=true;
if (htmlPreview) {
  if (scenario === "gufa") throw Error("Choose --html or --gufa.");
  const bytes=readFileSync(path.join(import.meta.dirname,"../../docs/demo/menu.html"));
  sample.delivery={name:sample.file,size:bytes.length,base64:bytes.toString("base64")};
  sample.receipt="正在整理菜单。";
  sample.result="菜单做好了，点开附件就能选面包并计算总价。";
} else if (scenario === "gufa") {
  // The demonstration package stays in the disposable Metro staging directory.
  const apk = process.env.EM_DEMO_PACKAGE;
  if (!apk || !apk.endsWith(".apk") || statSync(apk).size > 20 * 1024 * 1024)
    throw Error("Set EM_DEMO_PACKAGE to the revised test APK (up to 20 MB).");
  const bytes = readFileSync(apk);
  if (bytes.readUInt32LE(0) !== 0x04034b50) throw Error("Invalid APK");
  sample.delivery = {
    name: sample.revision,
    size: bytes.length,
    base64: bytes.toString("base64"),
  };
}
writeFileSync(path.join(src, "sample.json"), JSON.stringify(sample));
execFileSync(
  process.execPath,
  [
    exe,
    "export:embed",
    "--entry-file",
    "index.ts",
    "--platform",
    "android",
    "--dev",
    "false",
    "--minify",
    "true",
    "--bundle-output",
    path.join(out, "index.bundle"),
    "--assets-dest",
    path.join(out, "bundled"),
    "--max-workers",
    "2",
  ],
  {
    cwd: src,
    stdio: "inherit",
    env: {
      ...process.env,
      EM_MOBILE_NODE_MODULES: modules,
      EM_PORTRAIT_DEMO: portraits ? "1" : "0",
      EM_VOICE_DEMO: process.argv.includes("--voice") ? "1" : "0",
      EXPO_OFFLINE: "1",
      EXPO_NO_TELEMETRY: "1",
      NODE_ENV: "production",
    },
  },
);
console.log("Offline Android fixture", ref, sha);
