import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isSafeSessionId } from "../../shared/session-id";
import { LEGACY_TURN_CHANGE, LEGACY_TURN_STATE, TURN_CHANGE_RETENTION_MS, pruneTurnChangeDirectory } from "./turn-file-change-store";

const SWEEP_INTERVAL = 60 * 60 * 1000;
const PRUNE_TEMP = /^\.emturn-prune-[0-9a-f-]+\.tmp$/i;
const LEGACY_CHECKPOINT = ".turn-change-legacy-scan.json";
const CHECKPOINT_TEMP = /^\.turn-change-legacy-scan-[0-9a-f-]+\.tmp$/i;
const MAX_CHECKPOINT_BYTES = 1024 * 1024;

interface LogEntry {
  type: string;
  id?: string;
  parentId?: string | null;
  timestamp?: string;
  customType?: string;
  data?: { id?: string };
  targetId?: string;
  firstKeptEntryId?: string;
  fromId?: string;
}

async function* jsonlLines(file: string, signal: AbortSignal): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const fragments: string[] = [];
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    for await (const chunk of handle.createReadStream({ signal })) {
      const parts = decoder.decode(chunk as Buffer, { stream: true }).split("\n");
      for (let i = 0; i + 1 < parts.length; i++) {
        yield fragments.join("") + parts[i] + "\n";
        fragments.length = 0;
      }
      if (parts.at(-1)) fragments.push(parts.at(-1)!);
    }
    const tail = fragments.join("") + decoder.decode();
    if (tail) yield tail;
  } finally { await handle.close(); }
}

const isLegacyEntry = (line: string) => line.includes(`"${LEGACY_TURN_CHANGE}"`) || line.includes(`"${LEGACY_TURN_STATE}"`);
const identity = (stat: fs.BigIntStats) => `${stat.dev}:${stat.ino}`;

interface LegacyCheckpoint {
  checkedThrough: number;
  pending: Map<string, number>;
}

async function readLegacyCheckpoint(file: string, now: number): Promise<LegacyCheckpoint> {
  const initial = { checkedThrough: 0, pending: new Map<string, number>() };
  try {
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_CHECKPOINT_BYTES) return initial;
      const data = JSON.parse(await handle.readFile("utf8")) as { version: number; checkedThrough: number; pending: unknown };
      if (data.version !== 1 || !Number.isSafeInteger(data.checkedThrough) || data.checkedThrough < 0
        || data.checkedThrough > now || !Array.isArray(data.pending)) return initial;
      const pending = new Map<string, number>();
      for (const entry of data.pending) {
        if (!Array.isArray(entry) || typeof entry[0] !== "string" || !/^\d+:\d+$/.test(entry[0])
          || !Number.isSafeInteger(entry[1]) || entry[1] < 0) return initial;
        pending.set(entry[0], entry[1]);
      }
      return { checkedThrough: data.checkedThrough, pending };
    } finally { await handle.close(); }
  } catch {
    // A missing or damaged checkpoint only costs an extra scan.
    return initial;
  }
}

async function saveLegacyCheckpoint(file: string, checkpoint: LegacyCheckpoint, signal: AbortSignal): Promise<void> {
  const encoded = JSON.stringify({ version: 1, checkedThrough: checkpoint.checkedThrough, pending: [...checkpoint.pending] });
  if (Buffer.byteLength(encoded) > MAX_CHECKPOINT_BYTES) return;
  const stage = path.join(path.dirname(file), `.turn-change-legacy-scan-${randomUUID()}.tmp`);
  try {
    await fs.promises.writeFile(stage, encoded, { mode: 0o600, flag: "wx", signal });
    signal.throwIfAborted();
    fs.renameSync(stage, file);
  } finally { await fs.promises.rm(stage, { force: true }); }
}

