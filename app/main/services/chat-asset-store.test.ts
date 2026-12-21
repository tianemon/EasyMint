import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  assetVersions,
  listAssets,
  publishAsset,
  readVersion,
  snapshotFile,
  externalVersionFile,
  chatAssetDirectory,
  grantFileAccess,
  hasFileGrant,
  type AssetProject,
} from "./chat-asset-store";
import { resolveAssetFile } from "./chat-asset-files";

let temp: string, project: AssetProject;
const origin = { sessionId: "A", entryId: "assistant-one", callId: "publish-one" };
const check = async () => {};
beforeEach(async () => {
  temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "em-delivery-test-")));
  vi.stubEnv("EASYMINT_HOME", path.join(temp, "state"));
  project = { id: "project-A", path: path.join(temp, "project") };
  await fs.mkdir(project.path);
  await fs.writeFile(path.join(project.path, "draft.html"), "first");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(temp, { recursive: true, force: true });
});
describe("project deliveries", () => {
  it("keeps unrelated deliveries available when one old metadata file is damaged", async () => {
    const a = await publishAsset(project, origin, { path: "draft.html" }, check);
    const b = await publishAsset(project, { ...origin, callId: "other" }, { path: "draft.html" }, check);
    await fs.writeFile(path.join(chatAssetDirectory(project), a.assetId, "1", "record.json"), "{");
    expect((await listAssets(project)).map((v) => v.assetId)).toEqual([b.assetId]);
  });
  it("opens an unchanged original and protects the historic snapshot from native editor saves", async () => {
    const v = await publishAsset(project, origin, { path: "draft.html" }, check);
    const bytes = await snapshotFile(project, v),
      original = path.join(project.path, "draft.html");
    expect(await externalVersionFile(project, v, bytes)).toBe(original);
    await fs.writeFile(original, "newer version");
    const view = await externalVersionFile(project, v, bytes);
    expect(path.basename(view)).toBe("draft.html");
    expect(await fs.readFile(view, "utf8")).toBe("first");
    await fs.writeFile(view, "my native edit");
    const fresh = await externalVersionFile(project, v, bytes);
    try {
      expect(await fs.readFile(bytes, "utf8")).toBe("first");
      expect(await fs.readFile(view, "utf8")).toBe("my native edit");
      expect(fresh).not.toBe(view);
      expect(await fs.readFile(fresh, "utf8")).toBe("first");
    } finally {
      await fs.rm(path.dirname(view), { recursive: true, force: true });
      await fs.rm(path.dirname(fresh), { recursive: true, force: true });
    }
  });
  it("reuses an unmodified owned copy after restart and deduplicates concurrent opens", async () => {
    const v = await publishAsset(project, origin, { path: "draft.html" }, check);
    const bytes = await snapshotFile(project, v);
    await fs.writeFile(path.join(project.path, "draft.html"), "newer version");
    const [a, b] = await Promise.all([externalVersionFile(project, v, bytes), externalVersionFile(project, v, bytes)]);
    expect(a).toBe(b);
    expect(a).toContain(path.join("state", "delivery-views"));
    vi.resetModules();
    const restarted = await import("./chat-asset-store");
    expect(await restarted.externalVersionFile(project, v, bytes)).toBe(a);
    await fs.unlink(path.join(path.dirname(path.dirname(a)), "latest.json"));
    expect(await restarted.externalVersionFile(project, v, bytes)).not.toBe(a);
    expect(await fs.readFile(a, "utf8")).toBe("first");
  });
  it("accepts the same provider call id on a different durable assistant message", async () => {
    const a = await publishAsset(project, origin, { path: "draft.html" }, check);
    const b = await publishAsset(
      project,
      { ...origin, entryId: "later-entry" },
      { path: "draft.html" },
      check,
    );
    expect(a.assetId).not.toBe(b.assetId);
    expect(await listAssets(project)).toHaveLength(2);
  });
  it("pins content, scopes a session to its own version, and resumes from disk after relocation", async () => {
    const first = await publishAsset(project, origin, { path: "draft.html" }, check);
    await fs.writeFile(path.join(project.path, "draft.html"), "second");
    const next = await publishAsset(
      project,
      { sessionId: "B", entryId: "reply-two", callId: "second" },
      { path: "draft.html", assetId: first.assetId, baseVersion: 1 },
      check,
    );
    expect(next.version).toBe(2);
    expect((await listAssets(project)).map((v) => v.version)).toEqual([2]);
    expect((await listAssets(project, "A")).map((v) => v.version)).toEqual([1]);
    expect(await publishAsset(project, origin, { path: "draft.html" }, check)).toEqual(first);
    await fs.rename(project.path, path.join(temp, "renamed"));
    const moved = { ...project, path: path.join(temp, "renamed") };
    await fs.unlink(path.join(moved.path, "draft.html"));
    expect(
      await fs.readFile(await snapshotFile(moved, await readVersion(moved, first.assetId, 1)), "utf8"),
    ).toBe("first");
    expect(await listAssets({ ...moved, id: "project-B" })).toEqual([]);
  });
  it("rejects an invalid revision or cancellation without changing the last good version", async () => {
    const a = await publishAsset(project, origin, { path: "draft.html" }, check);
    const input = { path: "draft.html", assetId: a.assetId, baseVersion: 1 };
    const b = { ...origin, callId: "revision" };
    await expect(
      publishAsset(project, b, input, check, async () => {
        throw Error("invalid diagram");
      }),
    ).rejects.toThrow("invalid diagram");
    let checks = 0;
    await expect(
      publishAsset(project, b, input, async () => {
        if (++checks === 2) throw Error("canceled");
      }),
    ).rejects.toThrow("canceled");
    await expect(publishAsset(project, b, { ...input, baseVersion: 9 }, check)).rejects.toThrow(
      "version changed",
    );
    expect(await assetVersions(project, a.assetId)).toEqual([a]);
  });
  it("commits one winner when two different calls revise the same base", async () => {
    const a = await publishAsset(project, origin, { path: "draft.html" }, check);
    let entered = 0,
      release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const validate = async () => {
      if (++entered === 2) release();
      await gate;
    };
    const result = await Promise.allSettled(
      ["B", "C"].map((id) =>
        publishAsset(
          project,
          { sessionId: id, callId: id, entryId: id },
          { path: "draft.html", assetId: a.assetId, baseVersion: 1 },
          check,
          validate,
        ),
      ),
    );
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await assetVersions(project, a.assetId)).map((v) => v.version)).toEqual([2, 1]);
  });
  it("keeps a message-only example on its timeline and resolves physical file boundaries", async () => {
    const display = await publishAsset(project, origin, { path: "draft.html", inlineOnly: true }, check);
    expect(await listAssets(project)).toEqual([]);
    expect(await listAssets(project, "A", true)).toEqual([display]);
    const unrelated = path.join(temp, "outside.html");
    await fs.writeFile(unrelated, "outside");
    await fs.symlink(unrelated, path.join(project.path, "linked.html"));
    expect((await resolveAssetFile(project.path, "linked.html")).inside).toBe(false);
    await grantFileAccess(project, unrelated);
    expect(await hasFileGrant(project, unrelated)).toBe(true);
    expect(await hasFileGrant({ ...project, id: "other" }, unrelated)).toBe(false);
    await expect(
      publishAsset(project, { ...origin, callId: "outside" }, { path: "linked.html" }, check),
    ).rejects.toThrow("inside this project");
  });
});
