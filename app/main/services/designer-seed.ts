/**
 * 设计资源播种 —— 把 `resources/em-html-editor/` 的种子模板拷进项目的 `.easymint/templates`，
 * 供设计路径 Read。
 *
 * 品牌库**不再播种**：它已改成内置 skill（`resources/skills/brand-tokens/`），只存在于应用包内，
 * 子 Agent 按 `available_skills` 里该条目的 `<location>` 直读绝对路径即可。此前每个项目都要多拷
 * 74 个品牌目录 / 2.5MB，且 `!existsSync` 守卫让它永不随应用升级刷新。
 *
 * 为什么要单独成模块：原先只在「主会话以 designer 类型启动」时播种（agent-service 的 isDesigner 分支），
 * 而真正要用模板的是**被委派的 Mint-D 子 Agent**——用户用普通 Mint 会话委派 `mint-designer` 时
 * 永不播种，子 Agent 于是开局拿 3~4 条调用去翻一个不存在的目录（2026-09-16 photo-waterfall-wall
 * 两轮实证，见 skill `easymint-subagent-diagnose` §5）。
 * 现在两个入口共用本函数：主会话 designer 启动 + 委派 designer 子 Agent 之前。
 *
 * **已存在的文件不覆盖**（否则每次委派都会把用户改过的种子模板冲掉）。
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
  const source = path.join(getResourcesDir(), "em-html-editor");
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
