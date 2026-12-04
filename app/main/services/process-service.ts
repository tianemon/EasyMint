/**
 * 项目运行进程管理 - 多命令独立启停、内存日志
 *
 * 检测入口：只读 <project>/.easymint/run.json（Mint 开发完生成）。
 */

import { spawn, execSync } from "child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, watch } from "node:fs";
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import http from "node:http";
import https from "node:https";
import { BrowserWindow } from "electron";
import { resolveHome } from "../utils/paths";
import { createCodingAwareDecoder } from "./background-shell/encoding";
import { createExecutionContext } from "./permission/execution-context";
import { isWithin } from "./permission/access-policy";
import { isSystemMutationCommand } from "./permission/agent-permission-service";
import { startWindowsMxc } from "./sandbox/windows-mxc";
import { powerShellArgs, stopWindowsCommand, systemPowerShell, type CommandChild } from "./sandbox/windows-command";
import { prepareWindowsProjectDependencies } from "./windows-project-dependencies";

/** 已知 platform 值（前端配色用），未列出的用默认色 */
export type RunPlatform =
  | "react" | "vue" | "nextjs" | "nuxt" | "angular" | "svelte"
  | "spring" | "django" | "flask" | "fastapi" | "nodejs" | "rails" | "laravel" | "go" | "rust" | "dotnet"
  | "react-native" | "expo" | "flutter"
  | "electron" | "tauri"
  | "python" | "shell";

export interface Runnable {
  id: string;            // = run_command，唯一标识
  platform: string;      // 技术栈，保留原值，前端兜底配色
  label: string;
  run_command: string;
  cwd?: string;          // 工作目录（相对项目根），默认 "."
  install_command?: string;  // 依赖安装命令
  shell?: "powershell" | "cmd";
  url?: string;          // 启动后访问地址
}

export interface ProcessStatus {
  running: boolean;
  pid?: number;
  run_command?: string;
  output: string[];
  /** 服务就绪（有 url 配置时：HTTP 探测 2xx/3xx；无 url 的进程不参与 ready 语义） */
  ready?: boolean;
  starting?: boolean;
  previewUrl?: string;
}

interface ProcessInfo {
  proc: CommandChild;
  projectPath: string;
  port?: number;
  pid: number;
  run_command: string;
  output: string[];
  /** close 后存活探测轮询：bash 退出但 detached 组内进程仍在运行时挂起，组死亡后清理 */
  monitorTimer?: NodeJS.Timeout;
  /** 服务就绪探测（run.json 配置了 url 时启用）：进程在跑 ≠ 服务已起，HTTP 200 才亮绿灯 */
  url?: string;
  ready?: boolean;
  readyTimer?: NodeJS.Timeout;
  readyNotified?: boolean;
  exited: Promise<void>;
}

const processes = new Map<string, ProcessInfo>();
const preparing = new Map<string, { projectPath: string; controller: AbortController; task: Promise<void>; output: string[] }>();

function windowsProjectKey(projectPath: string): string {
  return resolve(resolveHome(projectPath)).toLowerCase();
}

function processKey(commandId: string, projectPath?: string): string {
  if (process.platform !== "win32") return commandId;
  return JSON.stringify([projectPath ? windowsProjectKey(projectPath) : null, commandId]);
}
const MAX_LOG = 500;

