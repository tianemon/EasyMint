import { app } from "electron";
import path from "node:path";
import { usesWindowsMxc } from "./sandbox/windows-mxc-mode";
import fs from "node:fs";
import os from "node:os";
import crossSpawn from "cross-spawn";
import type { AuthProvider, JsonRpcMessage, McpTransport } from "@earendil-works/pi-mcp";
import type { McpServerEntry } from "@earendil-works/pi-coding-agent";
import { ensureSandbox, isSandboxBypassedForMode, wrapForSandbox, type SandboxSpawnSpec } from "./sandbox/manager";
import { bindExecutionOwner, createExecutionContext, type ExecutionContext, type PermissionMode } from "./permission/execution-context";
import { pathHitsAny } from "./permission/access-policy";
import { captureFileDirectory, type FileDirectory } from "./permission/file-broker";
import { codegraphEnvironment, codegraphInvocation } from "../utils/codegraph-command";
import { isPlaywrightMcpInvocation, PLAYWRIGHT_MCP_DEFAULT_ARGS, playwrightMcpArgs } from "../utils/playwright-mcp";
import { windowsToolchainAt } from "./windows-toolchain";
import { getMcpConfigPath } from "./mcp-service";
import { getResourcesDir } from "../utils/paths";
import {
  authorizeBrowserPath, authorizePlaywrightCall, createPlaywrightPrivateDirectory, filterPlaywrightBrowserTools,
  replacePlaywrightFileLinks, stagePlaywrightFiles, type PlaywrightFiles,
} from "./playwright-compat";
import { transferPlaywrightFile } from "./playwright-file-broker";
import { findWindowsSystemEdge, windowsPlaywrightEnvironment } from "./windows-playwright-compat";
import { ownWindowsCommand, stopWindowsCommand, type CommandChild } from "./sandbox/windows-command";
import { attachWindowsBrowserJob, type WindowsBrowserJob } from "./sandbox/windows-browser-job";

