import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildExecutionPolicy, canonicalPolicyPath, isWithin } from "../permission/access-policy";
import { ensureDevelopmentRuntime } from "../permission/development-runtime";
import type { ExecutionContext } from "../permission/execution-context";
import { windowsToolchainAt } from "../windows-toolchain";
import { powerShellArgs, structuredWindowsCommand, systemPowerShell, windowsCommandLine } from "./windows-command";

export type WindowsInvocation = { shell: "powershell" | "cmd"; command: string } | { argv: [string, ...string[]] };
export interface WindowsMxcPreparation {
  context: ExecutionContext;
  target: WindowsInvocation;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export function windowsDenyPath(file: string, cwd: string): string {
  let target = canonicalPolicyPath(file, cwd);
  // PSEC accepts a missing leaf, but rejects a rule if its parent is missing.
  // Deny the first missing ancestor so creating the protected subtree is also denied.
  for (let parent = path.win32.dirname(target); parent !== target; parent = path.win32.dirname(target)) {
    if (fs.statSync(parent, { throwIfNoEntry: false })?.isDirectory()) return target;
    target = parent;
  }
  return target;
}

const REQUIRED_WINDOWS_ENV = new Set([
  "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "PATH", "PATHEXT", "COMSPEC", "OS", "PROCESSOR_ARCHITECTURE",
  "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES", "PROGRAMDATA",
  "CI", "LANG", "LC_ALL", "TERM", "PORT",
]);

function environmentFor(context: ExecutionContext, source: NodeJS.ProcessEnv): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (REQUIRED_WINDOWS_ENV.has(key.toUpperCase())
      || (path.win32.isAbsolute(value) && isWithin(context.runtimeRoot, value))
      || (key === "MAVEN_OPTS" && value.endsWith(path.join(context.runtimeRoot, "cache", "maven")) && value.startsWith("-Dmaven.repo.local="))) {
      environment[key.toUpperCase()] = value;
    }
  }
  return environment;
}

function dirIfPresent(candidate: string | undefined, cwd: string): string | undefined {
  if (!candidate || !path.win32.isAbsolute(candidate)) return undefined;
  const dir = canonicalPolicyPath(candidate, cwd);
  try { return fs.statSync(dir).isDirectory() ? dir : undefined; } catch { return undefined; }
}

function ancestorsOf(target: string): string[] {
  const result: string[] = [];
  for (let child = target, dir = path.win32.dirname(child); child !== dir; child = dir, dir = path.win32.dirname(dir)) {
    result.push(dir);
  }
  return result;
}

export function prepareWindowsMxcPolicy({ context, target, env, cwd }: WindowsMxcPreparation) {
  if (context.mode !== "standard") throw new Error("Windows MXC 仅用于标准模式。");
  const actualCwd = fs.realpathSync.native(cwd);
  if (!isWithin(context.workspaceRealPath, actualCwd)) throw new Error("Windows 命令的工作目录必须在当前项目内。");
  const runtime = ensureDevelopmentRuntime(context.workspaceRealPath, path.dirname(context.runtimeRoot),
    context.windowsToolchainRoot ? windowsToolchainAt(context.windowsToolchainRoot).git : undefined);
  if (runtime.root !== context.runtimeRoot) throw new Error("项目目录已变化，请重新打开项目。");
  const config = buildExecutionPolicy(context);
  const environment = environmentFor(context, env);
  const writeRoots = (context.workspaceFileOperation ? [context.workspaceRealPath] : [context.workspaceRealPath, context.runtimeRoot, ...context.workspaceRoots ?? []])
    .map(root => fs.realpathSync.native(root));
  if (writeRoots.some(root => root === path.win32.parse(root).root)) throw new Error("标准模式不能把整个磁盘设为可写。");
  const denied = [...(config.filesystem.denyRead ?? []), ...(config.filesystem.denyWrite ?? [])]
    .map(file => windowsDenyPath(typeof file === "string" ? file : file.path, actualCwd));
  // The current project runtime intentionally lives beneath the common runtime-root deny.
  if (denied.some(file => [context.workspaceRealPath, ...context.workspaceRoots ?? []].some(root => isWithin(file, root)))) throw new Error("项目目录与受保护的系统或应用目录重叠。");
  const hostProfileRoots = [os.homedir(), process.env.APPDATA, process.env.LOCALAPPDATA].map(file => file && canonicalPolicyPath(file, actualCwd));
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const toolsRoot = dirIfPresent(context.windowsToolchainRoot, actualCwd);
  const installation = context.packagedInstallRoot && canonicalPolicyPath(context.packagedInstallRoot, actualCwd);
  for (const protectedRoot of [installation, toolsRoot]) {
    if (protectedRoot && writeRoots.some(root => isWithin(root, protectedRoot) || isWithin(protectedRoot, root))) {
      throw new Error("项目或开发运行区与 EasyMint 安装资源目录重叠。");
    }
  }
  const pathReads = [systemRoot, ...(environment.PATH ?? "").split(";")]
    .map(value => dirIfPresent(value.replace(/^"|"$/g, ""), actualCwd))
    .filter((dir): dir is string => !!dir
      && dir !== path.win32.parse(dir).root
      && !hostProfileRoots.some(root => root && isWithin(dir, root))
      && !denied.some(file => isWithin(file, dir))
      && !writeRoots.some(root => isWithin(root, dir)));
  // A per-user NSIS install may live under AppData. Grant only its bundled tools subtree.
  const readRoots = [...new Set([...pathReads, ...(toolsRoot ? [toolsRoot] : [])])];
  const enumeratePaths = [...new Set([...writeRoots, ...readRoots].flatMap(ancestorsOf))]
    .filter(dir => ![...writeRoots, ...readRoots].some(root => isWithin(root, dir)) && !denied.some(file => isWithin(file, dir)));
  const commandLine = "argv" in target
    ? structuredWindowsCommand(target.argv, actualCwd, environment)
    : target.shell === "powershell"
      ? windowsCommandLine(systemPowerShell(), powerShellArgs(target.command))
      : windowsCommandLine(path.win32.join(systemRoot, "System32", "cmd.exe"), ["/d", "/s", "/c"]) + ' "' + target.command + '"';
  return { actualCwd, commandLine, environment, writeRoots, readRoots, enumeratePaths, denied, allowedDomains: config.network.allowedDomains ?? [] };
}

export type WindowsMxcPolicy = ReturnType<typeof prepareWindowsMxcPolicy>;
