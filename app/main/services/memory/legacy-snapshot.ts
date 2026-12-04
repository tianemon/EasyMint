import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { hashText } from "./codec";
import { readDocument } from "./document-store";
import { memoryFile, memoryPath } from "./markdown";
import { migrationFile, textFingerprint, type MigrationFile } from "./migration-cleanup";

export interface LegacyRecord {
  key?: string;
  id?: string;
  scope?: string;
  projectId?: string;
  state?: string;
  confidence?: string;
  lifecycle?: string;
  kind?: string;
  invalidatedAt?: number;
  revokedAt?: number;
  effectiveAt?: number;
  expiresAt?: number;
  revision?: number;
  mergedInto?: string;
  text?: string;
  details?: string;
  summary?: string;
  bodyFile?: string;
  bodyKey?: string;
  pending?: { at?: number; bodyFile?: string; bodyKey?: string; patch?: { text?: string; details?: string; summary?: string } };
}

interface LegacyFileChange {
  file: string;
  before: string | null;
  after: string | null;
  temporary?: string;
}

interface LegacyJournal {
  id: string;
  changes: string;
  files: LegacyFileChange[];
}

export interface LegacySnapshot {
  records: Map<string, LegacyRecord>;
  revisions: LegacyRecord[];
  files: Map<string, string | null>;
  cleanupFiles: MigrationFile[];
}

const APPLICATION_ID = 0x454d4d31;
const RECOVERY_TABLES = new Set(["memory", "revisions", "blocked_sources", "metadata", "jobs", "usage", "search_tokens"]);
const HASH = /^[a-f0-9]{64}$/u;

function record(text: unknown): LegacyRecord {
  if (typeof text !== "string") throw new Error("旧记忆索引格式无效");
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("旧记忆索引格式无效");
  return value as LegacyRecord;
}

function legacyFile(home: string, name: string): string {
  if (name === "MEMORY.md") return memoryFile(home);
  if (/^deep\/\d{4}-\d{2}-\d{2}\/MEMORY\.md$/u.test(name)) return memoryPath(home, ...name.split("/"));
  if (!/^\.\.\/experiences\/(?:history\/)?[^/\\\0]+\.md$/u.test(name)) throw new Error("旧记忆恢复路径无效");
  const parts = name.split("/").slice(1);
  let directory = home;
  for (const part of parts.slice(0, -1)) {
    directory = path.join(directory, part);
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("旧经验目录须为普通目录");
  }
  return path.join(directory, parts.at(-1)!);
}

function journalSnapshot(home: string, alreadyImported: boolean): { journal?: LegacyJournal; files: Map<string, string | null>; cleanupFiles: MigrationFile[] } {
  const files = new Map<string, string | null>();
  const journalFile = memoryPath(home, "index-commit.json");
  const raw = readDocument(journalFile);
  if (raw === null) return { files, cleanupFiles: [] };
  const cleanupFiles = [textFingerprint(home, journalFile, raw)];
  const journal = JSON.parse(raw) as Partial<LegacyJournal>;
  if (typeof journal.id !== "string" || !/^[\w-]{1,128}$/u.test(journal.id)
      || typeof journal.changes !== "string" || !journal.changes || !Array.isArray(journal.files)) {
    throw new Error("旧记忆恢复记录无效");
  }
  for (const change of journal.files) {
    if (!change || typeof change.file !== "string"
        || !(change.before === null || typeof change.before === "string" && HASH.test(change.before))
        || !(change.after === null || typeof change.after === "string" && HASH.test(change.after))) {
      throw new Error("旧记忆恢复记录无效");
    }
    const file = legacyFile(home, change.file);
    if (files.has(file)) throw new Error("旧记忆恢复记录包含重复文件");
    let pending: string | null = null;
    if (change.temporary !== undefined) {
      const temporary = change.temporary;
      if (typeof temporary !== "string" || path.dirname(temporary) !== path.dirname(file)
          || !path.basename(temporary).startsWith(`${path.basename(file)}.${journal.id}.`)
          || !temporary.endsWith(".pending")) throw new Error("旧记忆恢复文件位置无效");
      pending = readDocument(temporary);
      if (pending !== null) {
        if (change.after === null || hashText(pending) !== change.after) throw new Error("旧记忆恢复文件不完整");
        cleanupFiles.push(textFingerprint(home, temporary, pending));
      }
    }
    if (alreadyImported) { files.set(file, null); continue; }
    const current = readDocument(file);
    const currentHash = current === null ? null : hashText(current);
    if (currentHash === change.after) {
      files.set(file, current);
      continue;
    }
    if (currentHash !== change.before) throw new Error("旧记忆在恢复期间变化");
    if (change.after === null) {
      files.set(file, null);
      continue;
    }
    if (pending === null) throw new Error("旧记忆恢复文件缺失或不完整");
    files.set(file, pending);
  }
  return { journal: journal as LegacyJournal, files, cleanupFiles };
}

