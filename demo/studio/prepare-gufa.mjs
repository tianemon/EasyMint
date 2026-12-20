// Copy only the presentation sources into a new, disposable workspace.
// Do not touch the source project, previous signed builds or any keystore.
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  realpathSync,
  copyFileSync,
  cpSync,
  readdirSync,
} from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
const source = process.env.EM_GUFA_REPO;
const output = process.env.EM_GUFA_OUT;
if (!source || !output) throw Error("Set EM_GUFA_REPO and EM_GUFA_OUT.");
const original = realpathSync(source);
const outputDir = path.resolve(output);
if (existsSync(outputDir)) throw Error("Use a new, empty location.");
for (const root of [original, path.resolve(import.meta.dirname, "../..")]) {
  if (outputDir === root || outputDir.startsWith(root + path.sep))
    throw Error("Stage outside both projects.");
}
const html = readFileSync(path.join(original, "web/index.html"), "utf8");
const css = readFileSync(
  path.join(import.meta.dirname, "gufa-first-build.css"),
  "utf8",
);
if (
  !html.includes("function demoReport()") ||
  !html.includes('id="example"') ||
  !html.includes("</style>") ||
  !html.includes('id="rows"')
)
  throw Error("Check the current GuFa presentation source before shooting.");
const android = path.join(original, "android");
const files = readdirSync(android).filter(
  (name) =>
    name.endsWith(".java") ||
    ["build.sh", "AndroidManifest.xml"].includes(name),
);
for (const cut of ["initial", "revised"]) {
  const dir = path.join(outputDir, cut);
  mkdirSync(path.join(dir, "web"), { recursive: true });
  mkdirSync(path.join(dir, "android"), { recursive: true });
  copyFileSync(
    path.join(original, "web/icon.png"),
    path.join(dir, "web/icon.png"),
  );
  for (const name of files)
    copyFileSync(path.join(android, name), path.join(dir, "android", name));
  cpSync(path.join(android, "res"), path.join(dir, "android/res"), {
    recursive: true,
  });
  const page =
    cut === "initial"
      ? html.replace("</style>", () => css + "\n</style>")
      : html;
  writeFileSync(path.join(dir, "web/index.html"), page);
  console.log(cut, createHash("sha256").update(page).digest("hex"));
}
