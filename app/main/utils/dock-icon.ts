/** 运行时 Dock 图标跟随 macOS 外观；未运行时由应用包提供默认白底图标。 */
import path from "node:path";
import { app, nativeImage, nativeTheme } from "electron";

type EffectiveTheme = "light" | "dark";

/** 运行时 Dock 图标绝对路径。
 *  打包后由 electron-builder 的 extraResources 输出到 asar 外的 Resources/ 根，
 *  与项目其它运行时资源（template / skills / designer-templates）同一口径：
 *  路径基准统一是 process.resourcesPath；dev 下取项目根的 assets/。 */
function getDockIconPath(theme: EffectiveTheme): string {
  const fileName = `appicon-${theme}.png`;
  return app.isPackaged
    ? path.join(process.resourcesPath, fileName)
    : path.join(__dirname, "..", "..", "..", "assets", fileName);
}

function applyDockIcon(): void {
  if (process.platform !== "darwin" || !app.dock) return;
  const iconPath = getDockIconPath(nativeTheme.shouldUseDarkColors ? "dark" : "light");
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    // 图标文件缺失/损坏只影响 Dock 展示，不阻断主题切换本身——记日志后放弃本次切换
    console.error(`[appearance] Dock 图标读取失败，已跳过切换: ${iconPath}`);
    return;
  }
  app.dock.setIcon(icon);
}

export function followSystemDockIcon(): void {
  if (process.platform !== "darwin" || !app.dock) return;
  applyDockIcon();
  nativeTheme.on("updated", applyDockIcon);
}
