import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MintBotMessage, MintBotSource } from "../../shared/mintbot";
import type { readMintBotAttachment } from "./mintbot-attachments";

type Attachment = Awaited<ReturnType<typeof readMintBotAttachment>>;
export interface AcceptedInput {
  id: string;
  text: string;
  source?: MintBotSource;
  files: Attachment[];
}

type InputState = "queued" | "running" | "done" | "failed" | "interrupted" | "stopped";

/** This queue is written only by the Electron main process. The insert is the IPC receipt. */
export class MintBotInputs {
  private readonly file: string;

  constructor(private directory: string) {
    this.file = path.join(directory, "inputs.sqlite");
  }

  private use<T>(action: (db: DatabaseSync) => T): T {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(this.file);
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS inputs (
        id TEXT PRIMARY KEY, text TEXT NOT NULL, source TEXT, files TEXT, names TEXT,
        timestamp INTEGER NOT NULL, state TEXT NOT NULL, issue TEXT
      );
      CREATE INDEX IF NOT EXISTS inputs_state ON inputs(state)`);
      return action(db);
    } finally { db.close(); }
  }

  has(id: string): boolean {
    return existsSync(this.file) && this.use(db => !!db.prepare("SELECT 1 FROM inputs WHERE id = ?").get(id));
  }

  accept(input: AcceptedInput): void {
    this.use(db => db.prepare(
      "INSERT INTO inputs (id, text, source, files, names, timestamp, state) VALUES (?, ?, ?, ?, ?, ?, 'queued')"
    ).run(input.id, input.text, JSON.stringify(input.source ?? null), JSON.stringify(input.files),
      input.files.map(f => f.name).join("、") || null, Date.now()));
  }

  claimNext(): (AcceptedInput & { receivedAt: number }) | undefined {
    if (!existsSync(this.file)) return;
    return this.use(db => {
      const row = db.prepare(`UPDATE inputs SET state = 'running' WHERE rowid = (
        SELECT rowid FROM inputs WHERE state = 'queued' ORDER BY rowid LIMIT 1
      ) RETURNING id, text, source, files, timestamp`).get();
      if (row) return {
        id: String(row.id), text: String(row.text), receivedAt: Number(row.timestamp),
        source: JSON.parse(String(row.source)) ?? undefined, files: JSON.parse(String(row.files)),
      };
    });
  }

  finish(id: string, state: Exclude<InputState, "queued" | "running">, issue?: string): void {
    this.use(db => db.prepare("UPDATE inputs SET state = ?, issue = ?, files = NULL WHERE id = ? AND state = 'running'")
      .run(state, issue ?? null, id));
  }

  // Inputs accepted before a publication boundary get to apply their instructions
  // first. Later arrivals do not indefinitely postpone an already waiting report.
  frontier(): { accepted: number; finished: number } {
    if (!existsSync(this.file)) return { accepted: 0, finished: 0 };
    return this.use(db => {
      const row = db.prepare(`SELECT
        (SELECT MAX(rowid) FROM inputs) AS last,
        (SELECT MIN(rowid) FROM inputs WHERE state IN ('queued', 'running')) AS pending`).get()!;
      const accepted = Number(row.last ?? 0);
      return { accepted, finished: row.pending == null ? accepted : Number(row.pending) - 1 };
    });
  }

  running(): string[] {
    if (!existsSync(this.file)) return [];
    return this.use(db => db.prepare("SELECT id FROM inputs WHERE state = 'running'").all().map(r => String(r.id)));
  }

  history(limit: number): (MintBotMessage & { timestamp: number })[] {
    if (!existsSync(this.file)) return [];
    return this.use(db => db.prepare("SELECT id, text, names, timestamp, issue FROM inputs ORDER BY rowid DESC LIMIT ?")
      .all(limit).reverse().map(row => ({
        requestId: String(row.id), role: "user", text: String(row.text), attachments: row.names ? String(row.names) : undefined,
        timestamp: Number(row.timestamp), issue: row.issue ? String(row.issue) : undefined,
      })));
  }
}
