import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, lstatSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MintBotMessage, MintBotSource } from "../../shared/mintbot";
import { attachmentImages, pastedTextIsRequest, type readMintBotAttachment } from "./mintbot-attachments";
import { pastedTextStore } from "./pasted-text";
import { MintBotTopics, mintBotTopicsSchema } from "./mintbot-topics";
import { MintBotFollowUps, mintBotFollowUpsSchema } from "./mintbot-follow-ups";

type Attachment = Awaited<ReturnType<typeof readMintBotAttachment>>;
export interface AcceptedInput {
  id: string;
  text: string;
  cutoff?: number;
  replyToNotice?: string;
  topicId?: string;
  source?: MintBotSource;
  clientId?: string;
  files: Attachment[];
}

type TaskAuthority = { id: string; taskId: string; runId: string } & (
  Pick<AcceptedInput, "text" | "source" | "clientId"> | { originRequestId: string }
);
type OriginalRequest = {text:string; source?:MintBotSource; receivedAt:number; origin:"chat"|"task"; clientId?:string};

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

/** The runtime persists each input before handing it to the conversation queue. */
export class MintBotInputs {
  private readonly file: string;
  private initialized = false;
  readonly topics: MintBotTopics;
  readonly followUps: MintBotFollowUps;

  constructor(private directory: string, readonly generation: string, private readPastedText = (id: string) => pastedTextStore().readAllSync(id)) {
    this.file = path.join(directory, "inputs.sqlite");
    this.topics = new MintBotTopics(action=>this.use(action),generation);
    this.followUps = new MintBotFollowUps(action => this.use(action), generation);
  }

