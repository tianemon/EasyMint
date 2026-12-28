import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, lstatSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { MintBotWorkerSettings } from "../../../shared/mintbot";
import { botDirectory } from "../mintbot-generation";

export const deliverySchema = z.enum(["prompt", "steer", "followUp", "context", "nextTurn"]);
export type Delivery = z.infer<typeof deliverySchema>;
export type Actor = {
  sessionId: string;
  clientId?: string;
  scheduledOrigin?: boolean;
  requestId: string;
  settings: MintBotWorkerSettings;
};
export type Peer = {
  sessionId: string;
  name: string;
  summary?: string;
  revision: number;
  state: "active" | "paused" | "closed";
  createdAt: number;
  creatorSessionId: string;
  settings: MintBotWorkerSettings;
  lastActiveAt?: number;
  usage?: {
    contextTokens: number | null;
    contextWindow: number | null;
    lastInput?: number;
    lastOutput?: number;
    lastCacheRead?: number;
    measuredAt: number;
  };
};
export type Letter = {
  messageId: string;
  from: string;
  to: string;
  clientId?: string;
  requestId: string;
  source: "agent" | "schedule";
  scheduledOrigin?: boolean;
  text: string;
  delivery: Delivery;
  replyTo?: string;
  refs?: string[];
  taskId?: string;
  scheduleId?: string;
  occurrenceId?: string;
  independent?: boolean;
  acceptedAt: number;
  state: "queued" | "claimed" | "submitted" | "completed" | "failed" | "uncertain" | "interrupted";
  runId?: string;
  result?: string;
  reason?: string;
  endedAt?: number;
};
export type MessageInput = Pick<
  Letter,
  "to" | "text" | "replyTo" | "taskId" | "refs" | "delivery" | "scheduleId" | "occurrenceId" | "independent"
>;
const decode = <T>(r: Record<string, unknown> | undefined) => (r ? (JSON.parse(String(r.data)) as T) : undefined);
const rows = <T>(r: Record<string, unknown>[]) => r.map((x) => decode<T>(x)!);
export const wakeMode = (m: Letter) => m.delivery !== "context" && m.delivery !== "nextTurn";

