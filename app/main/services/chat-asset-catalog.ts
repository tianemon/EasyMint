import {
  assetSourceKey,
  assetVersions,
  listAssets,
  readVersion,
  type AssetProject,
} from "./chat-asset-store";
import { listLegacyImages } from "./legacy-chat-assets";

/** Both the model and desktop lists see the same delivery evidence, including older image results. */
export async function projectDeliveries(project: AssetProject, sessionId?: string) {
  const [recorded, legacy] = await Promise.all([
    listAssets(project, sessionId),
    listLegacyImages(project, sessionId),
  ]);
  const ids = new Set(recorded.map((record) => record.assetId));
  const livePaths = new Set(
    recorded.filter((v) => v.referenceOnly).map((v) => assetSourceKey(v.sourcePath)),
  );
  return [
    ...recorded,
    ...legacy.filter((v) => !ids.has(v.assetId) && !livePaths.has(assetSourceKey(v.sourcePath))),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export async function projectAssetHistory(project: AssetProject, id: string) {
  const history = await assetVersions(project, id);
  return history.length ? history : (await listLegacyImages(project)).filter((v) => v.assetId === id);
}
export async function projectAssetVersion(project: AssetProject, id: string, version: number) {
  try {
    return await readVersion(project, id, version);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT" || version !== 1) throw e;
    const legacy = (await listLegacyImages(project)).find((v) => v.assetId === id);
    if (!legacy) throw new Error("Unknown asset version");
    return legacy;
  }
}
