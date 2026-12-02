import path from "node:path";
import { stat, readdir } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { getPiSessionDir, ensureSessionManagerClass } from "./pi-session-dir";
import { currentBranchEntries } from "./session-service";
import { assetFormat, type AssetVersion } from "../../shared/chat-assets";
import { deliveryId, type AssetProject } from "./chat-asset-store";
import { isWithin } from "./permission/access-policy";

interface HistoryEntry {
  id: string;
  type: string;
  timestamp?: string;
  message?: {
    role: string;
    content?: unknown;
    toolName?: string;
    toolCallId?: string;
    isError?: boolean;
    details?: { generatedImagePath?: unknown };
  };
}
const cache = new Map<string, { mtime: number; size: number; items: AssetVersion[] }>();
export function legacyImages(
  project: AssetProject,
  sessionId: string,
  entries: HistoryEntry[],
): AssetVersion[] {
  const calls = new Map<string, string>(),
    images: AssetVersion[] = [];
  for (const entry of entries) {
    const msg = entry.message;
    if (entry.type !== "message" || !msg) continue;
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const b of msg.content)
        if (b?.type === "toolCall" && b.name === "generate_image" && typeof b.id === "string")
          calls.set(b.id, entry.id);
    }
    const file = msg.details?.generatedImagePath,
      callId = msg.toolCallId;
    if (
      msg.role !== "toolResult" ||
      msg.toolName !== "generate_image" ||
      msg.isError ||
      typeof file !== "string" ||
      !callId ||
      !calls.has(callId)
    )
      continue;
    const resolved = path.resolve(project.path, file);
    if (!isWithin(project.path, resolved) || assetFormat(resolved)?.[0] !== "image") continue;
    images.push({
      sessionId,
      entryId: calls.get(callId)!,
      callId,
      assetId: deliveryId({ sessionId, entryId: calls.get(callId)!, callId }),
      version: 1,
      kind: "image",
      title: path.basename(file),
      filename: path.basename(file),
      sourcePath: path.relative(project.path, resolved),
      createdAt: entry.timestamp ?? "",
      inlineOnly: false,
      currentFile: true,
    });
  }
  return images;
}
/** Ordinary sessions need only a streaming marker scan during initial discovery.
 * Materialize a Pi branch only when it contains an image delivery. */
async function containsDelivery(file: string): Promise<boolean> {
  const needle = Buffer.from('"generatedImagePath"');
  let tail = Buffer.alloc(0);
  const stream = createReadStream(file, { highWaterMark: 128 * 1024 });
  try {
    for await (const chunk of stream) {
      const data = Buffer.concat([tail, chunk]);
      if (data.includes(needle)) return true;
      tail = Buffer.from(data.subarray(Math.max(0, data.length - needle.length + 1)));
    }
    return false;
  } finally {
    stream.destroy();
  }
}
export async function listLegacyImages(project: AssetProject, sessionId?: string) {
  const SM = await ensureSessionManagerClass();
  const dir = getPiSessionDir(project.path);
  const files = await readdir(dir, { withFileTypes: true });
  const found: AssetVersion[] = [];
  for (const entry of files) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    // Standard Pi filenames carry the owning session ID. Other imported names are checked by header.
    const namedId = /_([0-9a-f-]{36})\.jsonl$/i.exec(entry.name)?.[1];
    if (sessionId && namedId && sessionId !== namedId) continue;
    const file = path.join(dir, entry.name);
    try {
      const st = await stat(file);
      let hit = cache.get(file);
      if (!hit || hit.mtime !== st.mtimeMs || hit.size !== st.size) {
        let items: AssetVersion[] = [];
        if (await containsDelivery(file)) {
          const mgr = SM.open(file, dir, project.path);
          items = legacyImages(project, mgr.getSessionId(), currentBranchEntries(mgr) as HistoryEntry[]);
        }
        hit = { mtime: st.mtimeMs, size: st.size, items };
        if (cache.size >= 300) cache.delete(cache.keys().next().value!);
        cache.set(file, hit);
      }
      found.push(...hit.items.filter((v) => !sessionId || v.sessionId === sessionId));
    } catch (e) {
      console.warn("[assets] Cannot read previous delivery", entry.name, String(e));
    }
  }
  return found;
}
