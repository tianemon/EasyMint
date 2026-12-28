import { AsyncLocalStorage } from "node:async_hooks";
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import type { MxcRequest } from "@anthropic-ai/sandbox-runtime";
import { getResourcesDir } from "../../utils/paths";
import { createExecutionContext, type ExecutionContext } from "../permission/execution-context";
import { windowsToolchainAt } from "../windows-toolchain";
import type { WindowsInvocation, WindowsMxcPolicy } from "./windows-mxc-policy";
import type { NativeMxcRequest, WindowsMxcOutcome, WindowsMxcReply, WindowsMxcRequest } from "./windows-mxc-protocol";
import { WindowsSandboxChild } from "./windows-command";

type RuntimeManager = typeof import("@anthropic-ai/sandbox-runtime").SandboxManager;
type RequestScope = { launcher: Launcher; policy: WindowsMxcPolicy; check: () => void; beforeSpawn: () => void };
const invocation = new AsyncLocalStorage<RequestScope>();
const START_TIMEOUT_MS = 15_000;
let initialization: Promise<RuntimeManager> | undefined;

function trace(phase: string, start: number, commandId?: string): void {
  const file = process.env.EASYMINT_WINDOWS_TRACE;
  if (!file) return;
  try {
    fs.appendFileSync(file, JSON.stringify({ phase, commandId, delayMs: Math.round(performance.now() - start) }) + "\n");
  } catch { /* A diagnostics sink must not prevent a command from running. */ }
}

/** The app can stop this process even while the SDK is blocked in a native call. */
class Launcher {
  readonly child: ChildProcess;
  readonly closed: Promise<void>;
  private pending?: { type: WindowsMxcReply["type"]; resolve: (message: WindowsMxcReply) => void; reject: (error: Error) => void };
  private failure?: Error;
  private result?: WindowsMxcOutcome;
  private terminated = false;

  constructor(private signal: AbortSignal, onFirstOutput: () => void) {
    signal.throwIfAborted();
    const sdkRoot = app.isPackaged ? path.join(getResourcesDir(), "windows-mxc")
      : path.resolve(getResourcesDir(), "..", "temp", "runtime-resources", "windows", process.arch, "mxc-sdk");
    const child = this.child = fork(path.join(__dirname, "windows-mxc-worker.cjs"), [sdkRoot], {
      execArgv: [], stdio: ["pipe", "pipe", "pipe", "ipc"], windowsHide: true,
    });
    child.stdin?.on("error", () => {}); // Closing a workload can race buffered stdin.
    const abort = () => { this.kill(); };
    signal.addEventListener("abort", abort, { once: true });
    child.on("message", (message: WindowsMxcReply) => {
      if (message.type === "first-output") onFirstOutput();
      if (message.type === "exited") this.result = message.result;
      if (message.type === "error") this.failure = new Error(message.message);
      if (this.pending?.type !== message.type) return;
      const pending = this.pending;
      this.pending = undefined;
      pending.resolve(message);
    });
    child.once("error", error => { this.failure = error; });
    this.closed = new Promise(resolve => child.once("close", (code, exitSignal) => {
      this.terminated = true;
      this.result ??= { exitCode: code ?? -1, timedOut: false };
      signal.removeEventListener("abort", abort);
      this.pending?.reject(signal.aborted ? signal.reason : this.failure
        ?? new Error(`Windows 沙箱启动器已退出（${exitSignal ?? code ?? "未知原因"}）。`));
      this.pending = undefined;
      resolve();
    }));
    if (signal.aborted) abort();
  }

  async call<T extends WindowsMxcReply["type"]>(request: WindowsMxcRequest, expect: T): Promise<Extract<WindowsMxcReply, { type: T }>> {
    this.signal.throwIfAborted();
    if (this.terminated) throw this.failure ?? new Error("Windows 沙箱启动器已退出。");
    if (this.pending) throw new Error("Windows 沙箱启动器正在处理另一个请求。");
    return await new Promise((resolve, reject) => {
      this.pending = { type: expect, resolve: message => resolve(message as Extract<WindowsMxcReply, { type: T }>), reject };
      this.child.send(request, error => {
        if (!error || !this.pending) return;
        this.failure ??= error;
        this.kill();
      });
    });
  }

  async wait(): Promise<WindowsMxcOutcome> {
    await this.closed;
    if (this.failure && !this.signal.aborted) throw this.failure;
    return this.result!;
  }

  kill(): void {
    if (!this.terminated) this.child.kill();
  }
}

