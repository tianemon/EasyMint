import { settleMintBotHistoryStage } from "./mintbot-history-archive";
import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CompactionEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { getSessionManagerClass, type SessionManager } from "./pi-sdk";
import { atomicWrite, readText } from "./native-config-storage";
import { botDirectory, botSessionFile } from "./mintbot-generation";

export const compactionsPerVolume = 15;
const volumeType = "mintbot-volume";
type Archive = (options: {volumeId:string; originalFile:string; retainedIds:string[]}) => Promise<void>;
type Volume = { volumeIds: string[]; carried: string };
const isVolume = (e: SessionEntry) => e.type === "custom" && e.customType === volumeType;

function identity(file:string) {
  const stat = lstatSync(file, {bigint:true,throwIfNoEntry:false});
  if (!stat?.isFile()) return;
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join("/");
}

function ensureDirectory(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error("会话目录已被替换。");
}

/** Only called from the user's existing clear-history operation. */
export function purgeMintBotVolumes(base:string, generation:string) {
  const dir = botDirectory(base,generation);
  const stat = lstatSync(dir,{throwIfNoEntry:false});
  if (!stat) return;
  if (!stat.isDirectory()) throw new Error("无法确认会话目录。");
  for (const name of ["volume-origin.json","previous.pi","next.pi","previous.pending"])
    rmSync(path.join(dir,name), {force:true});
}

function retainedBranch(source:SessionManager, latest:CompactionEntry) {
  const branch = source.getBranch();
  let first = branch.findIndex(entry => entry.id === (latest.firstKeptEntryId ?? latest.id));
  if (first < 0) throw new Error("压缩锚点不存在。");
  // Include the owner marker immediately preceding a user boundary. Without it
  // the UI would render the retained Pi user input a second time.
  for (let i=first-1; i>=0; i--) {
    const e = branch[i];
    if (e.type === "custom" && e.customType === "mintbot-input") { first=i; break; }
    if (e.type === "message" && e.message.role !== "system" ||
        e.type === "custom" && e.customType === "mintbot-input-end") break;
  }
  const before = branch.slice(0,first).reverse();
  const inherited = [before.find(e=>e.type==="model_change"),before.find(e=>e.type==="thinking_level_change")]
    .filter((e):e is NonNullable<typeof e> => !!e);
  const coverage = new Set<string>();
  for (const e of branch) {
    if(e.type==="custom" && e.customType==="mibo-voice-coverage" && Array.isArray(e.data))
      for(const ref of e.data)if(typeof ref==="string")coverage.add(ref);
    if (e.type !== "compaction") continue;
    const refs = (e.details as {miboVoiceCoverage?:unknown})?.miboVoiceCoverage;
    if (Array.isArray(refs)) for (const ref of refs) if (typeof ref==="string") coverage.add(ref);
  }
  let parentId:string|null = null;
  return [...inherited, ...branch.slice(first)].filter(e=>!isVolume(e) && (e.type!=="compaction" || e.id===latest.id))
    .map(entry=>{
      const row:SessionEntry = {...entry,parentId};
      if (row.type==="compaction" && coverage.size) {
        row.details={...(row.details && typeof row.details==="object" ? row.details : {}),miboVoiceCoverage:[...coverage]};
      }
      parentId=entry.id;
      return row;
    });
}

function projection(manager:SessionManager) {
  const { messages, thinkingLevel, model } = manager.buildSessionProjection();
  return { messages, thinkingLevel, model };
}

/** A fixed live path is also the atomic pointer. Cold archives become readable
 * only through the marker in the new active branch, never by listing staging files. */
export class MintBotVolumes {
  private job?:Promise<void>;
  private readonly file:string;
  private readonly dir:string;
  private baseline?:Set<string>;
  private retry=false;
  get needsRetry() { return this.retry && !this.job; }
  get busy() { return !!this.job; }

  constructor(private base:string, private generation:string, private eligible:()=>boolean, private archive:Archive) {
    this.file = botSessionFile(base,generation);
    this.dir = botDirectory(base,generation);
  }

  /** Called once at adoption/restart before new maintenance writes. Existing
   * successes pre-dating the feature do not trigger an immediate migration. */
  adopt(manager:SessionManager) {
    if (this.baseline) return;
    ensureDirectory(this.dir);
    const file = path.join(this.dir,"volume-origin.json");
    const saved=readText(file);
    if (saved!==null) {
      const ids:unknown=JSON.parse(saved);
      if (!Array.isArray(ids) || ids.some(id=>typeof id!=="string")) throw new Error("换卷起点无效。");
      this.baseline=new Set(ids);
      return;
    }
    const ids=manager.getBranch().filter(e=>e.type==="compaction").map(e=>e.id);
    atomicWrite(file,JSON.stringify(ids));
    this.baseline=new Set(ids);
  }

