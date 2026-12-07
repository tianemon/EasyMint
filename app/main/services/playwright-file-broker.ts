import { spawn } from "node:child_process";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import type { ExecutionContext } from "./permission/execution-context";
import { fileBrokerArgs, sendFileToBroker, type FileDirectory } from "./permission/file-broker";
import { ensureSandbox, isSandboxBypassedForMode, wrapForSandbox } from "./sandbox/manager";
import type { CommandChild } from "./sandbox/windows-command";

const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\"'\"'") + "'";

export async function transferPlaywrightFile(
  context: ExecutionContext, directory: FileDirectory, node: string, operation: "read" | "write", projectFile: string,
  privateFile: string, signal: AbortSignal, assertCanStart: () => void,
): Promise<void> {
  signal.throwIfAborted();
  assertCanStart();
  if (context.mode !== "standard" || isSandboxBypassedForMode(context.mode)) throw new Error("浏览器文件操作需要标准模式沙箱。");
  const windows = process.platform === "win32";
  if (!windows) {
    const sandbox = await ensureSandbox(context.workspaceRealPath, context.mode);
    if (!sandbox.ok) throw new Error(`浏览器文件沙箱不可用：${sandbox.reason}`);
    signal.throwIfAborted();
    assertCanStart();
  }
  const output = operation === "write" ? { bytes: (await fs.promises.stat(privateFile)).size, private: true } : undefined;
  const argv: [string, ...string[]] = [node, ...fileBrokerArgs(directory, projectFile, output)];
  const spec = await wrapForSandbox(argv.map(shellQuote).join(" "), {
    context: {
      ...context, workspaceFileOperation: true,
      environment: windows ? context.environment : { ...context.environment, ELECTRON_RUN_AS_NODE: "1" },
    },
    ...(windows ? { windowsArgv: argv } : {}),
    signal,
    allowCommandExemptions: false,
  });
  try {
    signal.throwIfAborted();
    assertCanStart();
    if (spec.exemptReason || (windows ? spec.kind !== "managed" : spec.kind !== "shell")) {
      throw new Error("浏览器文件操作无法进入项目沙箱。");
    }
    const cwd = context.workspaceRealPath;
    const managed = spec.kind === "managed" ? await spec.start(spec.env, cwd, signal, assertCanStart) : undefined;
    const native = spec.kind === "shell" ? spawn("/bin/sh", ["-c", spec.command], { cwd, env: spec.env, detached: true }) : undefined;
    const child: CommandChild | undefined = managed ?? native;
    if (!child) throw new Error("浏览器文件进程未能启动。");
    const exited = managed?.exited ?? new Promise<number>((resolve, reject) => {
      child.once("close", code => resolve(code ?? -1));
      child.once("error", reject);
    });
    let ended = false;
    void exited.then(() => { ended = true; }, () => { ended = true; });
    const stop = () => {
      if (ended) return;
      if (native?.pid) {
        try { process.kill(-native.pid, "SIGKILL"); return; } catch { /* Already exited, or group unavailable. */ }
      }
      child.kill();
    };
    let stderr = "";
    child.stderr?.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-2000); });
    signal.addEventListener("abort", stop, { once: true });
    try {
      signal.throwIfAborted();
      assertCanStart();
      let copy: Promise<void>;
      if (operation === "read" && child.stdout) {
        child.stdin?.end();
        copy = pipeline(child.stdout, fs.createWriteStream(privateFile, { flags: "wx", mode: 0o600 }), { signal });
      } else if (operation === "write" && child.stdin) {
        child.stdout?.resume();
        copy = sendFileToBroker(fs.createReadStream(privateFile), child.stdin, signal, assertCanStart);
      } else throw new Error("无法传输浏览器文件。");
      const [code] = await Promise.all([exited, copy]);
      signal.throwIfAborted();
      if (code !== 0) throw new Error(stderr.trim() || "项目沙箱拒绝了浏览器文件操作。");
    } catch (error) {
      stop();
      await exited.catch(() => {});
      // Prefer the broker's permission error over a broken pipe after early exit.
      if (!signal.aborted && stderr.trim()) throw new Error(stderr.trim(), { cause: error });
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  } finally {
    await spec.release?.();
  }
}
