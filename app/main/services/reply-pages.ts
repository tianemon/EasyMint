import { createHash } from "node:crypto";
import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import type { AssetVersion } from "../../shared/chat-assets";
import { assetRef } from "../../shared/chat-assets";
import {
  pageCallId,
  replyFileLinks,
  replyParts,
  visualMarker,
  type PagePlacement,
} from "../../shared/reply-parts";
import { responsePhase } from "../../shared/response-phase";
import { htmlDelivery } from "./chat-html";
import { fileIdentity, publishAsset, type AssetProject } from "./chat-asset-store";
import { resolveAssetFile } from "./chat-asset-files";
import type { ReplyFileWrites } from "./reply-file-writes";
import { pathHitsAny, protectedControlPaths } from "./permission/access-policy";

interface PageMessage {
  content?: unknown;
  stopReason?: string;
}
function messageSegments(message: PageMessage): string[] {
  if (!Array.isArray(message.content) || ["aborted", "error"].includes(message.stopReason ?? ""))
    return [];
  const segments: string[] = [];
  let previousText = false,
    previousPhase: string | undefined;
  for (const block of message.content) {
    const phase = responsePhase(block?.textSignature);
    if (block?.type !== "text" || typeof block.text !== "string" || phase === "commentary") {
      previousText = false;
      continue;
    }
    if (previousText && phase === previousPhase) segments[segments.length - 1] += block.text;
    else segments.push(block.text);
    previousText = true;
    previousPhase = phase;
  }
  return segments;
}

export function messagePages(message: PageMessage) {
  return messageSegments(message).flatMap((text) =>
    text.includes(visualMarker) || text.includes("em-preview")
      ? replyParts(text).filter((p) => p.slot !== undefined)
      : [],
  );
}

interface FileCapture {
  writes: ReplyFileWrites;
  writable: () => boolean;
}

interface LinkedOutput {
  file: string;
  title: string;
  paths: string[];
  identity: string;
}

/** Rendered preview references are snapshotted even for an existing file.
 * A normal file link enters the catalogue when this run produced its bytes. */
export async function captureReplyPages(
  project: AssetProject,
  sessionId: string,
  entryId: string,
  message: PageMessage,
  check: () => Promise<void>,
  files?: FileCapture,
) {
  const pages = messagePages(message);
  const linked = new Map<string, LinkedOutput>();
  const links =
    files?.writes.produced && files.writable() ? messageSegments(message).flatMap(replyFileLinks) : [];
  const root = links.length ? await realpath(project.path) : project.path;

  const assertProjectFile = (file: string) => {
    if (pathHitsAny(file, protectedControlPaths(project.path), project.path))
      throw new Error("File is outside allowed project content");
  };
  const resolve = async (input: string) => {
    const { file, inside } = await resolveAssetFile(project.path, input);
    if (!inside) throw new Error("Deliver a file inside this project");
    assertProjectFile(file);
    return file;
  };
  const candidate = async (file: string, title: string): Promise<LinkedOutput | undefined> => {
    if (!files?.writable()) return;
    const info = await stat(file);
    const relative = path.relative(root, file);
    if (!files.writes.proves(file, info) || files.writes.alreadyPublished(relative, info)) return;
    return { file, title, paths: [], identity: fileIdentity(info) };
  };
  for (const link of links) {
    try {
      const file = await resolve(link.path);
      const output = linked.get(file) ?? (await candidate(file, link.title));
      if (!output) continue;
      if (!output.paths.includes(link.path)) output.paths.push(link.path);
      linked.set(file, output);
    } catch {
      /* A reference can point to a missing or external file. */
    }
  }

  const publishReference = async (output: LinkedOutput, callId: string) => {
    const stamp = await publishAsset(
      project,
      { sessionId, entryId, callId },
      {
        path: output.file,
        title: output.title,
        replyLinks: output.paths,
        referenceOnly: true,
      },
      async (file) => {
        await check();
        if (!files?.writable()) throw new Error("Read-only session");
        if (file && (file !== output.file || fileIdentity(await stat(file)) !== output.identity))
          throw new Error("Source changed after the reply");
        if (file) assertProjectFile(file);
      },
    );
    files?.writes.markPublished(stamp);
  };

  let captured = 0;
  for (const [slot, page] of pages.entries()) {
    if (!page.reference) continue;
    const ref = page.reference;
    try {
      const file = await resolve(ref.path);
      await publishAsset(
        project,
        { sessionId, entryId, callId: pageCallId(slot) },
        { path: file, title: ref.title || linked.get(file)?.title, inlineOnly: true },
        async (resolved) => {
          await check();
          if (resolved) assertProjectFile(resolved);
        },
        (file) => htmlDelivery(file, true),
      );
      captured++;
    } catch (error) {
      console.warn("[chat-assets] Cannot capture reply page", entryId, slot, (error as Error).message);
    }
  }
  for (const output of linked.values()) {
    const key = createHash("sha256").update(path.relative(root, output.file)).digest("hex");
    try {
      await publishReference(output, "reply-file/" + key);
      captured++;
    } catch (error) {
      console.warn("[chat-assets] Cannot capture linked output", entryId, (error as Error).message);
    }
  }
  return captured;
}

/** The trusted renderer supplies a placement, but its persistent state is scoped
 * to a genuine occurrence of this version in this session. */
export async function isPagePlacement(project: AssetProject, at: PagePlacement, stamp: AssetVersion) {
  if (stamp.kind !== "page" || stamp.currentFile || !(stamp.inlineOnly || stamp.display === "inline"))
    return false;
  if (
    stamp.sessionId === at.sessionId &&
    stamp.entryId === at.entryId &&
    (stamp.callId === pageCallId(at.slot) || (at.slot === -1 && !stamp.callId.startsWith("reply-page/")))
  )
    return true;
  if (at.slot < 0) return false;
  const { getSessionMessages } = await import("./session-service");
  const entry = (await getSessionMessages(at.sessionId, project.path)).find(
    (m) => m.uuid === at.entryId && m.type === "assistant",
  );
  const page = entry && messagePages(entry.message as PageMessage)[at.slot];
  const target = page?.type === "code" && assetRef(page.content.split("\n", 1)[0]?.trim() || "");
  return !!target && target.assetId === stamp.assetId && target.version === stamp.version;
}
