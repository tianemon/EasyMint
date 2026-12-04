import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { emHome } from "../utils/paths";
import { createCodingAwareDecoder } from "./background-shell/encoding";
import type { ExecutionContext } from "./permission/execution-context";
import { startWindowsMxc } from "./sandbox/windows-mxc";
import { windowsToolchainAt } from "./windows-toolchain";

type Output = (line: string, stream: "stdout" | "stderr") => void;
const installations = new Map<string, Promise<void>>();

async function statIfPresent(file: string) {
  try { return await lstat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

async function hasNpmDependencies(cwd: string): Promise<boolean> {
  const [lock, shrinkwrap, manifest] = await Promise.all(
    ["package-lock.json", "npm-shrinkwrap.json", "package.json"].map(file => statIfPresent(path.join(cwd, file))),
  );
  if (!(lock?.isFile() || shrinkwrap?.isFile()) || !manifest?.isFile()) return false;
  const pkg = JSON.parse(await readFile(path.join(cwd, "package.json"), "utf8"));
  if (typeof pkg.packageManager === "string" && !pkg.packageManager.startsWith("npm@")) return false;
  return [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies, pkg.workspaces]
    .some(value => value && typeof value === "object" && Object.keys(value).length > 0);
}

async function installDependencies(
  context: ExecutionContext, cwd: string, key: string, signal: AbortSignal, output: Output,
): Promise<void> {
  const stateDir = path.join(emHome(), "run-dependencies");
  const marker = path.join(stateDir, createHash("sha256").update(key).digest("hex"));
  const [modules, interrupted] = await Promise.all([
    statIfPresent(path.join(cwd, "node_modules")), statIfPresent(marker),
  ]);
  if (modules && !interrupted) return;
  if (!(await hasNpmDependencies(cwd))) return;
  signal.throwIfAborted();
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  if (!(await lstat(stateDir)).isDirectory()) throw new Error("EasyMint 无法记录依赖安装状态。");
  // Record incomplete installs so a partial node_modules after Stop or app exit can be retried.
  if (!interrupted) await writeFile(marker, "", { flag: "wx", mode: 0o600 });
  output("[正在安装项目依赖 · npm ci]", "stdout");
  const tools = windowsToolchainAt(context.windowsToolchainRoot!);
  const child = await startWindowsMxc(context, { argv: [tools.node, tools.npmCli, "ci", "--no-audit", "--no-fund"] },
    context.environment, cwd, randomUUID(), signal);
  for (const stream of ["stdout", "stderr"] as const) {
    const decoder = createCodingAwareDecoder();
    child[stream]?.on("data", (chunk: Buffer) => {
      for (const line of decoder.feed(chunk).split(/\r?\n/)) if (line) output(line, stream);
    });
  }
  const code = await child.wait(signal);
  if (code !== 0) throw new Error(`项目依赖安装失败（npm ci，退出码 ${code}）。请查看运行日志。`);
  await rm(marker, { force: true });
}

export async function prepareWindowsProjectDependencies(
  context: ExecutionContext, cwd: string, signal: AbortSignal, output: Output,
): Promise<void> {
  if (!context.windowsToolchainRoot) return;
  const key = cwd.toLowerCase();
  // Two Run entries sharing a package directory must not both replace its node_modules.
  for (let pending = installations.get(key); pending; pending = installations.get(key)) {
    signal.throwIfAborted();
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    try { await Promise.race([pending.catch(() => {}), cancelled]); }
    finally { signal.removeEventListener("abort", abort); }
  }
  signal.throwIfAborted();
  const task = installDependencies(context, cwd, key, signal, output);
  installations.set(key, task);
  try { await task; }
  finally { installations.delete(key); }
}
