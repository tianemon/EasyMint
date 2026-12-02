import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { AssetVersion } from "../../shared/chat-assets";
import { resolveAssetFile } from "./chat-asset-files";
import {
  assetSourceKey,
  assetVersions,
  deliveryId,
  fileIdentity,
  listAssets,
  publishAsset,
  type AssetProject,
} from "./chat-asset-store";
import { htmlDelivery } from "./chat-html";
import { saveDiagramPreview } from "./chat-diagram";

/** Freezing bytes is an explicit desktop action on a recorded delivery. */
export async function archiveCurrentAsset(
  project: AssetProject,
  stamp: AssetVersion,
  check: (file: string) => void | Promise<void>,
) {
  if (stamp.inlineOnly) throw new Error("Select a file delivery to archive");
  const { file, inside } = await resolveAssetFile(project.path, stamp.sourcePath);
  if (!inside) throw new Error("File is unavailable");
  await check(file);

  const sourceKey = assetSourceKey(path.relative(await realpath(project.path), file));
  const id = stamp.currentFile
    ? deliveryId({ sessionId: project.id, entryId: "file-archive", callId: sourceKey })
    : stamp.assetId;
  const latest = (await assetVersions(project, id))[0];
  if (!stamp.currentFile && latest?.version !== stamp.version)
    throw new Error("Asset version changed; select the latest version");

  const identity = fileIdentity(await stat(file));
  if (latest?.sourceIdentity === identity) {
    await check(file);
    return latest;
  }
  const origin =
    stamp.sourceIdentity === identity
      ? stamp
      : ((await listAssets(project)).find(
          (v) =>
            v.currentFile && v.sourceIdentity === identity && assetSourceKey(v.sourcePath) === sourceKey,
        ) ?? stamp);
  const callId = "file-archive/" + createHash("sha256").update(identity).digest("hex");
  return publishAsset(
    project,
    { sessionId: origin.sessionId, entryId: origin.entryId, callId },
    {
      path: file,
      title: stamp.title,
      ...(latest ? { assetId: id, baseVersion: latest.version } : { initialAssetId: id }),
    },
    async (resolved = file) => {
      await check(resolved);
      if (resolved !== file || fileIdentity(await stat(file)) !== identity)
        throw new Error("Source changed during delivery");
    },
    stamp.kind === "diagram"
      ? saveDiagramPreview
      : stamp.kind === "page"
        ? (file) => htmlDelivery(file, true)
        : undefined,
  );
}
