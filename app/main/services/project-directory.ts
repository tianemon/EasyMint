import { realpathSync, statSync } from "node:fs";
import { resolveHome } from "../utils/paths";

export interface ProjectDirectory { cwd: string; directoryId: string }

export function bindProjectDirectory(projectPath: string): ProjectDirectory {
  const cwd = realpathSync.native(resolveHome(projectPath));
  const stat = statSync(cwd, { bigint: true });
  if (!stat.isDirectory()) throw new Error("目标项目目录不可用。");
  return { cwd, directoryId: stat.dev + ":" + stat.ino };
}

export function sameProjectDirectory(a: ProjectDirectory, b: ProjectDirectory) {
  return a.cwd === b.cwd && a.directoryId === b.directoryId;
}
