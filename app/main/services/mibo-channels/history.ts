import { channelFileMaxBytes,channelFileName,type ChannelFileRef,type ChannelAttachment } from "./types";
import { createHash,randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { ImageContent } from "@earendil-works/pi-ai";
import { miboConnectionLimits, type MiBoGroupTraffic } from "../../../shared/mibo-connections";
import type { ChannelStore } from "./storage";

const trafficDay = 86_400_000;
const alertCooldown = 600_000;
const trafficReceiptCap = 10_000;
const trafficAlertCap = 128;

export interface InboxRow {
  id: string; channel: string; sender: string; peer: string; text: string; received: number;
  imageCount?: number;
  fileCount?:number;
  files?: ChannelFileRef[];
}
export type GroupRef = { channel: string; account: string; groupId: string };
interface Incoming extends Omit<InboxRow,"id"> {
  account: string; fingerprint: string; legacyFingerprint?: string; owner: boolean; chatGeneration?:string; route?: string; groupId?: string;
}

/** One host writer. Keep receipts separate from Pi: only selected turns enter the main context. */
export class ChannelHistory {
  private db?: DatabaseSync;
  constructor(private readonly store: ChannelStore) {}

  // A crash between submission and confirmation leaves an unknown receipt, never an automatic replay.
  async deliverOwner(op:string,digest:string,send:()=>Promise<void>){
    const db=this.open(true)!;
    db.exec("CREATE TABLE IF NOT EXISTS owner_outbox(op TEXT PRIMARY KEY,digest TEXT NOT NULL,state TEXT NOT NULL)");
    const prior=db.prepare("SELECT digest,state FROM owner_outbox WHERE op=?").get(op);
    if(prior){
      if(prior.digest!==digest)throw Error("投递编号已用于另一份内容或绑定。");
      return {state:String(prior.state),replayed:true};
    }
    db.prepare("INSERT INTO owner_outbox VALUES(?,?,'unknown')").run(op,digest);
    let state="accepted";
    try{await send();}
    catch(e){state=e instanceof Error&&e.message==="CHANNEL_FILE_FAILED"?"rejected":"unknown";}
    db.prepare("UPDATE owner_outbox SET state=? WHERE op=?").run(state,op);
    return {state,replayed:false};
  }

  private open(create = false) {
    if (this.db) return this.db;
    const file = this.store.historyPath(create);
    if (!file) return;
    const db = new DatabaseSync(file);
    try {
      db.exec(`
        PRAGMA secure_delete = ON;
        CREATE TABLE IF NOT EXISTS messages(
          id TEXT PRIMARY KEY, channel TEXT NOT NULL, account TEXT NOT NULL, fingerprint TEXT NOT NULL,
          sender TEXT NOT NULL, peer TEXT NOT NULL, owner INTEGER NOT NULL, text TEXT NOT NULL, received INTEGER NOT NULL,
          state TEXT NOT NULL, route TEXT, reply TEXT, replied INTEGER, UNIQUE(channel, account, fingerprint)
        );
        CREATE TABLE IF NOT EXISTS cleared(
          channel TEXT NOT NULL, account TEXT NOT NULL, fingerprint TEXT NOT NULL,
          UNIQUE(channel,account,fingerprint)
        );
        CREATE INDEX IF NOT EXISTS history_read ON messages(channel,account,owner,sender,received);
        CREATE TABLE IF NOT EXISTS qq_mentions(
          seq INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, group_id TEXT NOT NULL,
          member TEXT NOT NULL, fingerprint TEXT NOT NULL, received INTEGER NOT NULL, blocked INTEGER NOT NULL,
          UNIQUE(account,fingerprint)
        );
        CREATE INDEX IF NOT EXISTS mentions_window ON qq_mentions(account,group_id,received,member);
        CREATE INDEX IF NOT EXISTS mentions_expiry ON qq_mentions(received);
        CREATE TABLE IF NOT EXISTS qq_alerts(
          account TEXT NOT NULL, group_id TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
          last_at INTEGER NOT NULL, peak INTEGER NOT NULL, member TEXT, PRIMARY KEY(account,group_id)
        );
        CREATE TABLE IF NOT EXISTS group_summary(
          channel TEXT NOT NULL, account TEXT NOT NULL, group_id TEXT NOT NULL, summary TEXT NOT NULL, through_row INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(channel,account,group_id)
        );
        CREATE INDEX IF NOT EXISTS history_ready ON messages(state,channel,received);
        UPDATE messages SET state='unknown', route=NULL WHERE state='sending';
        UPDATE messages SET state='pending' WHERE state IN ('processing','media');
        UPDATE messages SET state='failed' WHERE state='isolated';
      `);
      if (!db.prepare("PRAGMA table_info(messages)").all().some(column => column.name === "chat_generation"))
        db.exec("ALTER TABLE messages ADD COLUMN chat_generation TEXT");
      if (!db.prepare("PRAGMA table_info(messages)").all().some(column => column.name === "group_id")) {
        // Legacy QQ peer IDs are typed. Other providers' old IDs cannot distinguish a DM from a group.
        db.exec(`BEGIN IMMEDIATE;
          ALTER TABLE messages ADD COLUMN group_id TEXT;
          UPDATE messages SET group_id=substr(peer,8)
            WHERE channel='qq' AND owner=0 AND peer GLOB 'groups:?*';
          COMMIT;`);
      }
      const columns = db.prepare("PRAGMA table_info(messages)").all();
      if(!columns.some(column=>column.name==="file_count"))db.exec("ALTER TABLE messages ADD COLUMN file_count INTEGER NOT NULL DEFAULT 0");
      db.exec(`CREATE TABLE IF NOT EXISTS owner_files(
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, data BLOB NOT NULL
      );
      CREATE INDEX IF NOT EXISTS owner_files_message ON owner_files(message_id);
      CREATE TRIGGER IF NOT EXISTS remove_owner_files AFTER DELETE ON messages
       BEGIN DELETE FROM owner_files WHERE message_id=OLD.id; END;`);
      if (!columns.some(column => column.name === "image_count")) db.exec("ALTER TABLE messages ADD COLUMN image_count INTEGER NOT NULL DEFAULT 0");
      if (!columns.some(column => column.name === "images")) db.exec("ALTER TABLE messages ADD COLUMN images TEXT");
      if (!columns.some(column => column.name === "delivery_error")) db.exec("ALTER TABLE messages ADD COLUMN delivery_error TEXT");
      if (!columns.some(column => column.name === "local_output")) db.exec("ALTER TABLE messages ADD COLUMN local_output TEXT");
      if (!db.prepare("PRAGMA table_info(group_summary)").all().some(column => column.name === "through_row")) {
        db.exec("ALTER TABLE group_summary ADD COLUMN through_row INTEGER NOT NULL DEFAULT 0");
      }
      db.exec("CREATE INDEX IF NOT EXISTS history_group ON messages(channel,account,group_id) WHERE group_id IS NOT NULL");
      this.db = db;
      return db;
    } catch (error) { db.close(); throw error; }
  }

  close() { this.db?.close(); this.db = undefined; }

  sweepTraffic(now = Date.now()) {
    const db = this.open();
    if (!db) return;
    db.prepare("DELETE FROM qq_mentions WHERE received<=?").run(now - trafficDay);
    db.prepare("DELETE FROM qq_alerts WHERE last_at<=?").run(now - trafficDay);
  }

  groupTraffic(account: string, groupId?: string, now = Date.now()): MiBoGroupTraffic[] {
    const rows = this.open()?.prepare(`
      SELECT t.*, a.id,a.at,a.last_at,a.peak,a.member FROM (
        SELECT group_id, count(*) AS n, sum(blocked) AS blocked, max(received) AS recent
        FROM qq_mentions WHERE account=? AND received>? AND (? IS NULL OR group_id=?) GROUP BY group_id
      ) t LEFT JOIN qq_alerts a ON a.account=? AND a.group_id=t.group_id AND a.last_at>?
      ORDER BY a.last_at DESC,t.recent DESC LIMIT ?
    `).all(account, now - trafficDay, groupId ?? null, groupId ?? null, account, now - trafficDay, miboConnectionLimits.groups);
    return (rows ?? []).map(row => ({
      channel: "qq", groupId: String(row.group_id), received: Number(row.n), blocked: Number(row.blocked),
      lastAt: Number(row.recent),
      alert: row.id ? {
        id: String(row.id), at: Number(row.at), lastAt: Number(row.last_at), count: Number(row.peak),
        kind: row.member ? "member" : "group", member: row.member ? String(row.member).slice(0, 8) : undefined,
      } : undefined,
    }));
  }

  // The receipt and incident commit before model admission. Never use the private message queue for alerts.
  recordMention(account: string, groupId: string, member: string, fingerprint: string, now: number,
    blocked: boolean): { duplicateBlocked?: boolean; alert?: MiBoGroupTraffic } {
    const db = this.open(true)!;
    const prior = db.prepare("SELECT blocked FROM qq_mentions WHERE account=? AND fingerprint=?").get(account, fingerprint);
    // Accepted retries still pass through messages' durable dedup, covering a crash between the two writes.
    if (prior) return { duplicateBlocked: !!prior.blocked };
    let notify = false;
    db.exec("BEGIN IMMEDIATE");
    try {
      const receipt = db.prepare(`INSERT INTO qq_mentions(account,group_id,member,fingerprint,received,blocked)
        VALUES (?,?,?,?,?,?)`).run(account, groupId, member, fingerprint, now, Number(blocked));
      // Hard flood guard in addition to time expiry; amortize pruning.
      if (Number(receipt.lastInsertRowid) % 256 === 0) {
        db.prepare("DELETE FROM qq_mentions WHERE seq<=?").run(Number(receipt.lastInsertRowid) - trafficReceiptCap);
        db.prepare("DELETE FROM qq_alerts WHERE rowid IN (SELECT rowid FROM qq_alerts ORDER BY last_at DESC LIMIT -1 OFFSET ?)").run(trafficAlertCap);
      }
      const window = db.prepare(`SELECT count(*) AS total, sum(member=?) AS individual FROM qq_mentions
        WHERE account=? AND group_id=? AND received>?`).get(member, account, groupId, now - 60_000)!;
      const total = Number(window.total), individual = Number(window.individual);
      if (individual >= 8 || total >= 20) {
        const incident = db.prepare("SELECT at FROM qq_alerts WHERE account=? AND group_id=?").get(account, groupId);
        notify = !incident || now - Number(incident.at) >= alertCooldown;
        const count = total >= 20 ? total : individual;
        const alias = total >= 20 ? null : member;
        if (notify) {
          db.prepare("INSERT OR REPLACE INTO qq_alerts(account,group_id,id,at,last_at,peak,member) VALUES (?,?,?,?,?,?,?)")
            .run(account, groupId, randomUUID(), now, now, count, alias);
        } else {
          db.prepare(`UPDATE qq_alerts SET last_at=?,member=CASE WHEN ?>peak THEN ? ELSE member END,
            peak=max(peak,?) WHERE account=? AND group_id=?`).run(now, count, alias, count, account, groupId);
        }
      }
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    return notify ? { alert: this.groupTraffic(account, groupId, now)[0] } : {};
  }

  count(channel: string) {
    return Number(this.open()?.prepare("SELECT count(*) AS n FROM messages WHERE channel=?").get(channel)?.n ?? 0);
  }

  clear(channel: string) {
    const db = this.open();
    if (!db) return;
    db.exec("BEGIN IMMEDIATE");
    try {
      // Retain only non-content fingerprints. A delayed platform redelivery must not
      // resurrect deleted text or trigger another reply, even after the 256-entry cursor rolls.
      db.prepare(`INSERT OR IGNORE INTO cleared(channel,account,fingerprint)
        SELECT channel,account,fingerprint FROM messages WHERE channel=? ORDER BY rowid`).run(channel);
      db.prepare(`DELETE FROM cleared WHERE channel=? AND rowid NOT IN
        (SELECT rowid FROM cleared WHERE channel=? ORDER BY rowid DESC LIMIT 2048)`).run(channel, channel);
      if (channel === "qq") db.exec("DELETE FROM qq_mentions; DELETE FROM qq_alerts;");
      db.prepare("DELETE FROM messages WHERE channel=?").run(channel);
      db.prepare("DELETE FROM group_summary WHERE channel=?").run(channel);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }

  groups(channel: string, account: string) {
    return (this.open()?.prepare(`
      SELECT group_id AS groupId FROM messages WHERE channel=? AND account=? AND group_id IS NOT NULL AND owner=0
        AND state NOT IN ('isolated','sending','cancelled') GROUP BY group_id ORDER BY max(received) DESC
    `).all(channel, account) ?? []) as { groupId: string }[];
  }

  groupContext({ channel, account, groupId }: GroupRef, currentId: string) {
    const db = this.open()!;
    const row = db.prepare("SELECT summary, through_row FROM group_summary WHERE channel=? AND account=? AND group_id=?")
      .get(channel, account, groupId);
    const through = Number(row?.through_row ?? 0);
    const before = Number(db.prepare("SELECT rowid AS n FROM messages WHERE id=?").get(currentId)?.n ?? 0);
    function page(after: number) {
      return db.prepare(`
        SELECT rowid AS n,sender,text AS user,coalesce(reply,'') AS assistant FROM messages
        WHERE channel=? AND account=? AND group_id=? AND owner=0 AND state IN ('sent','noted') AND rowid>? AND rowid<?
        ORDER BY rowid LIMIT 128
      `).all(channel,account,groupId,after,before) as { n: number; sender: string; user: string; assistant: string }[];
    }
    return { page, through, summary: row?.summary as string | undefined };
  }

  /** Move the active context checkpoint; raw history and deduplication receipts stay intact. */
  saveGroupSummary({ channel, account, groupId }: GroupRef, through: number, summary: string) {
    this.open()!.prepare(`
      INSERT INTO group_summary(channel,account,group_id,summary,through_row) VALUES (?,?,?,?,?)
      ON CONFLICT(channel,account,group_id) DO UPDATE SET summary=excluded.summary,through_row=excluded.through_row
      WHERE excluded.through_row > group_summary.through_row
    `).run(channel, account, groupId, summary, through);
  }

  /** Owner-initiated reset also drops queued and in-flight rows. */
  clearGroup({ channel, account, groupId }: GroupRef) {
    const db = this.open();
    if (!db) return;
    const scope = "channel=? AND account=? AND group_id=? AND owner=0";
    const args = [channel, account, groupId];
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(`INSERT OR IGNORE INTO cleared(channel,account,fingerprint)
        SELECT channel,account,fingerprint FROM messages WHERE ${scope} ORDER BY rowid`).run(...args);
      db.prepare(`DELETE FROM cleared WHERE channel=? AND rowid NOT IN
        (SELECT rowid FROM cleared WHERE channel=? ORDER BY rowid DESC LIMIT 2048)`).run(channel,channel);
      db.prepare(`DELETE FROM messages WHERE ${scope}`).run(...args);
      db.prepare("DELETE FROM group_summary WHERE channel=? AND account=? AND group_id=?").run(...args);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }

  cancel(channel: string) {
    this.open()?.prepare("UPDATE messages SET state='cancelled',route=NULL,images=NULL WHERE channel=? AND state IN ('pending','media')").run(channel);
  }

  add(input: Incoming) {
    const id = randomUUID();
    const { channel, account, fingerprint, legacyFingerprint, sender, peer, owner, text, received, route } = input;
    const result = this.open(true)!.prepare(`
      INSERT INTO messages(id,channel,account,fingerprint,sender,peer,owner,text,received,state,route,group_id,image_count,chat_generation,file_count)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(
        SELECT 1 FROM cleared WHERE channel=? AND account=? AND fingerprint IN (?,?)
      ) AND NOT EXISTS(
        SELECT 1 FROM messages WHERE channel=? AND account=? AND fingerprint=?
      ) ON CONFLICT(channel,account,fingerprint) DO NOTHING
    `).run(id, channel, account, fingerprint, sender, peer, Number(owner), text, received,
      owner ? input.imageCount||input.fileCount ? "media" : "pending" : "isolated", owner && route ? this.store.sealRoute(id, route) : null, input.groupId ?? null,
      input.imageCount ?? 0, input.chatGeneration ?? null, input.fileCount??0,
      channel, account, fingerprint, legacyFingerprint ?? null, channel, account, legacyFingerprint ?? null);
    return result.changes ? id : undefined;
  }

  next(channel: string, account: string, sender: string, until: number) {
    const row = this.open()?.prepare(`SELECT id,channel,sender,peer,text,received,state,image_count,file_count FROM messages
      WHERE state IN ('pending','media') AND channel=? AND account=? AND sender=? AND owner=1 AND received<=?
      ORDER BY received,rowid LIMIT 1`).get(channel,account,sender,until) as (InboxRow & {state:string;image_count:number;file_count:number}) | undefined;
    if (row?.state === "pending") {
      const {state:_state,image_count:imageCount,file_count:fileCount,...notice} = row;
      return { ...notice, ...(imageCount ? {imageCount} : {}),...(fileCount?{fileCount,files:this.fileRefs(row.id)}:{}) };
    }
  }

  saveFile(messageId:string,file:ChannelAttachment) {
    const name=channelFileName(file.name);
    if(!(file.bytes instanceof Uint8Array)||file.bytes.length>channelFileMaxBytes)throw Error("无法读取平台文件。");
    const sha256=createHash("sha256").update(file.bytes).digest("hex");
    // A cleared or unbound message cannot acquire new data after a slow download.
    const stored=this.open()!.prepare(`INSERT INTO owner_files(id,message_id,name,sha256,data)
      SELECT ?,id,?,?,? FROM messages WHERE id=? AND state='media' AND owner=1 AND group_id IS NULL`)
      .run(randomUUID(),name,sha256,file.bytes,messageId);
    if(!stored.changes)throw Error("附件所属消息已失效。");
  }
  fileRefs(id:string):ChannelFileRef[]{
    return (this.open()?.prepare("SELECT id AS fileId,name,length(data) AS size,sha256 FROM owner_files WHERE message_id=? ORDER BY rowid")
      .all(id)??[]) as unknown as ChannelFileRef[];
  }
  file(id:string,generation:string,allowed:(channel:string,account:string,sender:string)=>boolean){
    const db=this.open();
    const row=db?.prepare(`SELECT m.channel,m.account,m.sender,f.name,f.sha256 FROM owner_files f JOIN messages m ON m.id=f.message_id
      WHERE f.id=? AND m.chat_generation=? AND m.owner=1 AND m.group_id IS NULL AND m.state NOT IN ('cancelled','pending','media')`).get(id,generation);
    if(!row||!allowed(String(row.channel),String(row.account),String(row.sender)))return;
    const bytes=db!.prepare("SELECT data FROM owner_files WHERE id=?").get(id)?.data;
    if(!(bytes instanceof Uint8Array)||createHash("sha256").update(bytes).digest("hex")!==row.sha256)throw Error("平台附件内容已变化。");
    return {name:channelFileName(row.name),bytes};
  }

  saveImages(id: string, images?: readonly ImageContent[]) {
    const db = this.open()!;
    const data = images?.length ? JSON.stringify(images) : null;
    const stored = Number(db.prepare("SELECT COALESCE(SUM(LENGTH(images)),0) AS n FROM messages WHERE images IS NOT NULL").get()?.n ?? 0);
    db.prepare("UPDATE messages SET state='pending',images=?,image_count=COALESCE(?,image_count) WHERE id=? AND owner=1 AND state='media'")
      .run(data && stored + data.length <= 32 * 1024 * 1024 ? data : null, images?.length ?? null, id);
  }

  discardEmptyQuote(id: string) {
    this.open()?.prepare("UPDATE messages SET state='cancelled',image_count=0,route=NULL WHERE id=? AND state IN ('media','isolated')").run(id);
  }

  resolveGroupImageCount(id: string, count: number) {
    this.open()?.prepare("UPDATE messages SET image_count=? WHERE id=? AND owner=0 AND state='isolated'").run(count,id);
  }

  images(id: string): ImageContent[] | undefined {
    const data = this.open()?.prepare("SELECT images FROM messages WHERE id=? AND owner=1 AND state='processing'").get(id)?.images;
    if (typeof data === "string") return JSON.parse(data) as ImageContent[];
  }

  claim(id: string) {
    return !!this.open()?.prepare("UPDATE messages SET state='processing' WHERE id=? AND state='pending'").run(id).changes;
  }

  route(id: string) {
    const route = this.open()?.prepare("SELECT route FROM messages WHERE id=? AND state='processing'").get(id)?.route;
    return typeof route === "string" ? this.store.openRoute(id, route) : undefined;
  }

  bindChatGeneration(id:string,generation:string) {
    this.open()?.prepare("UPDATE messages SET chat_generation=? WHERE id=? AND owner=1 AND group_id IS NULL AND state='processing' AND chat_generation IS NULL").run(generation,id);
  }

  // Only expose verified owner DMs and their real delivery records. Old receipts need a journal marker
  // belonging to this generation; never guess the owner/generation from a timestamp.
  displayed(channel:"qq"|"weixin", account:string, sender:string, generation:string, legacyIds:string[], limit:number) {
    const rows=this.open()?.prepare(`
      WITH scoped AS (
        SELECT id,received,text,state,reply,replied,image_count,delivery_error,local_output FROM messages
        WHERE channel=? AND account=? AND sender=? AND owner=1 AND group_id IS NULL AND state!='cancelled' AND
        (chat_generation=? OR (chat_generation IS NULL AND id IN (SELECT value FROM json_each(?))))
      )
      SELECT id,received AS timestamp,text,image_count AS images,'user' AS role,NULL AS delivery_error FROM scoped
      UNION ALL
      SELECT id,coalesce(replied,received) AS timestamp,reply AS text,0 AS images,'assistant' AS role,
        CASE WHEN state='sent' THEN NULL ELSE coalesce(delivery_error,'未确认送达，已保留原回复') END AS delivery_error FROM scoped
      WHERE state IN ('sent','failed','unknown') AND reply IS NOT NULL
      UNION ALL
      SELECT id||'/local',coalesce(replied,received)+1 AS timestamp,local_output AS text,0 AS images,
        'assistant' AS role,'仅保存在 EasyMint，未再次发往平台' AS delivery_error
      FROM scoped WHERE local_output IS NOT NULL
      ORDER BY timestamp DESC, id DESC, role ASC LIMIT ?
    `).all(channel,account,sender,generation,JSON.stringify(legacyIds),limit)??[];
    return rows.map(row=>({ref:generation+":platform/"+row.id+"/"+row.role, role:row.role as "user"|"assistant",
      platform:channel,timestamp:Number(row.timestamp),text:String(row.text),
      ...(typeof row.delivery_error==="string" ? {issue:row.delivery_error} : {}),
      ...(Number(row.images)>0 ? {attachments:"[图片 × "+Number(row.images)+"]"} : {})}));
  }

  beginReply(id: string, reply: string) {
    return !!this.open()?.prepare(`UPDATE messages SET state='sending',reply=?,route=NULL,images=NULL
      WHERE id=? AND state IN ('processing','isolated')`).run(reply,id).changes;
  }

  appendContinuation(id:string,generation:string,text:string) {
    // A continuation is local output, never another platform reply. Do not
    // recreate a cleared message or replace a previous local result.
    this.open()?.prepare(`UPDATE messages SET local_output=CASE WHEN coalesce(local_output,'')=''
      THEN ? ELSE local_output||char(10,10)||? END
      WHERE id=? AND chat_generation=? AND owner=1 AND group_id IS NULL AND state!='cancelled'`)
      .run(text,text,id,generation);
  }

  saveLocalOutput(id:string,text:string) {
    this.db?.prepare(`UPDATE messages SET local_output=? WHERE id=? AND owner=1 AND group_id IS NULL
      AND state IN ('processing','sent','unknown','failed')`).run(text,id);
  }

  finish(id: string, state: "sent" | "failed" | "unknown" | "noted", deliveryError?:string) {
    this.db?.prepare(`UPDATE messages SET state=?,replied=CASE WHEN reply IS NOT NULL THEN ? ELSE NULL END,
      delivery_error=?,route=NULL,images=NULL WHERE id=? AND state IN ('sending','processing','isolated')`)
      .run(state,Date.now(),deliveryError??null,id);
  }

  read(channel: string, account: string, sender: string, query: string, limit: number, peer?: string, except?: string) {
    // A turn must not consume a later queued message as if it were already part of history.
    const rows = this.open()?.prepare(`
      SELECT id,channel,sender,peer,received,text,reply,replied,state,delivery_error AS deliveryError,local_output AS localOutput,file_count AS fileCount FROM messages
      WHERE channel=? AND account=? AND sender=? AND owner=1
        AND (? IS NULL OR rowid < (SELECT rowid FROM messages WHERE id=?))
        AND (? IS NULL OR peer=?) AND (instr(lower(text),lower(?)) OR instr(lower(reply),lower(?)) OR instr(lower(local_output),lower(?)))
      ORDER BY received DESC,rowid DESC LIMIT ?
    `).all(channel,account,sender,except ?? null,except ?? null,peer ?? null,peer ?? null,query,query,query,limit) ?? [];
    return rows.map(({fileCount,...row}) => ({ ...row, ...(fileCount?{files:this.fileRefs(String(row.id)),fileCount}:{}),text: String(row.text),
      reply: typeof row.reply === "string" ? row.reply : undefined, truncated:false })).reverse();
  }
}
