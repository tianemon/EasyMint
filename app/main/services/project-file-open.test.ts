import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MAX_PROJECT_TEXT_BYTES } from "../../shared/project-files";
import { inspectProjectFile, readProjectTextFile } from "./project-file-open";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), "em-project-open-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function file(name: string, data: string | Buffer) {
  const target = path.join(root, name);
  await writeFile(target, data);
  return target;
}

it("routes readable code, extensionless text, and HTML with local resources", async () => {
  expect(await inspectProjectFile(await file("app.ts", "const total = 1;"), () => true)).toMatchObject({ ok: true, kind: "text" });
  expect(await inspectProjectFile(await file("Dockerfile", "FROM scratch"), () => true)).toMatchObject({ ok: true, kind: "text" });
  expect(await inspectProjectFile(await file("inline.html", "<h1>Hello</h1>"), () => true)).toMatchObject({ ok: true, kind: "html" });
  expect(await inspectProjectFile(await file("linked.HTML", '<link rel="stylesheet" href="theme.css"><h1>Hello</h1>'), () => true))
    .toMatchObject({ ok: true, kind: "html-project" });
});

it("requires a matching media signature and rejects executable files and renamed binaries", async () => {
  expect(await inspectProjectFile(await file("photo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])), () => true))
    .toMatchObject({ ok: true, kind: "image" });
  expect(await inspectProjectFile(await file("sound.wav", "RIFF0000WAVE"), () => true)).toMatchObject({ ok: true, kind: "audio" });
  expect(await inspectProjectFile(await file("movie.mp4", "0000ftypisom"), () => true)).toMatchObject({ ok: true, kind: "video" });
  for (const name of ["wrong.png", "wrong.ts", "wrong.wav", "unknown.bin"]) {
    expect(await inspectProjectFile(await file(name, Buffer.from([0x4d, 0x5a, 0, 0xff])), () => true))
      .toEqual({ ok: false, reason: "unsupported" });
  }
  expect(await inspectProjectFile(await file("script.exe", "ordinary text"), () => true))
    .toEqual({ ok: false, reason: "unsupported" });
});

it("enforces the text read limit and rejects binary data beyond the initial sample", async () => {
  const large = await file("large.log", Buffer.alloc(8192, 65));
  await truncate(large, MAX_PROJECT_TEXT_BYTES + 1);
  expect(await inspectProjectFile(large, () => true)).toEqual({ ok: false, reason: "too-large" });
  expect(await readProjectTextFile(large, () => true)).toEqual({ ok: false, reason: "too-large" });
  const binary = await file("changed.txt", Buffer.concat([Buffer.alloc(8192, 65), Buffer.from([0, 255])]));
  expect(await inspectProjectFile(binary, () => true)).toEqual({ ok: false, reason: "unsupported" });
  expect(await readProjectTextFile(binary, () => true)).toEqual({ ok: false, reason: "unsupported" });
  expect(await inspectProjectFile(binary, () => false)).toEqual({ ok: false, reason: "outside-project" });
});
