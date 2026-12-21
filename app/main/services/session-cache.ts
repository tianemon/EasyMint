/**
 * Session Cache — per-session UI state persisted to disk.
 *
 * Stores non-conversation UI state (permission mode, model, context usage, etc.)
 * keyed by SDK sessionId. Survives app restarts and tab switches.
 *
 * Path: ~/.easymint/session-cache/<sessionId>.json
 */

import { readFileSync, existsSync, mkdirSync, unlinkSync, readdirSync, lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { emHome } from "../utils/paths";
import { isOutputMode, type OutputMode } from "../../shared/collaboration";
import { isSafeSessionId } from "../../shared/session-id";
import { atomicWrite } from "./native-config-storage";
import { getSessionManagerClass } from "./pi-sdk";

const CACHE_DIR = path.join(emHome(), "session-cache");

export interface SessionCache {
  permissionMode: string;
  /** 会话级模型名（供应商恒为全局当前供应商，2026-10-29 起不再记录 provider） */
  model?: string;
  /** 本会话用户选过的思考等级——持久化后重开会话不再被全局设置覆盖 */
  thinkingLevel?: string;
  collaborationModeIds?: string[];
  collaborationModesLocked?: boolean;
  memoryMode?: import("../../shared/memory").MemoryMode;
  outputMode?: OutputMode;
  contextUsage: number | null;
  updatedAt: number;
}

function cachePath(sessionId: string): string {
  if (!isSafeSessionId(sessionId)) throw new Error("Invalid session cache identity");
  return path.join(CACHE_DIR, `${sessionId}.json`);
}

function ensureDir(): void {
  if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true });
}

function validCollaborationModeIds(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  for (const id of value) if (typeof id !== "string") return false;
  return true;
}

export function readCache(sessionId: string): SessionCache | null {
  const p = cachePath(sessionId);
  if (!existsSync(p)) return null;
  const text = readFileSync(p, "utf-8");
  let value: unknown;
  try { value = JSON.parse(text); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // UI cache is recoverable; malformed contents must not break conversation startup
    // or expose arbitrary cached text in an error message.
    console.warn(`[session-cache] Invalid JSON; ignoring UI cache: ${p}`);
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    console.warn(`[session-cache] Invalid cache object: ${p}`);
    return null;
  }
  const cache = value as SessionCache;
  if (cache.collaborationModeIds !== undefined && !validCollaborationModeIds(cache.collaborationModeIds)) {
    console.warn(`[session-cache] Invalid collaborationModeIds; ignoring the field: ${p}`);
    delete cache.collaborationModeIds;
  }
  if (cache.outputMode !== undefined && !isOutputMode(cache.outputMode)) delete cache.outputMode;
  return cache;
}

export function writeCache(sessionId: string, data: Partial<SessionCache>): void {
  if (data?.collaborationModeIds !== undefined && !validCollaborationModeIds(data.collaborationModeIds)) {
    throw new Error("协作模式选择必须是字符串数组，原会话设置未修改");
  }
  if (data?.outputMode !== undefined && !isOutputMode(data.outputMode)) throw new Error("Invalid conversation output mode");
  ensureDir();
  const existing = readCache(sessionId);
  if(existing?.collaborationModesLocked){
    if(Object.prototype.hasOwnProperty.call(data,"collaborationModesLocked")&&data.collaborationModesLocked!==true)throw new Error("协作模式仅可在创建会话前选择");
    if(Object.prototype.hasOwnProperty.call(data,"collaborationModeIds")){
      const saved=new Set(existing.collaborationModeIds ?? []),next=new Set(data.collaborationModeIds);
      if(data.collaborationModeIds===undefined||saved.size!==next.size||[...next].some(id=>!saved.has(id)))throw new Error("协作模式仅可在创建会话前选择");
    }
  }
  const merged: SessionCache = {
    permissionMode: "standard",
    contextUsage: 0,
    ...existing,
    ...data,
    updatedAt: Date.now(),
  };
  atomicWrite(cachePath(sessionId), JSON.stringify(merged, null, 2));
}

