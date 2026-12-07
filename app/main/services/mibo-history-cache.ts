import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MintBotCachedHistory, MintBotChatMessage, MintBotHistoryPage } from "../../shared/mintbot";

type HistoryEdge = { ref: string; position: number; generation: string };

/** A device's read-only projection of the visible chat on a paired MiBo host. */
export class MiBoHistoryCache {
  private readonly file: string;
  private database?: DatabaseSync;

  constructor(home: string) {
    this.file = path.join(home, "mibo-transcripts.sqlite");
  }

  private open() {
    if (this.database) return this.database;
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    closeSync(openSync(this.file, "a", 0o600));
    const db = new DatabaseSync(this.file);
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS transcripts (
        instance TEXT PRIMARY KEY, generation TEXT NOT NULL, profile TEXT NOT NULL, has_older INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS transcript_messages (
        instance TEXT NOT NULL, ref TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (instance, ref)
      );
      CREATE INDEX IF NOT EXISTS transcript_position ON transcript_messages (instance, position);`);
    } catch (error) {
      db.close();
      throw error;
    }
    return this.database = db;
  }

  private transact<T>(db: DatabaseSync, change: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = change();
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  read(instance: string, limit: number): MintBotCachedHistory | undefined {
    if (!this.database && !existsSync(this.file)) return;
    const db = this.open();
    const rows = db.prepare(`SELECT t.generation, t.profile, m.payload FROM transcripts t
      LEFT JOIN transcript_messages m ON t.instance = m.instance WHERE t.instance = ? ORDER BY m.position DESC LIMIT ?`)
      .all(instance, limit + 1) as Array<{ generation: string; profile: string; payload: string | null }>;
    const meta = rows[0];
    if (!meta) return;
    return { generation: meta.generation, profile: JSON.parse(meta.profile), hasOlder: rows.length > limit,
      messages: rows.slice(0, limit).reverse().flatMap(row => row.payload === null ? [] : [JSON.parse(row.payload) as MintBotChatMessage]) };
  }

  accept(instance: string, view: MintBotCachedHistory) {
    const db = this.open();
    this.transact(db, () => {
      const meta = db.prepare("SELECT generation, has_older FROM transcripts WHERE instance = ?").get(instance) as
        { generation: string; has_older: number } | undefined;
      const first = view.messages[0];
      const anchor = view.hasOlder && first && meta?.generation === view.generation
        ? db.prepare("SELECT position FROM transcript_messages WHERE instance = ? AND ref = ?")
          .get(instance, first.ref) as { position: number } | undefined
        : undefined;
      // A page with no common boundary is rejoined to older history by pagination.
      const hasOlder = anchor ? Boolean(meta?.has_older) : view.hasOlder;
      const position = anchor?.position ?? 0;
      if (!anchor && meta?.generation !== view.generation) db.prepare("DELETE FROM transcript_messages WHERE instance = ?").run(instance);
      const suffix = db.prepare(`SELECT ref FROM transcript_messages WHERE instance = ? ${anchor ? "AND position >= ?" : ""}`)
        .all(instance, ...(anchor ? [position] : [])) as Array<{ ref: string }>;
      const refs = new Set(view.messages.map(message => message.ref));
      const remove = db.prepare("DELETE FROM transcript_messages WHERE instance = ? AND ref = ?");
      for (const row of suffix) if (!refs.has(row.ref)) remove.run(instance, row.ref);
      const upsert = db.prepare(`INSERT INTO transcript_messages (instance, ref, position, payload) VALUES (?, ?, ?, ?)
        ON CONFLICT (instance, ref) DO UPDATE SET position = excluded.position, payload = excluded.payload
        WHERE position != excluded.position OR payload != excluded.payload`);
      view.messages.forEach((message, index) => upsert.run(instance, message.ref, position + index, JSON.stringify(message)));
      db.prepare(`INSERT INTO transcripts (instance, generation, profile, has_older) VALUES (?, ?, ?, ?)
        ON CONFLICT (instance) DO UPDATE SET generation = excluded.generation, profile = excluded.profile, has_older = excluded.has_older
        WHERE generation != excluded.generation OR profile != excluded.profile OR has_older != excluded.has_older`)
        .run(instance, view.generation, JSON.stringify(view.profile), Number(hasOlder));
    });
  }

  oldestPending(instance: string) {
    return this.database?.prepare(`SELECT m.ref, m.position, t.generation FROM transcript_messages m
      JOIN transcripts t ON m.instance = t.instance WHERE m.instance = ? AND t.has_older = 1 ORDER BY m.position LIMIT 1`)
      .get(instance) as HistoryEdge | undefined;
  }

  prepend(instance: string, before: string, page: MintBotHistoryPage): boolean {
    const db = this.database;
    if (!db) return false;
    return this.transact(db, () => {
      const edge = this.oldestPending(instance);
      if (!edge || edge.ref !== before || edge.generation !== page.generation || (!page.messages.length && page.hasOlder)) return false;
      const exists = db.prepare("SELECT 1 FROM transcript_messages WHERE instance = ? AND ref = ?");
      if (page.messages.some(message => exists.get(instance, message.ref))) return false;
      const insert = db.prepare("INSERT INTO transcript_messages (instance, ref, position, payload) VALUES (?, ?, ?, ?)");
      page.messages.forEach((message, index) => insert.run(instance, message.ref, edge.position - page.messages.length + index, JSON.stringify(message)));
      db.prepare("UPDATE transcripts SET has_older = ? WHERE instance = ?").run(Number(page.hasOlder), instance);
      return true;
    });
  }

  remove(instance: string, generation: string) {
    if (!this.database && !existsSync(this.file)) return;
    const db = this.open();
    this.transact(db, () => {
      const removed = db.prepare("DELETE FROM transcripts WHERE instance = ? AND generation = ?").run(instance, generation);
      if (removed.changes) db.prepare("DELETE FROM transcript_messages WHERE instance = ?").run(instance);
    });
  }

  close() {
    this.database?.close();
    this.database = undefined;
  }
}
