import { EventEmitter } from "node:events";
import { spawn, type ChildProcess } from "node:child_process";
import { finished } from "node:stream/promises";
import path from "node:path";
import crossSpawn from "cross-spawn";
import type { SandboxedProcess } from "@anthropic-ai/sandbox-runtime";

type CommandEvents = { close: [code: number | null, signal: NodeJS.Signals | null]; error: [error: Error] };
export type CommandChild = Pick<ChildProcess, "pid" | "stdin" | "stdout" | "stderr" | "kill"> & {
  on<E extends keyof CommandEvents>(event: E, listener: (...args: CommandEvents[E]) => void): unknown;
  once<E extends keyof CommandEvents>(event: E, listener: (...args: CommandEvents[E]) => void): unknown;
};
type OwnedCommand = { stop: () => void | Promise<void>; done: Promise<void> };
const commandsByOwner = new Map<string, Set<OwnedCommand>>();

export function systemPowerShell(): string {
  return path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

export function powerShellArgs(command: string): string[] {
  // EncodedCommand preserves the same script across CreateProcess and Windows PowerShell's argument parsing.
  return ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")];
}

export function windowsCommandLine(file: string, args: readonly string[]): string {
  const quote = (value: string) => {
    if (value && !/[\s"]/.test(value)) return value;
    return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&") + '"';
  };
  return [file, ...args].map(quote).join(" ");
}

// cross-spawn 7.0.6 already resolves Windows package-manager shims and encodes
// cmd.exe arguments. Reuse its launch plan without starting an unsandboxed process.
const parseWindowsInvocation = (crossSpawn as typeof crossSpawn & {
  _parse(command: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv }): {
    command: string;
    file?: string;
    args: string[];
    options: { windowsVerbatimArguments?: boolean };
  };
})._parse;

export function structuredWindowsCommand(argv: readonly [string, ...string[]], cwd: string, env: NodeJS.ProcessEnv): string {
  const [file, ...args] = argv;
  const invocation = parseWindowsInvocation(file, args, { cwd, env });
  if (!invocation.file) throw new Error("找不到 Windows 命令 " + file + "。请检查项目工具链。");
  if (invocation.options.windowsVerbatimArguments) {
    const cmd = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
    return windowsCommandLine(cmd, []) + " " + invocation.args.join(" ");
  }
  return windowsCommandLine(invocation.file, invocation.args);
}

export class WindowsSandboxChild extends EventEmitter implements CommandChild {
  readonly stdin;
  readonly stdout;
  readonly stderr;
  readonly pid;
  readonly exited: Promise<number>;
  private closed = false;
  private stopping = false;

  constructor(private readonly workload: SandboxedProcess, release: () => void) {
    super();
    this.pid = workload.pid;
    this.stdin = workload.stdin;
    this.stdout = workload.stdout;
    this.stderr = workload.stderr;
    // Give the caller a turn to attach output consumers, including for fast commands.
    this.exited = new Promise<number>((resolve, reject) => {
      setImmediate(() => {
        const streams = [this.stdout, this.stderr].filter(stream => stream !== null);
        const drained = streams.map(stream => finished(stream, { cleanup: true }));
        for (const stream of streams) stream.resume();
        const waited = workload.wait();
        const cleanup = () => {
          this.closed = true;
          try { workload.dispose(); }
          catch (error) { console.warn("[sandbox] MXC process cleanup failed:", error); }
          finally { release(); }
        };
        void Promise.all([waited, ...drained]).then(([result]) => {
          cleanup();
          resolve(result.exitCode);
          this.emit("close", result.exitCode, null);
        }, async error => {
          this.kill();
          await waited.catch(() => {});
          cleanup();
          reject(error);
          if (this.listenerCount("error")) this.emit("error", error);
          this.emit("close", -1, null);
        });
      });
    });
    void this.exited.catch(() => {});
  }

  kill(): boolean {
    if (this.closed || this.stopping) return false;
    this.stopping = true;
    try {
      this.workload.kill();
      return true;
    } catch (error) {
      this.stopping = false;
      console.warn("[sandbox] Windows command could not be stopped:", error);
      return false;
    }
  }

  async wait(signal: AbortSignal): Promise<number> {
    const stop = () => this.kill();
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      const code = await this.exited;
      signal.throwIfAborted();
      return code;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
}

export function stopWindowsCommand(child: CommandChild): void {
  if (child instanceof WindowsSandboxChild || !child.pid) { child.kill(); return; }
  try {
    const proc = spawn("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    proc.once("error", () => child.kill());
    proc.once("exit", code => { if (code !== 0) child.kill(); });
  } catch { child.kill(); }
}

function register(owner: string, command: OwnedCommand): () => void {
  const commands = commandsByOwner.get(owner) ?? new Set<OwnedCommand>();
  commands.add(command);
  commandsByOwner.set(owner, commands);
  return () => {
    commands.delete(command);
    if (commands.size === 0 && commandsByOwner.get(owner) === commands) commandsByOwner.delete(owner);
  };
}

export function ownWindowsCommand(
  owner: string | undefined,
  child: CommandChild,
  stop: OwnedCommand["stop"] = () => stopWindowsCommand(child),
  cleanup?: Promise<void>,
): void {
  if (process.platform !== "win32" || !owner || child instanceof WindowsSandboxChild) return;
  let finish!: () => void;
  const exited = new Promise<void>(resolve => { finish = resolve; });
  const done = cleanup ? Promise.all([exited, cleanup]).then(() => {}) : exited;
  const remove = register(owner, { stop, done });
  void done.then(remove);
  child.once("close", finish);
}

export async function launchOwnedWindowsSandbox(
  owner: string | undefined, signal: AbortSignal | undefined, launch: (signal?: AbortSignal) => Promise<WindowsSandboxChild>,
): Promise<WindowsSandboxChild> {
  if (!owner) return launch(signal);
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const remove = register(owner, { stop: () => controller.abort(new Error("会话权限已收紧，命令已停止。")), done });
  const complete = () => { remove(); finish(); };
  try {
    const child = await launch(combined);
    const abort = () => child.kill();
    combined.addEventListener("abort", abort, { once: true });
    if (combined.aborted) abort();
    void child.exited.then(complete, complete).finally(() => combined.removeEventListener("abort", abort));
    if (combined.aborted) { await done; combined.throwIfAborted(); }
    return child;
  } catch (error) {
    complete();
    throw error;
  }
}

export async function stopOwnedWindowsCommands(owners = [...commandsByOwner.keys()]): Promise<void> {
  const commands = owners.flatMap(owner => [...(commandsByOwner.get(owner) ?? [])]);
  const failures: unknown[] = [];
  const pending = commands.map(async command => {
    try { await command.stop(); await command.done; }
    catch (error) { failures.push(error); }
  });
  if (pending.length) {
    const timeout = AbortSignal.timeout(5_000);
    const deadline = new Promise<void>((_, reject) => {
      timeout.addEventListener("abort", () => reject(new Error("Windows 进程还在停止，请稍后重试。")), { once: true });
    });
    try { await Promise.race([Promise.all(pending), deadline]); }
    catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, "部分 Windows 进程未完成回收，请重试。");
}