/**
 * Read the former database once. A pending transaction is applied to a temporary
 * SQLite copy, leaving the user's database, WAL and recovery files untouched.
 */
export function readLegacySnapshot(home: string, alreadyImported = false): LegacySnapshot {
  const { journal, files, cleanupFiles } = journalSnapshot(home, alreadyImported);
  const file = memoryPath(home, "memory.sqlite");
  const databaseFile = migrationFile(home, file);
  if (!databaseFile) {
    if (journal && !alreadyImported) throw new Error("旧记忆恢复所需的数据库缺失");
    return { records: new Map(), revisions: [], files, cleanupFiles };
  }
  const wal = migrationFile(home, file + "-wal");
  cleanupFiles.unshift(databaseFile);
  if (wal) cleanupFiles.push(wal);

  let directory: string | undefined;
  let original: import("node:sqlite").DatabaseSync | undefined;
  let snapshot: import("node:sqlite").DatabaseSync | undefined;
  try {
    const { DatabaseSync } = createRequire(file)("node:sqlite") as typeof import("node:sqlite");
    original = new DatabaseSync(file, { readOnly: true });
    if (original.prepare("PRAGMA application_id").get()?.application_id !== APPLICATION_ID) {
      throw new Error("旧记忆数据库无法识别");
    }
    const version = Number(original.prepare("PRAGMA user_version").get()?.user_version);
    if (!Number.isInteger(version) || version > 5) throw new Error("旧记忆数据库版本不受支持");
    if (alreadyImported) return { records: new Map(), revisions: [], files, cleanupFiles };
    if (journal) {
      if (version !== 5) throw new Error("旧记忆恢复记录与数据库版本不匹配");
      directory = fs.mkdtempSync(path.join(os.tmpdir(), "easymint-memory-migration-"));
      const copy = path.join(directory, "memory.sqlite");
      original.prepare("VACUUM INTO ?").run(copy);
      snapshot = new DatabaseSync(copy);
      const committed = snapshot.prepare("SELECT json FROM metadata WHERE key='documentCommit'").get()?.json;
      if (typeof committed !== "string" || JSON.parse(committed) !== journal.id) {
        snapshot.exec("BEGIN IMMEDIATE");
        try {
          const changes = Buffer.from(journal.changes, "base64");
          if (!changes.length || !snapshot.applyChangeset(changes, { filter: table => RECOVERY_TABLES.has(table) })) {
            throw new Error("旧记忆恢复记录与数据库不一致");
          }
          const recovered = snapshot.prepare("SELECT json FROM metadata WHERE key='documentCommit'").get()?.json;
          if (typeof recovered !== "string" || JSON.parse(recovered) !== journal.id) {
            throw new Error("旧记忆恢复记录未包含完整提交");
          }
          snapshot.exec("COMMIT");
        } catch (error) {
          snapshot.exec("ROLLBACK");
          throw error;
        }
      }
    }
    const database = snapshot ?? original;
    const tables = new Set(database.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => String(row.name)));
    if (!tables.has("memory")) throw new Error("旧记忆数据库缺少记忆表");
    const records = new Map(database.prepare("SELECT key, json FROM memory").all().map(row => {
      const key = String(row.key);
      return [key, { ...record(row.json), key }] as const;
    }));
    const revisions = tables.has("revisions")
      ? database.prepare("SELECT key, json FROM revisions ORDER BY revision").all().map(row => ({ ...record(row.json), key: String(row.key) }))
      : [];
    return { records, revisions, files, cleanupFiles };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`旧记忆迁移未完成，原文件已保留：${detail}`);
  } finally {
    snapshot?.close();
    original?.close();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
    // Opening a checkpointed WAL-mode DB read-only can create an empty WAL and shared memory.
    if (!wal) {
      const createdWal = migrationFile(home, file + "-wal");
      if (createdWal) {
        if (createdWal.hash !== hashText("")) throw new Error("转换期间旧数据库产生了新日志，原文件已保留");
        cleanupFiles.push(createdWal);
      }
    }
    const shm = migrationFile(home, file + "-shm");
    if (shm) cleanupFiles.push(shm);
  }
}
