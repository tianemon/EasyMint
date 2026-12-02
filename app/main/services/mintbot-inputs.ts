import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, lstatSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MintBotMessage, MintBotSource } from "../../shared/mintbot";
import type { readMintBotAttachment } from "./mintbot-attachments";

type Attachment = Awaited<ReturnType<typeof readMintBotAttachment>>;
export interface AcceptedInput {
  id: string;
  text: string;
  cutoff?: number;
  replyToNotice?: string;
  source?: MintBotSource;
  files: Attachment[];
}

type InputState = "queued" | "running" | "done" | "failed" | "interrupted" | "stopped";

export interface HistoryBound {
  at: number;
  throughRow: number;
}
export interface HistoryInput extends MintBotMessage {
  requestId: string;
  timestamp: number;
  position: number;
  state: string;
  cutoff?: number;
}
export interface InputWindow {
  start: number;
  end: number;
  anchor?: {time:number; position:number};
  newer?: boolean;
}

/** This queue is written only by the Electron main process. The insert is the IPC receipt. */
export class MintBotInputs {
  private readonly file: string;

  constructor(private directory: string, readonly generation = "initial") {
    this.file = path.join(directory, "inputs.sqlite");
  }

  private use<T>(action: (db: DatabaseSync) => T): T {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.file);
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS inputs (
        id TEXT PRIMARY KEY, text TEXT NOT NULL, source TEXT, files TEXT, names TEXT,
        timestamp INTEGER NOT NULL, state TEXT NOT NULL, issue TEXT, generation TEXT NOT NULL DEFAULT 'initial', cutoff INTEGER
      );
      CREATE INDEX IF NOT EXISTS inputs_state ON inputs(state);
      CREATE TABLE IF NOT EXISTS reply_read_state (
        generation TEXT PRIMARY KEY, reply_count INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS file_receipts (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL, digest TEXT NOT NULL,
        identity TEXT, UNIQUE(owner, version, path, digest)
      )`);
      const columns = db.prepare("PRAGMA table_info(inputs)").all();
      if (!columns.some(c => c.name === "generation")) db.exec("ALTER TABLE inputs ADD COLUMN generation TEXT NOT NULL DEFAULT 'initial'");
      if (!columns.some(c => c.name === "cutoff")) db.exec("ALTER TABLE inputs ADD COLUMN cutoff INTEGER");
      if (!columns.some(c => c.name === "reply_to_notice")) db.exec("ALTER TABLE inputs ADD COLUMN reply_to_notice TEXT");
      db.exec("CREATE INDEX IF NOT EXISTS inputs_history_time ON inputs(generation,timestamp)");
      return action(db);
    } finally { db.close(); }
  }

  saveFile(owner: string, version: number, file: string, action: string, body: string, write: () => {identity:string}, noEffect: (error:unknown) => boolean) {
    const digest = createHash("sha256").update(action).update("\0").update(body).digest("hex");
    return this.use(db => {
      const previous = db.prepare("SELECT id,identity FROM file_receipts WHERE owner=? AND version=? AND path=? AND digest=?").get(owner,version,file,digest);
      if (previous) {
        if (!previous.identity) throw new Error("上次文件操作缺少完成回执，请先核对文件。");
        const current = lstatSync(file,{throwIfNoEntry:false,bigint:true});
        if (!current?.isFile() || current.nlink !== 1n || previous.identity !== current.dev + ":" + current.ino) throw new Error("原交付文件已移动或替换，请核对位置。");
        return {id:String(previous.id),path:file};
      }
      if (db.prepare("SELECT 1 FROM file_receipts WHERE owner=? AND version=? AND path=? AND identity IS NULL").get(owner,version,file))
        throw new Error("该目标还有缺少完成回执的操作，请先核对文件。");
      const id = randomUUID();
      db.prepare("INSERT INTO file_receipts(id,owner,version,path,digest) VALUES(?,?,?,?,?)").run(id,owner,version,file,digest);
      let result: {identity:string};
      try { result = write(); }
      catch (error) {
        // Release only a reservation for which the filesystem layer proved that no write took place.
        if (noEffect(error)) db.prepare("DELETE FROM file_receipts WHERE id=?").run(id);
        throw error;
      }
      db.prepare("UPDATE file_receipts SET identity=? WHERE id=?").run(result.identity,id);
      return {id,path:file};
    });
  }

  deliveryIndex(refs: {owner:string; version:number}[]) {
    const files = new Map<string, {id:string; path:string}[]>();
    if (!refs.length || !existsSync(this.file)) return files;
    this.use(db => {
      const query = db.prepare("SELECT id,path FROM file_receipts WHERE owner=? AND version=? AND identity IS NOT NULL ORDER BY rowid");
      for (const {owner,version} of refs) {
        const key = owner + "/" + version;
        if (!files.has(key)) files.set(key,query.all(owner,version).map(row => ({id:String(row.id),path:String(row.path)})));
      }
    });
    return files;
  }

  deliveredFiles(owner: string, version: number) {
    return this.deliveryIndex([{owner,version}]).get(owner + "/" + version) ?? [];
  }

  pendingFiles(owner: string) {
    if (!existsSync(this.file)) return [];
    return this.use(db => db.prepare("SELECT DISTINCT path FROM file_receipts WHERE owner=? AND identity IS NULL").all(owner).map(row => String(row.path)));
  }

  deliveredFile(id: string) {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const row = db.prepare("SELECT path,identity,owner FROM file_receipts WHERE id=? AND identity IS NOT NULL").get(id);
      if (row) return {path:String(row.path),identity:String(row.identity),owner:String(row.owner)};
    });
  }

  has(id: string): boolean {
    return existsSync(this.file) && this.use(db => !!db.prepare("SELECT 1 FROM inputs WHERE id = ?").get(id));
  }

  current(id:string) {
    return existsSync(this.file) && this.use(db => !!db.prepare("SELECT 1 FROM inputs WHERE id=? AND generation=? AND state!='cleared'").get(id,this.generation));
  }

  pending() {
    const {accepted,finished}=this.frontier();
    return accepted>finished;
  }

  accept(input: AcceptedInput): void {
    this.use(db => db.prepare(
      "INSERT INTO inputs (id, text, source, files, names, timestamp, generation, cutoff, reply_to_notice, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued')"
    ).run(input.id, input.text, JSON.stringify(input.source ?? null), JSON.stringify(input.files),
      input.files.map(f => f.name).join("、") || null, Date.now(), this.generation, input.cutoff ?? null,input.replyToNotice ?? null));
  }

  claimNext(): (AcceptedInput & { receivedAt: number }) | undefined {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const row = db.prepare(`UPDATE inputs SET state = 'running' WHERE rowid = (
        SELECT rowid FROM inputs WHERE generation=? AND state = 'queued' ORDER BY rowid LIMIT 1
      ) RETURNING id, text, source, files, timestamp, cutoff, reply_to_notice`).get(this.generation);
      if (row) return {
        id: String(row.id), text: String(row.text), cutoff:row.cutoff == null ? undefined : Number(row.cutoff), receivedAt: Number(row.timestamp), ...(row.reply_to_notice ? {replyToNotice:String(row.reply_to_notice)} : {}),
        source: JSON.parse(String(row.source)) ?? undefined, files: JSON.parse(String(row.files)),
      };
    });
  }

  finish(id: string, state: Exclude<InputState, "queued" | "running">, issue?: string): void {
    this.use(db => db.prepare("UPDATE inputs SET state = ?, issue = ?, files = NULL WHERE id = ? AND generation = ? AND state = 'running'")
      .run(state, issue ?? null, id, this.generation));
  }

  // Inputs accepted before a publication boundary get to apply their instructions
  // first. Later arrivals do not indefinitely postpone an already waiting report.
  frontier(): { accepted: number; finished: number } {
    if (!existsSync(this.file)) return { accepted: 0, finished: 0 };
    return this.use(db => {
      const row = db.prepare(`SELECT
        (SELECT MAX(rowid) FROM inputs WHERE generation=?) AS last,
        (SELECT MIN(rowid) FROM inputs WHERE generation=? AND state IN ('queued', 'running')) AS pending`).get(this.generation,this.generation)!;
      const accepted = Number(row.last ?? 0);
      return { accepted, finished: row.pending == null ? accepted : Number(row.pending) - 1 };
    });
  }

  clearHistory() {
    if (!existsSync(this.file)) return;
    this.use(db => {
      db.exec("PRAGMA secure_delete=ON");
      db.prepare("UPDATE inputs SET text='',files=NULL,names=NULL,source=NULL,issue=NULL,state='cleared' WHERE generation=?").run(this.generation);
      db.prepare("DELETE FROM reply_read_state WHERE generation=?").run(this.generation);
    });
  }

  repliesRead(): number | undefined {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const count = db.prepare("SELECT reply_count FROM reply_read_state WHERE generation=?").get(this.generation)?.reply_count;
      return typeof count === "number" ? count : undefined;
    });
  }

  markRepliesRead(count: number): void {
    this.use(db => db.prepare(`INSERT INTO reply_read_state(generation,reply_count) VALUES(?,?)
      ON CONFLICT(generation) DO UPDATE SET reply_count=excluded.reply_count
      WHERE excluded.reply_count > reply_read_state.reply_count`).run(this.generation,count));
  }

  running(): string[] {
    if (!existsSync(this.file)) return [];
    return this.use(db => db.prepare("SELECT id FROM inputs WHERE generation=? AND state = 'running'").all(this.generation).map(r => String(r.id)));
  }

  /** Physical rowid resolves simultaneous submissions in their actual accepted order. */
  inputBoundary(id: string): { position:number; timestamp:number; cutoff?:number } | undefined {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const row = db.prepare("SELECT rowid,timestamp,cutoff FROM inputs WHERE id=? AND generation=? AND state!='cleared'").get(id,this.generation);
      if(row) return {position:Number(row.rowid),timestamp:Number(row.timestamp),cutoff:row.cutoff==null?undefined:Number(row.cutoff)};
    });
  }

  historyPositions(ids:string[]): Map<string,number> {
    const known=new Map<string,number>();
    if(!ids.length || !existsSync(this.file)) return known;
    this.use(db=>{
      for(let i=0;i<ids.length;i+=400) {
        const part=ids.slice(i,i+400);
        const sql="SELECT id,rowid,generation,state FROM inputs WHERE id IN (" + part.map(()=>"?").join(",") + ")";
        for(const row of db.prepare(sql).all(...part)) known.set(String(row.id),row.generation===this.generation && row.state!=="cleared" ? Number(row.rowid):0);
      }
    });
    return known;
  }

  private inputRow(row: Record<string,unknown>): HistoryInput {
    return {requestId:String(row.id),role:"user",text:String(row.text),timestamp:Number(row.timestamp),
      state:String(row.state),position:Number(row.rowid),cutoff:row.cutoff==null?undefined:Number(row.cutoff),
      attachments:row.names?String(row.names):undefined,issue:row.issue?String(row.issue):undefined};
  }

  lastHistoryPosition(): number {
    if(!existsSync(this.file))return 0;
    return this.use(db=>Number(db.prepare("SELECT MAX(rowid) AS last FROM inputs WHERE generation=? AND state!='cleared'").get(this.generation)?.last??0));
  }

  getHistoryInput(id:string,bound:HistoryBound): HistoryInput | undefined {
    if(!existsSync(this.file)) return;
    return this.use(db=>{
      const row=db.prepare("SELECT rowid,id,text,names,timestamp,issue,cutoff,state FROM inputs WHERE id=? AND generation=? AND state!='cleared' AND timestamp<=? AND rowid<=?")
        .get(id,this.generation,bound.at,bound.throughRow);
      if(row) return this.inputRow(row);
    });
  }

  historyWindow(limit:number,bound:HistoryBound,window:InputWindow): HistoryInput[] {
    if (limit<=0 || !existsSync(this.file)) return [];
    const operator=window.newer?">":"<", direction=window.newer?"ASC":"DESC";
    const anchor=window.anchor ? ` AND (timestamp,rowid) ${operator} (?,?)` : "";
    const query=`SELECT rowid,id,text,names,timestamp,issue,cutoff,state FROM inputs
      WHERE generation=? AND state!='cleared' AND timestamp BETWEEN ? AND ? AND rowid<=?${anchor}
      ORDER BY timestamp ${direction},rowid ${direction} LIMIT ?`;
    return this.use(db=>db.prepare(query).all(this.generation,window.start,Math.min(bound.at,window.end),bound.throughRow,
      ...(window.anchor?[window.anchor.time,window.anchor.position]:[]),limit).map(row=>this.inputRow(row)));
  }

}
