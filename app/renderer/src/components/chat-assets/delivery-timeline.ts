import { useEffect, useState } from "react";
import { assetRef } from "@shared/chat-assets";
import type { AssetVersion } from "@shared/chat-assets";
import { replyParts } from "@shared/reply-parts";
import { messageFileCards } from "../../lib/chat-markdown";
import type { ChatMessage } from "../chat-utils";
import type { StreamEntry } from "../StreamPanel";
import type { TurnPresentation } from "../chat-turn-presentation";

export function useDeliveryTimeline(root: string, sid: string, active: boolean) {
  const [snapshot, setSnapshot] = useState<{
    root: string;
    sid: string;
    versions: AssetVersion[];
  } | null>(null);
  useEffect(() => {
    setSnapshot(null);
    if (!active || !root || !sid || sid.startsWith("__new_") || !window.electronAPI?.assets) return;
    let request = 0;
    const reload = async () => {
      const seq = ++request;
      try {
        const rows = await window.electronAPI.assets.timeline(root, sid);
        if (request === seq) setSnapshot({ root, sid, versions: rows });
      } catch (e) {
        if (request === seq) {
          console.warn("[assets] Cannot read delivery timeline", e);
          setSnapshot({ root, sid, versions: [] });
        }
      }
    };
    void reload();
    const off = window.electronAPI.assets.onChange((p) => {
      if (root === p) void reload();
    });
    return () => {
      request++;
      off();
    };
  }, [root, sid, active]);
  return snapshot?.root === root && snapshot.sid === sid ? snapshot.versions : null;
}
/** Rebuild cards only from messages still reachable on the selected branch. An explicit marker wins. */
function renderedAssetReferences(groups: StreamEntry[][]) {
  const keys = new Set<string>();
  for (const entries of groups) {
    const text = entries
      .flatMap((e) => (e.kind === "text" && e.phase !== "commentary" ? [e.text] : []))
      .join("\n");
    for (const { target } of messageFileCards(text))
      if ("assetId" in target) keys.add(target.assetId + "/" + target.version);
    if (!text.includes("em-preview")) continue;
    for (const part of replyParts(text)) {
      if (part.type !== "code" || !part.closed || part.lang !== "em-preview") continue;
      const ref = assetRef(part.content.split("\n", 1)[0]?.trim() || "");
      if (ref) keys.add(ref.assetId + "/" + ref.version);
    }
  }
  return keys;
}

export function deliveryRows(
  messages: ChatMessage[],
  turns: Map<number, TurnPresentation>,
  versions: AssetVersion[],
) {
  const result = new Map<number, AssetVersion[]>();
  if (!versions.length) return result;
  const byCall = new Map<string, AssetVersion[]>();
  const byEntry = new Map<string, AssetVersion[]>();
  const displayed = new Map<number, Set<string>>();
  for (const version of versions) {
    if (version.callId.startsWith("reply-file/")) {
      const rows = byEntry.get(version.entryId) ?? [];
      rows.push(version);
      byEntry.set(version.entryId, rows);
      continue;
    }
    const owners = byCall.get(version.callId) ?? [];
    owners.push(version);
    byCall.set(version.callId, owners);
  }
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    const records = msg.role === "ai" && msg.entryId ? byEntry.get(msg.entryId) : undefined;
    if (records && !turns.get(i)?.active) result.set(i, [...(result.get(i) ?? []), ...records]);
    for (const entry of msg.entries ?? []) {
      if (entry.kind !== "tool_use" || !entry.id) continue;
      // The generated image is already an interactive canvas in its own message row.
      if (entry.name === "generate_image" && msg.entries?.some(e =>
        e.kind === "tool_result" && e.toolUseId === entry.id && (e.imagePath || e.imagePaths?.length))) continue;
      const owners = byCall.get(entry.id);
      const version = msg.entryId
        ? owners?.find((v) => v.entryId === msg.entryId)
        : owners?.length === 1
          ? owners[0]
          : undefined;
      if (!version) continue;
      const turn = turns.get(i);
      if (turn?.active) continue;
      const index = turn?.first ?? i;
      let references = displayed.get(index);
      if (!references) {
        const groups = turn?.finalEntries.size
          ? [...turn.finalEntries.values()]
          : (turn?.indices ?? [i]).map((idx) => messages[idx]?.entries ?? []);
        references = renderedAssetReferences(groups);
        displayed.set(index, references);
      }
      if (references.has(version.assetId + "/" + version.version)) continue;
      const finals = turn && Array.from(turn.finalEntries.keys());
      const row = finals?.at(-1) ?? turn?.first ?? i;
      const records = result.get(row) ?? [];
      if (!records.some((v) => v.assetId === version.assetId && v.version === version.version))
        records.push(version);
      result.set(row, records);
    }
  }
  return result;
}
