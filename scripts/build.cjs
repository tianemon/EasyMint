#!/usr/bin/env node
/**
 * 主进程 / 预加载的 esbuild 构建定义——dev 与生产共用的单一真相源。
 *
 * 此前 dev（scripts/dev-electron.cjs）与生产（package.json 的 build:main 命令行）
 * 各维护一份 external 清单：xlsx→exceljs 替换时只改了生产那份，dev 产物把
 * zod/exceljs 整包打进去（2.4MB vs 884KB）。清单只此一份、两处引用，杜绝漂移。
 *
 * 用法：node scripts/build.cjs <main|preload>；main 同时生成 Windows 沙盒 worker。
 */
const path = require("node:path");
const fs = require("node:fs");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");
const esbuild = require("esbuild");
const { packageMiBo, resolveMiBoVersion, resolveMiBoGuardVersion } = require("./package-mibo.cjs");

const { filesHash, createCache } = require("./build-cache.cjs");
const { reportBundle, reportAnalysis, size } = require("./build-report.cjs");
const ROOT = path.join(__dirname, "..");

/**
 * 不打包进 bundle、运行时从 node_modules 加载的依赖：
 * - ESM-only / 原生包（sandbox-runtime、archiver）——CJS bundle 里 require 会崩，必须外部化
 * - 体积大且无需打包的（zod、exceljs、pdf-parse 等）
 * 约束：external 化的包必须存在于生产包的 node_modules（electron-builder 按 dependencies 打包）。
 */
const EXTERNALS = [
  "yaml", // Shared with the pinned Pi SDK; use one installed parser for skill metadata.
  "js-tiktoken", // Lazy, offline voice history accounting; keep rank tables out of startup bundles.
  "electron",
  "@anthropic-ai/sandbox-runtime",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-ai",
  "@earendil-works/pi-mcp",
  "@modelcontextprotocol/sdk",
  "@earendil-works/pi-codemode",
  "electron-updater",
  "esbuild",
  "archiver",
  "tar-stream",
  "unzipper",
  "pdf-parse",
  "@napi-rs/canvas",
  "mammoth",
  "exceljs",
  "zod",
  "jszip",
  // Pi 扩展版本区间校验，已在生产包中验证。
  "semver",
  // mDNS 设备发现（network-service 专用）。它自身 + ws/dns-packet/multicast-dns 依赖树
  // 纯 CJS、无原生扩展，
  // 外部化后运行时从 node_modules 加载（已核实其在 electron-builder 产物内）
  "bonjour-service",
  // network-service 的 WebSocket 服务（直接 import）。此前是**幽灵依赖**：代码 import 它，
  // package.json 却没声明，靠 @earendil-works/pi-ai → openai/@google/genai 的传递 ws 被 npm
  // 扁平化到顶层才可用（pi 系列一改依赖树就会崩）。2026-09-15 已补进 dependencies 并 external 化
  // ——122KB 是此前 bundle 里第二大第三方来源
  "ws",
  // 系统代理支持（services/system-proxy.ts 的 ProxyAgent，动态 import）。约 2MB 纯 JS，
  // 打进 bundle 会让 main.cjs 体积翻倍；同样先补进 dependencies 再 external 化。
  // 动态 import 只在**检测到系统代理**时才执行，故不给启动加成本
  "undici",
  // 主进程只用它取几条文案（对话框标题、启动错误提示），但 i18next 本体占 bundle 81KB
  // 。纯 JS 无原生扩展，且已在 dependencies 里（renderer 侧由 vite 自行打包，
  // 不受这份清单影响）；外部化后运行时从 node_modules 加载，与 semver/ws 同一机制。
  "i18next",
];

