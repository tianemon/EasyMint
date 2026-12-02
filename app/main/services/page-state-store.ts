import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AssetVersion } from "../../shared/chat-assets";
import type { PagePlacement } from "../../shared/reply-parts";
import { parsePageState } from "../../shared/page-state";
import { chatAssetDirectory, type AssetProject } from "./chat-asset-store";

export function pageStateFile(
  project: AssetProject,
  at: PagePlacement,
  stamp: Pick<AssetVersion, "assetId" | "version">,
) {
  const key = createHash("sha256")
    .update(JSON.stringify([at.sessionId, at.entryId, at.slot, stamp.assetId, stamp.version]))
    .digest("hex");
  return path.join(chatAssetDirectory(project), "page-state", key + ".json");
}
const pending = new Map<string, Promise<void>>();
export function savePageState(file: string, raw: string): Promise<void> {
  parsePageState(raw);
  const previous = pending.get(file);
  const save = (previous ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = file + "." + randomUUID();
      try {
        await writeFile(tmp, raw, { mode: 0o600 });
        await rename(tmp, file);
      } finally {
        await rm(tmp, { force: true });
      }
    });
  pending.set(file, save);
  return save.finally(() => {
    if (pending.get(file) === save) pending.delete(file);
  });
}
export async function readPageState(file: string) {
  await pending.get(file)?.catch(() => {});
  try {
    return parsePageState(await readFile(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
