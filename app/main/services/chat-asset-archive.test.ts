import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archiveCurrentAsset } from "./chat-asset-archive";
import { projectDeliveries } from "./chat-asset-catalog";
import {
  assetVersions,
  listAssets,
  publishAsset,
  snapshotFile,
  type AssetProject,
} from "./chat-asset-store";
import { listLegacyImages } from "./legacy-chat-assets";

vi.mock("./legacy-chat-assets", () => ({ listLegacyImages: vi.fn(async () => []) }));
let project: AssetProject;
const check = async () => {};
beforeEach(async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "em-archive-")));
  vi.stubEnv("EASYMINT_HOME", path.join(root, "state"));
  project = { id: "test", path: root };
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(project.path, { recursive: true, force: true });
});
const deliver = (filename: string, entryId: string) =>
  publishAsset(
    project,
    { sessionId: "source", entryId, callId: "reply-file/file" },
    { path: filename, referenceOnly: true },
    check,
  );

it("freezes a file on request, groups later freezes and keeps historical bytes", async () => {
  const filename = "draft.md";
  await fs.writeFile(path.join(project.path, filename), "# First");
  const first = await deliver(filename, "first");
  await expect(snapshotFile(project, first)).rejects.toMatchObject({ code: "ENOENT" });
  const v1 = await archiveCurrentAsset(project, first, check);
  expect(v1).toMatchObject({ version: 1, entryId: "first" });
  expect(await archiveCurrentAsset(project, first, check)).toEqual(v1);
  await fs.writeFile(path.join(project.path, filename), "# Second");
  const second = await deliver(filename, "second");
  const v2 = await archiveCurrentAsset(project, v1, check);
  expect(v2).toMatchObject({ version: 2, entryId: "second", assetId: v1.assetId });
  expect(await archiveCurrentAsset(project, second, check)).toEqual(v2);
  await expect(archiveCurrentAsset(project, v1, check)).rejects.toThrow("Asset version changed");
  expect((await assetVersions(project, v1.assetId)).map((v) => v.version)).toEqual([2, 1]);
  expect(await fs.readFile(await snapshotFile(project, v1), "utf8")).toBe("# First");
  expect(await fs.readFile(await snapshotFile(project, v2), "utf8")).toBe("# Second");
});

it("leaves dependent HTML accessible at its current path without calling it a frozen page", async () => {
  await fs.writeFile(path.join(project.path, "page.html"), '<img srcset="./wide.png 2x">');
  const current = await deliver("page.html", "html");
  await expect(archiveCurrentAsset(project, current, check)).rejects.toThrow("needs other files");
  expect(await listAssets(project)).toEqual([current]);
});

it("does not reintroduce a superseded current-file row through legacy generated-image discovery", async () => {
  await fs.writeFile(path.join(project.path, "image.png"), "image bytes");
  const older = await deliver("image.png", "older");
  const newer = await deliver("image.png", "newer");
  vi.mocked(listLegacyImages).mockResolvedValueOnce(
    [older, newer].map((record) => ({ ...record, referenceOnly: undefined })),
  );
  const outputs = await projectDeliveries(project);
  expect(outputs).toHaveLength(1);
  expect(outputs[0]).toMatchObject({ sourcePath: "image.png", referenceOnly: true });
});
