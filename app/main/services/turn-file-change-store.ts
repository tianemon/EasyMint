import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { gzip, gunzipSync } from "node:zlib";
import type { StructuredPatch } from "diff";
import type { TurnFileChangeState } from "../../shared/turn-file-changes";

export const TURN_CHANGE_RETENTION_MS = 15 * 24 * 60 * 60 * 1000;
export const MAX_TURN_PATCH_BYTES = 8 * 1024 * 1024;
export const LEGACY_TURN_CHANGE = "em-turn-file-changes";
export const LEGACY_TURN_STATE = "em-turn-file-change-state";

const RECORDS_DIR = "turn-file-changes";
const RECORD_NAME = /^(\d{13})-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.emchange$/i;
const MAX_HEADER_BYTES = 2 * 1024 * 1024;
const MAX_BODY_BYTES = MAX_TURN_PATCH_BYTES + 64 * 1024;
export const MAX_TURN_RECORD_BYTES = 8 + MAX_HEADER_BYTES + MAX_BODY_BYTES;
export const MAX_TURN_JOURNAL_BYTES = MAX_HEADER_BYTES;
const gzipPatch = promisify(gzip);

export interface StoredVersion { hash: string; mode: number }
export interface StoredFile {
  workspaceId?: string;
  path: string;
  before?: StoredVersion | null;
  after?: StoredVersion | null;
  unavailable?: boolean;
  added: number | null;
  removed: number | null;
  patch?: StructuredPatch;
  hasPatch?: true;
}
export interface StoredTurn {
  id: string;
  anchorEntryId: string;
  source?: "delegated";
  detached?: boolean;
  branchEntryId?: string | null;
  files: StoredFile[];
}
export interface TurnChangeLocation { file: string; expiresAt: number }
export interface JournalState { state: TurnFileChangeState; phase: "pending" | "committed" }

export function turnChangeFileIdentity(name: string): { id: string; expiresAt: number } | undefined {
  const match = RECORD_NAME.exec(name);
  return match ? { id: match[2]!, expiresAt: Number(match[1]) + TURN_CHANGE_RETENTION_MS } : undefined;
}

export function turnChangeDirectory(sessionFile: string): string {
  if (!path.isAbsolute(sessionFile) || !sessionFile.endsWith(".jsonl")) throw new Error("会话记录路径无效");
  return path.join(path.dirname(sessionFile), path.basename(sessionFile, ".jsonl"), RECORDS_DIR);
}

function isDirectory(dir: string): boolean {
  return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
}

function openRecord(file: string): number {
  const name = fs.lstatSync(file, { bigint: true });
  if (!name.isFile() || name.nlink !== 1n) throw new Error("文件变更记录不可用");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.ino !== name.ino || opened.dev !== name.dev) throw new Error("文件变更记录已变化");
    return fd;
  } catch (error) { fs.closeSync(fd); throw error; }
}

function readBytes(fd: number, length: number, offset: number): Buffer {
  const out = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, out, total, length - total, offset + total);
    if (n === 0) throw new Error("文件变更记录不完整");
    total += n;
  }
  return out;
}

// The small header is readable without opening or decompressing the patch body.
function readHeader(read: (length: number, offset: number) => Buffer): { turn: StoredTurn; offset: number } {
  const prefix = read(8, 0);
  const length = prefix.readUInt32BE(4);
  if (prefix.toString("ascii", 0, 4) !== "EMC1" || length < 1 || length > MAX_HEADER_BYTES) {
    throw new Error("文件变更记录格式无效");
  }
  const turn = JSON.parse(read(length, 8).toString("utf8")) as StoredTurn;
  if (typeof turn.id !== "string" || typeof turn.anchorEntryId !== "string" || !Array.isArray(turn.files)) {
    throw new Error("文件变更记录格式无效");
  }
  return { turn, offset: 8 + length };
}

function encodeHeader(turn: StoredTurn): Buffer {
  const header = Buffer.from(JSON.stringify(turn));
  if (header.length > MAX_HEADER_BYTES) throw new Error("文件变更记录过大");
  const prefix = Buffer.alloc(8);
  prefix.write("EMC1", 0, "ascii");
  prefix.writeUInt32BE(header.length, 4);
  return Buffer.concat([prefix, header]);
}

function readPatches(turn: StoredTurn, body: Buffer): void {
  if (body.length < 1 || body.length > MAX_BODY_BYTES) throw new Error("文件变更内容不可用");
  const raw = gunzipSync(body, { maxOutputLength: MAX_BODY_BYTES });
  const patches = new Map(JSON.parse(raw.toString("utf8")) as Array<[number, StructuredPatch]>);
  for (const [index, file] of turn.files.entries()) {
    if (!file.hasPatch) continue;
    const patch = patches.get(index);
    if (!patch || !Array.isArray(patch.hunks)) throw new Error("文件变更内容不完整");
    file.patch = patch;
  }
}