/** 补全 PATH - 打包 app 的 process.env.PATH 不含 node/npm 所在目录 */
function buildEnv(): NodeJS.ProcessEnv {
  return process.platform === "win32" ? { ...process.env }
    : { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH}` };
}

function broadcast(commandId: string, line: string, stream: "stdout" | "stderr", projectPath: string): void {
  const scope = process.platform === "win32" ? { projectPath } : {};
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("process:output", { commandId, line, stream, ...scope });
  }
}

function broadcastStatus(commandId: string, running: boolean, projectPath?: string, ready?: boolean, previewUrl?: string, starting = false): void {
  const scope = process.platform === "win32" ? { projectPath, starting, previewUrl } : {};
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("process:status-changed", { commandId, running, ready, ...scope });
  }
}

function windowsPreviewUrl(configured: string | undefined, port: number | undefined): string | undefined {
  if (!configured) return undefined;
  try {
    const url = new URL(configured);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
    if (url.hostname === "[::]") url.hostname = "[::1]";
    if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password) return undefined;
    if (port) url.port = String(port);
    return url.href;
  } catch {
    return undefined;
  }
}

/** 探测进程组是否存活（detached 进程组；Windows 无组概念，close 即视为退出） */
function isGroupAlive(pid: number): boolean {
  if (process.platform === "win32" || pid <= 0) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    // EPERM：进程存在（无权限发信号）→ 视为存活；ESRCH：进程不存在
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** 读 run.json，返回所有命令配置 */
function readRunJson(projectPath: string): Runnable[] {
  const runJson = join(resolveHome(projectPath), ".easymint", "run.json");
  if (!existsSync(runJson)) return [];
  try {
    const data = JSON.parse(readFileSync(runJson, "utf-8"));
    const commands = (data.commands as Array<Record<string, unknown>>) || [];
    const result: Runnable[] = [];
    for (const c of commands) {
      if (!c.run_command) continue;
      result.push({
        id: c.run_command as string,
        platform: (c.platform as string) || "nodejs",
        label: (c.label as string) || (c.run_command as string),
        run_command: c.run_command as string,
        cwd: c.cwd as string | undefined,
        install_command: c.install_command as string | undefined,
        ...(c.shell === "powershell" || c.shell === "cmd" ? { shell: c.shell } : {}),
        url: c.url as string | undefined,
      });
    }
    return result;
  } catch (e) {
    // 损坏 run.json 按无脚本处理、文件保留（等待下次保存重建）——不自动删除：与 Mint 写入窗口重叠时可能误伤半截但正在落盘的文件
    console.error(`[process] run.json 解析失败，运行面板按无脚本展示: ${runJson}`, e);
    return [];
  }
}

/** 查单条命令配置 */
function getCommandConfig(projectPath: string, commandId: string): Runnable | undefined {
  return readRunJson(projectPath).find((r) => r.id === commandId);
}

/** 写 run.json（前端编辑/删除脚本后保存）。保留原文件其余字段与条目的未知字段
 *  （兼容旧版/自定义扩展字段，仅覆盖已知字段）；文件变化经 runJsonWatchers 广播 → 前端自动刷新 */
export function saveRunJson(projectPath: string, runnables: Runnable[]): void {
  const runJson = join(resolveHome(projectPath), ".easymint", "run.json");
  let extra: Record<string, unknown> = {};
  let oldCommands: Array<Record<string, unknown>> = [];
  if (existsSync(runJson)) {
    try {
      const old = JSON.parse(readFileSync(runJson, "utf-8")) as Record<string, unknown>;
      const { commands, ...rest } = old;
      extra = rest;
      oldCommands = Array.isArray(commands) ? (commands as Array<Record<string, unknown>>) : [];
    } catch { /* 解析失败则只写 commands */ }
  }
  const data = {
    ...extra,
    commands: runnables.map((r) => {
      // 按 id(= 旧 run_command)匹配原条目：保留未知字段，仅覆盖已知字段
      const orig = oldCommands.find((c) => c.run_command === r.id);
      return {
        ...(orig ?? {}),
        platform: r.platform,
        label: r.label,
        cwd: r.cwd || ".",
        run_command: r.run_command,
        url: r.url || "",
        ...(r.install_command ? { install_command: r.install_command } : {}),
        ...(r.shell ? { shell: r.shell } : {}),
      };
    }),
  };
  writeFileSync(runJson, JSON.stringify(data, null, 2) + "\n");
}

/** 检测启动配置 */
export function detectRunnable(projectPath: string): Runnable[] {
  return readRunJson(projectPath);
}

/** run.json 监听器(按 resolved 路径防重注册) */
const runJsonWatchers = new Set<string>();

/**
 * 监听 .easymint/run.json 变化 → 广播 → 前端运行面板自动重新检测。
 * Mint 直接写文件即可(无需 MCP 工具/手动刷新),链路自动闭环。
 */
export function ensureRunJsonWatch(projectPath: string): void {
  const resolved = resolveHome(projectPath);
  if (runJsonWatchers.has(resolved)) return;
  const dir = join(resolved, ".easymint");
  if (!existsSync(dir)) return;
  runJsonWatchers.add(resolved);
  try {
    watch(dir, (_event, filename) => {
      if (filename !== "run.json") return;
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send("process:run-json-changed", { projectPath });
      }
    }).on("error", () => {
      // 目录被删/不可读:放弃监听,下次 detect 时重试注册
      runJsonWatchers.delete(resolved);
    });
  } catch {
    runJsonWatchers.delete(resolved);
  }
}

/** 启动进程 */
export function startProcess(projectPath: string, commandId: string, port?: number): Promise<void> {
  const key = processKey(commandId, projectPath);
  if (processes.has(key)) return Promise.resolve();
  const current = preparing.get(key);
  if (current) return current.task;
  const controller = new AbortController();
  const output: string[] = [];
  const task = launchProcess(projectPath, commandId, key, port, controller.signal, output)
    .catch(error => { if (process.platform !== "win32" || !controller.signal.aborted) throw error; })
    .finally(() => {
      if (preparing.get(key)?.controller !== controller) return;
      preparing.delete(key);
      if (process.platform === "win32" && !processes.has(key)) broadcastStatus(commandId, false, projectPath);
    });
  preparing.set(key, { projectPath, controller, task, output });
  if (process.platform === "win32") broadcastStatus(commandId, false, projectPath, undefined, undefined, true);
  return task;
}

async function launchProcess(
  projectPath: string, commandId: string, key: string, port: number | undefined, signal: AbortSignal, output: string[],
): Promise<void> {
  const resolved = resolveHome(projectPath);

  const config = getCommandConfig(projectPath, commandId);
  const run_command = commandId;
  const cwd = config?.cwd ? join(resolved, config.cwd) : resolved;

  const isWin = process.platform === "win32";
  if (isWin && (!config || isSystemMutationCommand(run_command))) throw new Error("运行配置无效或包含系统控制命令。");
  const pwsh = isWin && config?.shell === "powershell";
  const shell = pwsh ? systemPowerShell() : isWin ? "cmd.exe" : "bash";
  const shellArgs = pwsh ? powerShellArgs(run_command) : isWin ? ["/c", run_command] : ["-c", run_command];

  const env = buildEnv();
  if (port) env.PORT = String(port);
  const pushLog = (line: string, stream: "stdout" | "stderr") => {
    output.push(line);
    if (output.length > MAX_LOG) output.shift();
    broadcast(commandId, line, stream, projectPath);
  };

  let proc: CommandChild;
  if (isWin) {
    const context = createExecutionContext(resolved, "standard", env);
    if (context.windowsToolchainRoot) {
      const actualCwd = await realpath(cwd);
      if (!isWithin(context.workspaceRealPath, actualCwd)) throw new Error("Windows 命令的工作目录必须在当前项目内。");
      await prepareWindowsProjectDependencies(context, actualCwd, signal, pushLog);
      signal.throwIfAborted();
    }
    proc = await startWindowsMxc(context, { shell: pwsh ? "powershell" : "cmd", command: run_command },
      context.environment, cwd, randomUUID(), signal);
  } else proc = spawn(shell, shellArgs, {
    cwd,
    env,
    detached: !isWin,
    shell: false,
  });

  const configuredUrl = config?.url?.trim();
  const url = isWin ? windowsPreviewUrl(configuredUrl, port) : configuredUrl;
  const exited = new Promise<void>(resolve => proc.once("close", () => resolve()));
  const info: ProcessInfo = { proc, projectPath: resolved, port, pid: proc.pid ?? -1, run_command, output, url, exited };
  processes.set(key, info);
  broadcastStatus(commandId, true, projectPath, undefined, url);

  // 服务就绪探测：进程在跑 ≠ 服务已起——配置了 url 则轮询 HTTP 2xx/3xx（就绪停；
  // 未就绪每 5s 探测直到退出——dev server 启动慢/端口冲突都靠它显性化，「成功可见」）
  if (url) {
    info.ready = false;
    let checking = false;
    const probe = () => {
      if (checking) return;
      const current = processes.get(key);
      if (!current || current !== info) {
        if (info.readyTimer) clearInterval(info.readyTimer);
        return;
      }
      const client = isWin && url.startsWith("https:") ? https : http;
      checking = isWin;
      const req = client.get(url, { timeout: 3000 }, (res) => {
        res.resume();
        const ok = res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 400;
        if (ok && (!isWin || processes.get(key) === info)) {
          if (info.readyTimer) clearInterval(info.readyTimer);
          info.ready = true;
          if (!info.readyNotified) {
            info.readyNotified = true;
            pushLog(`[服务已就绪: ${url}]`, "stdout");
          }
          broadcastStatus(commandId, true, projectPath, true, url);
        }
      });
      req.on("timeout", () => req.destroy());
      req.on("error", () => { /* 服务未起，继续探测 */ });
      req.on("close", () => { checking = false; });
    };
    info.readyTimer = setInterval(probe, isWin ? 300 : 5000);
    if (isWin) probe();
  }

  // 流式解码（chunk 截断多字节字符不再 U+FFFD）；ANSI 保留原文——
  // 前端日志渲染 ansiToHtml 转彩色（终端体验），不再剥离
  const outDec = createCodingAwareDecoder();
  const errDec = createCodingAwareDecoder();
  proc.stdout?.on("data", (chunk: Buffer) => {
    outDec.feed(chunk).split("\n").filter(Boolean).forEach((l) => pushLog(l, "stdout"));
  });
  proc.stderr?.on("data", (chunk: Buffer) => {
    errDec.feed(chunk).split("\n").filter(Boolean).forEach((l) => pushLog(l, "stderr"));
  });
  proc.on("close", (_code, _signal) => {
    if (processes.get(key) !== info) return;
    // bash 退出 ≠ 进程组死亡：detached 组内子进程（如 vite）可能仍在运行——
    // 探测组存活，存活则保留状态（停止按钮仍可 kill 整组），挂轮询直到真正死亡
    if (isGroupAlive(info.pid)) {
      broadcast(commandId, "[shell 已退出，进程仍在运行，持续监控]", "stdout", projectPath);
      info.monitorTimer = setInterval(() => {
        if (isGroupAlive(info.pid)) return;
        clearInterval(info.monitorTimer);
        if (processes.get(key) === info) {
          processes.delete(key);
          if (info.readyTimer) clearInterval(info.readyTimer);
          broadcast(commandId, "[进程已退出]", "stdout", projectPath);
          broadcastStatus(commandId, false, projectPath);
        }
      }, 3000);
      return;
    }
    processes.delete(key);
    if (info.readyTimer) clearInterval(info.readyTimer);
    broadcast(commandId, "[进程已退出]", "stdout", projectPath);
    broadcastStatus(commandId, false, projectPath);
  });
  proc.on("error", (err) => {
    pushLog(`[启动失败] ${err.message}`, "stderr");
    // spawn 失败：清理 Map + 广播 false（此前只写日志，Map 残留导致状态永远显示运行中）
    if (processes.get(key) === info) {
      processes.delete(key);
      if (info.readyTimer) clearInterval(info.readyTimer);
      broadcastStatus(commandId, false, projectPath);
    }
  });
}

/** 停止进程（杀整树 + 销毁日志） */
export async function stopProcess(commandId: string, projectPath?: string): Promise<void> {
  const key = processKey(commandId, projectPath);
  const pending = preparing.get(key);
  const active = processes.get(key);
  if (pending) {
    pending.controller.abort();
    await pending.task.catch(() => {});
  }
  const info = process.platform === "win32" && pending ? active : processes.get(key);
  if (!info || processes.get(key) !== info) return;
  if (info.monitorTimer) clearInterval(info.monitorTimer);
  if (info.readyTimer) clearInterval(info.readyTimer);
  if (process.platform === "win32") {
    stopWindowsCommand(info.proc);
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([info.exited, new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Windows 运行进程还在停止。")), 5000);
      })]);
    } finally { if (timeout) clearTimeout(timeout); }
    return;
  }
  try { process.kill(-info.pid, "SIGTERM"); } catch { /* 已退出 */ }
  processes.delete(key);
  // 停止即广播真实状态（前端 stop 自身 set false 与之幂等）
  broadcastStatus(commandId, false, projectPath);
}

/**
 * 退出清场：收掉运行面板起的全部进程组。
 *
 * 为什么必须由 EM 来收：这些进程是 detached 独立进程组（Unix），EM 退出不会带走它们，
 * 而 EM 一旦退出就再也管不到——下次启动面板显示「未运行」、端口却仍被占。
 * 与 stopProcess 的差别：不广播状态、不清 Map（窗口正在关闭，进程正被清场）。
 * 由 index.ts 的退出清场在 SIGTERM 后再补一发 SIGKILL。
 */
export function snapshotProcessPids(): number[] {
  return [...processes.values()].map((info) => info.pid).filter((pid) => pid > 0);
}

export function stopAllProcesses(signal: NodeJS.Signals = "SIGTERM", pids: readonly number[] = snapshotProcessPids()): number {
  for (const pending of preparing.values()) pending.controller.abort();
  let sent = 0;
  for (const pid of pids) {
    try {
      if (process.platform === "win32") {
        const info = [...processes.values()].find(process => process.pid === pid);
        if (!info) continue;
        stopWindowsCommand(info.proc);
      } else {
        process.kill(-pid, signal);
      }
      sent++;
    } catch { /* 进程组已退出 */ }
  }
  return sent;
}

/** 重启：停旧进程 → 等旧进程组退出（防端口未释放，最多 5s）→ 启新进程。
 *  async 保证 IPC resolve 时新进程已就位——此前 setTimeout 500ms 窗口内
 *  前端 loadStatus 拉到空 Map 返回 false，覆盖 true 导致重启后状态丢失 */
export async function restartProcess(projectPath: string, commandId: string): Promise<void> {
  const old = processes.get(processKey(commandId, projectPath));
  await stopProcess(commandId, projectPath);
  if (old && process.platform !== "win32") {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && isGroupAlive(old.pid)) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  await startProcess(projectPath, commandId, process.platform === "win32" ? old?.port : undefined);
}

/** 获取单条命令状态 */
export function getStatus(commandId: string, projectPath?: string): ProcessStatus {
  const key = processKey(commandId, projectPath);
  const info = processes.get(key);
  if (!info) {
    const pending = process.platform === "win32" ? preparing.get(key) : undefined;
    return { running: false, output: pending ? [...pending.output] : [], ...(process.platform === "win32" ? { starting: Boolean(pending) } : {}) };
  }
  return { running: true, pid: info.pid, run_command: info.run_command, output: [...info.output], ready: info.ready,
    ...(process.platform === "win32" ? { previewUrl: info.url } : {}) };
}

/** 获取所有运行中命令的 commandId */
export function getRunningIds(projectPath?: string): string[] {
  const scope = process.platform === "win32" && projectPath ? windowsProjectKey(projectPath) : undefined;
  return [...processes.values()].filter(info => !scope || windowsProjectKey(info.projectPath) === scope).map(info => info.run_command);
}

export function hasRunningProjectProcess(matches: (directory: string) => boolean): boolean {
  return [...processes.values()].some(process => matches(process.projectPath))
    || (process.platform === "win32" && [...preparing.values()].some(pending => matches(resolveHome(pending.projectPath))));
}

/** 检测端口占用状态 */
export function checkPort(port: number): { free: boolean; pid?: number; name?: string } {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    return { free: true };
  }
  try {
    let output = "";
    if (process.platform === "win32") {
      output = execSync(`netstat -ano | findstr :${port}`, { encoding: "utf-8", timeout: 3000 });
    } else {
      output = execSync(`lsof -i :${port} -P -n -t`, { encoding: "utf-8", timeout: 3000 });
    }
    const pid = parseInt(output.trim().split("\n")[0]);
    if (!pid) return { free: true };
    // 获取进程名
    try {
      const name = process.platform === "win32"
        ? execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { encoding: "utf-8", timeout: 2000 }).split(",")[0]?.replace(/"/g, "")
        : execSync(`ps -p ${pid} -o comm=`, { encoding: "utf-8", timeout: 2000 }).trim();
      return { free: false, pid, name };
    } catch {
      return { free: false, pid };
    }
  } catch {
    return { free: true };
  }
}

/** 释放端口（kill 占用进程） */
export function killPort(port: number): boolean {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    return false;
  }
  try {
    if (process.platform === "win32") {
      const out = execSync(`netstat -ano | findstr :${port}`, { encoding: "utf-8" });
      const pid = out.trim().split(/\s+/).pop();
      if (pid) execSync(`taskkill /PID ${pid} /F`, { timeout: 5000 });
    } else {
      execSync(`lsof -i :${port} -P -n -t | xargs kill -9`, { timeout: 5000 });
    }
    return true;
  } catch {
    return false;
  }
}
