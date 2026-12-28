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

// Keep paths relative to the checkout. A shared input is a lead for review,
// not a claim that its bytes are identical or removable in every entry.
function bundleSnapshot(results) {
  const entries = {};
  for (const item of results) {
    for (const [out, info] of Object.entries(item?.metafile?.outputs ?? {})) {
      const inputs = {};
      for (const [file, input] of Object.entries(info.inputs)) {
        if (input.bytesInOutput) inputs[file.replaceAll("\\", "/")] = input.bytesInOutput;
      }
      entries[path.basename(out)] = { bytes: info.bytes, inputs };
    }
  }
  return { schema: 1, entries };
}

function sharedInputs(snapshot) {
  const files = new Map();
  for (const [name, { inputs }] of Object.entries(snapshot.entries)) {
    for (const [file, bytes] of Object.entries(inputs)) {
      if (bytes < 32 * KiB) continue;
      if (!files.has(file)) files.set(file, []);
      files.get(file).push({ name, bytes });
    }
  }
  return [...files].filter(([, entries]) => entries.length > 1)
    .sort(([, a], [, b]) => Math.min(...b.map(e => e.bytes)) - Math.min(...a.map(e => e.bytes)));
}

function bundleChanges(before, after) {
  if (before?.schema !== 1 || !before.entries) throw Error("无法识别的构建分析快照");
  const names = new Set([...Object.keys(after.entries), ...Object.keys(before.entries)]);
  return [...names].map(name => {
    const a = before.entries[name], b = after.entries[name];
    const files = new Set([...Object.keys(a?.inputs ?? {}), ...Object.keys(b?.inputs ?? {})]);
    const changes = [...files].map(file => ({ file, bytes: (b?.inputs[file] ?? 0) - (a?.inputs[file] ?? 0) }))
      .filter(c => c.bytes).sort((x, y) => Math.abs(y.bytes) - Math.abs(x.bytes));
    return { name, bytes: (b?.bytes ?? 0) - (a?.bytes ?? 0), changes };
  });
}

function reportAnalysis(results, { snapshot, compare } = {}) {
  const fs = require("node:fs");
  const current = bundleSnapshot(results);
  console.log("\n跨入口大文件（每个入口至少 32 KiB，按各自内联量统计）");
  for (const [file, entries] of sharedInputs(current)) {
    console.log("  " + file + "  " + entries.map(e => e.name + " " + size(e.bytes)).join("、"));
  }
  if (compare) {
    const previous = JSON.parse(fs.readFileSync(compare, "utf8"));
    const delta = n => (n > 0 ? "+" : n < 0 ? "-" : "") + size(Math.abs(n));
    console.log("\n相比 " + compare + " 的入口增量及主要来源");
    for (const { name, bytes, changes } of bundleChanges(previous, current)) {
      console.log("  " + name + " " + delta(bytes));
      for (const change of changes.slice(0, 5)) console.log("    " + delta(change.bytes) + "  " + change.file);
    }
  }
  if (snapshot) {
    fs.writeFileSync(snapshot, JSON.stringify(current) + "\n", { flag: "wx" });
    console.log("[build] 已保存分析快照 " + snapshot);
  }
}

module.exports = { reportBundle, analyzeOutput, size, bundleSnapshot, sharedInputs, bundleChanges, reportAnalysis };
