// Public walkthrough uses complete Android views. The source app, the two
// APKs, signing material and the transport fixture never enter the site.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { createCanvas, loadImage } = require("@napi-rs/canvas");
const root = process.env.EM_PHONE_DIR;
if (!root) throw Error("Set EM_PHONE_DIR to the full GuFa phone take.");
const destination = path.join(import.meta.dirname, "../mobile/frames");
const frames = new Map();
for (const key of [
  "flaw",
  "shifted",
  "receipt",
  "returned",
  "fixed",
  "basis",
]) {
  const img = await loadImage(readFileSync(path.join(root, key + ".png")));
  if (img.width !== 1080 || img.height !== 2400)
    throw Error("Unexpected device " + key);
  const surface = createCanvas(810, 1800);
  surface.getContext("2d").drawImage(img, 0, 0, 810, 1800);
  frames.set(key, surface.toBuffer("image/webp", 95));
}
const temp = mkdtempSync(path.join(tmpdir(), "em-report-"));
try {
  const keys = [
    "flaw",
    ...Array.from({ length: 43 }, (_, i) => "pan-" + (i + 1)),
    "shifted",
  ];
  const args = ["-loop", "1", "-lossy", "-q", "87", "-m", "4"];
  for (const [i, key] of keys.entries()) {
    args.push(
      "-d",
      i === 0 ? "250" : i === keys.length - 1 ? "1400" : "40",
      path.join(root, key + ".png"),
    );
  }
  const out = path.join(temp, "pan.webp");
  execFileSync(process.env.IMG2WEBP || "img2webp", [...args, "-o", out], {
    stdio: "inherit",
  });
  frames.set("pan", readFileSync(out));
  for (const [key, bytes] of frames)
    writeFileSync(path.join(destination, "gufa-" + key + ".webp"), bytes);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