/** Strip expired feature payloads from pre-upgrade JSONL while the SDK has no live writer for it. */
export async function pruneLegacyTurnChanges(file: string, now: number, canRewrite: (sid: string) => boolean,
  signal: AbortSignal): Promise<number> {
  const before = await fs.promises.lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) return Infinity;
  const expiredTurns = new Set<string>();
  const removed = new Map<string, string | null>();
  let sessionId: string | undefined;
  let nextExpiry = Infinity;
  let lastLine = "";
  for await (const line of jsonlLines(file, signal)) {
    if (!line.trim()) continue;
    lastLine = line;
    if (!sessionId) {
      const header = JSON.parse(line) as LogEntry;
      if (header.type !== "session" || !header.id || !isSafeSessionId(header.id)) return Infinity;
      sessionId = header.id;
      if (!canRewrite(sessionId)) return 0; // retry at the next sweep, including the next process start
      continue;
    }
    if (!isLegacyEntry(line)) continue;
    const entry = JSON.parse(line) as LogEntry;
    if (entry.type !== "custom" || !entry.id || !entry.data?.id) continue;
    if (entry.customType === LEGACY_TURN_CHANGE) {
      const expiresAt = Date.parse(entry.timestamp ?? "") + TURN_CHANGE_RETENTION_MS;
      if (!Number.isFinite(expiresAt)) continue;
      if (expiresAt > now) { nextExpiry = Math.min(nextExpiry, expiresAt); continue; }
      expiredTurns.add(entry.data.id);
    } else if (entry.customType !== LEGACY_TURN_STATE || !expiredTurns.has(entry.data.id)) continue;
    removed.set(entry.id, entry.parentId ?? null);
  }
  if (!sessionId || !removed.size) return nextExpiry;

  // Parent links can bypass deleted entries. Rare direct references from SDK tree metadata
  // keep only the referenced node's ID, so that branch / compaction navigation still works.
  const keepStub = new Set<string>();
  const tail = JSON.parse(lastLine) as LogEntry;
  if (tail.id && removed.has(tail.id)) keepStub.add(tail.id);
  for await (const line of jsonlLines(file, signal)) {
    if (!line.includes('"firstKeptEntryId"') && !line.includes('"fromId"') && !line.includes('"targetId"')) continue;
    const entry = JSON.parse(line) as LogEntry;
    const reference = entry.type === "compaction" ? entry.firstKeptEntryId : entry.type === "branch_summary" ? entry.fromId
      : entry.type === "label" ? entry.targetId : undefined;
    if (reference && removed.has(reference)) keepStub.add(reference);
  }
  const parents = new Map<string, string | null>();
  const survivingParent = (id: string | null | undefined): string | null | undefined => {
    const seen = new Set<string>();
    while (id && removed.has(id) && !keepStub.has(id)) {
      if (seen.has(id)) throw new Error("会话分支结构无效");
      seen.add(id);
      id = parents.has(id) ? parents.get(id)! : removed.get(id)!;
    }
    for (const skipped of seen) parents.set(skipped, id ?? null);
    return id;
  };
  async function* retainedLines() {
    for await (const line of jsonlLines(file, signal)) {
      if (!line.trim()) { yield line; continue; }
      const entry = JSON.parse(line) as LogEntry;
      const parentId = survivingParent(entry.parentId);
      if (entry.id && removed.has(entry.id)) {
        if (keepStub.has(entry.id)) yield JSON.stringify({ type: "custom", id: entry.id, parentId,
          timestamp: entry.timestamp, customType: "em-expired-turn-anchor" }) + "\n";
      } else if (parentId !== entry.parentId) {
        yield JSON.stringify({ ...entry, parentId }) + "\n";
      } else yield line;
    }
  }
  const stage = path.join(path.dirname(file), `.emturn-prune-${randomUUID()}.tmp`);
  try {
    await pipeline(Readable.from(retainedLines()), fs.createWriteStream(stage, { flags: "wx", mode: Number(before.mode & 0o777n) }), { signal });
    const after = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!after || identity(before) !== identity(after) || before.size !== after.size || before.mtimeNs !== after.mtimeNs
      || before.ctimeNs !== after.ctimeNs || after.nlink !== 1n || !canRewrite(sessionId) || signal.aborted) return 0;
    fs.renameSync(stage, file);
    return nextExpiry;
  } finally { await fs.promises.rm(stage, { force: true }); }
}

