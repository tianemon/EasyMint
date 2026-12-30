// Convert a verified set of whole Android frames to site assets, preserving the device ratio.
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { loadImage, createCanvas } = require("@napi-rs/canvas");
const { typing, phones } = require("../film/guide.cjs");
const dir = process.env.EM_PHONE_DIR;
if (!dir) throw Error("Set EM_PHONE_DIR to the verified Android screenshots");
const keys = [
  "welcome",
  "digits",
  "paired",
  "second",
  "waiting",
  "chat",
  "ask",
  "work",
  "finished",
];
const takes = process.env.EM_TAKES_DIR && path.resolve(process.env.EM_TAKES_DIR);
const repo = path.resolve(import.meta.dirname, "../..");
if (takes && (takes === repo || takes.startsWith(repo + path.sep)))
  throw Error("Choose a preview directory outside the repository");
const shots = [
  "type-0",
  ...typing.phone.map((_, i) => "type-" + (i + 1)),
  "posted",
  "ask",
];
const saved = new Map();
for (const name of new Set([...keys, ...shots, ...(takes ? phones : [])])) {
  const file = path.join(dir, name + ".png");
  if (!existsSync(file)) throw Error("Missing full frame: " + name);
  const source = await loadImage(readFileSync(file));
  if (source.width !== 1080 || source.height !== 2400)
    throw Error("Check aspect and framing before changing the Android profile");
  const canvas = createCanvas(810, 1800);
  canvas.getContext("2d").drawImage(source, 0, 0, 810, 1800);
  saved.set(name, canvas.toBuffer("image/webp", 94));
}
// Produce one small animation for the site. The individually seekable frames
// used in editorial previews live outside the published asset directory.
const output = path.resolve(import.meta.dirname, "../mobile");
const temp = mkdtempSync(path.join(tmpdir(), "em-phone-"));
try {
  const animation = ["-loop", "1", "-mixed", "-m", "4", "-q", "92"];
  const times = [
    0,
    ...typing.phone.map((t) => Math.round(1000 * (t - 34.4))),
    3600,
    4300,
    5800,
  ];
  for (const [i, key] of shots.entries()) {
    const file = path.join(temp, key + ".webp");
    writeFileSync(file, saved.get(key));
    animation.push("-d", String(times[i + 1] - times[i]), file);
  }
  const file = path.join(temp, "typing.webp");
  execFileSync(process.env.IMG2WEBP || "img2webp", [...animation, "-o", file], {
    stdio: "inherit",
  });
  if (takes) mkdirSync(takes, { recursive: true });
  for (const [id, bytes] of saved) {
    const folder = keys.includes(id) ? path.join(output, "frames") : takes;
    if (folder) writeFileSync(path.join(folder, id + ".webp"), bytes);
  }
  writeFileSync(path.join(output, "frames/typing.webp"), readFileSync(file));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
