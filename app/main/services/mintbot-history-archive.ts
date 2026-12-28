import { lstatSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { HistoryBound } from "./mintbot-inputs";
import { botDirectory } from "./mintbot-generation";
import type { TimelineLine } from "./mintbot-timeline";

export interface HistoryArchiveStage {
  volumeId: string;
  originalFile: string;
  retainedIds: string[];
}

// Only the Pi-owned portion of the published timeline moves. Never copy input
// prompts, notices, voice transcripts or receipts from their canonical stores.
export interface ArchiveExtras {
  nextPosition: number;
  channelIds?: string[];
  replyCount: number;
  maxOwnerRow: number;
  covered: [string, {owner:string;version:number}[]][];
  reactions: [string, {emoji:string;at:number}][];
  scheduledReactionTimes: number[];
  attachedFileNames: [string,string[]][];
  imageCounts: [string,number][];
}

function archivePath(base:string, generation:string, create=false) {
  const directory=botDirectory(base,generation);
  if (!lstatSync(base).isDirectory()) throw new Error("MiBo 对话目录已被重定向。");
  if (create) mkdirSync(directory,{recursive:true,mode:0o700});
  const stat=lstatSync(directory,{throwIfNoEntry:false});
  if (stat && !stat.isDirectory()) throw new Error("MiBo 归档目录已被重定向。");
  const file=path.join(directory,"history.sqlite");
  for (const suffix of ["","-journal","-wal","-shm"]) {
    const entry=lstatSync(file+suffix,{throwIfNoEntry:false});
    if (entry && (!entry.isFile() || entry.nlink!==1)) throw new Error("MiBo 归档文件已被重定向。");
  }
  return file;
}

export function purgeMintBotHistoryArchive(base:string,generation:string) {
  const file=archivePath(base,generation);
  for (const suffix of ["","-journal","-wal","-shm"]) rmSync(file+suffix,{force:true});
}

const schema=`
  CREATE TABLE IF NOT EXISTS volumes(id TEXT PRIMARY KEY, generation TEXT NOT NULL, session TEXT NOT NULL, extras TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS staged_volumes(id TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS messages(
    volume TEXT NOT NULL, ref TEXT NOT NULL, time INTEGER NOT NULL, position INTEGER NOT NULL,
    owner INTEGER NOT NULL, role TEXT NOT NULL, reply TEXT, final INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(volume,ref)
  );
  CREATE INDEX IF NOT EXISTS history_time ON messages(time,position);
  CREATE INDEX IF NOT EXISTS history_reply ON messages(reply);
  CREATE TABLE IF NOT EXISTS images(volume TEXT NOT NULL, ref TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(volume,ref));
`;

function finishStage(db:DatabaseSync,id:string,activated:boolean) {
  if (!activated) {
    db.prepare("DELETE FROM images WHERE volume=?").run(id);
    db.prepare("DELETE FROM messages WHERE volume=?").run(id);
    db.prepare("DELETE FROM volumes WHERE id=?").run(id);
  }
  db.prepare("DELETE FROM staged_volumes WHERE id=?").run(id);
}

/** The active file's marker is authoritative. An interrupted commit is
 * reconciled at the next stage; never collect an already settled archive. */
export function settleMintBotHistoryStage(base:string,generation:string,session:string,id:string,activated:boolean) {
  const file=archivePath(base,generation);
  if (!lstatSync(file,{throwIfNoEntry:false})) return;
  const db=new DatabaseSync(file);
  try {
    db.exec("BEGIN IMMEDIATE");
    const staged=db.prepare("SELECT 1 FROM volumes JOIN staged_volumes USING(id) WHERE generation=? AND session=? AND id=?")
      .get(generation,session,id);
    if (staged) finishStage(db,id,activated);
    db.exec("COMMIT");
  } finally { db.close(); }
}

/** Commit the complete projection before rotating the journal. Only the active
 * branch's mintbot-volume marker can publish it, including after a crash. */
export function stageMintBotHistoryArchive(base:string,generation:string,session:string,id:string,
  extras:ArchiveExtras,lines:TimelineLine[],blocks:Map<string,string[]>,images:Map<string,ImageContent[]>,activeIds:string[]) {
  const db=new DatabaseSync(archivePath(base,generation,true));
  try {
    db.exec("BEGIN IMMEDIATE;"+schema);
    const active=new Set(activeIds);
    const pending=db.prepare("SELECT id FROM volumes JOIN staged_volumes USING(id) WHERE generation=? AND session=?").all(generation,session);
    for (const row of pending) finishStage(db,String(row.id),active.has(String(row.id)));
    const metadata=JSON.stringify(extras);
    db.prepare("INSERT INTO volumes VALUES(?,?,?,?)").run(id,generation,session,metadata);
    db.prepare("INSERT INTO staged_volumes VALUES(?)").run(id);
    const add=db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)");
    const check=db.prepare("SELECT body FROM messages WHERE volume=? AND ref=?");
    for (const line of lines) {
      if (line.internalRelay || (line.source!=="pi" && line.source!=="ack")) continue;
      const {role,ref,timestamp,position,replyTo,ownerRow,replyPart,fileRefs,source,attachments,attachedFileNames}=line;
      const parts=blocks.get(ref) ?? [line.text];
      if (parts.join("\n")!==line.text) throw new Error("MiBo 对话正文校验失败。");
      const body=JSON.stringify({role,ref,timestamp,position,replyTo,ownerRow,replyPart,fileRefs,source,attachments,attachedFileNames,parts});
      add.run(id,ref,timestamp,position,ownerRow??0,role,replyTo??null,Number(source==="pi" && role==="assistant" && !replyPart),body);
      if (check.get(id,ref)?.body!==body) throw new Error("MiBo 对话归档回读失败。");
    }
    const addImage=db.prepare("INSERT INTO images VALUES(?,?,?)");
    const checkImage=db.prepare("SELECT body FROM images WHERE volume=? AND ref=?");
    for (const [ref,count] of extras.imageCounts) {
      const data=images.get(ref);
      if (data?.length!==count) throw new Error("MiBo 图片归档不完整。");
      const body=JSON.stringify(data.map(({type,mimeType,data})=>({type,mimeType,data})));
      addImage.run(id,ref,body);
      if (checkImage.get(id,ref)?.body!==body) throw new Error("MiBo 图片归档回读失败。");
    }
    if (db.prepare("SELECT extras FROM volumes WHERE id=?").get(id)?.extras!==metadata) throw new Error("MiBo 归档校验失败。");
    db.exec("COMMIT");
  } finally { db.close(); }
}

