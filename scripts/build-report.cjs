const path = require("node:path");
const root = path.resolve(__dirname, "..");
const KiB = 1024;
const MiB = 1024 * KiB;
// Fixed budgets are reviewed with changes, never ratcheted up by a local build.
// parse5 loads faster bundled in Electron. The math and layout engines are
// intentionally tree-shaken into their own runtime, not production dependencies.
const html = { parse5: 320, entities: 60, marked: 80 };
const budgets = {
  "main.cjs": [5 * MiB, html],
  "mibo-host.cjs": [8 * MiB, { ...html, "mathjax-full": 2600, protobufjs: 48, long: 48 }],
  "chat-diagram-worker.cjs": [2 * MiB, { elkjs: 1700, "beautiful-mermaid": 128 }],
  "preload.cjs": [100 * KiB, {}],
  "windows-mxc-worker.cjs": [128 * KiB, {}],
  "windows-sandbox-worker.cjs": [32 * KiB, {}],
};
function size(bytes) {
  return bytes >= MiB ? (bytes / MiB).toFixed(2) + " MiB" : (bytes / KiB).toFixed(1) + " KiB";
}
function analyzeOutput(out, info) {
  const name = path.basename(out);
  const [limit, expected] = budgets[name] ?? [64 * KiB, {}];
  const dependencies = new Map();
  const sources = Object.entries(info.inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput);
  for (const [file, { bytesInOutput }] of sources) {
    const pkg = file.replaceAll("\\", "/").split("node_modules/");
    if (pkg.length === 1) continue;
    const id = pkg.at(-1).match(/^(@[^/]+\/[^/]+|[^/]+)/)?.[1];
    if (id) dependencies.set(id, (dependencies.get(id) ?? 0) + bytesInOutput);
  }
  const warnings = [];
  if (info.bytes > limit) warnings.push(`${size(info.bytes)} 超出预算 ${size(limit)}`);
  const bundled = [...dependencies].sort((a, b) => b[1] - a[1]);
  for (const [id, bytes] of bundled) {
    const budget = expected[id];
    if (budget ? bytes > budget * KiB : bytes >= 32 * KiB)
      warnings.push(`${budget ? "内联依赖超出预算" : "新增大依赖"} ${id} ${size(bytes)}`);
  }
  return { name, limit, sources, bundled, warnings };
}
function reportBundle(results, { detail = false } = {}) {
  for (const result of [].concat(results)) {
    for (const [out, info] of Object.entries(result?.metafile?.outputs ?? {})) {
      const { name, limit, sources, bundled, warnings } = analyzeOutput(out, info);
      if (warnings.length) console.warn(`[build] ${name}  ${warnings.join("；")}，运行 npm run build:analyze 查看明细`);
      if (!detail) continue;
      console.log(`\n${name}  ${size(info.bytes)} / ${size(limit)}`);
      console.log("  内联依赖  " + (bundled.map(([p, b]) => p + " " + size(b)).join("、") || "无"));
      const external = new Set(
        info.imports.filter((i) => i.external && !i.path.startsWith("node:")).map((i) => i.path),
      );
      console.log("  外部引用  " + ([...external].join("、") || "无"));
      for (const [file, meta] of sources.slice(0, 8))
        console.log(
          "  " + size(meta.bytesInOutput).padStart(10) + "  " + path.relative(root, path.resolve(root, file)),
        );
    }
  }
}
module.exports = { reportBundle, analyzeOutput, size };
