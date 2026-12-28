import { workspaceGrants } from "./workspace-paths";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { applyPatch, formatPatch, OMIT_HEADERS, reversePatch, structuredPatch } from "diff";
import type { TurnFileChange, TurnFileChangeDetail, TurnFileChangeState, TurnFileChangeSummary } from "../../shared/turn-file-changes";
import { FileService } from "./file-service";
import { getFileMutationQueueFn } from "./pi-sdk";
import { markProjectRuleChanged } from "./project-rule-files";
import { isWithin, pathHitsAny, protectedControlPaths } from "./permission/access-policy";
import {
  LEGACY_TURN_CHANGE, LEGACY_TURN_STATE, MAX_TURN_PATCH_BYTES, TURN_CHANGE_RETENTION_MS,
  listTurnChangeLocations, readTurnChange, readTurnChangeJournal, saveTurnChange, writeTurnChangeJournal,
  type JournalState, type StoredFile, type StoredTurn, type StoredVersion, type TurnChangeLocation,
} from "./turn-file-change-store";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TURN_BYTES = 16 * 1024 * 1024;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;

interface Version { content: string; mode: number }
interface CapturedFile {
  workspaceId?: string;
  path: string;
  before?: Version | null;
  after?: Version | null;
  unavailable?: boolean;
  unsafeRestore?: boolean;
}
interface Entry { id?: string; type?: string; timestamp?: string; customType?: string; data?: unknown }
interface Manager {
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getBranch(): readonly Entry[];
  appendCustomEntry(type: string, data: unknown): string;
}

const fileService = new FileService();
const runs = new Map<string, TurnFileChangeRun>();
const delegations = new Map<string, { run: TurnFileChangeRun; parent: TurnFileChangeRun }>();
const operations = new Map<string, Set<{ ambiguous: boolean }>>();

function sameVersion(a: Version | null | undefined, b: Version | null | undefined): boolean {
  return a !== undefined && b !== undefined && (a === null ? b === null
    : b !== null && a.content === b.content && a.mode === b.mode);
}
function contentHash(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}
function storedVersion(value: Version | null): StoredVersion | null {
  return value === null ? null : { hash: contentHash(value.content), mode: value.mode };
}
function matchesVersion(actual: Version | null, expected: StoredVersion | null | undefined): boolean {
  return expected !== undefined && (actual === null ? expected === null
    : expected !== null && contentHash(actual.content) === expected.hash && actual.mode === expected.mode);
}

// An outside path is usable only with the original local grant. Never let a
// removed and re-added folder inherit the old undo history.
function locate(root: string, relative: string, expected?: string | null) {
  if (!relative) throw new Error("文件路径无效");
  const target = path.resolve(root, relative);
  const grant = isWithin(root, target) ? undefined : workspaceGrants(root).find(item => isWithin(item.cwd, target));
  const base = grant?.cwd ?? root;
  if ((expected !== undefined && (grant?.id ?? null) !== expected) ||
      (!grant && path.isAbsolute(relative)) || !path.relative(base, target) || !isWithin(base, target)
      || !fileService.isPathSafe(target, base)
      || pathHitsAny(target, protectedControlPaths(root), root)) throw new Error("文件不在可操作的项目范围内");
  return { target, base, workspaceId: grant?.id };
}

function targetFor(root: string, file: StoredFile) {
  return locate(root, file.path, file.workspaceId ?? null).target;
}

