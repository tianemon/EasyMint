import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { EditOperations, WriteOperations } from "@earendil-works/pi-coding-agent";
import { permissionErrorText } from "../../../shared/tool-presentation";
import { nearestExistingDir } from "../../utils/paths";
import { captureFileDirectory, fileBrokerArgs, sendFileToBroker } from "./file-broker";
import type { ToolWrapOptions } from "./wrap-tool";
import { observeTurnFileWrite } from "../turn-file-changes";

function resolveFile(file: string): string {
  try { return fs.realpathSync.native(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const parent = nearestExistingDir(path.dirname(file));
  if (!parent) throw new Error("找不到文件所属目录。");
  return path.join(fs.realpathSync.native(parent), path.relative(parent, file));
}

async function replaceFile(file: string, content: string, signal: AbortSignal, authorizeCommit: () => Promise<void>): Promise<void> {
  const parent = nearestExistingDir(path.dirname(file));
  if (!parent) throw new Error("找不到文件所属目录。");
  const directory = captureFileDirectory(parent);
  const input = Buffer.from(content);
  const child = spawn(process.execPath, fileBrokerArgs(directory, file, { bytes: input.length, enterDirectory: true }), {
    cwd: path.dirname(process.execPath), windowsHide: true, signal,
    env: { ELECTRON_RUN_AS_NODE: "1", SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR },
  });
  let stderr = "";
  child.stdout.resume();
  child.stderr.setEncoding("utf8").on("data", data => { stderr = (stderr + data).slice(-2000); });
  child.stdin.on("error", () => {});
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("close", resolve);
    child.once("error", reject);
  });
  try {
    const [code] = await Promise.all([exited, sendFileToBroker(Readable.from([input]), child.stdin, signal, authorizeCommit)]);
    signal.throwIfAborted();
    if (code !== 0) throw new Error(stderr.trim() || "文件写入未完成。");
  } catch (error) {
    child.stdin.destroy();
    await exited.catch(() => {});
    if (!signal.aborted && stderr.trim() && (error as NodeJS.ErrnoException)?.code === "EPIPE") {
      throw new Error(stderr.trim(), { cause: error });
    }
    throw error;
  }
}

type FileOperations = WriteOperations & EditOperations;
type FileTool = { name: string; execute: (...args: any[]) => any };

/** Apply the same policy to the absolute path Pi actually supplies to its filesystem operations. */
export function createGuardedFileTool<T extends FileTool>(
  create: (cwd: string, options?: { operations: FileOperations }) => T,
  cwd: string, canUseTool: ToolWrapOptions["canUseTool"],
  changeOwner?: string,
): T {
  const tool = create(cwd);
  if (!canUseTool) return tool;
  return {
    ...tool,
    execute(id, input, abort, update, context) {
      const signal = abort ?? new AbortController().signal;
      const authorize = async (file: string) => {
        signal.throwIfAborted();
        const target = resolveFile(file);
        const decision = await canUseTool(tool.name, { path: target }, { signal, toolUseID: id });
        if (decision.behavior === "deny") throw new Error(decision.block ? permissionErrorText(decision.block, decision.message) : decision.message);
        signal.throwIfAborted();
        return target;
      };
      const recheck = async (file: string, target: string) => {
        if (path.relative(target, await authorize(file))) throw new Error("文件路径已变化，请重试。");
      };
      const operations: FileOperations = {
        // The writer creates any missing parent directories after checking the target.
        mkdir: async () => {},
        access: async file => { await fs.promises.access(await authorize(file), fs.constants.R_OK | fs.constants.W_OK); },
        readFile: async file => {
          const target = await authorize(file);
          const handle = await fs.promises.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
          try {
            const actual = await handle.stat({ bigint: true });
            const named = await fs.promises.lstat(target, { bigint: true });
            await recheck(file, target);
            if (!actual.isFile() || !named.isFile() || actual.nlink !== 1n || actual.dev !== named.dev || actual.ino !== named.ino) {
              throw new Error("编辑需要已授权目录内的普通文件。");
            }
            return await handle.readFile();
          } finally { await handle.close(); }
        },
        writeFile: async (file, content) => {
          const target = await authorize(file);
          let finish: ((succeeded?: boolean) => void) | undefined;
          let succeeded = false;
          try { finish = observeTurnFileWrite(context?.sessionManager?.getSessionId?.(), changeOwner, target, content); }
          catch (error) { console.warn("[turn-changes] 无法开始记录文件写入:", error); }
          try {
            await replaceFile(target, content, signal, () => recheck(file, target));
            succeeded = true;
          } finally {
            try { finish?.(succeeded); } catch (error) { console.warn("[turn-changes] 无法记录文件写入:", error); }
          }
        },
      };
      return create(cwd, { operations }).execute(id, input, signal, update, context && { ...context, cwd });
    },
  };
}