  async settled() { await this.job; }

  /** Count distinct committed records, not callbacks, chat turns or copied summaries. */
  boundary(source:SessionManager) {
    if (!this.eligible() || this.job || !source.isPersisted() || source.getSessionFile()!==this.file) return;
    this.adopt(source);
    this.retry=false;
    const branch=source.getBranch();
    const marker=[...branch].reverse().find(isVolume);
    const volume=marker?.type==="custom" ? marker.data as Volume : undefined;
    if (marker && (!Array.isArray(volume?.volumeIds) || !volume.volumeIds.every(id=>typeof id==="string") ||
        typeof volume.carried!=="string")) throw new Error("换卷标记无效。");
    const entries=branch.filter((e):e is CompactionEntry=>e.type==="compaction" && !!e.summary.trim() &&
      (volume ? e.id!==volume.carried : !this.baseline!.has(e.id)));
    const latest=entries.at(-1);
    if (!latest || new Set(entries.map(e=>e.id)).size < compactionsPerVolume) return;
    const stamp=identity(this.file);
    if (!stamp) return;
    this.retry=true;
    this.job = this.rotate(source, latest, stamp, volume?.volumeIds ?? [])
      .catch(error=>console.warn("[mintbot] 已保留当前卷，换卷未完成：",error instanceof Error ? error.name : "error"))
      .finally(()=>{this.job=undefined;});
  }

  private async rotate(source:SessionManager, latest:CompactionEntry, stamp:string, past:string[]) {
    const SM=await getSessionManagerClass();
    const current=()=>this.eligible() && identity(this.file)===stamp;
    if (!current()) return;
    // Read the durable form here: the SDK omits undefined optional fields on disk.
    // Do not let a stale manager swap over a newer writer at the same path.
    const durable=SM.open(this.file,path.dirname(this.file),this.base);
    if (durable.getSessionId()!==source.getSessionId() || durable.getLeafId()!==source.getLeafId()) return;
    source=durable;
    const header=source.getHeader();
    if (!header) return;
    const retained=retainedBranch(source,latest);
    const volumeId=randomUUID();
    const candidate=SM.inMemory(this.base,undefined,[header,...retained]);
    candidate.appendCustomEntry(volumeType,{volumeIds:[...past,volumeId],carried:latest.id} satisfies Volume);
    const expected=projection(source);
    if (!isDeepStrictEqual(expected,projection(candidate))) throw new Error("候选卷上下文不一致。");
    ensureDirectory(this.dir);
    const next=path.join(this.dir,"next.pi");
    const pending=path.join(this.dir,"previous.pending");
    const previous=path.join(this.dir,"previous.pi");
    // Only replace our staging files; never edit the source or the prior rollback in place.
    rmSync(next,{force:true});
    rmSync(pending,{force:true});
    let staged=false,activated=false;
    try {
      const handle=await open(next,"wx",0o600);
      try {
        // Public append APIs regenerate entry IDs/timestamps. Serialize the SDK's
        // complete candidate to a NEW file so existing user references stay valid.
        const entries=[candidate.getHeader(),...candidate.getBranch()];
        for (let i=0;i<entries.length;i+=64)
          await handle.writeFile(entries.slice(i,i+64).map(e=>JSON.stringify(e)+"\n").join(""));
        await handle.sync();
      } finally {await handle.close();}
      if (!current()) return;
      const reopened=SM.open(next,this.dir,this.base);
      if (reopened.getSessionId()!==source.getSessionId() || !isDeepStrictEqual(expected,projection(reopened)) ||
          !isDeepStrictEqual(reopened.getBranch(),candidate.getBranch())) throw new Error("候选卷重开核验失败。");
      staged=true;
      await this.archive({volumeId,originalFile:this.file,retainedIds:retained.map(e=>e.id)});
      // No await between the final guard and rename. The archive has committed
      // and verified its rows. Retain exactly one complete, private rollback.
      if (!current()) return;
      linkSync(this.file,pending);
      renameSync(pending,previous);
      renameSync(next,this.file);
      activated=true;
      this.retry=false;
    } finally {
      rmSync(next,{force:true});
      rmSync(pending,{force:true});
      if (staged) {
        try { settleMintBotHistoryStage(this.base,this.generation,header.id,volumeId,activated); }
        catch { console.warn("[mintbot] 归档暂存标记将在下次换卷前核对。"); }
      }
    }
  }
}