function translateRequest(request: MxcRequest, policy?: WindowsMxcPolicy): NativeMxcRequest {
  return {
    ...request,
    command: policy?.commandLine ?? request.command,
    filesystem: policy ? {
      readwritePaths: policy.writeRoots,
      readonlyPaths: policy.readRoots,
      deniedPaths: [...new Set([...policy.denied, ...request.filesystem.deniedPaths])],
    } : request.filesystem,
    // SRT supplies authenticated proxy variables and the host applies the domain allowlist.
    // PSEC allows native localhost in both directions, while direct external egress stays denied.
    network: {
      egress: { default: "deny", allow: [{ to: [{ cidr: "127.0.0.0/8" }, { cidr: "::1/128" }] }] },
      ingress: { default: "deny", hostLoopback: "allow" },
    },
    environment: { ...request.environment, NO_PROXY: "localhost,127.0.0.1,::1,[::1]" },
    containment: {
      type: "processcontainer",
      ...(policy ? { config: { filesystem: { enumeratePaths: policy.enumeratePaths } } } : {}),
    },
  };
}

async function manager(): Promise<RuntimeManager> {
  initialization ??= (async () => {
    const start = performance.now();
    const { SandboxManager } = await import("@anthropic-ai/sandbox-runtime");
    await SandboxManager.initialize({
      windows: { backend: "mxc" },
      filesystem: { allowRead: [], allowWrite: [], denyRead: [], denyWrite: [] },
      network: { allowedDomains: [], deniedDomains: [], allowLocalBinding: false },
    }, undefined, false, {
      windowsMxcSdk: {
        prepareRequest: request => translateRequest(request, invocation.getStore()?.policy),
        probe: async request => {
          const scope = invocation.getStore();
          const launcher = scope?.launcher ?? new Launcher(AbortSignal.timeout(START_TIMEOUT_MS), () => {});
          try {
            scope?.check();
            const { result } = await launcher.call({ type: "probe", request: request as NativeMxcRequest }, "probed");
            return result;
          } finally {
            if (!scope) { launcher.kill(); await launcher.closed; }
          }
        },
        spawn: async request => {
          const scope = invocation.getStore();
          if (!scope) throw new Error("Windows 沙箱缺少命令权限策略。");
          scope.check();
          const { launcher } = scope;
          scope.beforeSpawn();
          const { pid } = await launcher.call({ type: "spawn", request: request as NativeMxcRequest }, "started");
          scope.check();
          return {
            id: pid,
            standardInput: launcher.child.stdin,
            standardOutput: launcher.child.stdout,
            standardError: launcher.child.stderr,
            wait: () => launcher.wait(),
            kill: () => launcher.kill(),
            dispose: () => launcher.kill(),
          };
        },
      },
    });
    if (!SandboxManager.spawnSandboxed || !SandboxManager.getProxyPort()) {
      await SandboxManager.reset();
      throw new Error("Windows MXC 执行或网络代理不可用。");
    }
    trace("sandbox-ready", start);
    return SandboxManager;
  })().catch(error => { initialization = undefined; throw error; });
  return initialization;
}

function waitForManager(signal: AbortSignal): Promise<RuntimeManager> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    // The shared host proxy may finish initializing for other commands.
    // A cancelled caller exits this wait and never registers or starts its command.
    void manager().then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