function mainOptions(overrides = {}) {
  return {
    entryPoints: [path.join(ROOT, "app/main/index.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    // 保留中文原字节及可读堆栈。已评估的内联依赖和分入口预算见 build-report.cjs。
    charset: "utf8",
    outfile: path.join(ROOT, "app/main/dist/main.cjs"),
    define: {
      "process.env.EASYMINT_STANDALONE": '"false"',
      __MIBO_BUILD_VERSION__: JSON.stringify(resolveMiBoVersion()),
    },
    external: EXTERNALS,
    ...overrides,
  };
}

function preloadOptions(overrides = {}) {
  return {
    entryPoints: {
      preload: path.join(ROOT, "app/preload/index.ts"),
      "companion-result": path.join(ROOT, "app/preload/companion-result.ts"),
      "companion-actor": path.join(ROOT, "app/preload/companion-actor.ts"),
      "companion-flight": path.join(ROOT, "app/preload/companion-flight.ts"),
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    outdir: path.join(ROOT, "app/preload/dist"),
    outExtension: { ".js": ".cjs" },
    external: ["electron"],
    ...overrides,
  };
}

function diagramWorkerOptions(overrides = {}) {
  return mainOptions({
    entryPoints: [path.join(ROOT, "app/main/services/chat-diagram-worker.ts")],
    outfile: path.join(ROOT, "app/main/dist/chat-diagram-worker.cjs"),
    minify: true,
    ...overrides,
  });
}
function windowsSandboxWorkerOptions(overrides = {}) {
  return {
    entryPoints: [path.join(ROOT, "app/main/services/sandbox/windows-sandbox-worker.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: path.join(ROOT, "app/main/dist/windows-sandbox-worker.cjs"),
    external: EXTERNALS,
    ...overrides,
  };
}

// Copy just the portable LSTM build and compressed English/Chinese data, not the full npm suites.
async function prepareConnectionOcr(output = path.join(ROOT, "app/main/dist/connection-ocr"), reuse) {
  const sources = [[path.join(ROOT, "app/main/services/connection-ocr-worker.cjs"), "worker.cjs"]];
  for (const name of ["tesseract-core-lstm.js", "tesseract-core-lstm.wasm", "LICENSE"]) {
    sources.push([require.resolve("tesseract.js-core/" + name), name.replace(/\.js$/, ".cjs")]);
  }
  for (const lang of ["eng", "chi_sim"]) {
    const name = lang + ".traineddata.gz";
    sources.push([require.resolve("@tesseract.js-data/" + lang + "/4.0.0_best_int/" + name), name]);
  }
  const outputs = sources.map(([, name]) => path.join(output, name));
  const copy = async () => {
    await fs.promises.mkdir(output, { recursive: true });
    await Promise.all(sources.map(([from], i) => fs.promises.copyFile(from, outputs[i])));
  };
  if (!reuse) return copy();
  return reuse("ocr", filesHash(sources.map(([from]) => from)), outputs, copy);
}

async function buildMacNativeModules(reuse) {
  if (process.platform !== "darwin") return;
  const outputDir = path.join(ROOT, "app/main/dist");
  const nodeHeaders = path.resolve(fs.realpathSync(process.execPath), "../../include/node");
  const flags = [
    "-arch",
    "arm64",
    "-arch",
    "x86_64",
    "-mmacosx-version-min=12.0",
    "-std=c++17",
    "-fobjc-arc",
    "-bundle",
    "-undefined",
    "dynamic_lookup",
    "-framework",
    "AppKit",
    "-framework",
    "QuartzCore",
    "-I",
    nodeHeaders,
  ];
  await fs.promises.mkdir(outputDir, { recursive: true });
  let toolchain;
  if (reuse) {
    const headers = fs
      .readdirSync(nodeHeaders)
      .filter((name) => /^(?:node_api|js_native_api|node_version).*\.h$/.test(name));
    toolchain = [
      process.version,
      process.arch,
      process.env.DEVELOPER_DIR,
      process.env.SDKROOT,
      process.env.CPATH,
      execFileSync("clang++", ["--version"], { encoding: "utf8" }),
      execFileSync("xcrun", ["--show-sdk-path"], { encoding: "utf8" }),
      filesHash(headers.map((name) => path.join(nodeHeaders, name))),
    ];
  }
  const modules = await Promise.all(
    ["voice-hold-shortcut", "mibo-bubble-material"].map((name) => {
      const source = path.join(ROOT, "app/main/native", name + ".mm");
      const output = path.join(outputDir, name + ".node");
      const compile = () => promisify(execFile)("clang++", [...flags, source, "-o", output]);
      return reuse ? reuse(name, [flags, toolchain, filesHash([source])], [output], compile) : compile();
    }),
  );
  return { cached: modules.every((m) => m.cached) };
}

function windowsMxcWorkerOptions(overrides = {}) {
  return windowsSandboxWorkerOptions({
    entryPoints: [path.join(ROOT, "app/main/services/sandbox/windows-mxc-worker.ts")],
    outfile: path.join(ROOT, "app/main/dist/windows-mxc-worker.cjs"),
    // The Node launcher only uses pure policy helpers. Drop their unused Electron imports.
    external: EXTERNALS.filter((name) => name !== "electron"),
    plugins: [
      {
        name: "node-launcher-electron",
        setup(build) {
          build.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", external: true, sideEffects: false }));
        },
      },
    ],
    ...overrides,
  });
}

function miboHostOptions(overrides = {}) {
  return mainOptions({
    entryPoints: [path.join(ROOT, "app/main/mibo-host-entry.ts")],
    outfile: path.join(ROOT, "app/main/dist/mibo-host.cjs"),
    define: {
      "process.env.EASYMINT_STANDALONE": '"true"',
      __MIBO_BUILD_VERSION__: JSON.stringify(resolveMiBoVersion()),
      __MIBO_GUARD_VERSION__: JSON.stringify(resolveMiBoGuardVersion()),
    },
    external: EXTERNALS.filter((name) => name !== "electron"),
    plugins: [
      {
        name: "mibo-node-platform",
        setup(build) {
          build.onResolve({ filter: /^electron$/ }, () => ({
            path: path.join(ROOT, "app/main/services/mibo-node-platform.ts"),
          }));
        },
      },
    ],
    ...overrides,
  });
}

async function archiveMiBo(options, reuse) {
  let cached = false;
  const save =
    reuse &&
    (async (...args) => {
      cached = (await reuse(...args)).cached;
    });
  const file = await packageMiBo(
    options.outfile,
    JSON.parse(options.define.__MIBO_BUILD_VERSION__),
    JSON.parse(options.define.__MIBO_GUARD_VERSION__),
    save,
  );
  return { cached, bytes: fs.statSync(file).size };
}

function generateMiBoIndex(check=false) {
  execFileSync(process.execPath,[path.join(ROOT,"scripts/mibo-index.mjs"),...(check?["--check"]:[])],{cwd:ROOT});
}
async function buildMiBoHost(overrides = {}) {
  generateMiBoIndex();
  const options = miboHostOptions(overrides);
  const result = await esbuild.build(options);
  await archiveMiBo(options);
  return result;
}

const entries = {
  main: mainOptions,
  preload: preloadOptions,
  mibo: miboHostOptions,
  diagram: diagramWorkerOptions,
  sandbox: windowsSandboxWorkerOptions,
  mxc: windowsMxcWorkerOptions,
};
const labels = {
  main: "主进程",
  preload: "预加载",
  mibo: "MiBo 主机",
  diagram: "图表 Worker",
  sandbox: "Windows Sandbox",
  mxc: "Windows MXC",
  archive: "MiBo 部署包",
  native: "原生模块",
  ocr: "OCR 资源",
};

// Only dev can reuse work. Analysis compiles in memory without changing an
// installed runtime, development receipts or production files.
async function runBuild(target, { fresh = false, snapshot, compare } = {}) {
  if (!["dev", "main", "mibo", "preload", "analyze"].includes(target))
    throw new Error("用法: node scripts/build.cjs <dev|main|preload|mibo|analyze>");
  const start = performance.now();
  const dev = target === "dev",
    detail = target === "analyze";
  if(target!=="preload")generateMiBoIndex(detail);
  const reuse = dev
    ? createCache(path.join(ROOT, "temp/dev-build", process.platform + "-" + process.arch), fresh)
    : undefined;
  const results = {};
  async function measure(key, fn) {
    const t = performance.now();
    const result = await fn();
    const bytes = result?.bytes ?? Object.values(result?.metafile?.outputs ?? {}).reduce((sum, o) => sum + o.bytes, 0);
    if (key === "native" && process.platform === "win32" && !result) return;
    results[key] = {
      metafile: result?.metafile,
      cached: !!result?.cached,
      bytes,
      ms: Math.round(performance.now() - t),
    };
  }
  if (dev && process.platform === "win32") {
    require("./prepare-windows-mxc.cjs").ensureWindowsDevMxc(ROOT);
    await measure("native", () =>
      require("./build-windows-mibo-backdrop.cjs").buildWindowsMiBoBackdrop(ROOT, process.arch, reuse),
    );
  }
  const tasks = [];
  for (const [key, optionsFor] of Object.entries(entries)) {
    if (!dev && !detail && (target === "main" ? key === "preload" : key !== target)) continue;
    const opts = optionsFor({ absWorkingDir: ROOT, logLevel: "warning", metafile: true, write: !detail });
    const build = () => esbuild.build(opts);
    tasks.push(
      measure(key, () =>
        key === "diagram" && reuse
          ? reuse(
              "diagram",
              [
                esbuild.version,
                opts,
                filesHash(
                  ["package.json", "package-lock.json", "app/main/tsconfig.json"].map((f) => path.join(ROOT, f)),
                ),
              ],
              [opts.outfile],
              build,
            )
          : build(),
      ).then(() => {
        if (key === "mibo" && !detail) return measure("archive", () => archiveMiBo(opts, reuse));
      }),
    );
  }
  if (dev || target === "main") {
    if (process.platform === "darwin") tasks.push(measure("native", () => buildMacNativeModules(reuse)));
    tasks.push(measure("ocr", () => prepareConnectionOcr(undefined, reuse)));
  }
  await Promise.all(tasks);
  for (const [key, label] of Object.entries(labels)) {
    const item = results[key];
    if (!item) continue;
    console.log(
      `[build] ${label}  ${item.bytes ? size(item.bytes) + "  " : ""}${item.cached ? "已复用" : "构建"} ${item.ms} ms`,
    );
  }
  const ordered = Object.keys(labels).map(key => results[key]);
  reportBundle(ordered, { detail });
  if (detail) reportAnalysis(ordered, { snapshot, compare });
  const ms = Math.round(performance.now() - start);
  console.log(`[build] ${detail ? "分析" : "构建"}完成，耗时 ${ms} ms`);
  return { ms, results };
}
module.exports = {
  buildMacNativeModules,
  buildMiBoHost,
  prepareConnectionOcr,
  diagramWorkerOptions,
  EXTERNALS,
  mainOptions,
  miboHostOptions,
  preloadOptions,
  windowsSandboxWorkerOptions,
  windowsMxcWorkerOptions,
  reportBundle,
  runBuild,
};

if (require.main === module) {
  const option = name => process.argv.slice(3).find(arg => arg.startsWith(name + "="))?.slice(name.length + 1);
  runBuild(process.argv[2], {
    fresh: process.argv.includes("--fresh"), snapshot: option("--snapshot"), compare: option("--compare"),
  }).catch((error) => {
    console.error("[build] 构建失败:", error.message);
    process.exitCode = 1;
  });
}
