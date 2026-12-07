/**
 * Upload cache service — track, scan, cleanup uploaded files.
 *
 * Files stored in ~/.easymint/uploads/, metadata in .meta.json.
 * Auto-cleanup runs at startup: 60-day age or 10GB cap.
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { emHome } from "../utils/paths";
import { isPastedTextPath } from "../../shared/pasted-text";

// ── Types ──────────────────────────────────────────

export interface FileMeta {
  size: number;
  created: number;
}

export interface UploadStatsItem {
  name: string;
  size: number;
  created: number;
  isImage: boolean;
}

export interface UploadStats {
  totalSize: number;
  fileCount: number;
  files: UploadStatsItem[];
}

// ── Paths ──────────────────────────────────────────

const UPLOAD_DIR = path.join(emHome(), "uploads");
const META_FILE = path.join(UPLOAD_DIR, ".meta.json");

function ensureDir(): void {
  if (!existsSync(UPLOAD_DIR)) mkdirSync(UPLOAD_DIR, { recursive: true });
}

// ── Metadata ───────────────────────────────────────

function readMeta(): Record<string, FileMeta> {
  if (!existsSync(META_FILE)) return {};
  return JSON.parse(readFileSync(META_FILE, "utf-8"));
}

function writeMeta(meta: Record<string, FileMeta>): void {
  ensureDir();
  writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
}

/** Register an uploaded file in metadata (called by saveUpload) */
export function trackUpload(filename: string, size: number): void {
  const meta = readMeta();
  const existing = meta[filename];
  meta[filename] = {
    size,
    created: existing?.created || Date.now(),
  };
  writeMeta(meta);
}

// ── Scan ───────────────────────────────────────────

/** Scan uploads with sorting */
export function getUploadStats(sortBy: "time" | "size" = "time"): UploadStats {
  ensureDir();
  const meta = readMeta();
  const files: UploadStatsItem[] = [];
  let totalSize = 0;

  for (const entry of readdirSync(UPLOAD_DIR)) {
    if (entry === ".meta.json" || isPastedTextPath(entry)) continue;
    const filePath = path.join(UPLOAD_DIR, entry);
    if (!statSync(filePath).isFile()) continue;
    const m = meta[entry];
    const stats = statSync(filePath);
    const isImage = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(entry);
    files.push({
      name: entry,
      size: m?.size || stats.size,
      created: m?.created || stats.mtimeMs,
      isImage,
    });
    totalSize += m?.size || stats.size;
  }

  files.sort((a, b) => sortBy === "size" ? b.size - a.size : b.created - a.created);
  return { totalSize, fileCount: files.length, files };
}

// ── Cleanup ────────────────────────────────────────

/** 上传文件名安全校验:必须是顶层文件名（无路径分隔符/穿越段）且 resolve 后落在 UPLOAD_DIR 内。
 *  cleanFiles 收到渲染层传入的文件名——`../../x` 之类经 path.join 会逃出目录删任意文件 */
function isSafeUploadName(name: string): boolean {
  if (!name || typeof name !== "string") return false;
  if (path.basename(name) !== name) return false;
  const base = path.resolve(UPLOAD_DIR);
  const target = path.resolve(base, name);
  return target === base ? false : target.startsWith(base + path.sep);
}

/** Delete specified files */
export function cleanFiles(filenames: string[]): number {
  let deleted = 0;
  const meta = readMeta();
  for (const name of filenames) {
    if (!isSafeUploadName(name)) {
      console.warn(`[upload-cache] 跳过不安全的清理目标: ${name}`);
      continue;
    }
    // Legacy pasted-text files are conversation originals, not disposable cache.
    if (isPastedTextPath(name)) continue;
    const filePath = path.join(UPLOAD_DIR, name);
    if (existsSync(filePath)) {
      unlinkSync(filePath);
      deleted++;
    }
    delete meta[name];
  }
  writeMeta(meta);
  return deleted;
}

/** Delete all uploads */
export function cleanAll(): number {
  const meta = readMeta();
  const retained: Record<string, FileMeta> = {};
  let deleted = 0;
  for (const name of Object.keys(meta)) {
    if (isPastedTextPath(name)) { retained[name] = meta[name]!; continue; }
    if (isSafeUploadName(name) && existsSync(path.join(UPLOAD_DIR, name))) {
      unlinkSync(path.join(UPLOAD_DIR, name));
      deleted++;
    }
    delete meta[name];
  }
  writeMeta(retained);
  return deleted;
}

/** Delete files older than `maxAgeDays` days, or reduce total to `maxSizeBytes` */
export function autoClean(maxAgeDays = 60, maxSizeBytes = 10 * 1024 * 1024 * 1024): number {
  // Early development builds stored conversation text here. Keep those files
  // until their history can be migrated; they are not disposable uploads.
  const stats = getUploadStats("time").files.filter(file => !isPastedTextPath(file.name));
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const toDelete = new Set<string>();
  let totalAfter = stats.reduce((total, file) => total + file.size, 0);

  for (const f of stats) {
    if (f.created < cutoff) { toDelete.add(f.name); totalAfter -= f.size; }
  }

  // If still over max, delete oldest first until under 80% of max
  if (totalAfter > maxSizeBytes) {
    for (const f of stats) {
      if (toDelete.has(f.name)) continue;
      toDelete.add(f.name);
      totalAfter -= f.size;
      if (totalAfter < maxSizeBytes * 0.8) break;
    }
  }

  if (toDelete.size > 0) cleanFiles([...toDelete]);
  return toDelete.size;
}