const shellQuote = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`;

/** Synchronous factory, asynchronous preparation. All listeners are attached before spawn.
 * close() covers preparation races, failed starts and natural exit, with one lease release. */
export class ProtectedMcpTransport implements McpTransport {
  private inner?: McpTransport;
  private starting?: Promise<void>;
  private closing?: Promise<void>;
  private closed = false;
  private readonly preparation = new AbortController();
  private release?: () => Promise<void>;
  private released?: Promise<void>;
  private finished?: Promise<void>;
  private browserProfile?: string;
  private browserRuntimeTemp?: string;
  private browserJob?: WindowsBrowserJob;
  private compatibilityWorkspace?: string;
  private browserFileAccess?: { node: string; context: ExecutionContext; directory: FileDirectory };
  private browserFiles = new Map<string, { files: PlaywrightFiles; signal: AbortSignal; cancel: () => void }>();
  private cancelledBrowserFiles = new Set<string>();
  private browserFileWork = new Set<Promise<unknown>>();
  private nativeWindowsPlaywright = false;
  private pid?: number;
  private executionMode?: PermissionMode;
  private messages = new Set<(message: JsonRpcMessage) => void>();
  private errors = new Set<(error: Error) => void>();
  private closes = new Set<() => void>();
  private closeEmitted = false;
  private protocol?: string;
  constructor(private readonly options: {
    entry: McpServerEntry;
    cwd: string;
    owner: string;
    mode: () => PermissionMode;
    authProvider?: AuthProvider;
    validate?: () => void;
  }) {}

  onMessage(listener: (message: JsonRpcMessage) => void) { this.messages.add(listener); return () => { this.messages.delete(listener); }; }
  onError(listener: (error: Error) => void) { this.errors.add(listener); return () => { this.errors.delete(listener); }; }
  onClose(listener: () => void) { this.closes.add(listener); return () => { this.closes.delete(listener); }; }
  get stderr(): string { return (this.inner as { stderr?: string })?.stderr ?? ""; }
  get sendsHeaders(): boolean { return this.inner?.sendsHeaders ?? false; }
  get browserCompatibility(): boolean { return !!this.compatibilityWorkspace && !this.closed; }
  setProtocolVersion(version: string) { this.protocol = version; this.inner?.setProtocolVersion?.(version); }
  private emitClose() {
    if (this.closeEmitted) return;
    this.closeEmitted = true;
    for (const listener of this.closes) listener();
  }
  private releaseOnce(): Promise<void> {
    if (!this.release) return Promise.resolve();
    return this.released ??= Promise.resolve().then(() => this.release!());
  }
  private finish(): Promise<void> {
    return this.finished ??= (async () => {
      this.closed = true;
      this.preparation.abort(new Error("MCP 连接已关闭"));
      // A server can exit while its descendants keep running. Pi's stdio close has already lost
      // its child handle in that case; terminate the owned process group before releasing SRT.
      if (this.pid && process.platform !== "win32") {
        const alive = () => { try { process.kill(-this.pid!, 0); return true; } catch { return false; } };
        if (alive()) {
          try { process.kill(-this.pid, "SIGTERM"); } catch { /* group already exited */ }
          for (let i = 0; i < 10 && alive(); i++) await new Promise(resolve => setTimeout(resolve, 20));
          if (alive()) {
            try { process.kill(-this.pid, "SIGKILL"); } catch { /* group already exited */ }
            for (let i = 0; i < 20 && alive(); i++) await new Promise(resolve => setTimeout(resolve, 10));
          }
        }
      }
      try { await this.releaseOnce(); } finally {
        await Promise.allSettled(this.browserFileWork);
        this.browserFiles.clear();
        this.cancelledBrowserFiles.clear();
        const directories = [this.browserProfile, this.browserRuntimeTemp].filter((dir): dir is string => !!dir);
        if (directories.length) {
          const remove = () => Promise.all(directories.map(dir => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(error =>
            console.warn("[mcp] 临时浏览器配置目录清理失败:", error))));
          if (this.browserJob && !this.browserJob.released) void this.browserJob.closed.then(remove);
          else await remove();
        }
        this.emitClose();
      }
    })();
  }
  private check(mode = this.executionMode) {
    const currentMode = this.options.mode();
    if (this.closed || currentMode === "readonly" || (mode && currentMode !== mode)) {
      throw new Error("MCP 执行权限已撤销");
    }
    this.options.validate?.();
  }
  private emitMessage(message: JsonRpcMessage): void {
    if (!this.closed) for (const listener of this.messages) listener(message);
  }
  private trackBrowserFileWork<T>(work: Promise<T>): Promise<T> {
    this.browserFileWork.add(work);
    const remove = () => { this.browserFileWork.delete(work); };
    void work.then(remove, remove);
    return work;
  }
  private removeBrowserFiles(files: PlaywrightFiles): Promise<void> {
    return fs.promises.rm(files.directory, { recursive: true, force: true, maxRetries: 3 }).catch(error => {
      console.warn("[mcp] 浏览器文件暂存清理失败:", error);
    });
  }
  private transferBrowserFile(access: NonNullable<ProtectedMcpTransport["browserFileAccess"]>, operation: "read" | "write",
    projectFile: string, privateFile: string, signal: AbortSignal): Promise<void> {
    return transferPlaywrightFile(access.context, access.directory, access.node, operation, projectFile, privateFile, signal, () => {
      this.check();
      if (path.relative(projectFile, authorizeBrowserPath(projectFile, access.directory.path, operation === "write"))) {
        throw new Error("浏览器文件路径已变化，请重试。");
      }
    });
  }
  private async completeBrowserFiles(message: JsonRpcMessage, files: PlaywrightFiles, signal: AbortSignal): Promise<JsonRpcMessage> {
    try {
      const access = this.browserFileAccess;
      const output = files.output;
      if (access && output && "result" in message
        && !(message.result && typeof message.result === "object" && "isError" in message.result && message.result.isError)) {
        await this.transferBrowserFile(access, "write", output.projectFile, output.privateFile, signal);
      }
      return access ? replacePlaywrightFileLinks(message, files, access.context.workspaceRealPath) : message;
    } finally {
      await this.removeBrowserFiles(files);
    }
  }
  start(): Promise<void> { return this.starting ??= this.prepare(); }
  private async prepare(): Promise<void> {
    const mode = this.executionMode = this.options.mode();
    try {
      this.check(mode);
      const sdk = await import("@earendil-works/pi-mcp");
      this.check(mode);
      const { config } = this.options.entry;
      if ("url" in config) {
        // Config values were expanded by EM. Never invoke Pi's !cmd/header resolver here.
        this.inner = new sdk.StreamableHttpTransport({ url: config.url, headers: config.headers, authProvider: this.options.authProvider });
      } else {
        const context = bindExecutionOwner(createExecutionContext(this.options.cwd, mode, config.env), this.options.owner);
        const windowsMxc = usesWindowsMxc(process.platform, mode);
        const playwright = isPlaywrightMcpInvocation(config.command, config.args);
        // Playwright 0.0.83 的 socket 默认再套一层 pw-<user>；标准运行区路径较长，
        // macOS 会触及 Unix socket 上限。直接复用私有 tmp，保留显式覆盖。
        if (mode !== "full" && playwright
          && !context.environment.PWTEST_SOCKETS_DIR && context.environment.TMPDIR) {
          context.environment.PWTEST_SOCKETS_DIR = context.environment.TMPDIR;
        }
        const isCodegraph = /^(codegraph|codegraph\.cmd)$/i.test(config.command);
        // Preserve managed/runtime PATH entries, but locate host installations before the
        // sandbox's APPDATA/LOCALAPPDATA redirection takes effect.
        const resolvedEnv = isCodegraph ? codegraphEnvironment({ ...process.env, ...config.env, PATH: context.environment.PATH }) : undefined;
        if (resolvedEnv) context.environment.PATH = resolvedEnv.PATH;
        const createBrowserProfile = process.platform === "win32" && !windowsMxc ? () => {
          return this.browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), "easymint-playwright-"));
        } : undefined;
        const environment = { ...process.env, ...config.env };
        const stockPlaywright = config.command === "npx" && config.args?.length === PLAYWRIGHT_MCP_DEFAULT_ARGS.length
          && PLAYWRIGHT_MCP_DEFAULT_ARGS.every((arg, index) => config.args?.[index] === arg)
          && !config.cwd && !Object.keys(config.env ?? {}).length
          && !Object.keys({ ...environment, ...context.environment }).some(key => key.toUpperCase().startsWith("PLAYWRIGHT_MCP_"));
        const macos = process.platform === "darwin";
        const bundledPreset = app.isPackaged && mode === "standard" && (windowsMxc || macos) && stockPlaywright && this.options.validate
          && this.options.entry.name === "playwright" && this.options.entry.source === getMcpConfigPath();
        let spec: SandboxSpawnSpec;
        if (bundledPreset) {
          const tools = context.windowsToolchainRoot ? windowsToolchainAt(context.windowsToolchainRoot) : undefined;
          const root = macos ? path.join(getResourcesDir(), "playwright-mcp") : tools?.root;
          const cli = macos && root ? path.join(root, "node_modules", "@playwright", "mcp", "cli.js") : tools?.playwrightMcp;
          const node = macos ? process.execPath : tools?.node;
          if (!root || !cli || !node || !fs.existsSync(cli) || !fs.existsSync(node)) {
            throw new Error("EasyMint 安装包缺少内置 Playwright MCP 组件。");
          }
          const writable = [context.workspaceRealPath, context.runtimeRoot];
          const installRoot = context.packagedInstallRoot ?? root;
          if ([installRoot, cli, node].some(file => pathHitsAny(file, writable, context.workspaceRealPath))
            || writable.some(file => pathHitsAny(file, [installRoot], context.workspaceRealPath))) {
            throw new Error("项目可写目录与 EasyMint 内置工具安装目录重叠，无法启用浏览器兼容例外。");
          }
          const edge = windowsMxc ? findWindowsSystemEdge() : undefined;
          if (windowsMxc && !edge) throw new Error("找不到系统安装的 Microsoft Edge，Playwright 浏览器兼容模式无法启动。");
          const directory = captureFileDirectory(context.workspaceRealPath);
          const temp = this.browserProfile = createPlaywrightPrivateDirectory();
          // Unix sockets have a short path limit even if the app data directory is deeply nested.
          const runtimeTemp = macos ? (this.browserRuntimeTemp = fs.mkdtempSync(path.join(os.tmpdir(), "em-pw-"))) : temp;
          this.compatibilityWorkspace = context.workspaceRealPath;
          this.browserFileAccess = { node, context, directory };
          this.nativeWindowsPlaywright = windowsMxc;
          spec = {
            kind: "argv", windowsCommand: windowsMxc, ownerId: context.ownerId,
            argv: [node, cli, "--headless", "--isolated", "--sandbox", "--ignore-roots", "--no-webmcp",
              "--output-dir", temp, ...(edge ? ["--browser", "msedge", "--executable-path", edge] : [])],
            env: windowsMxc ? windowsPlaywrightEnvironment(temp) : {
              ELECTRON_RUN_AS_NODE: "1", HOME: os.homedir(), TMPDIR: runtimeTemp, PWTEST_SOCKETS_DIR: runtimeTemp,
              PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
            },
          };
        } else {
          const invocation = isCodegraph ? codegraphInvocation(config.command, config.args ?? [], resolvedEnv!) : {
            command: config.command, args: playwrightMcpArgs(config.command, config.args, environment, createBrowserProfile),
            shellCommand: undefined,
          };
          if (!windowsMxc && !isSandboxBypassedForMode(mode)) {
            const initialized = await ensureSandbox(this.options.cwd, mode);
            if (!initialized.ok) throw new Error(`MCP 安全执行后端不可用：${initialized.reason}`);
          }
          this.check(mode);
          const argv: [string, ...string[]] = [invocation.command, ...(invocation.args ?? [])];
          spec = await wrapForSandbox([invocation.shellCommand ?? invocation.command, ...argv.slice(1)].map(shellQuote).join(" "), { context, signal: this.preparation.signal,
            ...(process.platform === "win32" ? { windowsArgv: argv } : {}),
            approvedBrowserMcp: !macos && !!this.options.validate && playwright,
            allowCommandExemptions: !(macos && playwright),
          });
        }
        this.release = spec.release;
        this.check(mode);
        const cwd = this.compatibilityWorkspace ?? path.resolve(this.options.cwd, config.cwd ?? ".");
        if (spec.kind === "managed" || (spec.kind === "argv" && spec.windowsCommand)) {
          this.inner = new sdk.PipeTransport({
            open: async ({ onStdout, onStderr }) => {
              const check = () => this.check(mode);
              check();
              const managed = spec.kind === "managed" ? await spec.start(spec.env, cwd, this.preparation.signal, check) : undefined;
              const native = !managed && spec.kind === "argv"
                ? crossSpawn(spec.argv[0]!, spec.argv.slice(1), { cwd, env: spec.env, windowsHide: true })
                : undefined;
              const child: CommandChild | undefined = managed ?? native;
              if (!child) throw new Error("无法启动本地 Windows MCP。");
              const exited = managed?.exited ?? new Promise<number | null>((resolve, reject) => {
                child.once("close", resolve);
                child.once("error", reject);
              });
              let close = () => stopWindowsCommand(child);
              if (this.nativeWindowsPlaywright && native) {
                try {
                  const job = this.browserJob = attachWindowsBrowserJob(native.pid);
                  const retry = () => { void job.stop().catch(error => console.warn("[mcp] Windows 浏览器进程组清理失败:", error)); };
                  close = () => {
                    try { job.close(); } catch (error) { retry(); throw error; }
                  };
                  native.once("exit", retry);
                } catch (error) {
                  // The server has received no requests and cannot have opened a browser yet.
                  void exited.catch(() => {});
                  native.kill();
                  throw error;
                }
              }
              ownWindowsCommand(this.options.owner, child, this.browserJob?.stop ?? close, this.browserJob?.closed);
              child.stdout?.on("data", onStdout);
              child.stderr?.on("data", onStderr);
              child.stdin?.on("error", () => {});
              try { check(); } catch (error) { close(); await exited.catch(() => {}); throw error; }
              return {
                write: data => { child.stdin?.write(data); },
                closeStdin: () => { child.stdin?.end(); },
                close,
                exited,
              };
            },
          });
        } else this.inner = new sdk.StdioTransport({
          command: spec.kind === "argv" ? spec.argv[0]! : "/bin/sh",
          args: spec.kind === "argv" ? spec.argv.slice(1) : ["-c", spec.command],
          env: spec.env as Record<string, string>, inheritEnv: false,
          cwd, stderr: "pipe",
        });
      }
      this.inner.onMessage(message => {
        if (this.closed) return;
        const forwarded = this.compatibilityWorkspace ? filterPlaywrightBrowserTools(message) : message;
        if ("id" in forwarded && !("method" in forwarded)) {
          const id = String(forwarded.id);
          if (this.cancelledBrowserFiles.delete(id)) return;
          const pending = this.browserFiles.get(id);
          if (pending) {
            this.browserFiles.delete(id);
            pending.signal.removeEventListener("abort", pending.cancel);
            void this.trackBrowserFileWork(this.completeBrowserFiles(forwarded, pending.files, pending.signal)).then(
              response => { if (!pending.signal.aborted) this.emitMessage(response); },
              error => {
                if (!pending.signal.aborted) this.emitMessage({ jsonrpc: "2.0", id: forwarded.id, error: { code: -32603, message: error instanceof Error ? error.message : String(error) } });
              },
            );
            return;
          }
        }
        this.emitMessage(forwarded);
      });
      this.inner.onError(error => { for (const listener of this.errors) listener(error); });
      this.inner.onClose(() => { void this.finish().catch(() => undefined); });
      if (this.protocol) this.inner.setProtocolVersion?.(this.protocol);
      await this.inner.start();
      this.pid = (this.inner as { pid?: number }).pid;
      this.check(mode);
    } catch (error) {
      try { await this.inner?.close(); } finally { await this.finish(); }
      throw error;
    }
  }
  async send(message: JsonRpcMessage, options?: Parameters<McpTransport["send"]>[1]): Promise<void> {
    this.check();
    if (!this.inner) throw new Error("MCP transport 尚未启动");
    const access = this.browserFileAccess;
    if (!access || !this.browserProfile) {
      await this.inner.send(message, options);
      return;
    }
    const signal = options?.signal ? AbortSignal.any([options.signal, this.preparation.signal]) : this.preparation.signal;
    const authorized = authorizePlaywrightCall(message, access.context.workspaceRealPath);
    const staged = await this.trackBrowserFileWork(stagePlaywrightFiles(authorized, this.browserProfile, (projectFile, privateFile) =>
      this.transferBrowserFile(access, "read", projectFile, privateFile, signal)));
    const id = staged.files && "id" in staged.message ? String(staged.message.id) : undefined;
    try {
      this.check();
      signal.throwIfAborted();
      if (id !== undefined && staged.files) {
        const files = staged.files;
        const cancel = () => {
          this.browserFiles.delete(id);
          this.cancelledBrowserFiles.add(id);
          if (this.cancelledBrowserFiles.size > 64) this.cancelledBrowserFiles.delete(this.cancelledBrowserFiles.values().next().value!);
          void this.trackBrowserFileWork(this.removeBrowserFiles(files));
        };
        this.browserFiles.set(id, { files, signal, cancel });
        signal.addEventListener("abort", cancel, { once: true });
      }
      await this.inner.send(staged.message, options);
    } catch (error) {
      const pending = id !== undefined ? this.browserFiles.get(id) : undefined;
      if (pending) {
        signal.removeEventListener("abort", pending.cancel);
        this.browserFiles.delete(id!);
      }
      if (staged.files) await this.removeBrowserFiles(staged.files);
      throw error;
    }
  }
  close(): Promise<void> {
    this.closed = true;
    this.preparation.abort(new Error("MCP 执行权限已撤销"));
    return this.closing ??= (async () => {
      // Close an already-created transport immediately (including an initialize in progress).
      try {
        await this.inner?.close();
        await this.starting?.catch(() => undefined);
        await this.inner?.close();
      } finally { await this.finish(); }
    })();
  }
}
