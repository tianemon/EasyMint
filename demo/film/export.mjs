// Render an independent proof or film. Never overwrite an accepted edit.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const demo = path.resolve(import.meta.dirname, "..");
const repository = path.resolve(demo, "..");
const gufa = process.argv.includes("--gufa");
const base = gufa ? "gufa-guide" : "bakery-guide";
const {
  duration,
  chapters,
  clicks,
  typing,
  desktop,
  phones,
  previewDirectory,
  proofTimes,
  taps,
} = require(gufa ? "./gufa.cjs" : "./guide.cjs");
const data = require(gufa ? "../guide/gufa.json" : "../guide/bakery.json");
const source = process.env.EM_CAPTURE_DIR,
  output = process.env.EM_FILM_DIR;
if (!source || !output)
  throw Error(
    "Set EM_CAPTURE_DIR and EM_FILM_DIR to separate capture and new output directories.",
  );
const frames = path.resolve(source),
  dest = path.resolve(output);
if (
  dest === repository ||
  dest.startsWith(repository + path.sep) ||
  existsSync(dest)
)
  throw Error("Use a new directory outside the checkout.");
const phoneDir = process.env.EM_PHONE_DIR
  ? path.resolve(process.env.EM_PHONE_DIR)
  : null;
if (gufa && !phoneDir)
  throw Error("Set EM_PHONE_DIR to the complete Android take for GuFa.");
const ff = process.env.FFMPEG || require("@ffmpeg-installer/ffmpeg").path;
const getFrame = (k) =>
  JSON.parse(readFileSync(path.join(frames, k + ".json"), "utf8"));
