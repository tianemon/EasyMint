import { DatabaseSync } from "node:sqlite";
import type { MiBoGroupFeedback } from "../../../shared/mibo-connections";
import type { GroupRef } from "./history";
import type { ChannelStore } from "./storage";

// Durable owner inbox: conversation rotation/reset is independent of feedback retention.
function withFeedback<T>(store: ChannelStore, create: boolean, action: (db: DatabaseSync) => T) {
  const path = store.resourcesPath(create, "feedback");
  if (!path) return;
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS group_feedback(
        id TEXT PRIMARY KEY, channel TEXT NOT NULL, account TEXT NOT NULL, group_id TEXT NOT NULL,
        sender TEXT NOT NULL, text TEXT NOT NULL, createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS feedback_room ON group_feedback(channel,account,group_id)`);
    return action(db);
  } finally { db.close(); }
}

const scope = "channel=? AND account=? AND group_id=?";
const args = ({ channel, account, groupId }: GroupRef) => [channel, account, groupId];

export function groupFeedbackIds(store: ChannelStore, channel: string, account: string): string[] {
  return withFeedback(store, false, db => db.prepare(
    "SELECT DISTINCT group_id FROM group_feedback WHERE channel=? AND account=?"
  ).all(channel, account).map(row => String(row.group_id))) ?? [];
}

// One host-generated incoming row ID can produce at most one receipt. Never evict unread feedback.
export function submitGroupFeedback(store: ChannelStore, ref: GroupRef, entry: MiBoGroupFeedback) {
  if (!entry.text.trim() || entry.text.length > 8000) throw new Error("反馈内容无效");
  return !!withFeedback(store, true, db => db.prepare(`
    INSERT OR IGNORE INTO group_feedback(id,channel,account,group_id,sender,text,createdAt)
    SELECT ?,?,?,?,?,?,? WHERE (SELECT count(*) FROM group_feedback WHERE ${scope}) < 100
  `).run(entry.id, ...args(ref), entry.sender, entry.text, entry.createdAt, ...args(ref)).changes);
}

export function listGroupFeedback(store: ChannelStore, ref: GroupRef): MiBoGroupFeedback[] {
  return withFeedback(store, false, db => db.prepare(
    `SELECT id,sender,text,createdAt FROM group_feedback WHERE ${scope} ORDER BY rowid DESC`
  ).all(...args(ref)) as unknown as MiBoGroupFeedback[]) ?? [];
}

export function deleteGroupFeedback(store: ChannelStore, ref: GroupRef, id: string) {
  const removed = withFeedback(store, false, db => db.prepare(
    `DELETE FROM group_feedback WHERE ${scope} AND id=?`
  ).run(...args(ref), id).changes);
  if (!removed) throw new Error("该群没有此反馈");
}