function replaceFile(file: string, data: readonly Buffer[], durable = false): void {
  const stage = path.join(path.dirname(file), `.emchange-${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(stage, "wx", 0o600);
    try {
      for (const part of data) fs.writeFileSync(fd, part);
      if (durable) fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    fs.renameSync(stage, file);
  } finally { fs.rmSync(stage, { force: true }); }
}

function ensureTurnChangeDirectory(sessionFile: string): string {
  if (!fs.lstatSync(sessionFile, { throwIfNoEntry: false })?.isFile()) throw new Error("会话记录已不存在");
  const dir = turnChangeDirectory(sessionFile);
  for (const target of [path.dirname(dir), dir]) {
    try { fs.mkdirSync(target, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !isDirectory(target)) throw error; }
  }
  return dir;
}

export async function saveTurnChange(sessionFile: string, turn: StoredTurn, check?: () => void): Promise<void> {
  const createdAt = Date.now();
  const pieces: Array<[number, StructuredPatch]> = [];
  const files = turn.files.map(({ patch, ...file }, index) => {
    if (patch) pieces.push([index, patch]);
    return { ...file, ...(patch ? { hasPatch: true as const } : {}) };
  });
  const header = encodeHeader({ ...turn, files });
  const raw = pieces.length ? Buffer.from(JSON.stringify(pieces)) : null;
  if (raw && raw.length > MAX_BODY_BYTES) throw new Error("文件变更记录过大");
  const body = raw ? await gzipPatch(raw) : null;
  check?.();
  const name = `${createdAt}-${turn.id}.emchange`;
  if (!turnChangeFileIdentity(name)) throw new Error("文件变更标识无效");
  const dir = ensureTurnChangeDirectory(sessionFile);
  replaceFile(path.join(dir, name), body ? [header, body] : [header]);
}

export function listTurnChangeLocations(sessionFile: string, now: number, id?: string): TurnChangeLocation[] {
  const dir = turnChangeDirectory(sessionFile);
  if (!isDirectory(path.dirname(dir)) || !isDirectory(dir)) return [];
  const result: TurnChangeLocation[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = turnChangeFileIdentity(entry.name);
    if (match && (!id || match.id === id) && match.expiresAt > now) {
      result.push({ file: path.join(dir, entry.name), expiresAt: match.expiresAt });
    }
  }
  return result.sort((a, b) => a.file.localeCompare(b.file));
}

export function readTurnChange(location: TurnChangeLocation, withPatches = false): StoredTurn {
  const fd = openRecord(location.file);
  try {
    const { turn, offset } = readHeader((length, start) => readBytes(fd, length, start));
    if (!withPatches || !turn.files.some(file => file.hasPatch)) return turn;
    const length = fs.fstatSync(fd).size - offset;
    if (length < 1 || length > MAX_BODY_BYTES) throw new Error("文件变更内容不可用");
    readPatches(turn, readBytes(fd, length, offset));
    return turn;
  } finally { fs.closeSync(fd); }
}

export function readTurnChangeJournal(location: TurnChangeLocation): Map<string, JournalState> {
  let fd: number;
  try { fd = openRecord(location.file + ".state"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map(); throw error; }
  try {
    const size = fs.fstatSync(fd).size;
    if (size > MAX_HEADER_BYTES) throw new Error("文件变更状态不可用");
    return new Map(JSON.parse(readBytes(fd, size, 0).toString("utf8")) as Array<[string, JournalState]>);
  } finally { fs.closeSync(fd); }
}

export function writeTurnChangeJournal(location: TurnChangeLocation, states: ReadonlyMap<string, JournalState>): void {
  replaceFile(location.file + ".state", [Buffer.from(JSON.stringify([...states]))], true);
}

/** Restore an immutable patch with its original expiry and replace the mutable journal as a pair. */
export function restoreTransferredTurnChange(sessionFile: string, name: string, record: Buffer, journal: Buffer | undefined,
  sourceWindows: boolean): "restored" | "expired" {
  const identity = turnChangeFileIdentity(name);
  if (!identity || record.length < 8 || record.length > MAX_TURN_RECORD_BYTES
    || (journal && journal.length > MAX_TURN_JOURNAL_BYTES)) throw new Error("迁移的文件变更记录无效");
  if (identity.expiresAt <= Date.now()) return "expired";
  const { turn, offset } = readHeader((length, start) => {
    if (start + length > record.length) throw new Error("迁移的文件变更记录不完整");
    return record.subarray(start, start + length);
  });
  if (turn.id !== identity.id) throw new Error("迁移的文件变更标识不匹配");
  const body = record.subarray(offset);
  if (turn.files.some(file => file.hasPatch)) readPatches(turn, body);
  else if (body.length) throw new Error("迁移的文件变更内容无效");
  let journalRows: Array<[string, JournalState]> | undefined;
  if (journal) {
    const rows: unknown = JSON.parse(journal.toString("utf8"));
    const paths = new Set(turn.files.map(file => file.path));
    const seen = new Set<string>();
    if (!Array.isArray(rows) || rows.some(row => {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" || !paths.has(row[0]) || seen.has(row[0])) return true;
      seen.add(row[0]);
      const state = row[1] as JournalState | null;
      return (state?.state !== "applied" && state?.state !== "reverted") || (state.phase !== "pending" && state.phase !== "committed");
    })) throw new Error("迁移的文件变更状态无效");
    journalRows = rows as Array<[string, JournalState]>;
  }
  const localWindows = process.platform === "win32";
  if (localWindows !== sourceWindows) {
    const paths = new Map<string, string>();
    const receiverModeMask = localWindows ? 0o777 : ~process.umask();
    const versionForReceiver = (version: StoredVersion | null | undefined) => version && {
      // Windows reports the read-only bit through 0444/0666. A POSIX receiver must also honor its umask.
      ...version, mode: (version.mode & 0o200 ? 0o666 : 0o444) & receiverModeMask,
    };
    const files = turn.files.map(({ patch: _patch, ...file }) => {
      // Workspace grants are local to this installation. Preserve the diff only.
      if (file.workspaceId) {
        paths.set(file.path, file.path);
        return { ...file, unavailable: true };
      }
      const portable = sourceWindows ? file.path.replaceAll("\\", "/") : file.path;
      const pathDialect = sourceWindows ? path.win32 : path.posix;
      if (!portable || pathDialect.parse(file.path).root || portable.split("/").some(part => !part || part === "." || part === "..")) {
        throw new Error("迁移的文件变更路径无效");
      }
      // Some POSIX names (including a literal backslash) cannot address the same file on Windows.
      const ambiguous = localWindows && /[\\:*?"<>|]/.test(portable);
      const relative = localWindows && !ambiguous ? portable.replaceAll("/", "\\") : portable;
      paths.set(file.path, relative);
      return { ...file, path: relative, before: versionForReceiver(file.before), after: versionForReceiver(file.after),
        ...(ambiguous ? { unavailable: true } : {}) };
    });
    const distinctPaths = new Set(files.map(file => localWindows ? file.path.replaceAll("\\", "/").toLowerCase() : file.path));
    if (distinctPaths.size !== files.length) throw new Error("迁移的文件变更包含重复的目标路径");
    // Change only path and mode metadata. The stored patch bytes and filename timestamp stay the same.
    record = Buffer.concat([encodeHeader({ ...turn, files }), body]);
    if (journalRows) {
      journal = Buffer.from(JSON.stringify(journalRows.map(([file, state]) => [paths.get(file), state])));
      if (journal.length > MAX_TURN_JOURNAL_BYTES) throw new Error("迁移的文件变更状态过大");
    }
  }
  if (identity.expiresAt <= Date.now()) return "expired";
  const file = path.join(ensureTurnChangeDirectory(sessionFile), name);
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing) {
    const fd = openRecord(file);
    try {
      if (fs.fstatSync(fd).size !== record.length || !readBytes(fd, record.length, 0).equals(record)) {
        throw new Error("目标已有不同的文件变更记录");
      }
    } finally { fs.closeSync(fd); }
  } else replaceFile(file, [record]);
  try {
    if (journal) replaceFile(file + ".state", [journal], true);
    else fs.rmSync(file + ".state", { force: true });
  } catch (error) {
    if (!existing) fs.rmSync(file, { force: true });
    throw error;
  }
  return "restored";
}

export function removeSessionTurnChanges(sessionFile: string): void {
  const dir = turnChangeDirectory(sessionFile);
  if (isDirectory(path.dirname(dir)) && isDirectory(dir)) fs.rmSync(dir, { recursive: true });
  try { fs.rmdirSync(path.dirname(dir)); }
  catch (error) { if (!["ENOENT", "ENOTDIR", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
}

export async function pruneTurnChangeDirectory(dir: string, now: number, signal: AbortSignal): Promise<void> {
  for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
    signal.throwIfAborted();
    if (!entry.isFile()) continue;
    const file = path.join(dir, entry.name);
    const match = turnChangeFileIdentity(entry.name.replace(/\.state$/, ""));
    if (match && match.expiresAt <= now) await fs.promises.rm(file, { force: true });
    if (/^\.emchange-[0-9a-f-]+\.tmp$/i.test(entry.name)) {
      const stat = await fs.promises.lstat(file).catch(() => undefined);
      if (stat?.isFile() && now - stat.mtimeMs > 60 * 60 * 1000) await fs.promises.rm(file, { force: true });
    }
  }
  for (const empty of [dir, path.dirname(dir)]) {
    try { fs.rmdirSync(empty); }
    catch (error) { if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
  }
}
