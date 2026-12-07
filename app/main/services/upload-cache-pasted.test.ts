import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

it("keeps historical pasted text when cleaning the old upload cache", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-paste-cache-"));
  try {
    vi.stubEnv("EASYMINT_HOME", root);
    vi.resetModules();
    const dir = path.join(root, "uploads"); mkdirSync(dir, { recursive: true });
    const legacy = "pasted-text-11111111-1111-4111-8111-111111111111.txt";
    writeFileSync(path.join(dir, legacy), "旧粘贴内容");
    writeFileSync(path.join(dir, "old-upload.txt"), "普通缓存");
    const clock = vi.spyOn(Date, "now").mockReturnValue(new Date("2026-01-01T00:00:00Z").getTime());
    const { trackUpload, autoClean, cleanFiles, cleanAll, getUploadStats } = await import("./upload-cache");
    const { pastedTextStore } = await import("./pasted-text");
    const current = await pastedTextStore().save("新的对话内容");
    expect(path.dirname(current.path)).toBe(path.join(root, "pasted-text"));
    trackUpload(legacy, 15); trackUpload("old-upload.txt", 12);
    expect(getUploadStats().files.map(file => file.name)).toEqual(["old-upload.txt"]);
    clock.mockReturnValue(new Date("2026-03-03T00:00:00Z").getTime());
    expect(autoClean()).toBe(1);
    expect(existsSync(path.join(dir, legacy))).toBe(true);
    expect(existsSync(path.join(dir, "old-upload.txt"))).toBe(false);
    expect(cleanFiles([legacy])).toBe(0);
    expect(cleanAll()).toBe(0);
    expect(existsSync(path.join(dir, legacy))).toBe(true);
    expect(await pastedTextStore().readAll(current.id)).toBe("新的对话内容");
  } finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); rmSync(root, { recursive: true, force: true }); }
});
