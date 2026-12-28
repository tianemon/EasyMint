import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, lstatSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MintBotMessage, MintBotSource } from "../../shared/mintbot";
import { attachmentImages, type readMintBotAttachment } from "./mintbot-attachments";
import { pastedTextStore } from "./pasted-text";
import { MintBotTopics, mintBotTopicsSchema } from "./mintbot-topics";
import {DiscoveryProposals,discoveryProposalSchema} from "./mintbot-follow-up-proposals";
import { MintBotFollowUps, mintBotFollowUpsSchema } from "./mintbot-follow-ups";

import { MintBotCallMode,mintBotCallModeSchema } from "./mintbot-call-mode";

type Attachment = Awaited<ReturnType<typeof readMintBotAttachment>>;
export interface AcceptedInput {
  id: string;
  text: string;
  cutoff?: number;
  replyToNotice?: string;
  quote?:import("../../shared/mintbot").MintBotQuote & { originalRequestId?:string };
  topicId?: string;
  source?: MintBotSource;
  clientId?: string;
  /** Original accepted typed send in an authenticated, already connected desktop call. */
  callId?: string;
  relayDelivery?: "voice"|"chat";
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
  read?: true;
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
  readonly callMode:MintBotCallMode;
  readonly topics: MintBotTopics;
  readonly followUps: MintBotFollowUps;
  readonly discovery: DiscoveryProposals;

