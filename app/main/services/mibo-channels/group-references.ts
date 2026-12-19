import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { groupReferenceLimits, validGroupReference, type GroupReference } from "../../../shared/mibo-group-resources";
import type { GroupRef } from "./history";
import type { ChannelStore } from "./storage";

// A manager supplies text, never a host path, URL or project selector. The file name is a citation only.
function withReferences<T>(store: ChannelStore, create: boolean, action: (db: DatabaseSync) => T) {
  const path = store.resourcesPath(create, "references");
  if (!path) return;
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS group_references (
        id TEXT PRIMARY KEY, channel TEXT NOT NULL, account TEXT NOT NULL, group_id TEXT NOT NULL,
        name TEXT NOT NULL, body TEXT NOT NULL, bytes INTEGER NOT NULL,
        UNIQUE (channel,account,group_id,name)
      )`);
    return action(db);
  } finally { db.close(); }
}
const scope = "channel=? AND account=? AND group_id=?";
const args = ({ channel, account, groupId }: GroupRef) => [channel, account, groupId];

export function groupReferenceIds(store: ChannelStore, channel: string, account: string): string[] {
  return withReferences(store, false, db => db.prepare(
    "SELECT DISTINCT group_id FROM group_references WHERE channel=? AND account=?"
  ).all(channel, account).map(row => String(row.group_id))) ?? [];
}

export function listGroupReferences(store: ChannelStore, ref: GroupRef): GroupReference[] {
  return withReferences(store, false, db => db.prepare(
    `SELECT id,name,bytes FROM group_references WHERE ${scope} ORDER BY rowid DESC`
  ).all(...args(ref)) as unknown as GroupReference[]) ?? [];
}

export function uploadGroupReference(store: ChannelStore, ref: GroupRef, name: string, text: string) {
  if (!validGroupReference(name, text)) throw new Error("文档名称、格式或大小不符合要求");
  const added = withReferences(store, true, db => db.prepare(`
    INSERT OR IGNORE INTO group_references(id,channel,account,group_id,name,body,bytes)
    SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM group_references WHERE ${scope}) < ?
  `).run(randomUUID(), ...args(ref), name, text, Buffer.byteLength(text), ...args(ref), groupReferenceLimits.files).changes);
  if (!added) throw new Error("文档同名或已达本群数量上限");
}

export function deleteGroupReference(store: ChannelStore, ref: GroupRef, id: string) {
  const removed = withReferences(store, false, db => db.prepare(
    `DELETE FROM group_references WHERE ${scope} AND id=?`
  ).run(...args(ref), id).changes);
  if (!removed) throw new Error("该群没有此文档");
}

// Query terms plus adjacent Han pairs allow natural Chinese questions without a word dictionary.
// Overlapping windows keep a question and its answer together even in long Markdown paragraphs.
export function searchGroupReferences(store: ChannelStore, ref: GroupRef, query: string) {
  const phrase = query.trim().toLowerCase();
  if (!phrase || phrase.length > 256) return [];
  const terms = new Set(phrase.match(/[\p{L}\p{N}]+/gu));
  for (const run of phrase.match(/\p{Script=Han}{3,}/gu) ?? []) {
    const chars = [...run];
    for (let i = 1; i < chars.length; i++) terms.add(chars[i - 1] + chars[i]);
  }
  if (!terms.size) return [];
  const keywords = [...terms].slice(0, 24);
  return withReferences(store, false, db => {
    const hits: { name: string; excerpt: string; score: number; start: number }[] = [];
    for (const row of db.prepare(`SELECT name,body FROM group_references WHERE ${scope} ORDER BY rowid DESC`).iterate(...args(ref))) {
      const body = String(row.body);
      for (let start = 0; start < body.length; start += 360) {
        const excerpt = body.slice(start, start + 520).replace(/\p{Cs}/gu, "").trim();
        const window = excerpt.toLowerCase();
        let score = window.includes(phrase) ? 50 : 0;
        for (const term of keywords) if (window.includes(term)) score += Math.min(term.length, 12);
        if (score) hits.push({ name: String(row.name), excerpt, score, start });
        if (start + 520 >= body.length) break;
      }
    }
    const chosen: typeof hits = [];
    for (const hit of hits.sort((a, b) => b.score - a.score)) {
      if (chosen.some(other => other.name === hit.name && Math.abs(other.start - hit.start) < 520)) continue;
      chosen.push(hit);
      if (chosen.length === 4) break;
    }
    return chosen.map(({ name, excerpt }) => ({ name, excerpt }));
  }) ?? [];
}