/** 客户端只可编辑待创建会话的模式；真实会话由创建/恢复流程确定，不接受外部覆盖。 */
export function writeClientCache(sessionId:string,data:Partial<SessionCache>):void {
  if(data&&(Object.prototype.hasOwnProperty.call(data,"collaborationModesLocked")||Object.prototype.hasOwnProperty.call(data,"collaborationModeIds")&&(!sessionId.startsWith("__new_")||readCache(sessionId)?.collaborationModesLocked)))throw new Error("协作模式仅可在创建会话前选择");
  writeCache(sessionId,data);
}

export function deleteCache(sessionId: string): void {
  const p = cachePath(sessionId);
  if (existsSync(p)) unlinkSync(p);
}

/** Identifies the exact pre-scan bytes of a cache candidate. */
function cacheFingerprint(file: string): string | null {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.size > 1_048_576n) return null;
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
}

export function purgeOrphanedCaches(validSessionIds: Set<string>, skipTemp = false, snapshot?: ReadonlyMap<string, string>): number {
  ensureDir();
  let removed = 0;
  for (const file of snapshot?.keys() ?? readdirSync(CACHE_DIR)) {
    if (!file.endsWith(".json")) continue;
    if (skipTemp && file.startsWith("__new_")) continue;
    const sid = file.slice(0, -5);
    if (!validSessionIds.has(sid)) {
      if (snapshot) {
        const original = snapshot.get(file);
        try {
          if (!original || cacheFingerprint(path.join(CACHE_DIR, file)) !== original) continue;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw error;
        }
      }
      unlinkSync(path.join(CACHE_DIR, file));
      removed++;
    }
  }
  return removed;
}

/**
 * Remove a cache entry only after the SDK confirms its ID is no longer referenced.
 * Newly allocated composer IDs get a 24-hour grace period, but the prefix alone
 * does not prove a file is temporary (a restored SDK session can have that ID).
 */
export async function cleanupOrphanCaches(now = Date.now()): Promise<number> {
  // Only pre-existing, unchanged files can be removed after asynchronous discovery.
  // The fingerprint, not wall time, protects a newer write during the scan.
  const snapshot = new Map<string, string>();
  let rootIdentity: string;
  try {
    const root = lstatSync(CACHE_DIR, { bigint: true });
    if (!root.isDirectory()) return 0;
    rootIdentity = `${root.dev}:${root.ino}`;
    for (const file of readdirSync(CACHE_DIR)) {
      if (!file.endsWith(".json") || !isSafeSessionId(file.slice(0, -5))) continue;
      const candidate = path.join(CACHE_DIR, file);
      try {
        if (file.startsWith("__new_") && now - lstatSync(candidate).mtimeMs < 86_400_000) continue;
        const fingerprint = cacheFingerprint(candidate);
        if (fingerprint) snapshot.set(file, fingerprint);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  if (!snapshot.size) return 0;
  const sessionsRoot = path.join(emHome(), "agent", "sessions");
  const valid = new Set<string>();
  let complete = true;
  const directories: Array<{ dir: string; files: number }> = [];
  const walk = (d: string): void => {
    let entries;
    try {
      if (!lstatSync(d).isDirectory()) throw new Error("Session root is not an owned directory");
      entries = readdirSync(d, { withFileTypes: true });
    }
    catch (error) {
      complete = false;
      console.warn(`[session-cache] Session scan incomplete; retaining caches (${(error as NodeJS.ErrnoException).code ?? "unknown"}): ${d}`);
      return;
    }
    let files = 0;
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".jsonl")) files++;
    }
    if (files) directories.push({ dir: d, files });
  };
  walk(sessionsRoot);
  if (!complete) return 0;
  // The SDK identifies sessions from headers, including imported/custom IDs and
  // renamed transcript files. Filename guesses cannot prove a cache is orphaned.
  if (directories.length) {
    const SM = await getSessionManagerClass();
    for (const directory of directories) {
      const sessions = await SM.listAll(directory.dir);
      if (sessions.length !== directory.files) {
        console.warn(`[session-cache] Session metadata scan incomplete; retaining caches: ${directory.dir}`);
        return 0;
      }
      for (const session of sessions) valid.add(session.id);
    }
  }
  try {
    const root = lstatSync(CACHE_DIR, { bigint: true });
    if (!root.isDirectory() || rootIdentity !== `${root.dev}:${root.ino}`) return 0;
    return purgeOrphanedCaches(valid, false, snapshot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}
