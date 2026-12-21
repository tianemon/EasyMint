/** Entering a writable design session validates the project contract. Built-in
 * fallbacks are read directly from the installation; old project copies are user assets. */
import path from "node:path";
import { bindProjectDirectory, sameProjectDirectory } from "./project-directory";
import { ensureProjectDesign } from "./project-design";
import { resolveHome } from "../utils/paths";

export function ensureDesignerTemplates(projectPath: string, checkAdmission?: () => void): void {
  if (!projectPath || projectPath.includes("\0")) return;
  const home = path.resolve(resolveHome(projectPath)), bound = bindProjectDirectory(home);
  checkAdmission?.();
  if (!sameProjectDirectory(bound, bindProjectDirectory(home))) throw new Error("目标项目目录已变化，无法准备设计资源。");
  ensureProjectDesign(bound.cwd);
}