// The room directory follows the same generation and purge boundary as the Pi journals.
// Transactions are short and synchronous. Never keep a SQLite lock through an SDK turn.
export class DialogueStore {
  readonly directory: string;
  readonly file: string;
  constructor(
    readonly base: string,
    readonly main: string,
  ) {
    const root = botDirectory(base, main);
    this.directory = path.join(root, "agents");
    // Existing instances keep their index in place. No startup migration, no second index.
    const legacy = path.join(root, "dialogues.sqlite");
    this.file = existsSync(legacy) ? legacy : path.join(this.directory, "index.sqlite");
  }
  journal(sessionId: string) {
    const id = z.uuid().parse(sessionId);
    const legacy = path.join(path.dirname(this.directory), "peer-" + id + ".jsonl");
    const file = existsSync(legacy) ? legacy : path.join(this.directory, id + ".jsonl");
    const dir = lstatSync(path.dirname(file), { throwIfNoEntry: false }),
      entry = lstatSync(file, { throwIfNoEntry: false });
    if ((dir && !dir.isDirectory()) || (entry && (!entry.isFile() || entry.nlink !== 1)))
      throw Error("会话日志路径已变化。");
    return file;
  }
  exists() {
    return existsSync(this.file);
  }
  use<T>(fn: (db: DatabaseSync) => T, write = false): T {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const existing = lstatSync(this.file, { throwIfNoEntry: false });
    if (!lstatSync(this.directory).isDirectory() || (existing && (!existing.isFile() || existing.nlink !== 1)))
      throw Error("会话目录或索引已被替换。");
    const db = new DatabaseSync(this.file);
    try {
      db.exec("PRAGMA busy_timeout=3000");
      const schema = Number(db.prepare("PRAGMA user_version").get()?.user_version);
      if (!schema) {
        db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS peers(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS letters(seq INTEGER PRIMARY KEY, id TEXT UNIQUE, recipient TEXT, sender TEXT, state TEXT, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS inbox ON letters(recipient,state,seq);
      CREATE INDEX IF NOT EXISTS outbox ON letters(sender,seq);
      CREATE TABLE IF NOT EXISTS operations(op TEXT PRIMARY KEY, args TEXT, result TEXT);
      CREATE TABLE IF NOT EXISTS tools(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      PRAGMA user_version=1; COMMIT;`);
      }
      if (schema < 2) {
        db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS disabled_skills(id TEXT PRIMARY KEY);
          CREATE TABLE IF NOT EXISTS tool_versions(id TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(id,revision));
          INSERT OR IGNORE INTO tool_versions SELECT id,json_extract(data,'$.revision'),data FROM tools;
          PRAGMA user_version=2; COMMIT;`);
      }
      if (schema < 3) {
        db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS module_states(id TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
          CREATE INDEX IF NOT EXISTS by_occurrence ON letters(json_extract(data,'$.occurrenceId')) WHERE json_extract(data,'$.occurrenceId') IS NOT NULL;
          PRAGMA user_version=3; COMMIT;`);
      }
      if(schema<4)db.exec("BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS plugin_loading(id INTEGER PRIMARY KEY,data TEXT NOT NULL); PRAGMA user_version=4; COMMIT;");
      if (write) db.exec("BEGIN IMMEDIATE");
      const value = fn(db);
      if (write) db.exec("COMMIT");
      return value;
    } finally {
      db.close();
    }
  }
  once<T>(op: string, args: unknown, fn: (db: DatabaseSync) => T): T {
    return this.use((db) => {
      const old = db.prepare("SELECT args,result FROM operations WHERE op=?").get(op);
      const value = JSON.stringify(args);
      if (old) {
        if (old.args !== value) throw Error("同一操作的内容已改变。");
        return JSON.parse(String(old.result)) as T;
      }
      const result = fn(db);
      db.prepare("INSERT INTO operations VALUES(?,?,?)").run(op, value, JSON.stringify(result));
      return result;
    }, true);
  }
  moduleEnabled(id: string, defaultEnabled = true) {
    if (!this.exists()) return defaultEnabled;
    const row = this.use((db) => db.prepare("SELECT enabled FROM module_states WHERE id=?").get(id));
    return row ? row.enabled === 1 : defaultEnabled;
  }
  setModule(id: string, enabled: boolean) {
    this.use((db) => db.prepare("INSERT OR REPLACE INTO module_states VALUES (?,?)").run(id, Number(enabled)), true);
  }
  peers() {
    return this.use((db) =>
      rows<Peer>(
        db
          .prepare(
            "SELECT data FROM peers ORDER BY coalesce(json_extract(data,'$.lastActiveAt'),json_extract(data,'$.createdAt')) DESC,rowid DESC",
          )
          .all(),
      ),
    );
  }
  pendingCounts() {
    return this.use(
      (db) =>
        new Map(
          db
            .prepare("SELECT recipient,COUNT(*) AS n FROM letters WHERE state='queued' GROUP BY recipient")
            .all()
            .map((r) => [String(r.recipient), Number(r.n)]),
        ),
    );
  }
  peer(id: string, db?: DatabaseSync): Peer | undefined {
    if (!db) return this.use((d) => this.peer(id, d));
    return decode<Peer>(db.prepare("SELECT data FROM peers WHERE id=?").get(id));
  }
  require(id: string, db?: DatabaseSync) {
    if (id === this.main) return;
    const agent = this.peer(id, db);
    if (!agent || agent.state === "closed") throw Error("目标会话不存在或已关闭。");
    return agent;
  }
  create(op: string, actor: Actor, name: string | undefined, settings: MintBotWorkerSettings, summary?: string) {
    return this.once(op, { name, settings, summary }, (db) => {
      const sessionId = randomUUID();
      const agent: Peer = {
        sessionId,
        name: name || "Agent " + sessionId.slice(0, 6),
        summary,
        revision: 1,
        state: "active",
        createdAt: Date.now(),
        creatorSessionId: actor.sessionId,
        settings,
      };
      db.prepare("INSERT INTO peers VALUES(?,?)").run(sessionId, JSON.stringify(agent));
      return agent;
    });
  }
  manage(
    op: string,
    input: {
      sessionId: string;
      revision: number;
      action: "pause" | "resume" | "rename" | "close" | "describe";
      name?: string;
      summary?: string;
    },
    hasPlans: boolean,
  ) {
    return this.once(op, input, (db) => {
      const row = this.require(input.sessionId, db);
      if (!row) throw Error("请从主会话设置管理 MiBo。");
      if (row.revision !== input.revision) throw Error("会话状态已变化，请重新读取。");
      if (input.action === "describe") {
        if (input.summary === undefined) throw Error("请填写会话工作摘要。");
        row.summary = input.summary;
      } else if (input.action === "rename") {
        if (!input.name) throw Error("请填写名称。");
        row.name = input.name;
      } else if (input.action === "close") {
        if (
          hasPlans ||
          db.prepare("SELECT 1 FROM letters WHERE recipient=? AND state IN ('claimed','submitted')").get(row.sessionId)
        )
          throw Error("此会话还有执行或定时计划，请先处理关联工作。");
        row.state = "closed";
        for (const m of this.pending(row.sessionId, db))
          this.save(db, { ...m, state: "failed", reason: "目标会话已关闭。", endedAt: Date.now() });
      } else row.state = input.action === "pause" ? "paused" : "active";
      row.revision++;
      db.prepare("UPDATE peers SET data=? WHERE id=?").run(JSON.stringify(row), row.sessionId);
      return row;
    });
  }
  post(op: string, actor: Actor, input: MessageInput, source: Letter["source"] = "agent") {
    const id = this.once(op, { sender: actor.sessionId, source, input }, (db) => {
      this.require(input.to, db);
      if (input.replyTo) {
        const prior = this.get(input.replyTo, db);
        if (!prior || prior.from !== input.to || prior.to !== actor.sessionId || prior.state === "queued")
          throw Error("回复目标与原消息不匹配。");
      }
      const letter: Letter = {
        ...input,
        messageId: randomUUID(),
        source,
        from: actor.sessionId,
        scheduledOrigin: actor.scheduledOrigin || source === "schedule" || undefined,
        clientId: actor.clientId,
        requestId: actor.requestId,
        acceptedAt: Date.now(),
        state: "queued",
      };
      db.prepare("INSERT INTO letters(id,recipient,sender,state,data) VALUES (?,?,?,?,?)").run(
        letter.messageId,
        input.to,
        letter.from,
        letter.state,
        JSON.stringify(letter),
      );
      return letter.messageId;
    });
    return this.get(id)!;
  }
  get(id: string, db?: DatabaseSync): Letter | undefined {
    if (!db) return this.use((d) => this.get(id, d));
    return decode<Letter>(db.prepare("SELECT data FROM letters WHERE id=?").get(id));
  }
  messages(id: string, db?: DatabaseSync): Letter[] {
    if (!db) return this.use((d) => this.messages(id, d));
    return rows<Letter>(db.prepare("SELECT data FROM letters WHERE recipient=? OR sender=? ORDER BY seq").all(id, id));
  }
  /** Only a live, wakeable handoff is evidence that another conversation
   * might already be doing this work. A reference or an old letter isn't. */
  hasActiveHandoff(taskId: string) {
    if (!this.exists()) return false;
    return this.use((db) => !!db.prepare(`SELECT 1 FROM letters WHERE sender=? AND recipient!=?
      AND state IN ('queued','claimed','submitted') AND json_extract(data,'$.taskId')=?
      AND json_extract(data,'$.delivery') NOT IN ('context','nextTurn') LIMIT 1`).get(this.main, this.main, taskId));
  }
  pending(id: string, db?: DatabaseSync): Letter[] {
    if (!db) return this.use((d) => this.pending(id, d));
    return rows<Letter>(
      db.prepare("SELECT data FROM letters WHERE recipient=? AND state='queued' ORDER BY seq").all(id),
    );
  }
  scheduleRuns(scheduleId: string, occurrences: string[]) {
    if (!occurrences.length || !this.exists()) return [];
    return this.use((db) =>
      db
        .prepare(
          `SELECT id AS messageId,recipient AS sessionId,
      json_extract(data,'$.occurrenceId') AS occurrenceId,json_extract(data,'$.runId') AS runId
      FROM letters WHERE json_extract(data,'$.occurrenceId') IN (SELECT value FROM json_each(?))
      AND json_extract(data,'$.scheduleId')=? AND json_extract(data,'$.source')='schedule'`,
        )
        .all(JSON.stringify(occurrences), scheduleId)
        .map((r) => ({
          messageId: String(r.messageId),
          sessionId: String(r.sessionId),
          occurrenceId: String(r.occurrenceId),
          runId: r.runId ? String(r.runId) : undefined,
        })),
    );
  }
  recipients() {
    return this.use((db) =>
      db
        .prepare("SELECT DISTINCT recipient FROM letters WHERE state='queued'")
        .all()
        .map((r) => String(r.recipient)),
    );
  }
  private save(db: DatabaseSync, letter: Letter) {
    db.prepare("UPDATE letters SET state=?,data=? WHERE id=?").run(
      letter.state,
      JSON.stringify(letter),
      letter.messageId,
    );
  }
  claim(id: string, runId: string) {
    return this.use((db) => {
      const prior = this.get(id, db);
      if (!prior || prior.state !== "queued" || this.require(prior.to, db)?.state === "paused") return false;
      if (id === runId && prior.to !== this.main && wakeMode(prior)) {
        const peer = this.peer(prior.to, db)!;
        // A private message stays in the inbox. Only a task title or an explicit
        // description belongs in the shared pool; never infer a role from the text.
        db.prepare("UPDATE peers SET data=? WHERE id=?").run(
          JSON.stringify({ ...peer, lastActiveAt: Date.now() }),
          peer.sessionId,
        );
      }
      this.save(db, { ...prior, state: "claimed", runId });
      return true;
    }, true);
  }
  change(id: string, change: Partial<Letter>) {
    return this.use((db) => {
      const m = this.get(id, db)!;
      if (!["queued", "claimed", "submitted"].includes(m.state)) return;
      this.save(db, { ...m, ...change });
    }, true);
  }
  usage(id: string, usage: Peer["usage"]) {
    this.use((db) => {
      const row = this.peer(id, db);
      if (!row) return;
      db.prepare("UPDATE peers SET data=? WHERE id=?").run(
        JSON.stringify({ ...row, usage, lastActiveAt: Date.now() }),
        id,
      );
    }, true);
  }
  recover() {
    if (!this.exists()) return;
    this.use((db) => {
      for (const m of rows<Letter>(db.prepare("SELECT data FROM letters WHERE state='queued'").all())) {
        if (m.source === "schedule")
          this.save(db, { ...m, state: "interrupted", reason: "主机重启，原定时运行已中断。", endedAt: Date.now() });
      }
      for (const m of rows<Letter>(
        db.prepare("SELECT data FROM letters WHERE state IN ('claimed','submitted')").all(),
      )) {
        this.save(db, { ...m, state: "uncertain", reason: "主机重启，执行结果待核实。", endedAt: Date.now() });
      }
    }, true);
  }
}