  private use<T>(action: (db: DatabaseSync) => T): T {
    const needsSchema = !this.initialized || !existsSync(this.file);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.file);
    try {
      if (needsSchema) {
        this.initializeSchema(db);
        this.initialized = true;
      }
      return action(db);
    } finally { db.close(); }
  }

  private initializeSchema(db: DatabaseSync): void {
    db.exec(`CREATE TABLE IF NOT EXISTS inputs (
        id TEXT PRIMARY KEY, text TEXT NOT NULL, source TEXT, files TEXT, names TEXT, pasted_text_refs TEXT,
        timestamp INTEGER NOT NULL, state TEXT NOT NULL, issue TEXT, generation TEXT NOT NULL, cutoff INTEGER,
        visible_reply_parts INTEGER NOT NULL DEFAULT 0, reply_to_notice TEXT, reply_topic_id TEXT, client_id TEXT
      );
      CREATE INDEX IF NOT EXISTS inputs_state ON inputs(state);
      CREATE TABLE IF NOT EXISTS reply_read_state (
        generation TEXT PRIMARY KEY, reply_count INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mintbot_plan_refs (
        generation TEXT NOT NULL, request_id TEXT NOT NULL, kind TEXT NOT NULL, plan_id TEXT NOT NULL, linked_at INTEGER NOT NULL,
        PRIMARY KEY(generation, request_id, kind, plan_id)
      );
      CREATE TABLE IF NOT EXISTS session_creations (
        generation TEXT NOT NULL, operation_id TEXT NOT NULL, owner TEXT NOT NULL, project_id TEXT NOT NULL,
        binding TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(generation,operation_id)
      );
      CREATE TABLE IF NOT EXISTS task_authorities (
        id TEXT PRIMARY KEY, generation TEXT NOT NULL, task_id TEXT NOT NULL, run_id TEXT NOT NULL,
        text TEXT NOT NULL, source TEXT, timestamp INTEGER NOT NULL, origin_request_id TEXT, client_id TEXT
      );
      CREATE TABLE IF NOT EXISTS file_receipts (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL, digest TEXT NOT NULL,
        identity TEXT, UNIQUE(owner, version, path, digest)
      );
      ${mintBotTopicsSchema}
      ${mintBotFollowUpsSchema}`);
    const columns = db.prepare("PRAGMA table_info(inputs)").all();
    if (!columns.some(c => c.name === "generation")) db.exec("ALTER TABLE inputs ADD COLUMN generation TEXT");
    if (!columns.some(c => c.name === "cutoff")) db.exec("ALTER TABLE inputs ADD COLUMN cutoff INTEGER");
    if (!columns.some(c => c.name === "reply_to_notice")) db.exec("ALTER TABLE inputs ADD COLUMN reply_to_notice TEXT");
    if (!columns.some(c => c.name === "visible_reply_parts")) db.exec("ALTER TABLE inputs ADD COLUMN visible_reply_parts INTEGER NOT NULL DEFAULT 0");
    if (!columns.some(c => c.name === "reply_topic_id")) db.exec("ALTER TABLE inputs ADD COLUMN reply_topic_id TEXT");
    if (!columns.some(c => c.name === "pasted_text_refs")) db.exec("ALTER TABLE inputs ADD COLUMN pasted_text_refs TEXT");
    if (!columns.some(c => c.name === "client_id")) db.exec("ALTER TABLE inputs ADD COLUMN client_id TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS inputs_history_time ON inputs(generation,timestamp)");
    const authorities = db.prepare("PRAGMA table_info(task_authorities)").all();
    if (!authorities.some(c => c.name === "origin_request_id")) db.exec("ALTER TABLE task_authorities ADD COLUMN origin_request_id TEXT");
    if (!authorities.some(c => c.name === "client_id")) db.exec("ALTER TABLE task_authorities ADD COLUMN client_id TEXT");
  }

  /** Bind the device action before creating a journal; the SDK ID is the stable operation ID. */
  sessionCreation(requestId:string, operationId:string, projectId:string, binding:string):"pending" | "created" {
    return this.use(db => {
      db.prepare("INSERT OR IGNORE INTO session_creations(generation,operation_id,owner,project_id,binding) VALUES(?,?,?,?,?)")
        .run(this.generation,operationId,requestId,projectId,binding);
      const saved=db.prepare("SELECT owner,project_id,binding,completed FROM session_creations WHERE generation=? AND operation_id=?")
        .get(this.generation,operationId)!;
      if (saved.owner !== requestId || saved.project_id !== projectId || saved.binding !== binding) throw new Error("普通会话创建操作已绑定其他目标或内容。");
      return saved.completed ? "created" : "pending";
    });
  }

  confirmSessionCreation(operationId:string) {
    this.use(db => db.prepare("UPDATE session_creations SET completed=1 WHERE generation=? AND operation_id=?").run(this.generation,operationId));
  }

  sessionCreationRefs(requestId:string):string[] {
    if (!existsSync(this.file)) return [];
    return this.use(db => db.prepare("SELECT project_id,operation_id,completed FROM session_creations WHERE generation=? AND owner=?")
      .all(this.generation,requestId).map(row => (row.completed ? "已创建 " : "待核对 ") + row.project_id + "/" + row.operation_id));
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

  replyTopic(id:string): string | undefined {
    return this.use(db=>db.prepare("SELECT reply_topic_id FROM inputs WHERE id=? AND generation=? AND state!='cleared'")
      .get(id,this.generation)?.reply_topic_id as string | null | undefined) ?? undefined;
  }

  /** Task commands hold their own input or reference an accepted request in this generation. */
  rememberTaskRequest(request: TaskAuthority) {
    return this.use(db => {
      if (db.prepare("SELECT 1 FROM inputs WHERE id=?").get(request.id)) throw new Error("该请求标识已用于聊天。");
      const original = "originRequestId" in request ? this.resolveRequest(db, request.originRequestId) : undefined;
      if ("originRequestId" in request && (!original || original.sourceId === request.id)) throw new Error("找不到原始委托。");
      const originId = original?.sourceId ?? null;
      const text = "text" in request ? request.text : "";
      const source = "text" in request ? JSON.stringify(request.source ?? null) : null;
      const clientId = "text" in request ? request.clientId ?? null : null;
      db.prepare(`INSERT OR IGNORE INTO task_authorities
        (id,generation,task_id,run_id,text,source,timestamp,origin_request_id,client_id) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(request.id, this.generation, request.taskId, request.runId, text, source, Date.now(), originId, clientId);
      const row = db.prepare("SELECT * FROM task_authorities WHERE id=?").get(request.id);
      if (row?.generation !== this.generation || row.task_id !== request.taskId || row.run_id !== request.runId) {
        throw new Error("该请求标识已用于另一项任务操作。");
      }
      if (row.origin_request_id === originId && row.text === text && row.source === source && (row.client_id === clientId || row.client_id === null)) {
        if (clientId && row.client_id === null) db.prepare("UPDATE task_authorities SET client_id=? WHERE id=?").run(clientId, request.id);
        return original?.request;
      }
      // A saved copy can be replaced on retry when this exact execution identifies its original input.
      if (original && row.origin_request_id === null && row.text === original.request.text &&
          row.source === JSON.stringify(original.request.source ?? null)) {
        db.prepare("UPDATE task_authorities SET text='',source=NULL,origin_request_id=? WHERE id=?")
          .run(originId, request.id);
        return original.request;
      }
      throw new Error("该请求标识已用于另一项任务操作。");
    });
  }

  private requestRow(db: DatabaseSync, id: string) {
    return db.prepare(`SELECT id,text,source,timestamp,pasted_text_refs,client_id,NULL AS origin_request_id,'chat' AS origin
      FROM inputs WHERE id=? AND generation=? AND state!='cleared'`).get(id, this.generation)
      ?? db.prepare(`SELECT id,text,source,timestamp,NULL AS pasted_text_refs,client_id,origin_request_id,'task' AS origin
        FROM task_authorities WHERE id=? AND generation=?`).get(id, this.generation);
  }

  private resolveRequest(db: DatabaseSync, id: string): { sourceId: string; request: OriginalRequest } | undefined {
    const row = this.requestRow(db, id);
    if (!row) return;
    const source = row.origin_request_id ? this.requestRow(db, String(row.origin_request_id)) : row;
    if (!source || source.origin_request_id) return; // Aliases are flattened when recorded.
    let text = String(source.text);
    if (source.pasted_text_refs) {
      const refs: unknown = JSON.parse(String(source.pasted_text_refs));
      if (!Array.isArray(refs) || refs.some(ref => typeof ref !== "string")) throw new Error("粘贴文本附件记录无效。");
      try { text = [text, ...refs.map(ref => this.readPastedText(ref))].filter(Boolean).join("\n\n"); }
      catch { throw new Error("粘贴文本附件已失效，无法恢复原始请求。"); }
    }
    return { sourceId: String(source.id), request: { text,
      source: JSON.parse(String(source.source ?? "null")) ?? undefined,
      receivedAt: Number(row.timestamp), origin: row.origin === "chat" ? "chat" : "task",
      ...(typeof source.client_id === "string" ? { clientId: source.client_id } : {}) } };
  }

  /** Look up an authenticated user instruction, never an Agent's report or task-event prose. */
  originalRequest(id: string | undefined): OriginalRequest | undefined {
    if (!id || !existsSync(this.file)) return;
    return this.use(db => this.resolveRequest(db, id)?.request);
  }

  requestClient(id: string | undefined): string | undefined {
    if (!id || !existsSync(this.file)) return;
    return this.use(db => {
      const row = this.requestRow(db, id);
      const origin = row?.origin_request_id ? this.requestRow(db, String(row.origin_request_id)) : row;
      return typeof origin?.client_id === "string" ? origin.client_id : undefined;
    });
  }

  /** Idempotency compares what the user typed, before resolving pasted request files. */
  inputText(id: string): string | undefined {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const row = db.prepare("SELECT text FROM inputs WHERE id=? AND generation=? AND state!='cleared'").get(id, this.generation);
      return row ? String(row.text) : undefined;
    });
  }

  linkPlan(requestId: string, kind: "schedule" | "follow_up", id: string) {
    this.use(db => db.prepare("INSERT OR IGNORE INTO mintbot_plan_refs VALUES (?,?,?,?,?)")
      .run(this.generation, requestId, kind, id, Date.now()));
  }

  planRefs(requestId: string, through = Number.MAX_SAFE_INTEGER) {
    return this.use(db => db.prepare(`SELECT kind, plan_id AS id FROM mintbot_plan_refs
      WHERE generation=? AND request_id=? AND linked_at<=? ORDER BY linked_at DESC LIMIT 6`)
      .all(this.generation, requestId, through));
  }

  pending() {
    const {accepted,finished}=this.frontier();
    return accepted>finished;
  }

  accept(input: AcceptedInput): void {
    this.use(db => {
      if (db.prepare("SELECT 1 FROM task_authorities WHERE id=?").get(input.id)) throw new Error("该请求标识已用于任务操作。");
      const refs = pastedTextIsRequest(input.text) ? input.files.flatMap(file => file.pastedTextId ? [file.pastedTextId] : []) : [];
      db.prepare(
        "INSERT INTO inputs (id, text, source, files, names, pasted_text_refs, timestamp, generation, cutoff, reply_to_notice, reply_topic_id, client_id, state, visible_reply_parts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 1)"
      ).run(input.id, input.text, JSON.stringify(input.source ?? null), JSON.stringify(input.files),
        input.files.map(f => f.name).join("、") || null, refs.length ? JSON.stringify(refs) : null, Date.now(), this.generation,
        input.cutoff ?? null, input.replyToNotice ?? null, input.topicId ?? null, input.clientId ?? null);
    });
  }

  claimNext(): (AcceptedInput & { receivedAt: number }) | undefined {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const row = db.prepare(`UPDATE inputs SET state = 'running' WHERE rowid = (
        SELECT rowid FROM inputs WHERE generation=? AND state = 'queued' ORDER BY rowid LIMIT 1
      ) RETURNING id, text, source, files, timestamp, cutoff, reply_to_notice, reply_topic_id, client_id`).get(this.generation);
      if (row) return {
        id: String(row.id), text: String(row.text), cutoff:row.cutoff == null ? undefined : Number(row.cutoff), receivedAt: Number(row.timestamp), ...(row.reply_to_notice ? {replyToNotice:String(row.reply_to_notice)} : {}),
        source: JSON.parse(String(row.source)) ?? undefined, files: JSON.parse(String(row.files)),
        ...(typeof row.client_id === "string" ? {clientId: row.client_id} : {}),
        topicId: typeof row.reply_topic_id==="string" ? row.reply_topic_id : undefined,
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
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM task_authorities WHERE generation=?").run(this.generation);
        db.prepare(`UPDATE inputs SET text='',files=NULL,names=NULL,pasted_text_refs=NULL,source=NULL,client_id=NULL,issue=NULL,
          cutoff=NULL,reply_to_notice=NULL,reply_topic_id=NULL,state='cleared' WHERE generation=?`).run(this.generation);
        db.prepare("DELETE FROM reply_read_state WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM session_creations WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_topic_refs WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_topics WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_follow_ups WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_research_window WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_plan_refs WHERE generation=?").run(this.generation);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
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

  historyTurns(ids:string[]): Map<string,{position:number; visibleReplyParts:boolean; topicId?:string}> {
    const known=new Map<string,{position:number; visibleReplyParts:boolean; topicId?:string}>();
    if(!ids.length || !existsSync(this.file)) return known;
    this.use(db=>{
      for(let i=0;i<ids.length;i+=400) {
        const part=ids.slice(i,i+400);
        const sql="SELECT id,rowid,generation,state,visible_reply_parts,reply_topic_id FROM inputs WHERE id IN (" + part.map(()=>"?").join(",") + ")";
        for(const row of db.prepare(sql).all(...part)) {
          const active=row.generation===this.generation && row.state!=="cleared";
          known.set(String(row.id),{position:active ? Number(row.rowid) : 0,visibleReplyParts:active && row.visible_reply_parts===1,
            topicId:active && typeof row.reply_topic_id==="string" ? row.reply_topic_id : undefined});
        }
      }
    });
    return known;
  }

  pendingImages(id: string) {
    if (!existsSync(this.file)) return [];
    return this.use(db => {
      const rows = db.prepare(`SELECT json_extract(file.value, '$.image') AS image
        FROM inputs, json_each(inputs.files) AS file
        WHERE inputs.id=? AND generation=? AND state IN ('queued','running')
          AND json_type(file.value,'$.image')='object'
        ORDER BY CAST(file.key AS INTEGER)`).all(id, this.generation);
      return attachmentImages(rows.map(row=>JSON.parse(String(row.image))));
    });
  }

  private inputRow(row: Record<string,unknown>): HistoryInput {
    const files: { name:string; image:0|1 }[] = typeof row.attachment_names==="string" ? JSON.parse(row.attachment_names) : [];
    const attachedFileNames = files.filter(file=>!file.image).map(file=>file.name);
    const imageCount = files.length-attachedFileNames.length;
    return {requestId:String(row.id),role:"user",text:String(row.text),timestamp:Number(row.timestamp),
      state:String(row.state),position:Number(row.rowid),cutoff:row.cutoff==null?undefined:Number(row.cutoff),
      attachments:row.names?String(row.names):undefined,issue:row.issue?String(row.issue):undefined,
      ...(files.length ? {attachedFileNames} : {}), ...(imageCount ? {imageCount} : {})};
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
    const query=`SELECT rowid,id,text,names,timestamp,issue,cutoff,state,
      (SELECT json_group_array(json_object('name',json_extract(file.value,'$.name'),'image',json_type(file.value,'$.image') IS 'object'))
        FROM json_each(inputs.files) AS file WHERE json_type(file.value,'$.name')='text') AS attachment_names FROM inputs
      WHERE generation=? AND state!='cleared' AND timestamp BETWEEN ? AND ? AND rowid<=?${anchor}
      ORDER BY timestamp ${direction},rowid ${direction} LIMIT ?`;
    return this.use(db=>db.prepare(query).all(this.generation,window.start,Math.min(bound.at,window.end),bound.throughRow,
      ...(window.anchor?[window.anchor.time,window.anchor.position]:[]),limit).map(row=>this.inputRow(row)));
  }

}
