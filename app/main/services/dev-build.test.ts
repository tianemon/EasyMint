import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, expect, it, vi } from "vitest";

const load = createRequire(path.resolve("package.json"));
const { createCache } = load("./scripts/build-cache.cjs");
const { analyzeOutput } = load("./scripts/build-report.cjs");
const { packageMiBo } = load("./scripts/package-mibo.cjs");
const roots: string[] = [];
function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "em-build-"));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("reuses a worker only while its complete graph, options and binary match", async () => {
  const dir = fixture();
  const file = path.join(dir, "local.ts");
  const out = path.join(dir, "worker.cjs");
  writeFileSync(file, "old");
  const build = vi.fn(() => {
    writeFileSync(out, readFileSync(file));
    return { metafile: { inputs: { [file]: {} } } };
  });
  const run = (option = 1, fresh = false) => createCache(dir, fresh)("diagram", option, [out], build);
  expect((await run()).cached).toBe(false);
  expect((await run()).cached).toBe(true);
  writeFileSync(file, "new");
  expect((await run()).cached).toBe(false);
  expect(readFileSync(out, "utf8")).toBe("new");
  writeFileSync(out, "bad");
  expect((await run()).cached).toBe(false);
  expect((await run(2)).cached).toBe(false);
  expect((await run(2, true)).cached).toBe(false);
  writeFileSync(path.join(dir, "diagram.json"), "{");
  expect((await run(2)).cached).toBe(false);
  expect(build).toHaveBeenCalledTimes(6);
});

it("does not accept failed builds as a cache hit", async () => {
  const dir = fixture();
  const out = path.join(dir, "out");
  const run = () => createCache(dir)("native", "a", [out], () => {
    writeFileSync(out, "partial");
    throw new Error("compile failed");
  });
  await expect(run()).rejects.toThrow("compile failed");
  await expect(run()).rejects.toThrow("compile failed");
});

it("validates the MiBo archive and manifest together and leaves production uncached", async () => {
  const dir = fixture();
  const entry = path.join(dir, "mibo-host.cjs");
  const manifest = path.join(dir, "mibo-release.json");
  writeFileSync(entry, "test");
  const cache = vi.fn(createCache(dir));
  const run = async () => {
    const output = await packageMiBo(entry, undefined, undefined, cache);
    return {output, cached: (await cache.mock.results.at(-1)!.value).cached};
  };
  const {output} = await run();
  const baseline = readFileSync(output);
  expect((await run()).cached).toBe(true);
  writeFileSync(output, "bad");
  expect((await run()).cached).toBe(false);
  expect(readFileSync(output).equals(baseline)).toBe(true);
  rmSync(manifest);
  expect((await run()).cached).toBe(false);
  writeFileSync(entry, "new");
  expect((await run()).cached).toBe(false);
  const next = readFileSync(output);
  expect(next.equals(baseline)).toBe(false);
  writeFileSync(output, "bad");
  await packageMiBo(entry);
  expect(readFileSync(output).equals(next)).toBe(true);
}, 20000);

it("reports only unexpected size or dependency growth, including scoped packages on Windows", () => {
  const info = { bytes: 4500000, inputs: {"node_modules/parse5/index.js": {bytesInOutput:260000}} };
  expect(analyzeOutput("main.cjs",info).warnings).toEqual([]);
  expect(analyzeOutput("main.cjs",{...info,bytes:6*1024*1024}).warnings).toHaveLength(1);
  expect(analyzeOutput("main.cjs",{...info,inputs:{
    "node_modules/parse5/index.js": {bytesInOutput:400000},
    "node_modules\\@vendor\\large\\a.js": {bytesInOutput:16000},
    "node_modules/@vendor/large/b.js": {bytesInOutput:17000},
  }}).warnings).toEqual([expect.stringContaining("parse5"),expect.stringContaining("@vendor/large")]);
});
