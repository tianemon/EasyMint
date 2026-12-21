import { beforeEach, expect, it, vi } from "vitest";
import { clearBrowserHttpCache, configureBrowserHttpCache, readBrowserHttpCache } from "./browser-http-cache";

const m = vi.hoisted(() => ({
  app: { isPackaged: true, commandLine: { appendSwitch: vi.fn() } },
  profile: { getCacheSize: vi.fn(), clearCache: vi.fn(), clearStorageData: vi.fn() },
}));
vi.mock("electron", () => ({ app: m.app, session: { defaultSession: m.profile } }));

beforeEach(() => {
  vi.resetAllMocks();
  m.app.isPackaged = true;
});

it("sets a positive HTTP eviction budget at packaged startup without clearing anything", () => {
  configureBrowserHttpCache();
  expect(m.app.commandLine.appendSwitch.mock.calls).toEqual([["disk-cache-size", "134217728"]]);
  expect(m.profile.clearCache).not.toHaveBeenCalled();
});

it("leaves development sizing and the dev/formal shared profile untouched", async () => {
  m.app.isPackaged = false;
  configureBrowserHttpCache();
  await expect(readBrowserHttpCache()).rejects.toThrow();
  await expect(clearBrowserHttpCache()).rejects.toThrow();
  expect(m.app.commandLine.appendSwitch).not.toHaveBeenCalled();
  expect(m.profile.getCacheSize).not.toHaveBeenCalled();
  expect(m.profile.clearCache).not.toHaveBeenCalled();
});

it("reports engine accounting, including a refilled cache after a user clear", async () => {
  m.profile.getCacheSize.mockResolvedValueOnce(143000000).mockResolvedValueOnce(29);
  expect(await readBrowserHttpCache()).toEqual({ bytes: 143000000, budgetBytes: 134217728 });
  expect(m.profile.clearCache).not.toHaveBeenCalled();
  expect(await clearBrowserHttpCache()).toEqual({ bytes: 29, budgetBytes: 134217728 });
  expect(m.profile.clearCache).toHaveBeenCalledOnce();
  expect(m.profile.clearStorageData).not.toHaveBeenCalled();
});

it("does not report a clear or a size as successful when the native session fails", async () => {
  m.profile.clearCache.mockRejectedValueOnce(new Error("busy"));
  await expect(clearBrowserHttpCache()).rejects.toThrow("busy");
  expect(m.profile.getCacheSize).not.toHaveBeenCalled();
  m.profile.getCacheSize.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(-1);
  await expect(readBrowserHttpCache()).rejects.toThrow("unavailable");
  await expect(readBrowserHttpCache()).rejects.toThrow();
});
