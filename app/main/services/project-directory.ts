import type { ProjectService } from "./project-service";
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

export function bindRegisteredWorkProject(catalog: ReturnType<ProjectService["list"]>, target?: string) {
  const byId = catalog.find(project => project.id === target);
  const matches = byId ? [byId] : catalog.filter(project => target && project.name.toLowerCase() === target.toLowerCase());
  if (matches.length !== 1) throw new Error("请用 project_session_read 核对并提供唯一的登记项目 ID。");
  const project = matches[0];
  if (!project.exists) throw new Error("登记的目标项目目录当前不可用。");
  return { project, ...bindProjectDirectory(project.path) };
}