export async function sweepTurnFileChanges(sessionsRoot: string, canRewrite: (sid: string) => boolean,
  signal: AbortSignal, now = Date.now()): Promise<void> {
  // The cut-off is taken before enumeration, so a log created or changed during this pass
  // still qualifies for the next pass. ctime also detects imports that preserve mtime.
  const startedAt = Date.now();
  const checkpointPath = path.join(sessionsRoot, LEGACY_CHECKPOINT);
  const checkpoint = await readLegacyCheckpoint(checkpointPath, startedAt);
  const directories = await fs.promises.readdir(sessionsRoot, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
  if (!directories) return;
  const pendingLegacy: string[] = [];
  let complete = true;
  for (const project of directories) {
    signal.throwIfAborted();
    if (project.isFile() && CHECKPOINT_TEMP.test(project.name)) {
      const file = path.join(sessionsRoot, project.name);
      const stat = await fs.promises.lstat(file).catch(() => undefined);
      if (stat?.isFile() && now - stat.mtimeMs > SWEEP_INTERVAL) await fs.promises.rm(file, { force: true });
    }
    if (!project.isDirectory()) continue;
    const projectDir = path.join(sessionsRoot, project.name);
    const entries = await fs.promises.readdir(projectDir, { withFileTypes: true }).catch(() => { complete = false; return []; });
    for (const entry of entries) {
      signal.throwIfAborted();
      const file = path.join(projectDir, entry.name);
      if (entry.isDirectory()) {
        const dir = path.join(file, "turn-file-changes");
        const stat = await fs.promises.lstat(dir).catch(() => undefined);
        if (stat?.isDirectory()) await pruneTurnChangeDirectory(dir, now, signal).catch(error => {
          if (!signal.aborted) console.warn("[turn-changes] 清理到期记录未完成:", error);
        });
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) pendingLegacy.push(file);
      else if (entry.isFile() && PRUNE_TEMP.test(entry.name)) {
        const stat = await fs.promises.lstat(file).catch(() => undefined);
        if (stat?.isFile() && now - stat.mtimeMs > SWEEP_INTERVAL) await fs.promises.rm(file, { force: true });
      }
    }
  }
  const pending = new Map<string, number>();
  for (const file of pendingLegacy) {
    signal.throwIfAborted();
    let key: string | undefined;
    try {
      const stat = await fs.promises.lstat(file, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n) continue;
      key = identity(stat);
      const nextDue = checkpoint.pending.get(key);
      if (Number(stat.ctimeMs) < checkpoint.checkedThrough && (nextDue === undefined || nextDue > now)) {
        if (nextDue !== undefined) pending.set(key, nextDue);
        continue;
      }
      const next = await pruneLegacyTurnChanges(file, now, canRewrite, signal);
      if (Number.isFinite(next)) {
        const after = await fs.promises.lstat(file, { bigint: true });
        pending.set(identity(after), next);
      }
    } catch (error) {
      if (key) pending.set(key, 0);
      else complete = false;
      if (!signal.aborted) console.warn("[turn-changes] 旧记录清理将重试:", error);
    }
  }
  if (!complete) return;
  signal.throwIfAborted();
  await saveLegacyCheckpoint(checkpointPath, { checkedThrough: startedAt, pending }, signal);
}

export function startTurnFileChangeMaintenance(sessionsRoot: string, canRewrite: (sid: string) => boolean): () => void {
  const controller = new AbortController();
  let running = false;
  const run = () => {
    if (running || controller.signal.aborted) return;
    running = true;
    void sweepTurnFileChanges(sessionsRoot, canRewrite, controller.signal)
      .catch(error => { if (!controller.signal.aborted) console.warn("[turn-changes] 清理未完成:", error); })
      .finally(() => { running = false; });
  };
  const timer = setInterval(run, SWEEP_INTERVAL);
  timer.unref();
  run();
  return () => { clearInterval(timer); controller.abort(); };
}
