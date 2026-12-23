import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { deliveryId, fileIdentity, readVersion, type AssetProject } from "./chat-asset-store";
import { resolveAssetFile } from "./chat-asset-files";
import { getSessionMessages } from "./session-service";

// Resolve only a generated image in the current branch. The phone never supplies
// a filesystem path, and changed/replaced originals must not become downloads.
export async function generatedImagePreviews(
  project: AssetProject,
  sessionId: string,
  callId: string,
  stillOpen: () => boolean,
) {
  const messages = await getSessionMessages(sessionId, project.path);
  const entry = messages
    .slice()
    .reverse()
    .find((row) => {
      if (row.type !== "assistant") return false;
      const blocks = (row.message as { content?: unknown }).content;
      return (
        Array.isArray(blocks) &&
        blocks.some((b) => b?.type === "tool_use" && b.name === "generate_image" && b.id === callId)
      );
    });
  if (!entry) throw new Error("没有找到当前会话的生图记录");
  const images: string[] = [];
  for (let i = 0; i < 10; i++) {
    const id = i ? callId + "-" + (i + 1) : callId;
    const key = deliveryId({ sessionId, entryId: entry.uuid, callId: id });
    const stamp = await readVersion(project, key, 1).catch((error) => {
      if (i > 0 && error.code === "ENOENT") return undefined;
      throw new Error("生图文件不可用");
    });
    if (!stamp) break;
    if (
      !stillOpen() ||
      stamp.kind !== "image" ||
      !stamp.referenceOnly ||
      stamp.callId !== id ||
      stamp.sessionId !== sessionId ||
      stamp.entryId !== entry.uuid ||
      !/\.(png|jpe?g|webp|gif)$/i.test(stamp.filename)
    )
      throw new Error("生图记录已变化");
    const { file, inside } = await resolveAssetFile(project.path, stamp.sourcePath);
    if (!inside) throw new Error("图片不在当前项目内");
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let bytes: Buffer;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 30 * 1024 * 1024 || fileIdentity(info) !== stamp.sourceIdentity)
        throw new Error("生图文件已变化");
      bytes = await handle.readFile();
      if (fileIdentity(await handle.stat()) !== stamp.sourceIdentity) throw new Error("生图文件已变化");
    } finally {
      await handle.close();
    }
    if (!stillOpen()) throw new Error("项目已关闭");
    const { loadImage, createCanvas } = await import("@napi-rs/canvas");
    const image = await loadImage(bytes);
    const scale = Math.min(1, 960 / Math.max(image.width, image.height));
    const canvas = createCanvas(
      Math.max(1, Math.round(image.width * scale)),
      Math.max(1, Math.round(image.height * scale)),
    );
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const preview = await canvas.encode("webp", 90);
    images.push("data:image/webp;base64," + preview.toString("base64"));
  }
  if (!stillOpen()) throw new Error("项目已关闭");
  return images;
}
