import { expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { recognizeConnectionImage } from "./connection-ocr";

it("rejects paths, arbitrary bytes and oversized dimensions without starting OCR", async () => {
  expect(await recognizeConnectionImage("https://invalid.example/shot.png")).toBeNull();
  expect(await recognizeConnectionImage(new ArrayBuffer(1024))).toBeNull();
  const oversized = new Uint8Array(await readFile("tests/fixtures/connection-ocr-synthetic.png"));
  new DataView(oversized.buffer).setUint32(16, 32_000);
  expect(await recognizeConnectionImage(oversized.buffer)).toBeNull();
});

it("stages a standalone offline OCR worker and reads two synthetic labels with no network or npm imports", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "em-ocr-"));
  const load = createRequire(path.resolve("package.json"));
  const { prepareConnectionOcr } = load("./scripts/build.cjs");
  const assets = ["worker.cjs", "tesseract-core-lstm.cjs", "tesseract-core-lstm.wasm", "chi_sim.traineddata.gz", "eng.traineddata.gz", "LICENSE"];
  let worker: Worker | undefined;
  try {
    expect(load("./package.json").build.asarUnpack).toContain("app/main/dist/connection-ocr/**/*");
    await prepareConnectionOcr(dir);
    expect((await readdir(dir)).sort()).toEqual(assets.sort());
    const image = Uint8Array.from(await readFile("tests/fixtures/connection-ocr-synthetic.png"));
    // Synthetic fixture only. This worker runs outside the project tree with no network fallback.
    worker = new Worker("global.fetch=()=>{throw Error('offline')}; require(" + JSON.stringify(path.join(dir, "worker.cjs")) + ");", {
      eval: true, workerData: image.buffer, transferList: [image.buffer],
    });
    const rows = await new Promise<{ text: string; confidence: number }[]>((resolve, reject) => {
      worker!.once("message", resolve); worker!.once("error", reject);
    });
    expect(rows.map(row => row.text)).toEqual(["App ID: 123456789", "App Secret: Demo9Abc5678Xyz"]);
    expect(rows.every(row => row.confidence >= 70)).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(assets);
  } finally {
    await worker?.terminate();
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);
