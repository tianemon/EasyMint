const fs = require("node:fs");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { canvas, init } = require("./stage.cjs");
async function run({ duration, frame, cover, name }) {
  const out = process.env.EM_FILM_DIR;
  await init();
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "cover") {
    await cover();
    fs.writeFileSync(path.join(out, "封面.png"), canvas.toBuffer("image/png"));
    fs.writeFileSync(
      path.join(out, name + ".jpg"),
      canvas.toBuffer("image/jpeg", 94),
    );
    return;
  }
  if (mode === "proof") {
    for (const arg of args) {
      await frame(Number(arg));
      fs.writeFileSync(
        path.join(out, "frame-" + arg + ".jpg"),
        canvas.toBuffer("image/jpeg", 92),
      );
    }
    return;
  }
  if (mode !== "movie") throw Error("Choose cover, proof or movie");
  const [start = "0", end = String(duration)] = args;
  const begin = Math.round(+start * 60),
    limit = Math.round(+end * 60);
  if (begin < 0 || limit > duration * 60 || begin >= limit)
    throw Error("Invalid shot interval");
  const ff = spawn(
    process.env.F,
    [
      "-nostdin",
      "-v",
      "error",
      "-y",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      "1920x1080",
      "-r",
      "60",
      "-i",
      "pipe:0",
      "-an",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "veryfast",
      "-threads",
      "4",
      "-crf",
      "15",
      "-colorspace",
      "bt709",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-vf",
      "scale=out_color_matrix=bt709",
      "-g",
      "120",
      path.join(process.env.SCRATCH, "picture.mp4"),
    ],
    { stdio: ["pipe", "ignore", "inherit"] },
  );
  const done = once(ff, "exit");
  try {
    for (let i = begin; i < limit; i++) {
      await frame(i / 60);
      if (!ff.stdin.write(Buffer.from(canvas.data())))
        await once(ff.stdin, "drain");
      if (i % 300 === 0) console.log("frame", i);
    }
  } finally {
    ff.stdin.end();
  }
  const [code] = await done;
  if (code !== 0) throw Error("Encoder exit " + code);
}
module.exports = (film) =>
  run(film).catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
