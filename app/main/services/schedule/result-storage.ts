import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const SHARED_BODY_BYTES = 128;

// The schedule history owns its results even if the originating conversation is cleared.
export const scheduleResultsFrom = "FROM schedule_runs r LEFT JOIN schedule_result_bodies b ON b.id = r.result_body_id";
export const scheduleResultText = "COALESCE(b.body, r.result)";

export function storedScheduleResult(db: DatabaseSync, text?: string): [string | null, number | null] {
  if (text === undefined) return [null, null];
  if (Buffer.byteLength(text) < SHARED_BODY_BYTES) return [text, null];
  const digest = createHash("sha256").update(text).digest();
  db.prepare("INSERT OR IGNORE INTO schedule_result_bodies (digest, body) VALUES (?, ?)").run(digest, text);
  const row = db.prepare("SELECT id, body FROM schedule_result_bodies WHERE digest = ?").get(digest);
  return row?.body === text ? [null, Number(row.id)] : [text, null];
}

export function initializeScheduleResults(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schedule_result_bodies (
    id INTEGER PRIMARY KEY, digest BLOB NOT NULL UNIQUE, body TEXT NOT NULL
  )`);
  if (db.prepare("PRAGMA table_info(schedule_runs)").all().some(column => column.name === "result_body_id")) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (db.prepare("PRAGMA table_info(schedule_runs)").all().some(column => column.name === "result_body_id")) {
      db.exec("COMMIT");
      return;
    }
    db.exec("ALTER TABLE schedule_runs ADD COLUMN result_body_id INTEGER REFERENCES schedule_result_bodies(id)");
    const existing = db.prepare("SELECT DISTINCT result FROM schedule_runs WHERE length(CAST(result AS BLOB)) >= ?").all(SHARED_BODY_BYTES);
    const replace = db.prepare("UPDATE schedule_runs SET result = NULL, result_body_id = ? WHERE result = ?");
    for (const { result } of existing) {
      const [, id] = storedScheduleResult(db, String(result));
      if (id !== null) replace.run(id, result);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
