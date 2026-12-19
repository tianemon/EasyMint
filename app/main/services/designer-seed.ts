/**
 * 设计资源播种 —— 把 `resources/designer-templates/` 的种子模板拷进项目的 `.easymint/templates`，
 * 供设计路径 Read。
 *
 * 品牌库**不再播种**：它已改成内置 skill（`resources/skills/brand-tokens/`），只存在于应用包内，
 * 子 Agent 按 `available_skills` 里该条目的 `<location>` 直读绝对路径即可。此前每个项目都要多拷
 * 74 个品牌目录 / 2.5MB，且 `!existsSync` 守卫让它永不随应用升级刷新。
 *
 * 进入或恢复 UI 设计模式的会话调用本函数准备项目资源。
 *
 * 保留已存在的文件及用户编辑。
 * 复制单个可选资源的错误保留诊断。目标目录或受管理路径失去原有归属时停止准备。
 */

import fs from "node:fs";
import { bindProjectDirectory, sameProjectDirectory } from "./project-directory";
import { ensureProjectDesign } from "./project-design";
import path from "node:path";
import { getResourcesDir, resolveHome } from "../utils/paths";
import { DESIGNER_TEMPLATE_FILES } from "../../shared/designer-templates";

/** 把种子模板同步进项目（幂等；已存在的不动） */
export function ensureDesignerTemplates(projectPath: string, checkAdmission?: () => void): void {
  if (!projectPath || projectPath.includes("\0")) return;
  const home = path.resolve(resolveHome(projectPath));
  const bound = bindProjectDirectory(home);
  function checkRoot() {
    checkAdmission?.();
    if (!sameProjectDirectory(bound, bindProjectDirectory(home))) throw new Error("目标项目目录已变化，无法准备设计资源。");
  }
  checkRoot();
  if (ensureProjectDesign(bound.cwd)) return;

  const emDir = path.join(bound.cwd, ".easymint");
  const destDir = path.join(emDir, "templates");
  // These are host-owned write locations. Never follow directory or leaf links during seeding.
  function checkDirectories() {
    checkRoot();
    for (const dir of [emDir, destDir]) {
      const entry = fs.lstatSync(dir, {throwIfNoEntry:false});
      if (entry && !entry.isDirectory()) throw new Error("设计模板目录必须是项目内的实际目录。");
    }
  }
  checkDirectories();
  fs.mkdirSync(destDir, {recursive:true});
  const source = path.join(getResourcesDir(), "designer-templates");
  for (const file of DESIGNER_TEMPLATE_FILES) {
    checkDirectories();
    const dest = path.join(destDir, file);
    const entry = fs.lstatSync(dest, {throwIfNoEntry:false});
    if (entry?.isSymbolicLink()) throw new Error("设计模板目标不能是符号链接。");
    if (entry) continue;
    const src = path.join(source, file);
    if (!fs.existsSync(src)) continue;
    try { fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") console.warn("[designer-seed] 复制模板失败:", (error as Error).message);
    }
  }
}