  constructor(private directory: string, readonly generation: string, private readPastedText = (id: string) => pastedTextStore().readAllSync(id)) {
    this.file = path.join(directory, "inputs.sqlite");
    this.callMode=new MintBotCallMode(action=>this.use(action),generation);
    this.topics = new MintBotTopics(action=>this.use(action),generation);
    this.followUps = new MintBotFollowUps(action => this.use(action), generation);
    this.discovery=new DiscoveryProposals(action=>this.use(action),generation);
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
        visible_reply_parts INTEGER NOT NULL DEFAULT 0, reply_to_notice TEXT, reply_topic_id TEXT, client_id TEXT, model_read_at INTEGER, call_id TEXT, call_image_count INTEGER, relay_delivery TEXT
      );
      CREATE INDEX IF NOT EXISTS inputs_state ON inputs(state);
      CREATE TABLE IF NOT EXISTS mintbot_execution_targets (
        generation TEXT NOT NULL, request_id TEXT NOT NULL, task_id TEXT NOT NULL, device_id TEXT NOT NULL,
        PRIMARY KEY(generation,request_id,task_id)
      );
      CREATE INDEX IF NOT EXISTS execution_task_lookup ON mintbot_execution_targets(generation,task_id);
      CREATE TABLE IF NOT EXISTS channel_welcome (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), generation TEXT, reply_entry TEXT, text TEXT
      );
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
      CREATE TABLE IF NOT EXISTS remote_session_submissions (
        generation TEXT NOT NULL, request_id TEXT NOT NULL, run_id TEXT NOT NULL, project_id TEXT NOT NULL, session_id TEXT NOT NULL,
        PRIMARY KEY(generation,request_id,run_id)
      );
      CREATE TABLE IF NOT EXISTS task_authorities (
        id TEXT PRIMARY KEY, generation TEXT NOT NULL, task_id TEXT NOT NULL, run_id TEXT NOT NULL,
        text TEXT NOT NULL, source TEXT, timestamp INTEGER NOT NULL, origin_request_id TEXT, client_id TEXT, main_work INTEGER
      );
      CREATE TABLE IF NOT EXISTS owner_commissions (
        id TEXT PRIMARY KEY REFERENCES task_authorities(id), generation TEXT NOT NULL, received INTEGER NOT NULL, completed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS owner_workbooks (
        id TEXT PRIMARY KEY, generation TEXT NOT NULL, owner TEXT NOT NULL REFERENCES task_authorities(id),
        name TEXT NOT NULL, digest TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS owner_workbooks_source ON owner_workbooks(generation,owner);
      CREATE TABLE IF NOT EXISTS chat_checklists (generation TEXT NOT NULL, id TEXT NOT NULL, ref TEXT NOT NULL, PRIMARY KEY(generation,id), UNIQUE(generation,ref));
      CREATE TABLE IF NOT EXISTS chat_checkitems (generation TEXT NOT NULL, checklist TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(generation,checklist,id));
      CREATE TABLE IF NOT EXISTS chat_user_reactions (generation TEXT NOT NULL, ref TEXT NOT NULL, emoji TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(generation,ref));
      CREATE TABLE IF NOT EXISTS chat_pin_edges (generation TEXT NOT NULL, kind TEXT NOT NULL, pin_key TEXT NOT NULL, edge TEXT NOT NULL, PRIMARY KEY(generation,kind,pin_key));
      CREATE TABLE IF NOT EXISTS chat_pins (generation TEXT NOT NULL, ref TEXT NOT NULL, PRIMARY KEY(generation,ref));
      CREATE TABLE IF NOT EXISTS private_chat_file_content (id TEXT PRIMARY KEY, generation TEXT NOT NULL, sha256 TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS office_publications (
        id TEXT PRIMARY KEY, generation TEXT NOT NULL, owner TEXT NOT NULL, name TEXT NOT NULL, digest TEXT NOT NULL,
        execution_id TEXT,
        FOREIGN KEY (owner) REFERENCES inputs(id)
      );
      CREATE INDEX IF NOT EXISTS office_publications_owner ON office_publications(generation,owner);
      CREATE TABLE IF NOT EXISTS delivered_metadata (id TEXT PRIMARY KEY,size INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS file_publication_sources (source_id TEXT NOT NULL, blob_id TEXT NOT NULL, PRIMARY KEY(source_id,blob_id));
      CREATE TABLE IF NOT EXISTS file_reply_attachments (
        generation TEXT NOT NULL, owner TEXT NOT NULL, blob_id TEXT NOT NULL,
        PRIMARY KEY(generation,owner,blob_id)
      );
      CREATE TABLE IF NOT EXISTS file_receipts (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL, digest TEXT NOT NULL,
        identity TEXT, UNIQUE(owner, version, path, digest)
      );
      CREATE TABLE IF NOT EXISTS group_forwards (
        generation TEXT NOT NULL, event_id TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY(generation,event_id)
      );
      CREATE TABLE IF NOT EXISTS voice_publications (
        generation TEXT NOT NULL,owner TEXT NOT NULL,call_id TEXT NOT NULL,operation TEXT NOT NULL,
        line_id TEXT NOT NULL,text TEXT NOT NULL,at INTEGER NOT NULL,also_speak INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(generation,owner,call_id,operation));
      CREATE TABLE IF NOT EXISTS voice_relay_refs (
        generation TEXT NOT NULL, owner TEXT NOT NULL, request_id TEXT NOT NULL, call_id TEXT NOT NULL, delivery TEXT NOT NULL,
        PRIMARY KEY(generation,owner,request_id));
      ${mintBotCallModeSchema}
      ${mintBotTopicsSchema}
      ${mintBotFollowUpsSchema}
      ${discoveryProposalSchema}`);
    if(!db.prepare("PRAGMA table_info(voice_publications)").all().some(c=>c.name==="also_speak"))
      db.exec("ALTER TABLE voice_publications ADD COLUMN also_speak INTEGER NOT NULL DEFAULT 0");
    if(!db.prepare("PRAGMA table_info(chat_user_reactions)").all().some(c=>c.name==="updated_at"))
      db.exec("ALTER TABLE chat_user_reactions ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0");
    const columns = db.prepare("PRAGMA table_info(inputs)").all();
    if (!columns.some(c=>c.name==="reply_quote"))db.exec("ALTER TABLE inputs ADD COLUMN reply_quote TEXT");
    if (!columns.some(c => c.name === "generation")) db.exec("ALTER TABLE inputs ADD COLUMN generation TEXT");
    if (!columns.some(c => c.name === "cutoff")) db.exec("ALTER TABLE inputs ADD COLUMN cutoff INTEGER");
    if (!columns.some(c => c.name === "reply_to_notice")) db.exec("ALTER TABLE inputs ADD COLUMN reply_to_notice TEXT");
    if (!columns.some(c => c.name === "visible_reply_parts")) db.exec("ALTER TABLE inputs ADD COLUMN visible_reply_parts INTEGER NOT NULL DEFAULT 0");
    if (!columns.some(c => c.name === "reply_topic_id")) db.exec("ALTER TABLE inputs ADD COLUMN reply_topic_id TEXT");
    if (!columns.some(c => c.name === "pasted_text_refs")) db.exec("ALTER TABLE inputs ADD COLUMN pasted_text_refs TEXT");
    if (!columns.some(c => c.name === "call_id")) db.exec("ALTER TABLE inputs ADD COLUMN call_id TEXT");
    if (!columns.some(c => c.name === "relay_delivery")) db.exec("ALTER TABLE inputs ADD COLUMN relay_delivery TEXT");
    if (!columns.some(c => c.name === "call_image_count")) db.exec("ALTER TABLE inputs ADD COLUMN call_image_count INTEGER");
    if (!columns.some(c => c.name === "model_read_at")) db.exec("ALTER TABLE inputs ADD COLUMN model_read_at INTEGER");
    if (!columns.some(c => c.name === "client_id")) db.exec("ALTER TABLE inputs ADD COLUMN client_id TEXT");
    db.exec("CREATE INDEX IF NOT EXISTS inputs_voice_relay ON inputs(generation,call_id,client_id) WHERE relay_delivery IS NOT NULL");
    db.exec("CREATE INDEX IF NOT EXISTS inputs_history_time ON inputs(generation,timestamp)");
    const authorities = db.prepare("PRAGMA table_info(task_authorities)").all();
    if (!authorities.some(c => c.name === "origin_request_id")) db.exec("ALTER TABLE task_authorities ADD COLUMN origin_request_id TEXT");
    if (!authorities.some(c => c.name === "client_id")) db.exec("ALTER TABLE task_authorities ADD COLUMN client_id TEXT");
    if (!authorities.some(c => c.name === "main_work")) db.exec("ALTER TABLE task_authorities ADD COLUMN main_work INTEGER");
    if (!db.prepare("PRAGMA table_info(office_publications)").all().some(c=>c.name==="execution_id"))
      db.exec("ALTER TABLE office_publications ADD COLUMN execution_id TEXT");
  }

  publishVoice(owner:string,callId:string,operation:string,lineId:string,text:string,alsoSpeak=false){
    return this.use(db=>{
      const args=[this.generation,owner,callId,operation];
      db.prepare("INSERT OR IGNORE INTO voice_publications(generation,owner,call_id,operation,line_id,text,at,also_speak) VALUES (?,?,?,?,?,?,?,?)").run(...args,lineId,text,Date.now(),Number(alsoSpeak));
      const row=db.prepare("SELECT text,line_id,also_speak FROM voice_publications WHERE generation=? AND owner=? AND call_id=? AND operation=?").get(...args);
      return row?.text===text&&row.line_id===lineId&&row.also_speak===Number(alsoSpeak);
    });
  }
  voicePublication(requestId:string){
    return this.use(db=>{
      const row=db.prepare("SELECT text,also_speak FROM voice_publications WHERE generation=? AND operation=?").get(this.generation,requestId);
      return row?{text:String(row.text),delivery:row.also_speak?"both" as const:"chat" as const}:undefined;
    });
  }
  // Passive receipts live in the main history even before Pi has its first turn.
  // They are never owner inputs, scheduled work, or requests for a model response.
  recordGroupForward(eventId: string, text: string) {
    return this.use(db => db.prepare("INSERT OR IGNORE INTO group_forwards(generation,event_id,text,at) VALUES (?,?,?,?)")
      .run(this.generation, eventId, text, Date.now()).changes > 0);
  }

  groupForwardCount() {
    return this.use(db => Number(db.prepare("SELECT count(*) AS n FROM group_forwards WHERE generation=?").get(this.generation)?.n ?? 0));
  }

  groupForwards(until: number) {
    return this.use(db => db.prepare("SELECT event_id AS id,text,at AS timestamp,rowid AS position FROM group_forwards WHERE generation=? AND at<=? ORDER BY at,rowid")
      .all(this.generation, until) as unknown as { id: string; text: string; timestamp: number; position: number }[]);
  }

  voicePublications(until:number,owner?:string){
    return this.use(db=>db.prepare("SELECT operation,call_id AS callId,line_id AS lineId,text,at AS timestamp,rowid AS position FROM voice_publications WHERE generation=? AND at<=? AND (? IS NULL OR owner=?) ORDER BY at,rowid").all(this.generation,until,owner??null,owner??null) as unknown as {operation:string;callId:string;lineId:string;text:string;timestamp:number;position:number}[]);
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

  /** Only a successful send (not a follow or a model-supplied id) binds a follow-up to this execution. */
  recordRemoteSubmission(request:string,run:string,project:string,session:string) {
    this.use(db=>db.prepare("INSERT OR IGNORE INTO remote_session_submissions VALUES(?,?,?,?,?)")
      .run(this.generation,request,run,project,session));
  }

  previousRemoteSubmission(request:string) {
    return this.use(db=>{
      const rows=db.prepare(`SELECT run_id,project_id,session_id FROM remote_session_submissions WHERE generation=? AND request_id=(
        SELECT prev.id FROM inputs cur JOIN inputs prev ON prev.generation=cur.generation AND prev.client_id IS cur.client_id
        WHERE cur.generation=? AND cur.id=? AND prev.rowid<cur.rowid AND prev.state!='cleared'
        ORDER BY prev.rowid DESC LIMIT 1) LIMIT 2`).all(this.generation,this.generation,request);
      if(rows.length===1) return {runId:String(rows[0].run_id),projectId:String(rows[0].project_id),sessionId:String(rows[0].session_id)};
    });
  }

  sessionCreationRefs(requestId:string):string[] {
    if (!existsSync(this.file)) return [];
    return this.use(db => db.prepare("SELECT project_id,operation_id,completed FROM session_creations WHERE generation=? AND owner=?")
      .all(this.generation,requestId).map(row => (row.completed ? "已创建 " : "待核对 ") + row.project_id + "/" + row.operation_id));
  }

  saveFile(owner: string, version: number, file: string, action: string, body: string, write: () => {identity:string;size?:number;contentDigest?:string}, noEffect: (error:unknown) => boolean, privateCreate = false) {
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
      let result: {identity:string;size?:number;contentDigest?:string};
      try { result = write(); }
      catch (error) {
        // Release only a reservation for which the filesystem layer proved that no write took place.
        if (noEffect(error)) db.prepare("DELETE FROM file_receipts WHERE id=?").run(id);
        throw error;
      }
      db.exec("BEGIN");
      try {
        if (result.size!==undefined) db.prepare("INSERT INTO delivered_metadata(id,size) VALUES (?,?)").run(id,result.size);
        if (privateCreate && action==="create" || result.contentDigest) db.prepare("INSERT INTO private_chat_file_content(id,generation,sha256) VALUES(?,?,?)").run(id,this.generation,result.contentDigest ?? createHash("sha256").update(body).digest("hex"));
        db.prepare("UPDATE file_receipts SET identity=? WHERE id=?").run(result.identity,id);
        db.exec("COMMIT");
      } catch(error) { db.exec("ROLLBACK"); throw error; }
      return {id,path:file};
    });
  }

  /** A committed host blob, never a source-device path. Same receipt is published once. */
  /** A result may land on disk immediately before a crash. Reserve its exact identity
   * first; recovery is allowed to publish only that verified result to this input. */
  reserveOfficeFile(file:{id:string;owner:string;name:string;sha256:string}) {
    this.use(db => {
      if (!this.executing(db,file.owner)) throw new Error("请求已失效");
      // Platform requests have their own authenticated receipt. Never
      // fabricate an inputs row, which would also publish a chat file card.
      if(this.hasOwnerCommission(db,file.owner)){
        db.prepare("INSERT OR IGNORE INTO owner_workbooks(id,generation,owner,name,digest) VALUES (?,?,?,?,?)")
          .run(file.id,this.generation,file.owner,file.name,file.sha256);
        if(!db.prepare("SELECT 1 FROM owner_workbooks WHERE id=? AND generation=? AND owner=? AND name=? AND digest=?")
          .get(file.id,this.generation,file.owner,file.name,file.sha256))throw Error("表格交付标识冲突");
        return;
      }
      // Keep the foreign key on the authenticated user input. A later
      // continuation has a different delivery slot, not a second user row.
      const origin=file.owner===this.activeWork?String(this.requestRow(db,file.owner)?.origin_request_id):file.owner;
      db.prepare("INSERT OR IGNORE INTO office_publications(id,generation,owner,name,digest,execution_id) VALUES (?,?,?,?,?,?)")
        .run(file.id,this.generation,origin,file.name,file.sha256,origin===file.owner?null:file.owner);
      if (!db.prepare("SELECT 1 FROM office_publications WHERE id=? AND generation=? AND COALESCE(execution_id,owner)=? AND name=? AND digest=?")
        .get(file.id,this.generation,file.owner,file.name,file.sha256)) throw new Error("表格交付标识冲突");
    });
  }

  officeFiles(owner:string) {
    return this.use(db => db.prepare(`SELECT id,name,digest FROM office_publications WHERE generation=? AND COALESCE(execution_id,owner)=?
      UNION ALL SELECT id,name,digest FROM owner_workbooks WHERE generation=? AND owner=?`)
      .all(this.generation,owner,this.generation,owner).map(row => ({id:String(row.id),name:String(row.name),sha256:String(row.digest),owner})));
  }

  registerFile(receipt: {id:string;owner:string;name:string;size:number;sha256:string}, sourceReceiptId?:string, generatedImage=false) {
    return this.use(db => {
      const prior=db.prepare("SELECT owner,path,digest FROM file_receipts WHERE id=?").get(receipt.id);
      if(prior && (prior.owner!==receipt.owner || prior.path!==receipt.name || prior.digest!==receipt.sha256)) throw new Error("文件回执冲突。");
      const duplicate=db.prepare("SELECT id FROM file_receipts WHERE owner=? AND version=1 AND path=? AND digest=? AND identity='host-blob'")
        .get(receipt.owner,receipt.name,receipt.sha256);
      const id=duplicate ? String(duplicate.id) : receipt.id;
      db.exec("BEGIN");
      try {
        if(!duplicate) {
          db.prepare("INSERT OR IGNORE INTO file_receipts(id,owner,version,path,digest,identity) VALUES(?,?,1,?,?,?)")
            .run(id,receipt.owner,receipt.name,receipt.sha256,"host-blob");
          db.prepare("INSERT OR IGNORE INTO delivered_metadata(id,size) VALUES (?,?)").run(id,receipt.size);
        }
        db.prepare(`INSERT OR IGNORE INTO private_chat_file_content(id,generation,sha256)
          SELECT ?,generation,digest FROM office_publications WHERE id=? AND generation=? AND COALESCE(execution_id,owner)=? AND name=? AND digest=?`)
          .run(id,receipt.id,this.generation,receipt.owner,receipt.name,receipt.sha256);
        db.prepare(`INSERT OR IGNORE INTO private_chat_file_content(id,generation,sha256)
          SELECT ?,generation,digest FROM owner_workbooks WHERE id=? AND generation=? AND owner=? AND name=? AND digest=?`)
          .run(id,receipt.id,this.generation,receipt.owner,receipt.name,receipt.sha256);
        if(generatedImage) db.prepare("INSERT OR IGNORE INTO private_chat_file_content(id,generation,sha256) VALUES (?,?,?)").run(id,this.generation,receipt.sha256);
        if(sourceReceiptId) db.prepare("INSERT OR IGNORE INTO private_chat_file_content(id,generation,sha256) SELECT ?,generation,sha256 FROM private_chat_file_content WHERE id=? AND generation=? AND sha256=?").run(id,sourceReceiptId,this.generation,receipt.sha256);
        // Only supersede the precise local receipt provided to send_file, in this very message.
        if(sourceReceiptId) db.prepare(`INSERT OR IGNORE INTO file_publication_sources(source_id,blob_id)
          SELECT id,? FROM file_receipts WHERE id=? AND owner=? AND version=1 AND identity IS NOT NULL AND identity!='host-blob'`)
          .run(id,sourceReceiptId,receipt.owner);
        db.exec("COMMIT");
      } catch(error) { db.exec("ROLLBACK"); throw error; }
      return id;
    });
  }

  /** An explicit resend attaches the same immutable blob, without changing its download authority. */
  attachArchivedFile(owner:string, receipt:{id:string;owner:string}) {
    if (owner===receipt.owner) return;
    this.use(db => db.prepare("INSERT OR IGNORE INTO file_reply_attachments(generation,owner,blob_id) VALUES(?,?,?)")
      .run(this.generation,owner,receipt.id));
  }

  deliveryIndex(refs: {owner:string; version:number}[]) {
    const files = new Map<string, {id:string; path:string; size?:number}[]>();
    if (!refs.length || !existsSync(this.file)) return files;
    this.use(db => {
      const query = db.prepare("SELECT f.id,f.path,m.size FROM file_receipts f LEFT JOIN delivered_metadata m ON m.id=f.id WHERE owner=? AND version=? AND identity IS NOT NULL AND NOT EXISTS(SELECT 1 FROM file_publication_sources s WHERE s.source_id=f.id) ORDER BY f.rowid");
      const attached = db.prepare(`SELECT f.id,f.path,m.size FROM file_reply_attachments a
        JOIN file_receipts f ON f.id=a.blob_id AND f.identity='host-blob'
        LEFT JOIN delivered_metadata m ON m.id=f.id WHERE a.generation=? AND a.owner=? ORDER BY a.rowid`);
      for (const {owner,version} of refs) {
        const key = owner + "/" + version;
        if (files.has(key)) continue;
        const rows=query.all(owner,version);
        if (version===1) rows.push(...attached.all(this.generation,owner));
        files.set(key,rows.map(row => ({id:String(row.id),path:String(row.path),...(typeof row.size==="number"?{size:row.size}:{})})));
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

  privateChatSource(file:string) {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const row=db.prepare("SELECT f.identity,p.sha256 FROM file_receipts f JOIN private_chat_file_content p ON p.id=f.id WHERE f.path=? AND p.generation=? AND f.identity!='host-blob' ORDER BY f.rowid DESC LIMIT 1").get(file,this.generation);
      if(row) return {identity:String(row.identity),sha256:String(row.sha256)};
    });
  }

  privateChatDigest(id: string): string | undefined {
    if (!existsSync(this.file)) return;
    return this.use(db => db.prepare("SELECT sha256 FROM private_chat_file_content WHERE generation=? AND id=?").get(this.generation,id)?.sha256 as string | undefined);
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

  /** A continuation owns its own attachments, never a second copy of the
   * user's input. A durable alias is not permission to run another turn. */
  private activeWork?: string;
  // Only the host's verified owner-DM consumer can create this scope. A
  // missing device ID, a group forward or a task receipt alone never can.
  private ownerTurn?: { id:string; text:string; received:number; signal:AbortSignal; saved:boolean };

  openOwnerTurn(id:string,text:string,received:number,signal:AbortSignal) {
    if(this.ownerTurn)throw Error("主会话正在处理本人消息。");
    const turn=this.ownerTurn={id,text,received,signal,saved:false};
    return (completed:boolean)=>{
      if(this.ownerTurn!==turn)return;
      this.ownerTurn=undefined;
      if(completed&&turn.saved&&!signal.aborted)this.use(db=>db.prepare(
        "UPDATE owner_commissions SET completed=1 WHERE id=? AND generation=?").run(id,this.generation));
    };
  }

  retainOwnerCommission(id:string) {
    const turn=this.ownerTurn;
    if(!turn||turn.id!==id||turn.saved)return;
    turn.signal.throwIfAborted();
    this.rememberTaskRequest({id,runId:id,taskId:id,text:turn.text});
    this.use(db=>db.prepare("INSERT OR IGNORE INTO owner_commissions(id,generation,received) VALUES(?,?,?)").run(id,this.generation,turn.received));
    turn.saved=true;
  }

  ownerCandidateAt(id:string,stage:"record"|"process"):number|undefined{
    if(stage==="record")return this.ownerTurn?.id===id&&!this.ownerTurn.signal.aborted?this.ownerTurn.received:undefined;
    if(!existsSync(this.file))return;
    return this.use(db=>db.prepare("SELECT received FROM owner_commissions WHERE generation=? AND id=? AND completed=1")
      .get(this.generation,id)?.received as number|undefined);
  }

  ownerCommission(id:string|undefined) {
    if(!id||!existsSync(this.file))return false;
    return this.use(db=>this.hasOwnerCommission(db,id));
  }

  private hasOwnerCommission(db:DatabaseSync,id:string) {
    return !!db.prepare(`SELECT 1 FROM task_authorities t JOIN owner_commissions o
      ON o.id=COALESCE(t.origin_request_id,t.id) AND o.generation=t.generation
      WHERE t.id=? AND t.generation=?`).get(id,this.generation);
  }

  private heldUploads?: Set<string>;

  mainWorkFiles(id:string):Attachment[] {
    if(this.activeWork!==id)return [];
    return this.use(db=>{
      const row=db.prepare(`SELECT i.files FROM inputs i JOIN task_authorities a
        ON a.generation=i.generation AND a.origin_request_id=i.id
        WHERE a.id=? AND a.generation=? AND a.main_work=1 AND i.state='done'`).get(id,this.generation);
      return typeof row?.files==="string"?JSON.parse(row.files):[];
    });
  }

  /** Keep pending uploads in their existing input only while the foreground
   * has work to resume. Reconcile orphaned holds after a restart, too. */
  releaseWorkFiles(owners:ReadonlySet<string>) {
    if(!this.heldUploads){
      this.heldUploads=new Set(existsSync(this.file)?this.use(db=>db.prepare(
        "SELECT id FROM inputs WHERE generation=? AND state='done' AND files IS NOT NULL"
      ).all(this.generation).map(row=>String(row.id))):[]);
    }
    for(const id of this.heldUploads){
      if(owners.has(id))continue;
      this.use(db=>db.prepare("UPDATE inputs SET files=NULL WHERE generation=? AND id=? AND state='done'").run(this.generation,id));
      this.heldUploads.delete(id);
    }
  }
  beginMainWork(id:string, requestId:string, task:{taskId:string;runId:string}) {
    if(this.activeWork)throw Error("主会话已有续做中的任务。");
    const original=this.rememberTaskRequest({id,taskId:task.taskId,runId:task.runId,originRequestId:requestId});
    if(!original)throw Error("原始委托已失效。");
    this.use(db=>db.prepare("UPDATE task_authorities SET main_work=1 WHERE generation=? AND id=?").run(this.generation,id));
    this.activeWork=id;
    return original;
  }

  endMainWork(id:string) {
    if(this.activeWork===id)this.activeWork=undefined;
  }

  currentDelivery(id:string) {
    return existsSync(this.file) && this.use(db=>{
      const owner=db.prepare("SELECT origin_request_id FROM task_authorities WHERE generation=? AND id=? AND main_work=1")
        .get(this.generation,id);
      return owner ? !!owner.origin_request_id && this.requestRow(db,String(owner.origin_request_id))?.origin==="chat" :
        !!db.prepare("SELECT 1 FROM inputs WHERE generation=? AND id=? AND state!='cleared'").get(this.generation,id);
    });
  }

  private executing(db:DatabaseSync,id:string) {
    if(this.ownerTurn?.id===id)return !this.ownerTurn.signal.aborted;
    if(id===this.activeWork){
      if(this.hasOwnerCommission(db,id))return true;
      const origin=this.requestRow(db,id)?.origin_request_id;
      return !!origin && !!db.prepare("SELECT 1 FROM inputs WHERE generation=? AND id=? AND state='done'").get(this.generation,String(origin));
    }
    return !!db.prepare("SELECT 1 FROM inputs WHERE generation=? AND id=? AND state='running'").get(this.generation,id);
  }

  executingChat(id:string) {
    return this.use(db=>this.executing(db,id));
  }

  quotedRef(id:string):string|undefined {
    return this.use(db=>db.prepare("SELECT json_extract(reply_quote,'$.ref') AS ref FROM inputs WHERE id=? AND generation=? AND state!='cleared'").get(id,this.generation)?.ref as string|undefined)??undefined;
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

  // Destination only; on every call recheck the live peer and its current grant.
  bindExecutionDevice(id:string, deviceId:string, taskId="") {
    this.use(db=>{
      if(!this.executing(db,id))throw new Error("保存请求已过期。");
      const owner=id===this.activeWork?String(this.requestRow(db,id)?.origin_request_id):id;
      db.prepare("INSERT OR REPLACE INTO mintbot_execution_targets(generation,request_id,task_id,device_id) VALUES(?,?,?,?)")
        .run(this.generation,owner,taskId,deviceId);
    });
  }

  executionBindings(ids:string[],tasks:string[]) {
    return this.use(db=>{
      const requests=JSON.stringify(ids);
      const bound=db.prepare(`SELECT device_id FROM mintbot_execution_targets WHERE generation=? AND
        (request_id IN (SELECT value FROM json_each(?)) OR task_id IN (SELECT value FROM json_each(?)))
        ORDER BY rowid DESC LIMIT 1`).get(this.generation,requests,JSON.stringify(tasks));
      const rows=db.prepare(`SELECT client_id FROM inputs WHERE generation=? AND state!='cleared'
        AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid`).all(this.generation,requests);
      return {deviceId:bound?.device_id as string|undefined,
        clients:[...new Set(rows.flatMap(row=>typeof row.client_id==="string" ? [row.client_id] : []))]};
    });
  }

  /** Check durable ownership without loading the original request or any attached text. */
  ownsHistoryRequest(id: string | undefined, clientId: string | undefined): boolean {
    if(!id || !existsSync(this.file))return false;
    return this.use(db=>{
      const owner=(key:string)=>db.prepare(`SELECT client_id,NULL AS origin_request_id FROM inputs
        WHERE id=? AND generation=? AND state!='cleared'`).get(key,this.generation)
        ?? db.prepare("SELECT client_id,origin_request_id FROM task_authorities WHERE id=? AND generation=?").get(key,this.generation);
      const row=owner(id);
      const original=row?.origin_request_id ? owner(String(row.origin_request_id)) : row;
      return !!original && !original.origin_request_id && (original.client_id??null)===(clientId??null);
    });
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

  /** Only return the status of user rows already visible to this client. */
  visibleQueuedIds(ids: readonly string[]): string[] {
    if (!ids.length || !existsSync(this.file)) return [];
    return this.use(db=>db.prepare(`SELECT id FROM inputs WHERE generation=? AND state='queued'
      AND id IN (SELECT value FROM json_each(?)) ORDER BY rowid`)
      .all(this.generation, JSON.stringify(ids)).map(row=>String(row.id)));
  }

  pending() {
    const {accepted,finished}=this.frontier();
    return accepted>finished;
  }

  accept(input: AcceptedInput,localCall?:{active:boolean}): void {
    this.use(db => {
      if (db.prepare("SELECT 1 FROM task_authorities WHERE id=?").get(input.id)) throw new Error("该请求标识已用于任务操作。");
      // A paste with its own accompanying message remains separately attributed material.
      // Only paste-only sends need their text restored as the original request.
      const refs = input.text.trim() ? [] : input.files.flatMap(file => file.pastedTextId ? [file.pastedTextId] : []);
      db.exec("BEGIN IMMEDIATE");
      try {
        if(localCall&&input.clientId)this.callMode.bind(db,input.clientId,input.id,localCall.active);
        db.prepare(
        "INSERT INTO inputs (id, text, source, files, names, pasted_text_refs, timestamp, generation, cutoff, reply_to_notice, reply_topic_id, client_id, call_id, call_image_count, relay_delivery, reply_quote, state, visible_reply_parts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 1)"
      ).run(input.id, input.text, JSON.stringify(input.source ?? null), JSON.stringify(input.files),
        input.files.map(f => f.name).join("、") || null, refs.length ? JSON.stringify(refs) : null, Date.now(), this.generation,
        input.cutoff ?? null, input.replyToNotice ?? null, input.topicId ?? null, input.clientId ?? null, input.callId ?? null,
        input.callId ? input.files.filter(f=>f.image?.type==="image").length : null,input.relayDelivery??null,input.quote?JSON.stringify(input.quote):null);
        db.exec("COMMIT");
      }catch(error){db.exec("ROLLBACK");throw error;}
    });
  }

  callInput(id:string,callId:string,owner:string){
    if(!existsSync(this.file))return null;
    return this.use(db=>{const row=db.prepare("SELECT call_image_count FROM inputs WHERE id=? AND generation=? AND call_id=? AND client_id=? AND (relay_delivery IS NULL OR call_image_count>0) AND state!='cleared'").get(id,this.generation,callId,owner);
      return row?{accepted:true as const,imageCount:Number(row.call_image_count)}:null;});
  }

  reserveRelay(owner:string,callId:string,id:string,delivery:"voice"|"chat"){
    this.use(db=>db.prepare("INSERT OR IGNORE INTO voice_relay_refs(generation,owner,call_id,request_id,delivery) VALUES(?,?,?,?,?)")
      .run(this.generation,owner,callId,id,delivery));
  }
  reservedRelay(owner:string,id:string){
    if(!existsSync(this.file))return;
    return this.use(db=>{
      const ref=db.prepare("SELECT call_id,delivery FROM voice_relay_refs WHERE generation=? AND owner=? AND request_id=?")
        .get(this.generation,owner,id);
      if(ref&&(ref.delivery==="voice"||ref.delivery==="chat"))return {callId:String(ref.call_id),delivery:ref.delivery as "voice"|"chat"};
    });
  }
  deliveredInputRows(bound:HistoryBound){
    if(!existsSync(this.file))return [];
    return this.use(db=>db.prepare(`WITH delivered AS (
        SELECT f.owner FROM file_receipts f WHERE f.version=1 AND f.identity IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM file_publication_sources s WHERE s.source_id=f.id)
        UNION
        SELECT owner FROM file_reply_attachments WHERE generation=?
      )
      SELECT i.id,delivered.owner,COALESCE(a.timestamp,i.timestamp) AS timestamp,i.rowid AS position,i.relay_delivery
      FROM delivered
      LEFT JOIN task_authorities a ON a.id=delivered.owner AND a.generation=? AND a.main_work=1
      JOIN inputs i ON i.id=COALESCE(a.origin_request_id,delivered.owner)
      WHERE i.generation=? AND i.state!='cleared' AND COALESCE(a.timestamp,i.timestamp)<=? AND i.rowid<=?
        AND delivered.owner IS NOT ?
        AND (i.relay_delivery IS NOT NULL OR i.state NOT IN ('queued','running'))`)
      .all(this.generation,this.generation,this.generation,bound.at,bound.throughRow,this.activeWork??null)
      .map(r=>({requestId:String(r.id),owner:String(r.owner),timestamp:Number(r.timestamp),position:Number(r.position),voice:r.relay_delivery!=null})));
  }
  inputOwner(requestId:string){
    if(!existsSync(this.file))return;
    return this.use(db=>db.prepare("SELECT client_id FROM inputs WHERE generation=? AND id=? AND state!='cleared'")
      .get(this.generation,requestId)?.client_id as string|undefined);
  }
  candidateInput(requestId:string,owner:string,stage:"record"|"process"):boolean{
    if(!existsSync(this.file))return false;
    return this.use(db=>!!db.prepare("SELECT 1 FROM inputs WHERE generation=? AND id=? AND client_id=? "+
      "AND (state='done' OR (?='record' AND (state='running' OR (state='queued' AND model_read_at IS NOT NULL))))")
      .get(this.generation,requestId,owner,stage));
  }
  privateCandidateRound(requestId:string,owner:string):HistoryBound|undefined{
    if(!existsSync(this.file))return;
    return this.use(db=>{
      const row=db.prepare("SELECT rowid AS position FROM inputs WHERE generation=? AND id=? AND client_id=? AND state='done' "+
        "AND (source IS NULL OR source='null') AND reply_quote IS NULL AND reply_to_notice IS NULL AND reply_topic_id IS NULL "+
        "AND call_id IS NULL AND relay_delivery IS NULL AND (files IS NULL OR files='[]')")
        .get(this.generation,requestId,owner);
      return row?{at:Number.MAX_SAFE_INTEGER,throughRow:Number(row.position)}:undefined;
    });
  }
  privateCallReplies(callIds:string[],owner:string){
    if(!callIds.length||!existsSync(this.file))return [];
    // Only the caller can see private results. A written publication already has its own bubble.
    return this.use(db=>db.prepare(`SELECT i.call_id,i.id FROM inputs i
      WHERE i.generation=? AND i.client_id=? AND i.call_id IN (${callIds.map(()=>"?").join(",")})
      AND i.relay_delivery='voice' AND i.state='done'
      AND NOT EXISTS(SELECT 1 FROM voice_publications p WHERE p.generation=i.generation AND p.operation=i.id)
      ORDER BY i.rowid`).all(this.generation,owner,...callIds)
      .map(r=>({callId:String(r.call_id),requestId:String(r.id)})));
  }
  callRelays(callId:string,owner:string){
    if(!existsSync(this.file))return [];
    return this.use(db=>db.prepare("SELECT id,state,issue,relay_delivery FROM inputs WHERE generation=? AND call_id=? AND client_id=? AND relay_delivery IS NOT NULL AND state!='cleared' ORDER BY rowid LIMIT 80")
      .all(this.generation,callId,owner).map(r=>({requestId:String(r.id),state:String(r.state),issue:String(r.issue??""),delivery:String(r.relay_delivery)})));
  }

  claimNext(): (AcceptedInput & { receivedAt: number }) | undefined {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const row = db.prepare(`UPDATE inputs SET state = 'running' WHERE rowid = (
        SELECT rowid FROM inputs WHERE generation=? AND state='queued' ORDER BY rowid LIMIT 1
      ) RETURNING id, text, source, files, timestamp, cutoff, reply_to_notice, reply_topic_id, client_id, call_id, relay_delivery, reply_quote`).get(this.generation);
      if (row) return {
        id: String(row.id), text: String(row.text), cutoff:row.cutoff == null ? undefined : Number(row.cutoff), receivedAt: Number(row.timestamp), ...(row.reply_to_notice ? {replyToNotice:String(row.reply_to_notice)} : {}),
        ...(typeof row.reply_quote==="string"?{quote:JSON.parse(row.reply_quote)}:{}),
        source: JSON.parse(String(row.source)) ?? undefined, files: JSON.parse(String(row.files)),
        ...(typeof row.client_id === "string" ? {clientId: row.client_id} : {}),
        ...(typeof row.call_id === "string" ? {callId:row.call_id} : {}),
        ...(row.relay_delivery==="voice"||row.relay_delivery==="chat"?{relayDelivery:row.relay_delivery}:{}),
        topicId: typeof row.reply_topic_id==="string" ? row.reply_topic_id : undefined,
      };
    });
  }

  markModelRead(id:string, steered=false): boolean {
    return this.use(db=>Number(db.prepare(`UPDATE inputs SET model_read_at=? WHERE id=? AND generation=?
      AND (state='running' OR (?=1 AND state='queued')) AND model_read_at IS NULL`).run(Date.now(),id,this.generation,Number(steered)).changes)>0);
  }

  isNextQueued(id: string) {
    return this.use(db=>db.prepare("SELECT id FROM inputs WHERE generation=? AND state='queued' ORDER BY rowid LIMIT 1").get(this.generation)?.id === id);
  }

  /** The SDK branch owns steer admission. An unconsumed request stays queued. */
  finishSteered(id: string, state: "done" | "failed" | "interrupted" | "stopped", issue?: string) {
    return this.use(db=>!!db.prepare(`UPDATE inputs SET state=?,issue=?,files=NULL,
      model_read_at=CASE WHEN ?='done' THEN COALESCE(model_read_at,?) ELSE model_read_at END
      WHERE generation=? AND id=? AND state='queued'`).run(state,issue??null,state,Date.now(),this.generation,id).changes);
  }

  finish(id: string, state: Exclude<InputState, "queued" | "running">, issue?: string, holdUploads=false): void {
    const hold=holdUploads&&state==="done";
    this.use(db => db.prepare("UPDATE inputs SET state = ?, issue = ?, files = CASE WHEN ? THEN files ELSE NULL END WHERE id = ? AND generation = ? AND state = 'running'")
      .run(state, issue ?? null, Number(hold),id, this.generation));
    if(hold)this.heldUploads?.add(id);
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

  pinChecklists():import("../../shared/mintbot").MintBotPinnedChecklist[] {
    return this.use(db=>{
      const rows=db.prepare("SELECT c.id,c.ref,i.id item,i.text,i.checked,e.edge FROM chat_checklists c JOIN chat_checkitems i ON c.id=i.checklist AND c.generation=i.generation LEFT JOIN chat_pin_edges e ON e.generation=c.generation AND e.kind='checklist' AND e.pin_key=c.id WHERE c.generation=? ORDER BY c.rowid DESC,i.rowid").all(this.generation);
      const cards=new Map<string,import("../../shared/mintbot").MintBotPinnedChecklist>();
      for(const row of rows){
        const id=String(row.id), card:import("../../shared/mintbot").MintBotPinnedChecklist=cards.get(id)??{id,ref:String(row.ref),items:[],...(row.edge==="left"||row.edge==="right"?{pinEdge:row.edge}:{})};
        card.items.push({id:String(row.item),text:String(row.text),checked:!!row.checked});cards.set(id,card);
      }
      return [...cards.values()];
    });
  }
  addPinChecklist(ref:string,texts:string[],edge?:import("../../shared/mintbot").MintBotPinEdge):string {
    return this.use(db=>{
      db.exec("BEGIN IMMEDIATE");
      try{
        const prior=db.prepare("SELECT id FROM chat_checklists WHERE generation=? AND ref=?").get(this.generation,ref);
        if(prior){db.exec("COMMIT");return String(prior.id);}
        const id=randomUUID();
        db.prepare("INSERT INTO chat_checklists VALUES(?,?,?)").run(this.generation,id,ref);
        if(edge)db.prepare("INSERT INTO chat_pin_edges VALUES(?,'checklist',?,?)").run(this.generation,id,edge);
        const insert=db.prepare("INSERT INTO chat_checkitems(generation,checklist,id,text) VALUES(?,?,?,?)");
        for(const text of texts)insert.run(this.generation,id,randomUUID(),text);
        db.exec("COMMIT");return id;
      }catch(err){db.exec("ROLLBACK");throw err;}
    });
  }
  setPinItem(id:string,item:string,checked:boolean):boolean {
    return this.use(db=>!!db.prepare("UPDATE chat_checkitems SET checked=? WHERE generation=? AND checklist=? AND id=?")
      .run(Number(checked),this.generation,id,item).changes);
  }
  setPinItemWithReceipt(id:string,item:string,checked:boolean) {
    return this.use(db=>{
      db.exec("BEGIN IMMEDIATE");
      try{
        const value=Number(checked);
        const changed=!!db.prepare("UPDATE chat_checkitems SET checked=? WHERE generation=? AND checklist=? AND id=? AND checked<>?")
          .run(value,this.generation,id,item,value).changes;
        const rows=db.prepare("SELECT id,text,checked FROM chat_checkitems WHERE generation=? AND checklist=? ORDER BY rowid").all(this.generation,id);
        const result=rows.some(row=>row.id===item)?{changed,checklist:{items:rows.map(row=>({id:String(row.id),text:String(row.text),checked:!!row.checked}))}}:null;
        db.exec("COMMIT");return result;
      }catch(error){db.exec("ROLLBACK");throw error;}
    });
  }
  removePinChecklist(id:string):boolean {
    return this.use(db=>{
      db.exec("BEGIN IMMEDIATE");
      try{
        db.prepare("DELETE FROM chat_checkitems WHERE generation=? AND checklist=?").run(this.generation,id);
        db.prepare("DELETE FROM chat_pin_edges WHERE generation=? AND kind='checklist' AND pin_key=?").run(this.generation,id);
        const changed=!!db.prepare("DELETE FROM chat_checklists WHERE generation=? AND id=?").run(this.generation,id).changes;
        db.exec("COMMIT");return changed;
      }catch(err){db.exec("ROLLBACK");throw err;}
    });
  }
  pinRefs():string[] {
    return this.use(db=>db.prepare("SELECT ref FROM chat_pins WHERE generation=? ORDER BY rowid DESC").all(this.generation).map(row=>String(row.ref)));
  }
  pinEdges() {
    return this.use(db=>new Map(db.prepare("SELECT pin_key,edge FROM chat_pin_edges WHERE generation=? AND kind='reply'").all(this.generation)
      .flatMap(row=>row.edge==="left"||row.edge==="right"?[[String(row.pin_key),row.edge as import("../../shared/mintbot").MintBotPinEdge] as const]:[])));
  }
  setPin(ref:string,pinned:boolean,edge?:import("../../shared/mintbot").MintBotPinEdge):void {
    this.use(db=>{
      db.exec("BEGIN IMMEDIATE");
      try {
        const {changes}=db.prepare(pinned ? "INSERT OR IGNORE INTO chat_pins(generation,ref) VALUES (?,?)" :
          "DELETE FROM chat_pins WHERE generation=? AND ref=?").run(this.generation,ref);
        if(pinned && changes && edge)db.prepare("INSERT OR REPLACE INTO chat_pin_edges VALUES(?,'reply',?,?)").run(this.generation,ref,edge);
        if(!pinned || (changes && !edge))db.prepare("DELETE FROM chat_pin_edges WHERE generation=? AND kind='reply' AND pin_key=?").run(this.generation,ref);
        db.exec("COMMIT");
      }catch(error){db.exec("ROLLBACK");throw error;}
    });
  }

  userReactions(refs: string[]): Map<string,string> {
    const result=new Map<string,string>();
    if (!refs.length) return result;
    return this.use(db=>{
      for (let start=0;start<refs.length;start+=200) {
        const page=refs.slice(start,start+200);
        const values=db.prepare(`SELECT ref,emoji FROM chat_user_reactions WHERE generation=? AND ref IN (${page.map(()=>"?").join(",")})`)
          .all(this.generation,...page) as {ref:string;emoji:string}[];
        for (const {ref,emoji} of values) result.set(ref,emoji);
      }
      return result;
    });
  }

  recentUserReactions(before:number, limit:number): {ref:string;emoji:string}[] {
    return this.use(db=>db.prepare("SELECT ref,emoji FROM chat_user_reactions WHERE generation=? AND updated_at<=? ORDER BY updated_at DESC,rowid DESC LIMIT ?")
      .all(this.generation,before,limit) as {ref:string;emoji:string}[]);
  }

  setUserReaction(ref: string, emoji: string|null): boolean {
    return this.use(db=>Number((emoji===null
      ? db.prepare("DELETE FROM chat_user_reactions WHERE generation=? AND ref=?").run(this.generation,ref)
      : db.prepare(`INSERT INTO chat_user_reactions(generation,ref,emoji,updated_at) VALUES (?,?,?,?)
          ON CONFLICT(generation,ref) DO UPDATE SET emoji=excluded.emoji,updated_at=excluded.updated_at WHERE emoji<>excluded.emoji`).run(this.generation,ref,emoji,Date.now())).changes)>0);
  }

  clearHistory() {
    if (!existsSync(this.file)) return;
    this.use(db => {
      db.exec("PRAGMA secure_delete=ON");
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM office_publications WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM chat_checkitems WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM chat_checklists WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM chat_user_reactions WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM chat_pins WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM chat_pin_edges WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM group_forwards WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM voice_publications WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM voice_relay_refs WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM voice_mode_events WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_execution_targets WHERE generation=?").run(this.generation);
        db.prepare(`DELETE FROM private_chat_file_content WHERE generation=? AND id IN
          (SELECT id FROM owner_workbooks WHERE generation=?)`).run(this.generation,this.generation);
        db.prepare("DELETE FROM owner_workbooks WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM owner_commissions WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM task_authorities WHERE generation=?").run(this.generation);
        db.prepare(`UPDATE inputs SET text='',files=NULL,names=NULL,pasted_text_refs=NULL,source=NULL,client_id=NULL,issue=NULL,
          call_id=NULL,call_image_count=NULL,relay_delivery=NULL,reply_quote=NULL,cutoff=NULL,reply_to_notice=NULL,reply_topic_id=NULL,model_read_at=NULL,state='cleared' WHERE generation=?`).run(this.generation);
        db.prepare("DELETE FROM reply_read_state WHERE generation=?").run(this.generation);
        // Keep the one-time receipt after reset, but remove its reference and copy.
        db.prepare("UPDATE channel_welcome SET generation=NULL,reply_entry=NULL,text=NULL WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM remote_session_submissions WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM session_creations WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_topic_refs WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_topics WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_follow_ups WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_research_window WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_discovery_proposals WHERE generation=?").run(this.generation);
        db.prepare("DELETE FROM mintbot_plan_refs WHERE generation=?").run(this.generation);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  /** Onboarding is a host-wide receipt, never another model turn. */
  recordChannelWelcome(requestId: string, entryId: string, text: string): boolean {
    return this.use(db => Number(db.prepare(`INSERT OR IGNORE INTO channel_welcome(singleton,generation,reply_entry,text)
      SELECT 1,?,?,? WHERE NOT EXISTS(
        SELECT 1 FROM inputs WHERE generation=? AND id<>? AND client_id IS NOT NULL AND state='done'
          AND relay_delivery IS NULL AND call_id IS NULL
      )`).run(this.generation,entryId,text,this.generation,requestId).changes)>0);
  }

  channelWelcome(): { entryId: string; text: string } | undefined {
    return this.use(db => {
      const row=db.prepare("SELECT reply_entry,text FROM channel_welcome WHERE singleton=1 AND generation=?").get(this.generation);
      if (typeof row?.reply_entry==="string" && typeof row.text==="string") return {entryId:row.reply_entry,text:row.text};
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

  historyTurns(ids:string[]): Map<string,{position:number; visibleReplyParts:boolean; relayDelivery?:"voice"|"chat"; topicId?:string}> {
    const known=new Map<string,{position:number; visibleReplyParts:boolean; relayDelivery?:"voice"|"chat"; topicId?:string}>();
    if(!ids.length || !existsSync(this.file)) return known;
    this.use(db=>{
      for(let i=0;i<ids.length;i+=400) {
        const part=ids.slice(i,i+400);
        const sql="SELECT id,rowid,generation,state,visible_reply_parts,relay_delivery,reply_topic_id FROM inputs WHERE id IN (" + part.map(()=>"?").join(",") + ")";
        for(const row of db.prepare(sql).all(...part)) {
          const active=row.generation===this.generation && row.state!=="cleared";
          known.set(String(row.id),{position:active ? Number(row.rowid) : 0,visibleReplyParts:active && row.visible_reply_parts===1,
            ...(row.relay_delivery==="voice"||row.relay_delivery==="chat"?{relayDelivery:row.relay_delivery}:{}),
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
      ...(typeof row.reply_quote==="string"?{quote:JSON.parse(row.reply_quote)}:{}),
      ...(row.model_read_at!=null?{read:true as const}:{}),
      state:String(row.state),position:Number(row.rowid),cutoff:row.cutoff==null?undefined:Number(row.cutoff),
      attachments:row.names?String(row.names):undefined,issue:row.issue?String(row.issue):undefined,
      ...(files.length ? {attachedFileNames} : {}), ...(imageCount ? {imageCount} : {})};
  }

  lastHistoryPosition(): number {
    if(!existsSync(this.file))return 0;
    return this.use(db=>Number(db.prepare("SELECT MAX(rowid) AS last FROM inputs WHERE generation=? AND state!='cleared'").get(this.generation)?.last??0));
  }

  getHistoryInput(id:string,bound:HistoryBound,includeRelay=false): HistoryInput | undefined {
    if(!existsSync(this.file)) return;
    return this.use(db=>{
      const row=db.prepare("SELECT rowid,id,text,names,timestamp,issue,cutoff,state,reply_quote,model_read_at FROM inputs WHERE id=? AND generation=? AND state!='cleared' AND timestamp<=? AND rowid<=? AND (relay_delivery IS NULL OR call_image_count>0 OR ?=1)")
        .get(id,this.generation,bound.at,bound.throughRow,Number(includeRelay));
      if(row) return this.inputRow(row);
    });
  }

  historyWindow(limit:number,bound:HistoryBound,window:InputWindow): HistoryInput[] {
    if (limit<=0 || !existsSync(this.file)) return [];
    const operator=window.newer?">":"<", direction=window.newer?"ASC":"DESC";
    const anchor=window.anchor ? ` AND (timestamp,rowid) ${operator} (?,?)` : "";
    const query=`SELECT rowid,id,text,names,timestamp,issue,cutoff,state,reply_quote,model_read_at,
      (SELECT json_group_array(json_object('name',json_extract(file.value,'$.name'),'image',json_type(file.value,'$.image') IS 'object'))
        FROM json_each(inputs.files) AS file WHERE json_type(file.value,'$.name')='text') AS attachment_names FROM inputs
      WHERE generation=? AND state!='cleared' AND (relay_delivery IS NULL OR call_image_count>0) AND timestamp BETWEEN ? AND ? AND rowid<=?${anchor}
      ORDER BY timestamp ${direction},rowid ${direction} LIMIT ?`;
    return this.use(db=>db.prepare(query).all(this.generation,window.start,Math.min(bound.at,window.end),bound.throughRow,
      ...(window.anchor?[window.anchor.time,window.anchor.position]:[]),limit).map(row=>this.inputRow(row)));
  }

}