const scope="volume IN (SELECT value FROM json_each(?))";
const visible=scope+" AND time<=? AND owner<=?";
const max=Number.MAX_SAFE_INTEGER;

/** No text index or raw-journal fallback. The existing history tool pages the
 * same published text as chat; only requested slices load message bodies. */
export class MintBotHistoryArchive {
  private readonly ids:string;
  readonly extras:ArchiveExtras[];
  constructor(private base:string, private generation:string, private session:string, volumes:string[]) {
    this.ids=JSON.stringify([...new Set(volumes)]);
    this.extras=this.read(db=>{
      const rows=db.prepare("SELECT id,extras FROM volumes WHERE generation=? AND session=? AND id IN (SELECT value FROM json_each(?))")
        .all(generation,session,this.ids);
      const byId=new Map(rows.map(row=>[String(row.id),String(row.extras)]));
      return [...new Set(volumes)].map(id=>{
        const raw=byId.get(id);
        if (!raw) throw new Error("MiBo 对话归档缺失或不属于当前对话。");
        return JSON.parse(raw) as ArchiveExtras;
      });
    });
  }

  private read<T>(action:(db:DatabaseSync)=>T):T {
    const db=new DatabaseSync(archivePath(this.base,this.generation),{readOnly:true});
    try { return action(db); } finally { db.close(); }
  }

  private rows(bound:HistoryBound,clause:string,...args:SQLInputValue[]):TimelineLine[] {
    return this.read(db=>db.prepare("SELECT body FROM messages WHERE "+visible+clause).all(this.ids,bound.at,bound.throughRow,...args)
      .map(row=>{
        const {parts,...line}=JSON.parse(String(row.body));
        return {...line,text:parts.join("\n")};
      }));
  }

  window(bound:HistoryBound,limit:number,range:{start:number;end:number},anchor?:TimelineLine,newer=false) {
    const direction=newer?"ASC":"DESC";
    const args:SQLInputValue[]=[range.start,range.end];
    // All archived rows have the timeline's middle rank. At a voice tie
    // ack/ and pi/ sort before voice/ in the canonical ref tiebreak.
    if (anchor) args.push(anchor.timestamp,anchor.source==="input"?-max:anchor.source==="delivery"?max:
      anchor.position+Number(anchor.source==="voice" && !newer));
    const edge=anchor?" AND (time,position) "+(newer?">":"<")+" (?,?)":"";
    return this.rows(bound,` AND time BETWEEN ? AND ?${edge} ORDER BY time ${direction},position ${direction} LIMIT ?`,...args,limit);
  }
  resolve(bound:HistoryBound,ref:string) {
    const key=/^pi\/[^/]+$/.test(ref)?"pi/"+this.session+"/"+ref.slice(3):ref;
    return this.rows(bound," AND ref=? LIMIT 1",key)[0];
  }
  atPosition(bound:HistoryBound,position:number) {
    return this.rows(bound," AND position=? LIMIT 1",position)[0];
  }
  latestUser(bound:HistoryBound) {
    return this.rows(bound," AND role='user' ORDER BY time DESC,position DESC LIMIT 1")[0];
  }
  replies(bound:HistoryBound,ref:string) {
    return this.rows(bound," AND reply=? ORDER BY time,position",ref);
  }
  finals(bound:HistoryBound,refs:string[]) {
    if (!refs.length) return new Set<string>();
    return this.read(db=>new Set(db.prepare("SELECT COALESCE(json_extract(body,'$.fileRefs[0].owner'),substr(reply,7)) AS delivery FROM messages WHERE "+visible+" AND final=1 AND reply IN (SELECT value FROM json_each(?))")
      .all(this.ids,bound.at,bound.throughRow,JSON.stringify(refs)).map(row=>String(row.delivery))));
  }
  replyCount(bound:HistoryBound) {
    if (bound.at===max && this.extras.every(v=>v.maxOwnerRow<=bound.throughRow))
      return this.extras.reduce((n,v)=>n+v.replyCount,0);
    return this.read(db=>Number(db.prepare("SELECT count(*) AS n FROM messages WHERE "+visible+" AND role='assistant'")
      .get(this.ids,bound.at,bound.throughRow)?.n));
  }
  images(ref:string):ImageContent[] {
    return this.read(db=>{
      const row=db.prepare("SELECT body FROM images WHERE "+scope+" AND ref=? LIMIT 1").get(this.ids,ref);
      return row?JSON.parse(String(row.body)):[];
    });
  }
}
