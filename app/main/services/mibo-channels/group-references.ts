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

/** Document IDs are scoped again at read time, including after removal or account changes. */
export function readGroupReference(store: ChannelStore, ref: GroupRef, documentId: string) {
  return withReferences(store, false, db => db.prepare(
    `SELECT id AS documentId,name,body AS text FROM group_references WHERE ${scope} AND id=?`
  ).get(...args(ref),documentId) as {documentId:string;name:string;text:string}|undefined);
}

// Keep snippets for discovery. Whole phrases take precedence over partial matches.
export function groupReferencePage(store: ChannelStore, ref: GroupRef, query: string, limit=6,offset=0) {
  const phrase = query.trim().toLowerCase();
  if (!phrase) return {excerpts:[],total:0};
  const terms = new Set(phrase.match(/[\p{L}\p{N}]+/gu));
  for (const run of phrase.match(/\p{Script=Han}{3,}/gu) ?? []) {
    const chars = [...run];
    for (let i = 1; i < chars.length; i++) terms.add(chars[i - 1] + chars[i]);
  }
  return withReferences(store, false, db => {
    const hits: { documentId:string; name:string; excerpt:string; score:number; start:number; exact:boolean }[] = [];
    for (const row of db.prepare(`SELECT id,name,body FROM group_references WHERE ${scope} ORDER BY rowid DESC`).iterate(...args(ref))) {
      const body = String(row.body), lower = body.toLowerCase();
      const documentId=String(row.id),name=String(row.name);
      // Include an exact match even when the phrase crosses a snippet boundary.
      const starts=new Map<number,number>();
      for(let at=0;at<body.length;at+=360){
        starts.set(at,520);
        if(at+520>=body.length)break;
      }
      const width=Math.max(520,phrase.length);
      for(let at=lower.indexOf(phrase);at>=0;at=lower.indexOf(phrase,at+width)){
        starts.set(Math.max(0,at-Math.floor((width-phrase.length)/2)),width);
      }
      for(const [start,size] of starts){
        const excerpt=body.slice(start,start+size).replace(/\p{Cs}/gu,"").trim();
        const window=excerpt.toLowerCase(),exact=window.includes(phrase);
        let score=0;
        for(const term of terms)if(window.includes(term))score+=Math.min(term.length,12);
        if(exact||score)hits.push({documentId,name,excerpt,score,start,exact});
      }
    }
    const chosen: typeof hits = [];
    for(const hit of hits.sort((a,b)=>Number(b.exact)-Number(a.exact)||b.score-a.score)){
      if(chosen.some(other=>other.documentId===hit.documentId&&Math.abs(other.start-hit.start)<520))continue;
      chosen.push(hit);

    }
    const excerpts=chosen.slice(offset,offset+limit).map(({documentId,name,excerpt})=>({documentId,name,excerpt}));
    return {excerpts,total:chosen.length,nextOffset:offset+limit<chosen.length?offset+limit:undefined};
  }) ?? {excerpts:[],total:0};
}

export function searchGroupReferences(store:ChannelStore,ref:GroupRef,query:string,limit?:number){return groupReferencePage(store,ref,query,limit).excerpts;}