const WINDOWS_SMOKE_COMMAND = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Write-Output ('EM_POWERSHELL=' + $PSVersionTable.PSVersion)
foreach ($name in @('node.exe','npm.cmd','git.exe')) {
  Write-Output ('EM_CHECK=' + $name)
  $exe = (Get-Command -Name $name -CommandType Application | Select-Object -First 1).Source
  $version = & $exe --version
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  $encoded = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($exe))
  Write-Output ("EM_TOOL=" + $name + "|" + $encoded + "|" + $version)
}
`;

export async function checkWindowsMxc(): Promise<{
  ok: boolean; reason?: string; shellVersion?: string; toolsVersion?: string; toolsReason?: string;
}> {
  let root: string | undefined;
  try {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "easymint-windows-check-"));
    const cwd = path.join(root, "workspace");
    await fsp.mkdir(cwd);
    const context = createExecutionContext(cwd, "standard", {}, path.join(root, "runtimes"));
    const signal = AbortSignal.timeout(20_000);
    const child = await startWindowsMxc(context, { shell: "powershell", command: WINDOWS_SMOKE_COMMAND },
      context.environment, cwd, randomUUID(), signal);
    let output = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", chunk => { output = (output + chunk).slice(-8192); });
    child.stderr?.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-1024); });
    const code = await child.wait(signal).catch(error => {
      if (signal.aborted) return -1;
      throw error;
    });
    const shellVersion = output.match(/^EM_POWERSHELL=([^\r\n]+)$/m)?.[1];
    if (!shellVersion && code !== null && (code >>> 0) === 0xc0000142) {
      return { ok: false, reason: "Windows 未能初始化沙箱中的 PowerShell（0xC0000142）。如果当前通过 SSH 或服务启动，请在已登录的 Windows 桌面中重新检测。" };
    }
    if (!shellVersion) return { ok: false, reason: signal.aborted ? "标准模式 PowerShell 测试超时。" : stderr.trim() || `标准模式 PowerShell 启动失败（${code}）。` };
    const matched = [...output.matchAll(/^EM_TOOL=([^|]+)\|([^|]+)\|([^\r\n]+)$/gm)];
    const tools = context.windowsToolchainRoot ? windowsToolchainAt(context.windowsToolchainRoot) : undefined;
    const expected = [tools?.node, tools?.npm, tools?.git];
    const resolvedExpected = matched.every(([, , encoded], index) =>
      !expected[index] || path.win32.resolve(Buffer.from(encoded!, "base64").toString("utf8")).toLowerCase()
        === path.win32.resolve(expected[index]!).toLowerCase());
    if (code === 0 && matched.length === 3 && resolvedExpected) {
      const versions = matched.map(([, , , version]) => version!.replace(/^git version /, ""));
      return { ok: true, shellVersion, toolsVersion: `Node ${versions[0]} · npm ${versions[1]} · Git ${versions[2]}` };
    }
    const checked = [...output.matchAll(/^EM_CHECK=([^\r\n]+)$/gm)].at(-1)?.[1];
    return { ok: true, shellVersion, toolsReason: signal.aborted ? "Windows 工具链测试超时。"
      : !resolvedExpected ? "标准模式未解析到 EasyMint 内置工具链。"
        : `标准模式无法运行 ${checked ?? "项目工具链"}。${stderr.trim() ? " " + stderr.trim() : ""}` };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    if (root) await fsp.rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(error =>
      console.warn("[sandbox] Windows 环境检测临时目录清理失败:", error.message));
  }
}

export async function resetWindowsMxc(): Promise<void> {
  const pending = initialization;
  initialization = undefined;
  if (pending) await pending.then(runtime => runtime.reset(), () => {});
}

export async function startWindowsMxc(
  context: ExecutionContext, target: WindowsInvocation, env: NodeJS.ProcessEnv, cwd: string, commandId: string, signal?: AbortSignal, guard?: () => void,
): Promise<WindowsSandboxChild> {
  const started = performance.now();
  const deadline = new AbortController();
  const preparing = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const check = () => { preparing.throwIfAborted(); guard?.(); };
  check();
  let stage = "解析命令和工具链";
  const timer = setTimeout(() => deadline.abort(new Error(`Windows ${stage}超时（15 秒），命令已停止。`)), START_TIMEOUT_MS);
  let launcher: Launcher | undefined;
  let release: (() => void) | undefined;
  try {
    launcher = new Launcher(preparing, () => trace("first-output", started, commandId));
    const { policy } = await launcher.call({ type: "prepare", preparation: { context, target, env, cwd } }, "prepared");
    trace("toolchain-resolved", started, commandId);
    stage = "准备系统隔离";
    const runtime = await waitForManager(preparing);
    check();
    runtime.registerCommandNetworkLists(commandId, { allowedDomains: policy.allowedDomains });
    release = () => runtime.unregisterCommandNetworkLists(commandId);
    const beforeSpawn = () => {
      trace("isolation-ready", started, commandId);
      stage = "启动沙箱内进程";
    };
    const child = await invocation.run({ launcher, policy, check, beforeSpawn }, () =>
      runtime.spawnSandboxed!("", {
        cwd: policy.actualCwd, commandId, env: policy.environment,
        customConfig: { git: { safeDirectories: policy.writeRoots } },
      }));
    check();
    trace("process-started", started, commandId);
    return new WindowsSandboxChild(child, release);
  } catch (error) {
    launcher?.kill();
    await launcher?.closed;
    release?.();
    if (preparing.aborted) throw preparing.reason;
    throw new Error(`Windows ${stage}失败。${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally {
    clearTimeout(timer);
  }
}
