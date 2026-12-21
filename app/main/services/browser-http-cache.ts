import { app, session } from "electron";

// A Chromium eviction budget, not a quota on the whole Electron profile.
const budgetBytes = 128 * 1024 * 1024;

export function configureBrowserHttpCache() {
  // Zero is Chromium's automatic sizing, not "disabled". Leave dev/Vite alone.
  if (app.isPackaged) app.commandLine.appendSwitch("disk-cache-size", String(budgetBytes));
}

function defaultHttpSession() {
  if (!app.isPackaged) throw new Error("Browser HTTP cache management is only available in installed EasyMint.");
  return session.defaultSession;
}

export async function readBrowserHttpCache() {
  const bytes = await defaultHttpSession().getCacheSize();
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("Browser HTTP cache size unavailable.");
  return { bytes, budgetBytes };
}

export async function clearBrowserHttpCache() {
  // Electron calls Chromium ClearHttpCache only; never remove session storage, cookies or Code Cache.
  await defaultHttpSession().clearCache();
  return readBrowserHttpCache();
}
