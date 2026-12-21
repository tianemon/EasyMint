/** Runtime Dock icon only; Finder keeps the signed app's bundled white icon. */
import path from "node:path";
import { app, nativeImage } from "electron";
import type { DesktopAppIconPreference } from "../../shared/desktop-app-icon";
import { getResourcesDir } from "./paths";

export function dockIconPath({ legacy, dark }: DesktopAppIconPreference): string {
  const tone = dark ? "dark" : "light";
  return legacy
    ? path.join(getResourcesDir(), "legacy-app-icon", `legacy-${tone}.png`)
    : app.isPackaged ? path.join(process.resourcesPath, `appicon-${tone}.png`)
      : path.join(__dirname, "..", "..", "..", "assets", `appicon-${tone}.png`);
}

export function setDockAppIcon(preference: DesktopAppIconPreference): boolean {
  if (process.platform !== "darwin" || !app.dock) return false;
  const icon = nativeImage.createFromPath(dockIconPath(preference));
  if (icon.isEmpty()) return false;
  app.dock.setIcon(icon);
  return true;
}