/** A snapshot is usable only when it is a bounded UTF-8 ordinary file. */
function snapshot(root: string, relative: string, expected?: string | null): Version | null {
  const { target, base } = locate(root, relative, expected);
  const named = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
  if (!named) return null;
  if (!named.isFile() || named.nlink !== 1n || named.size > BigInt(MAX_FILE_BYTES)) throw new Error("文件无法安全记录");
  const real = fs.realpathSync.native(target);
  const rootReal = fs.realpathSync.native(base);
  const relativeReal = path.relative(rootReal, real);
  if (!relativeReal || relativeReal === ".." || relativeReal.startsWith(`..${path.sep}`) || path.isAbsolute(relativeReal)) {
    throw new Error("文件不在项目内");
  }
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const actual = fs.fstatSync(fd, { bigint: true });
    if (!actual.isFile() || actual.nlink !== 1n || actual.dev !== named.dev || actual.ino !== named.ino) throw new Error("文件已变化");
    const buffer = Buffer.allocUnsafe(Number(actual.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = fs.readSync(fd, buffer, length, buffer.length - length, length);
      if (!read) break;
      length += read;
    }
    const bytes = buffer.subarray(0, length);
    const end = fs.fstatSync(fd, { bigint: true });
    const current = fs.lstatSync(target, { bigint: true });
    if (bytes.length > MAX_FILE_BYTES || bytes.includes(0) || end.mtimeNs !== actual.mtimeNs
      || current.dev !== actual.dev || current.ino !== actual.ino || current.mtimeNs !== actual.mtimeNs) throw new Error("文件已变化");
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { content, mode: Number(actual.mode & 0o777n) };
  } finally { fs.closeSync(fd); }
}

function trySnapshot(root: string, relative: string): Version | null | undefined {
  try { return snapshot(root, relative); } catch { return undefined; }
}

function toSummary({ turn, states, uncertain, expiresAt }: TurnChangeItem): TurnFileChangeSummary {
  const files: TurnFileChange[] = turn.files.map(file => ({
    path: file.path, added: file.added ?? null, removed: file.removed ?? null,
    hasDiff: !!(file.hasPatch || file.patch),
    state: states.get(file.path) ?? "applied",
    ...(file.unavailable || uncertain.has(file.path) ? { unavailable: true } : {}),
  }));
  return { id: turn.id, anchorEntryId: turn.anchorEntryId, ...(turn.source === "delegated" ? { source: "delegated" } : {}),
    ...(turn.detached ? { detached: true } : {}), expiresAt, files };
}

