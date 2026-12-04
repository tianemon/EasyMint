import { useEffect, useState } from "react";

export const launcherSize = { min: 64, max: 160, step: 4, default: 96 } as const;
export interface LauncherPosition { x: number; y: number }

// The floating companion shares its layout across local Electron windows.
const sizeKey = "em.mintbot.launcher.size";
const positionKey = "em.mintbot.launcher.position";
const hiddenKey = "em.mintbot.launcher.hide-character";
const changed = "em:mintbot-launcher-layout";

function readLayout(): { size: number; hidden: boolean; position: LauncherPosition | null } {
  let size: number = launcherSize.default;
  let hidden = false;
  try {
    hidden = localStorage.getItem(hiddenKey) === "true";
    const storedSize = Number(localStorage.getItem(sizeKey));
    if (Number.isInteger(storedSize)) {
      if (storedSize >= launcherSize.min && storedSize <= launcherSize.max) size = storedSize;
      // Convert sizes saved when the slider controlled the sidebar avatar.
      else if (storedSize >= 20 && storedSize <= 32) size = (storedSize - 12) * 8;
    }
    const position = JSON.parse(localStorage.getItem(positionKey) ?? "null") as LauncherPosition | null;
    if (position && [position.x, position.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return { size, hidden, position };
  } catch { /* Use the default position if storage is unavailable or invalid. */ }
  return { size, hidden, position: null };
}

export function useMintBotLauncherLayout() {
  const [layout, setLayout] = useState(readLayout);
  useEffect(() => {
    const refresh = () => setLayout(readLayout());
    const storageChanged = (event: StorageEvent) => {
      if (event.key === sizeKey || event.key === positionKey || event.key === hiddenKey || event.key === null) refresh();
    };
    window.addEventListener("storage", storageChanged);
    window.addEventListener(changed, refresh);
    refresh();
    return () => {
      window.removeEventListener("storage", storageChanged);
      window.removeEventListener(changed, refresh);
    };
  }, []);
  return layout;
}

export function setLauncherSize(size: number) {
  if (!Number.isFinite(size)) return;
  localStorage.setItem(sizeKey, String(Math.min(launcherSize.max, Math.max(launcherSize.min, Math.round(size)))));
  window.dispatchEvent(new Event(changed));
}

export function saveLauncherPosition(position: LauncherPosition | null) {
  if (position) localStorage.setItem(positionKey, JSON.stringify(position));
  else localStorage.removeItem(positionKey);
  window.dispatchEvent(new Event(changed));
}

export function setCharacterHidden(hidden: boolean) {
  if (hidden) localStorage.setItem(hiddenKey, "true");
  else localStorage.removeItem(hiddenKey);
  window.dispatchEvent(new Event(changed));
}
