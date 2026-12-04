import path from "node:path";
import { usesWindowsMxc } from "./sandbox/windows-mxc-mode";
import fs from "node:fs";
import os from "node:os";
import crossSpawn from "cross-spawn";
import type { AuthProvider, JsonRpcMessage, McpTransport } from "@earendil-works/pi-mcp";
import type { McpServerEntry } from "@earendil-works/pi-coding-agent";
import { ensureSandbox, isSandboxBypassedForMode, wrapForSandbox } from "./sandbox/manager";
import { bindExecutionOwner, createExecutionContext, type PermissionMode } from "./permission/execution-context";
import { codegraphEnvironment, codegraphInvocation } from "../utils/codegraph-command";
import { isPlaywrightMcpInvocation, playwrightMcpArgs } from "../utils/playwright-mcp";
import { ownWindowsCommand, stopWindowsCommand, type CommandChild } from "./sandbox/windows-command";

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
        if (this.browserProfile) {
          await fs.promises.rm(this.browserProfile, { recursive: true, force: true, maxRetries: 3 }).catch(error =>
            console.warn("[mcp] 临时浏览器配置目录清理失败:", error));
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
        // Playwright 0.0.83 的 socket 默认再套一层 pw-<user>；标准运行区路径较长，
        // macOS 会触及 Unix socket 上限。直接复用私有 tmp，保留显式覆盖。
        if (mode !== "full" && isPlaywrightMcpInvocation(config.command, config.args)
          && !context.environment.PWTEST_SOCKETS_DIR && context.environment.TMPDIR) {
          context.environment.PWTEST_SOCKETS_DIR = context.environment.TMPDIR;
        }
        const isCodegraph = /^(codegraph|codegraph\.cmd)$/i.test(config.command);
        // Preserve managed/runtime PATH entries, but locate host installations before the
        // sandbox's APPDATA/LOCALAPPDATA redirection takes effect.
        const resolvedEnv = isCodegraph ? codegraphEnvironment({ ...process.env, ...config.env, PATH: context.environment.PATH }) : undefined;
        if (resolvedEnv) context.environment.PATH = resolvedEnv.PATH;
        const createBrowserProfile = process.platform === "win32" ? () => {
          // Chrome remote debugging requires an explicit non-default profile.
          // Use a fresh directory for each local MCP connection.
          return this.browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), "easymint-playwright-"));
        } : undefined;
        const invocation = isCodegraph ? codegraphInvocation(config.command, config.args ?? [], resolvedEnv!) : {
          command: config.command,
          args: playwrightMcpArgs(config.command, config.args, { ...process.env, ...config.env }, createBrowserProfile),
          shellCommand: undefined,
        };
        if (!usesWindowsMxc(process.platform, mode) && !isSandboxBypassedForMode(mode)) {
          const initialized = await ensureSandbox(this.options.cwd, mode);
          if (!initialized.ok) throw new Error(`MCP 安全执行后端不可用：${initialized.reason}`);
        }
        this.check(mode);
        const argv: [string, ...string[]] = [invocation.command, ...(invocation.args ?? [])];
        const spec = await wrapForSandbox([invocation.shellCommand ?? invocation.command, ...argv.slice(1)].map(shellQuote).join(" "), { context, signal: this.preparation.signal,
          ...(process.platform === "win32" ? { windowsArgv: argv } : {}),
          approvedBrowserMcp: !!this.options.validate && isPlaywrightMcpInvocation(config.command, config.args),
        });
        this.release = spec.release;
        this.check(mode);
        const cwd = path.resolve(this.options.cwd, config.cwd ?? ".");
        if (spec.kind === "managed" || (spec.kind === "argv" && spec.windowsCommand)) {
          this.inner = new sdk.PipeTransport({
            open: async ({ onStdout, onStderr }) => {
              const check = () => this.check(mode);
              check();
              const managed = spec.kind === "managed" ? await spec.start(spec.env, cwd, this.preparation.signal, check) : undefined;
              const child: CommandChild | undefined = managed ?? (spec.kind === "argv"
                ? crossSpawn(spec.argv[0]!, spec.argv.slice(1), { cwd, env: spec.env, windowsHide: true })
                : undefined);
              if (!child) throw new Error("无法启动本地 Windows MCP。");
              ownWindowsCommand(this.options.owner, child);
              const exited = managed?.exited ?? new Promise<number | null>((resolve, reject) => {
                child.once("close", resolve);
                child.once("error", reject);
              });
              child.stdout?.on("data", onStdout);
              child.stderr?.on("data", onStderr);
              child.stdin?.on("error", () => {});
              const close = () => stopWindowsCommand(child);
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
      this.inner.onMessage(message => { for (const listener of this.messages) listener(message); });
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
    await this.inner.send(message, options);
  }
  close(): Promise<void> {
    this.closed = true;
    this.preparation.abort(new Error("MCP 执行权限已撤销"));
    return this.closing ??= (async () => {
      // Close an already-created transport immediately (including an initialize in progress).
      await this.inner?.close();
      await this.starting?.catch(() => undefined);
      try { await this.inner?.close(); } finally { await this.finish(); }
    })();
  }
}
