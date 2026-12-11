#!/usr/bin/env node
/**
 * dev:electron 的 node 直启版本——绕过 npm run / .cmd 批处理包装。
 *
 * 背景: Windows 上 `npm run xxx` 解析为 npm.cmd 由 cmd.exe 执行,
 * Ctrl+C 终止时 cmd 询问"终止批处理操作吗(Y/N)?"(GBK 编码→终端乱码)。
 * 本脚本用 esbuild JS API 构建 + electron cli 启动,全链路无 cmd 批处理层。
 */
const { spawn } = require("node:child_process");
const path = require("node:path");
const http = require("node:http");
const esbuild = require("esbuild");
const { buildMacNativeModules, buildMiBoHost, diagramWorkerOptions, mainOptions, preloadOptions, windowsSandboxWorkerOptions, windowsMxcWorkerOptions, reportBundle } = require("./build.cjs");

const root = path.join(__dirname, "..");
const node = process.execPath;
const electronCli = path.join(root, "node_modules", "electron", "cli.js");

async function waitForRenderer() {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const ready = await new Promise(resolve => {
      const request = http.get("http://127.0.0.1:5173/", response => {
        response.resume();
        resolve(response.statusCode === 200);
      });
      request.setTimeout(1000, () => request.destroy());
      request.on("error", () => resolve(false));
    });
    if (ready) return;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error("等待 Vite 开发服务器超时（127.0.0.1:5173）");
}

async function main() {
  if (process.platform === "win32") {
    require("./prepare-windows-mxc.cjs").ensureWindowsDevMxc(root);
    require("./build-windows-mibo-backdrop.cjs").buildWindowsMiBoBackdrop(root);
  }
  // ── 1+2. build main + preload（构建配置见 build.cjs，与生产构建共用同一份）──
  const results = await Promise.all([
    buildMacNativeModules(),
    esbuild.build(mainOptions({ logLevel: "info", metafile: true })),
    buildMiBoHost({ logLevel: "info", metafile: true }),
    esbuild.build(preloadOptions({ logLevel: "info", metafile: true })),
    esbuild.build(windowsSandboxWorkerOptions({ logLevel: "info", metafile: true })),
    esbuild.build(windowsMxcWorkerOptions({ logLevel: "info", metafile: true })),
    esbuild.build(diagramWorkerOptions({ logLevel: "info", metafile: true })),
  ]);
  // 产物 ≥1MiB 时补一行"谁贡献的"（esbuild 的 ⚠️ 只说大小，不说来源）
  reportBundle(results);

  // ── 3. 启动 electron(cli.js 内部解析真实二进制并 spawn) ──
  await waitForRenderer();
  const child = spawn(node, [electronCli, "."], { stdio: "inherit", cwd: root });
  child.on("exit", (code) => process.exit(code ?? 0));
}

main().catch((e) => {
  console.error("[dev-electron] 构建失败:", e.message);
  process.exit(1);
});