const { loadImage } = require("@napi-rs/canvas");
for (const key of desktop) {
  const bytes = readFileSync(path.join(frames, key + ".png"));
  if (bytes.readUInt32BE(16) !== 2800 || bytes.readUInt32BE(20) !== 1800)
    throw Error(key + " needs a full 1400 × 900 view at 2x.");
}
for (const key of phones) {
  const source = phoneDir
    ? path.join(phoneDir, key + ".png")
    : path.join(demo, "mobile", previewDirectory(key), key + ".webp");
  const image = await loadImage(source);
  if (
    image.width !== (phoneDir ? 1080 : 810) ||
    image.height !== (phoneDir ? 2400 : 1800)
  )
    throw Error("Check Android source " + key);
}
for (const [prefix, value] of [
  ["name", data.project],
  ["draft", data.prompt],
]) {
  for (let i = 0; i <= typing[prefix].length; i++) {
    assert.equal(
      getFrame(prefix + "-" + i).input,
      value.slice(0, i),
      "Check actual input at " + prefix + "-" + i,
    );
  }
}
const slide = Array.from(
  { length: 22 },
  (_, i) =>
    getFrame("send-" + i).rows.find(
      (row) => row.label === "与 EasyMint 一起工作",
    )?.y,
);
assert(
  slide.every(
    (y, i) => Number.isFinite(y) && (!i || y >= slide[i - 1] - 0.01),
  ) && slide.at(-1) - slide[0] > 100,
  "Check native send animation.",
);
if (gufa) {
  for (let i = 0; i <= typing.key.length; i++) {
    const shot = getFrame("key-" + i);
    assert(
      shot.input === "•".repeat(i) && shot.maskedLength === i,
      "The example key must stay masked.",
    );
  }
  assert(getFrame("pending").body.includes("等待模型响应"));
  assert(getFrame("plan-0").body.includes("正在回复"));
  assert(!getFrame("plan-0").body.includes(data.file));
  assert(getFrame("page-running").body.includes("写入 index.html"));
  assert(getFrame("preview").rows.some((r) => r.label === "分析演示"));
  assert(getFrame("package-running").body.includes("android/build.sh"));
  assert(getFrame("tools").body.includes("show_prototype"));
  assert(
    getFrame("delivered").body.includes(data.file) &&
      getFrame("folder").body.includes(data.file),
  );
  for (const [time, frame, x, y] of taps) {
    assert(
      time >= 0 &&
        time < duration &&
        phones.includes(frame) &&
        x >= 0 &&
        x < 1080 &&
        y >= 0 &&
        y < 2400,
      "Recheck phone cue " + frame,
    );
  }
} else {
  assert(
    getFrame("reply-2").body.includes("正在回复") &&
      !getFrame("reply-2").body.includes(data.file),
    "Do not reveal the completed answer before the first reply.",
  );
  assert(getFrame("ready").body.includes(data.file), "Missing final link.");
  assert.equal(getFrame("before-total").sum, data.prices[0] + data.prices[1]);
  assert.equal(getFrame("after-total").sum, data.updated + data.prices[1]);
}
for (const [second, key, x, y, label] of clicks) {
  const { rows } = getFrame(key);
  if (
    second < 0 ||
    second >= duration ||
    !rows.some(
      (r) =>
        r.label.startsWith(label) &&
        x >= r.x &&
        x < r.x + r.width &&
        y >= r.y &&
        y < r.y + r.height,
    )
  )
    throw Error(
      key + " at " + second + "s: recheck “" + label + "” at " + x + ", " + y,
    );
}
console.log(
  "Verified " +
    desktop.length +
    " desktop frames, " +
    phones.length +
    " Android frames and " +
    clicks.length +
    " pointer targets.",
);
const scratch = mkdtempSync(path.join(tmpdir(), "em-film-"));
const env = {
  ...process.env,
  F: ff,
  SCRATCH: scratch,
  EM_FILM_CASE: gufa ? "gufa" : "bakery",
  EM_CAPTURE_DIR: frames,
  EM_FILM_DIR: dest,
  NODE_PATH: path.join(demo, "node_modules"),
};
if (phoneDir) env.EM_PHONE_DIR = phoneDir;
function call(command, args) {
  const proc = spawnSync(command, args, {
    cwd: scratch,
    env,
    stdio: "inherit",
  });
  if (proc.error) throw proc.error;
  if (proc.status !== 0)
    throw Error(
      "Process failed: " + command + " (" + (proc.signal || proc.status) + ")",
    );
}
const file = (name) => path.join(import.meta.dirname, name);
try {
  mkdirSync(dest, { recursive: true });
  const render = (...args) =>
    call(process.execPath, [
      "--expose-gc",
      file(gufa ? "gufa-render.cjs" : "guide-render.cjs"),
      ...args,
    ]);
  render("cover");
  call(process.execPath, [file("subtitles.cjs"), dest]);
  if (process.argv.includes("--proof")) {
    const times = new Set([
      0,
      ...chapters.map((c) => c[0] + 0.45),
      ...clicks.map((c) => c[0]),
      ...(proofTimes ?? [
        2.41, 6.8, 8.5, 10.5, 11.88, 12.36, 13.22, 15.08, 27.34, 33.91, 35,
        36.6, 37.76, 38.87, 40.58, 41.46, 45.36, 47.76,
      ]),
    ]);
    render(
      "proof",
      ...[...times].sort((a, b) => a - b).map((t) => t.toFixed(3)),
    );
  } else {
    // GuFa copies the full mix, including UI sounds and transitions. The
    // bakery example retains its existing audio render.
    if (!gufa) call(process.execPath, [file("saturday.cjs")]);
    render("movie");
    const audioInput = gufa
      ? ["-i", file("assets/gufa-soundtrack.m4a")]
      : ["-ar", "48000", "-ac", "2", "-f", "s16le", "-i", "saturday.pcm"];
    const audioOutput = gufa
      ? ["-c:a", "copy"]
      : ["-af", "volume=-1.6dB", "-c:a", "aac", "-b:a", "192k"];
    call(ff, [
      "-v",
      "error",
      "-i",
      "picture.mp4",
      ...audioInput,
      "-map",
      "0:v",
      "-map",
      "1:a",
      "-c:v",
      "copy",
      ...audioOutput,
      "-movflags",
      "+faststart",
      "-metadata",
      "title=" + data.title,
      path.join(dest, base + ".mp4"),
    ]);
  }
  console.log(dest);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