async function makeStoredFile(file: CapturedFile, remaining: number): Promise<{ file: StoredFile; bytes: number }> {
  const unavailable = { file: { path: file.path, added: null, removed: null, unavailable: true }, bytes: 0 };
  if (file.unavailable || file.before === undefined || file.after === undefined) return unavailable;
  const before = file.before?.content ?? "", after = file.after?.content ?? "";
  // Yield between files. The callback variant waits on a timer for each edit distance,
  // exhausting the timeout on ordinary changes before doing meaningful diff work.
  await yieldToEventLoop();
  const patch = structuredPatch(file.path, file.path, before, after, "", "", { timeout: 100 });
  if (!patch) return unavailable;
  let added = 0, removed = 0;
  for (const hunk of patch.hunks) for (const line of hunk.lines) {
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  const bytes = Buffer.byteLength(JSON.stringify(patch));
  const versions = { before: storedVersion(file.before), after: storedVersion(file.after) };
  return bytes <= MAX_DIFF_BYTES && bytes <= remaining
    ? { file: { path: file.path, ...versions, added, removed, patch, ...(file.unsafeRestore ? { unavailable: true } : {}) }, bytes }
    : { file: { path: file.path, ...versions, added, removed, unavailable: true }, bytes: 0 };
}

export class TurnFileChangeRun {
  readonly id = randomUUID();
  private readonly files = new Map<string, CapturedFile>();
  private bytes = 0;
  private sealed = false;
  private anchorEntryId?: string;
  constructor(readonly root: string) {}

  observe(file: string, expectedAfter?: string, verify?: (before: Version | null, after: Version | null) => boolean, unsafeRestore = false): ((succeeded?: boolean) => void) | undefined {
    const relative = path.relative(this.root, path.resolve(file));
    let workspaceId: string | undefined;
    try { workspaceId = locate(this.root, relative).workspaceId; } catch { return; }
    const before = trySnapshot(this.root, relative);
    const key = path.resolve(this.root, relative);
    const operation = { ambiguous: false };
    const active = operations.get(key) ?? new Set<{ ambiguous: boolean }>();
    for (const other of active) { other.ambiguous = true; operation.ambiguous = true; }
    active.add(operation);
    operations.set(key, active);
    return succeeded => {
      active.delete(operation);
      if (!active.size) operations.delete(key);
      const after = trySnapshot(this.root, relative);
      if (before === undefined && after === undefined && !succeeded) return;
      if (sameVersion(before, after)) return;
      const previous = this.files.get(relative);
      let verified = true;
      try { if (verify && before !== undefined && after !== undefined) verified = verify(before, after); }
      catch { verified = false; }
      let unavailable = operation.ambiguous || before === undefined || after === undefined
        || !!previous?.unavailable || (!!previous && !sameVersion(previous.after, before))
        || (expectedAfter !== undefined && after?.content !== expectedAfter)
        || !verified;
      const first = previous ? previous.before : before;
      const size = (version: Version | null | undefined) => version ? Buffer.byteLength(JSON.stringify(version.content)) : 0;
      const previousBytes = size(previous?.before) + size(previous?.after);
      const nextBytes = size(first) + size(after);
      if (this.bytes - previousBytes + nextBytes > MAX_TURN_BYTES) unavailable = true;
      this.bytes += (unavailable ? 0 : nextBytes) - previousBytes;
      this.files.set(relative, unavailable ? { path: relative, unavailable: true } : {
        path: relative, workspaceId, before: first, after,
        ...(unsafeRestore || previous?.unsafeRestore || (!!verify && succeeded === false) ? { unsafeRestore: true } : {}),
      });
    };
  }

  async commit(manager: Manager, anchorEntryId: string | undefined, source?: "delegated", check?: () => void, detached = false): Promise<boolean> {
    this.sealed = true;
    this.anchorEntryId = anchorEntryId;
    const sessionFile = manager.getSessionFile();
    if (!anchorEntryId || !sessionFile) return false;
    const captured = [...this.files.values()].filter(file => file.unavailable || !sameVersion(file.before, file.after));
    if (!captured.length) return false;
    const files: StoredFile[] = [];
    let diffBytes = 0;
    for (const value of captured) {
      try {
        const item = await makeStoredFile(value, MAX_TURN_PATCH_BYTES - diffBytes);
        files.push(value.workspaceId ? { ...item.file, workspaceId: value.workspaceId } : item.file);
        diffBytes += item.bytes;
      } catch {
        files.push({ path: value.path, added: null, removed: null, unavailable: true });
      }
    }
    const branchEntryId = detached ? manager.getBranch().at(-1)?.id ?? null : anchorEntryId;
    await saveTurnChange(sessionFile, { id: this.id, anchorEntryId, branchEntryId, source, detached, files }, check);
    return true;
  }

  changedPaths(): string[] {
    return [...this.files.values()].filter(file => file.unavailable || !sameVersion(file.before, file.after)).map(file => file.path);
  }

  markUnavailable(file: string): void {
    const relative = path.relative(this.root, path.resolve(file));
    const previous = this.files.get(relative);
    if (!previous || previous.unavailable) return;
    const size = (version: Version | null | undefined) => version ? Buffer.byteLength(JSON.stringify(version.content)) : 0;
    this.bytes -= size(previous.before) + size(previous.after);
    this.files.set(relative, { path: relative, unavailable: true });
  }

  merge(other: TurnFileChangeRun): void {
    if (this.root !== other.root || this.sealed) throw new Error("文件变更不属于当前回合");
    for (const [relative, incoming] of other.files) {
      const previous = this.files.get(relative);
      let merged = incoming;
      if (previous) {
        if (previous.unavailable || incoming.unavailable || previous.workspaceId !== incoming.workspaceId) merged = { path: relative, unavailable: true };
        else if (sameVersion(previous.after, incoming.before)) {
          merged = { path: relative, before: previous.before, after: incoming.after,
            ...(previous.unsafeRestore || incoming.unsafeRestore ? { unsafeRestore: true } : {}) };
        } else if (sameVersion(incoming.after, previous.before)) {
          merged = { path: relative, before: incoming.before, after: previous.after,
            ...(previous.unsafeRestore || incoming.unsafeRestore ? { unsafeRestore: true } : {}) };
        } else merged = { path: relative, unavailable: true };
      }
      const size = (file: CapturedFile | undefined) => [file?.before, file?.after]
        .reduce<number>((sum, version) => sum + (version ? Buffer.byteLength(JSON.stringify(version.content)) : 0), 0);
      const nextBytes = this.bytes - size(previous) + size(merged);
      if (nextBytes > MAX_TURN_BYTES) merged = { path: relative, unavailable: true };
      this.bytes = this.bytes - size(previous) + size(merged);
      this.files.set(relative, { ...merged, workspaceId: incoming.workspaceId });
    }
  }

  finishDelegation(other: TurnFileChangeRun): { run: TurnFileChangeRun; anchorEntryId?: string } | undefined {
    if (!other.changedPaths().length) return;
    if (!this.sealed) { this.merge(other); return; }
    return { run: other, anchorEntryId: this.anchorEntryId };
  }

  seal(): void { this.sealed = true; }
}

export function beginTurnFileChanges(manager: Manager, root: string, ownerId?: string) {
  const run = new TurnFileChangeRun(fs.realpathSync.native(root));
  const ids = [...new Set([manager.getSessionId(), ownerId].filter((id): id is string => !!id))];
  for (const id of ids) runs.set(id, run);
  return {
    run,
    release() { run.seal(); for (const id of ids) if (runs.get(id) === run) runs.delete(id); },
  };
}

function findRun(sessionId: string | undefined, ownerId: string | undefined): TurnFileChangeRun | undefined {
  return (sessionId ? runs.get(sessionId) : undefined)
    ?? (ownerId ? delegations.get(ownerId)?.run ?? runs.get(ownerId) : undefined);
}

export function beginDelegatedFileChanges(parentSessionId: string, delegationId: string): boolean {
  const parent = runs.get(parentSessionId);
  if (!parent) return false;
  delegations.set(delegationId, { parent, run: new TurnFileChangeRun(parent.root) });
  return true;
}

export function finishDelegatedFileChanges(delegationId: string): { run: TurnFileChangeRun; anchorEntryId?: string } | undefined {
  const value = delegations.get(delegationId);
  delegations.delete(delegationId);
  return value?.parent.finishDelegation(value.run);
}

export function observeTurnFileWrite(sessionId: string | undefined, ownerId: string | undefined, file: string, expectedAfter?: string): ((succeeded?: boolean) => void) | undefined {
  return findRun(sessionId, ownerId)?.observe(file, expectedAfter);
}

interface LiteralPatch { kind: string; file: string; move?: string; lines: string[] }

/** Accept a shell patch for undo only when its literal operations reproduce the observed bytes. */
function declaredPatchMatches(before: Version | null, after: Version | null, change: LiteralPatch): boolean {
  if (!after) return false;
  if (change.kind === "Add File") {
    if (before || change.lines.some(line => !line.startsWith("+"))) return false;
    const lines = change.lines.map(line => line.slice(1));
    return after.content === (lines.length ? lines.join("\n") + "\n" : "");
  }
  if (!before || change.kind !== "Update File" || before.mode !== after.mode) return false;
  const original = before.content;
  const lf = (original.match(/\n/g) ?? []).length, crlf = (original.match(/\r\n/g) ?? []).length;
  if (/\r(?!\n)/.test(original) || (crlf > 0 && lf !== crlf)) return false;
  const eol = crlf ? "\r\n" : "\n";
  const normalized = original.replace(/\r\n/g, "\n");
  const terminated = normalized.endsWith("\n");
  let lines = normalized ? normalized.split("\n") : [];
  if (terminated) lines.pop();
  const hunks: Array<{ old: string[]; next: string[]; eof: boolean }> = [];
  let hunk: typeof hunks[number] | undefined;
  for (const line of change.lines) {
    if (/^@@(?: .*)?$/.test(line)) { hunk = { old: [], next: [], eof: false }; hunks.push(hunk); continue; }
    if (line === "*** End of File" && hunk) { hunk.eof = true; continue; }
    if (!hunk || ![" ", "+", "-"].includes(line[0] ?? "")) return false;
    if (line[0] !== "+") hunk.old.push(line.slice(1));
    if (line[0] !== "-") hunk.next.push(line.slice(1));
  }
  if (!hunks.length) return false;
  let cursor = 0;
  let comparisons = 0;
  for (const item of hunks) {
    const matches: number[] = [];
    for (let i = cursor; i <= lines.length - item.old.length; i++) {
      if (item.eof && i + item.old.length !== lines.length) continue;
      let matched = true;
      for (let offset = 0; offset < item.old.length; offset++) {
        if (++comparisons > 2_000_000) return false;
        if (item.old[offset] !== lines[i + offset]) { matched = false; break; }
      }
      if (matched) matches.push(i);
      if (matches.length > 1) return false;
    }
    if (matches.length !== 1) return false;
    const at = matches[0]!;
    lines = lines.slice(0, at).concat(item.next, lines.slice(at + item.old.length));
    cursor = at + item.next.length;
  }
  const endsWithNewline = original === "" ? lines.length > 0 : terminated;
  return after.content === lines.join(eol) + (endsWithNewline && lines.length ? eol : "");
}

/** Recognize only literal standalone patch commands; never guess arbitrary shell writes. */
export function observeTurnPatchCommand(sessionId: string | undefined, ownerId: string | undefined, cwd: string, command: unknown): ((succeeded?: boolean) => void) | undefined {
  if (typeof command !== "string") return;
  const bash = /^\s*apply_patch\s+<<\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\1[ \t]*\r?\n([\s\S]*?)\r?\n\2[ \t]*(?:\r?\n)?$/.exec(command);
  const powershell = /^\s*@'\r?\n([\s\S]*?)\r?\n'@[ \t]*\|[ \t]*apply_patch[ \t]*(?:\r?\n)?$/.exec(command);
  const body = bash?.[3] ?? powershell?.[1];
  if (!body || !/^\*\*\* Begin Patch\r?$/m.test(body) || !/^\*\*\* End Patch\r?$/m.test(body)) return;
  const run = findRun(sessionId, ownerId);
  if (!run) return;
  const changes: LiteralPatch[] = [];
  let current: typeof changes[number] | undefined;
  for (const line of body.split(/\r?\n/)) {
    const header = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/.exec(line);
    if (header?.[1] === "Move to" && current) current.move = path.resolve(cwd, header[2]!);
    else if (header?.[1]) {
      current = { kind: header[1], file: path.resolve(cwd, header[2]!), lines: [] };
      changes.push(current);
    } else if (line === "*** End Patch") current = undefined;
    else if (current) current.lines.push(line);
  }
  const paths = changes.flatMap(change => [change.file, ...(change.move ? [change.move] : [])]);
  const duplicates = new Set(paths.filter((file, index) => paths.indexOf(file) !== index));
  const finishes: Array<(succeeded?: boolean) => void> = [];
  const verifyMoves: Array<(succeeded?: boolean) => void> = [];
  for (const change of changes) {
    if (change.move) {
      const sourceBefore = trySnapshot(run.root, path.relative(run.root, change.file));
      const targetBefore = trySnapshot(run.root, path.relative(run.root, change.move));
      const source = run.observe(change.file), target = run.observe(change.move);
      if (source) finishes.push(source);
      if (target) finishes.push(target);
      verifyMoves.push(succeeded => {
        const sourceAfter = trySnapshot(run.root, path.relative(run.root, change.file));
        const targetAfter = trySnapshot(run.root, path.relative(run.root, change.move!));
        if (succeeded === false || !sourceBefore || targetBefore !== null || sourceAfter !== null || !targetAfter
          || duplicates.has(change.file) || duplicates.has(change.move!)
          || !declaredPatchMatches(sourceBefore, targetAfter, change)) {
          run.markUnavailable(change.file); run.markUnavailable(change.move!);
        }
      });
    } else {
      const deletion = change.kind === "Delete File";
      const finish = run.observe(change.file, undefined, (before, after) =>
        !duplicates.has(change.file) && (deletion ? !!before && after === null
          : declaredPatchMatches(before, after, change)), deletion);
      if (finish) finishes.push(finish);
    }
  }
  return finishes.length ? succeeded => {
    for (const finish of finishes) finish(succeeded);
    for (const verify of verifyMoves) verify(succeeded);
  } : undefined;
}

interface TurnChangeItem {
  turn: StoredTurn;
  expiresAt: number;
  location?: TurnChangeLocation;
  journal: Map<string, JournalState>;
  states: Map<string, TurnFileChangeState>;
  uncertain: Set<string>;
}

function turnChangeItem(turn: StoredTurn, expiresAt: number, location?: TurnChangeLocation): TurnChangeItem {
  return { turn, expiresAt, location, journal: location ? readTurnChangeJournal(location) : new Map(),
    states: new Map(), uncertain: new Set() };
}

function storedTurns(manager: Manager, root?: string, id?: string): TurnChangeItem[] {
  const now = Date.now();
  const branch = manager.getBranch();
  const result = new Map<string, TurnChangeItem>();
  for (const entry of branch) {
    if (entry.type !== "custom" || !entry.data || typeof entry.data !== "object") continue;
    if (entry.customType === LEGACY_TURN_CHANGE) {
      const turn = entry.data as StoredTurn;
      const expiresAt = Date.parse(entry.timestamp ?? "") + TURN_CHANGE_RETENTION_MS;
      if (expiresAt > now && typeof turn.id === "string" && (!id || turn.id === id)
        && typeof turn.anchorEntryId === "string" && Array.isArray(turn.files)) {
        result.set(turn.id, turnChangeItem(turn, expiresAt));
      }
    } else if (entry.customType === LEGACY_TURN_STATE) {
      const value = entry.data as { id?: unknown; path?: unknown; state?: unknown; phase?: unknown };
      if (typeof value.id === "string" && typeof value.path === "string" && (value.state === "applied" || value.state === "reverted")) {
        result.get(value.id)?.journal.set(value.path, { state: value.state, phase: value.phase === "pending" ? "pending" : "committed" });
      }
    }
  }
  const sessionFile = manager.getSessionFile();
  if (sessionFile) {
    const visible = new Set(branch.map(entry => entry.id));
    for (const location of listTurnChangeLocations(sessionFile, now, id)) {
      try {
        const turn = readTurnChange(location);
        const anchor = turn.branchEntryId ?? turn.anchorEntryId;
        if (visible.has(anchor) || (turn.detached && turn.branchEntryId === null)) {
          result.set(turn.id, turnChangeItem(turn, location.expiresAt, location));
        }
      } catch (error) {
        console.warn("[turn-changes] 无法读取文件变更记录:", error);
      }
    }
  }
  if (root) for (const item of result.values()) for (const file of item.turn.files) {
    if (!file.workspaceId) continue;
    try { targetFor(root, file); } catch { item.uncertain.add(file.path); }
  }
  for (const item of result.values()) for (const [filePath, { state: next, phase }] of item.journal) {
    if (phase === "committed") { item.states.set(filePath, next); continue; }
    const file = item.turn.files.find(value => value.path === filePath);
    const actual = root && file ? trySnapshot(root, filePath) : undefined;
    if (!file || actual === undefined) { item.uncertain.add(filePath); continue; }
    const desired = next === "reverted" ? file.before : file.after;
    const previous = next === "reverted" ? file.after : file.before;
    if (matchesVersion(actual, desired)) item.states.set(filePath, next);
    else if (matchesVersion(actual, previous)) item.states.set(filePath, next === "reverted" ? "applied" : "reverted");
    else item.uncertain.add(filePath);
  }
  return [...result.values()].sort((a, b) => a.expiresAt - b.expiresAt);
}

export function listTurnFileChanges(manager: Manager, root?: string): TurnFileChangeSummary[] {
  return storedTurns(manager, root).map(toSummary);
}

export function getTurnFileChangeDetails(manager: Manager, id: string): TurnFileChangeDetail[] {
  const item = storedTurns(manager, undefined, id)[0];
  if (!item) throw new Error("找不到这轮文件变更");
  const turn = item.location ? readTurnChange(item.location, true) : item.turn;
  // jsdiff's formatter adjusts zero-length hunk offsets in place.
  return turn.files.flatMap(file => file.patch ? [{ path: file.path, diff: formatPatch(structuredClone(file.patch), OMIT_HEADERS) }] : []);
}

/** Recheck all expected versions before changing any file; save each successful step. */
export async function applyTurnFileChanges(manager: Manager, root: string, id: string, action: "undo" | "redo", check: () => void): Promise<void> {
  root = fs.realpathSync.native(root);
  const item = storedTurns(manager, root, id)[0];
  if (!item) throw new Error("找不到这轮文件变更");
  const turn = item.location ? readTurnChange(item.location, true) : item.turn;
  const wanted = action === "undo" ? "applied" : "reverted";
  const next: TurnFileChangeState = action === "undo" ? "reverted" : "applied";
  const files = turn.files.filter(file => (item.states.get(file.path) ?? "applied") === wanted);
  if (!files.length) return;
  if (files.some(file => item.uncertain.has(file.path))) throw new Error("部分文件状态已变化，无法安全恢复");
  if (files.some(file => file.unavailable || file.before === undefined || file.after === undefined || !file.patch)) throw new Error("部分文件无法安全恢复");
  const queue = await getFileMutationQueueFn();
  const ordered = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const lock = async (index: number, operation: () => Promise<void>): Promise<void> => {
    if (index === ordered.length) return operation();
    const file = ordered[index]!;
    await queue(targetFor(root, file), () => lock(index + 1, operation));
  };
  await lock(0, async () => {
    check();
    if (Date.now() >= item.expiresAt) throw new Error("找不到这轮文件变更");
    const saveState = (filePath: string, phase: JournalState["phase"]) => {
      if (item.location) {
        item.journal.set(filePath, { state: next, phase });
        writeTurnChangeJournal(item.location, item.journal);
      } else manager.appendCustomEntry(LEGACY_TURN_STATE, { id, path: filePath, state: next, phase });
    };
    const restored = new Map<string, string>();
    for (const file of ordered) {
      const expected = action === "undo" ? file.after : file.before;
      const desired = action === "undo" ? file.before : file.after;
      const current = snapshot(root, file.path, file.workspaceId ?? null);
      if (!matchesVersion(current, expected)) throw new Error(`文件已被修改，无法安全操作：${file.path}`);
      if (desired) {
        const patch = action === "undo" ? reversePatch(file.patch!) : file.patch!;
        const text = applyPatch(current?.content ?? "", patch);
        if (text === false || contentHash(text) !== desired.hash) throw new Error(`无法安全恢复文件：${file.path}`);
        restored.set(file.path, text);
      }
    }
    for (const file of ordered) {
      check();
      const target = targetFor(root, file);
      const expected = action === "undo" ? file.after : file.before;
      const desired = action === "undo" ? file.before : file.after;
      if (!matchesVersion(snapshot(root, file.path, file.workspaceId ?? null), expected)) throw new Error(`文件已被修改，无法安全操作：${file.path}`);
      saveState(file.path, "pending");
      if (desired === null) {
        fs.unlinkSync(target);
      } else if (desired) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (expected === null) {
          fs.writeFileSync(target, restored.get(file.path)!, { encoding: "utf8", flag: "wx", mode: desired.mode });
        } else {
          const stage = path.join(path.dirname(target), `.easymint-change-${randomUUID()}`);
          try {
            fs.writeFileSync(stage, restored.get(file.path)!, { encoding: "utf8", flag: "wx", mode: desired.mode });
            if (!matchesVersion(snapshot(root, file.path, file.workspaceId ?? null), expected)) throw new Error(`文件已被修改，无法安全操作：${file.path}`);
            fs.renameSync(stage, target);
          } finally { fs.rmSync(stage, { force: true }); }
        }
        if (process.platform !== "win32") fs.chmodSync(target, desired.mode);
      }
      try { markProjectRuleChanged(target); } catch (error) { console.warn("[turn-changes] 无法更新项目规则版本:", error); }
      saveState(file.path, "committed");
    }
  });
}
