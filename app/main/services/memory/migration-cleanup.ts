import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { hashText } from "./codec";
import { LEGACY_MEMORY_HISTORY_FILE, MEMORY_HISTORY_FILE, memoryPath, validateMarkdown } from "./markdown";
import { MEMORY_DOCUMENT_FILES } from "../../../shared/memory";
import { readDocument } from "./document-store";

export interface MigrationFile {
  /** Slash-separated path relative to the EasyMint home or owning project. */
  path: string;
  hash: string;
}

export interface MigrationCleanup {
  outputs: MigrationFile[];
  sources: MigrationFile[];
  backups?: MigrationFile[];
  projectRoot?: string;
}

const OUTPUT = /^memory\/(?:projects\/[a-f0-9]{64}\/)?([^/]+)$/u;
const OUTPUT_NAMES = new Set<string>([MEMORY_DOCUMENT_FILES.global, MEMORY_HISTORY_FILE, LEGACY_MEMORY_HISTORY_FILE]);
const EXPERIENCE = /^(?:(?:archive|history)\/)?[^/\\:\0]+\.md$|^(?:archive\/)?index\.json$/u;
const JSON_EXPERIENCE = /^experiences(?:-archive)?\.json$/u;
const OLD_DB = /^memory\/memory\.sqlite(?:-wal|-shm)?$/u;
const OLD_JOURNAL = /^memory\/index-commit\.json$/u;
const OLD_DEEP = /^memory\/deep\/\d{4}-\d{2}-\d{2}\/MEMORY\.md$/u;
const TEMPORARY = /^(?:memory\/(?:deep\/\d{4}-\d{2}-\d{2}\/)?|experiences\/(?:history\/)?)[^/\\\0]+\.md\.[\w-]+\.[\w-]+\.pending$/u;
const OWN_BACKUP = /^memory\/legacy\/(?:global\/|project-[a-f0-9]{64}\/)?MEMORY-[a-f0-9]{16}\.md$/u;
const UUID = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const OLD_DB_BACKUP = new RegExp("^memory/backups/memory-v1-\\d+-" + UUID + "\\.sqlite(?:\\.pending)?$", "u");
const SNAPSHOT_NAME = new RegExp("^[a-f0-9]{16}-" + UUID + "$", "u");
const SNAPSHOT_FILE = new RegExp("^memory/backups/[a-f0-9]{16}-" + UUID + "/.+$", "u");

function projectSource(relative: string): boolean {
  const prefix = ".easymint/experiences/";
  return relative.startsWith(prefix) && EXPERIENCE.test(relative.slice(prefix.length))
    || relative.startsWith(".easymint/") && JSON_EXPERIENCE.test(relative.slice(".easymint/".length));
}

function globalSource(relative: string): boolean {
  return OLD_DB.test(relative) || OLD_JOURNAL.test(relative) || OLD_DEEP.test(relative)
    || TEMPORARY.test(relative) || JSON_EXPERIENCE.test(relative) || relative === "memory/markdown-migrated"
    || relative.startsWith("experiences/") && EXPERIENCE.test(relative.slice("experiences/".length));
}

/** Never follow a replacement symlink while checking or removing old files. */
function resolveFile(root: string, relative: string): string {
  const parts = relative.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || /[\\:\0]/u.test(part))) {
    throw new Error("记忆迁移清理路径无效");
  }
  let current = path.resolve(root);
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (!stat.isDirectory()) throw new Error("记忆迁移清理目录已变化");
  }
  return path.join(path.resolve(root), ...parts);
}

/** Hash with a bounded buffer so an old SQLite file need not fit in memory. */
function migrationFileHash(file: string, base64 = false): string | null {
  const before = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!before) return null;
  if (!before.isFile()) throw new Error("记忆迁移文件须为普通文件");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error("记忆迁移文件已变化");
    }
    const digest = createHash("sha256");
    // The old directory signature hashes base64. Full chunks must end on a 3-byte boundary.
    const buffer = Buffer.allocUnsafe(48 * 1024);
    let offset = 0;
    while (offset < opened.size) {
      const end = Math.min(buffer.length, opened.size - offset);
      let filled = 0;
      while (filled < end) {
        const n = fs.readSync(fd, buffer, filled, end - filled, offset + filled);
        if (!n) throw new Error("记忆迁移文件在读取时发生变化");
        filled += n;
      }
      digest.update(base64 ? buffer.toString("base64", 0, end) : buffer.subarray(0, end));
      offset += end;
    }
    const after = fs.fstatSync(fd);
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ino !== opened.ino) {
      throw new Error("记忆迁移文件在读取时发生变化");
    }
    return digest.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

function relativeFile(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join("/");
}

export function textFingerprint(root: string, file: string, content: string): MigrationFile {
  return { path: relativeFile(root, file), hash: hashText(content) };
}

export function migrationFile(root: string, file: string): MigrationFile | undefined {
  const relative = relativeFile(root, file);
  const hash = migrationFileHash(resolveFile(root, relative));
  return hash === null ? undefined : { path: relative, hash };
}

function contents(directory: string): fs.Dirent[] {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  return stat?.isDirectory() ? fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)) : [];
}

/** Only the old migration generated directories whose name includes this exact inventory digest. */
function snapshotFiles(home: string, directory: string): MigrationFile[] {
  const inventory: Record<string, string> = Object.create(null);
  const files: string[] = [];
  const walk = (folder: string): boolean => contents(folder).every(entry => {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) return walk(file);
    if (!entry.isFile()) return false;
    const hash = migrationFileHash(file, true);
    if (!hash) return false;
    inventory[relativeFile(directory, file)] = hash;
    files.push(file);
    return true;
  });
  if (!walk(directory)) return [];
  const prefix = path.basename(directory).slice(0, 16);
  const windowsInventory = Object.fromEntries(Object.entries(inventory).map(([file, hash]) => [file.replaceAll("/", "\\"), hash]));
  if (![inventory, windowsInventory].some(table => hashText(JSON.stringify(table)).startsWith(prefix))) return [];
  return files.flatMap(file => migrationFile(home, file) ?? []);
}

function isLegacyDatabaseBackup(file: string): boolean {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    if (file.endsWith(".sqlite.pending") && fs.fstatSync(fd).size === 0) return true;
    const header = Buffer.alloc(100);
    return fs.readSync(fd, header, 0, header.length, 0) === header.length
      && header.toString("ascii", 0, 16) === "SQLite format 3\0" && header.readUInt32BE(68) === 0x454d4d31;
  } finally { fs.closeSync(fd); }
}

export function migrationBackups(home: string, scope: string): MigrationFile[] {
  const folders = [memoryPath(home, "legacy", scope)];
  if (scope === "global") folders.push(memoryPath(home, "legacy"));
  const backups = folders.flatMap(folder => contents(folder).flatMap(entry => {
    const signature = /^MEMORY-([a-f0-9]{16})\.md$/u.exec(entry.name)?.[1];
    if (!entry.isFile() || !signature) return [];
    const item = migrationFile(home, path.join(folder, entry.name));
    return item?.hash.startsWith(signature) ? [item] : [];
  }));
  if (scope === "global") {
    const folder = memoryPath(home, "backups");
    for (const entry of contents(folder)) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory() && SNAPSHOT_NAME.test(entry.name)) backups.push(...snapshotFiles(home, file));
      else if (entry.isFile() && OLD_DB_BACKUP.test(relativeFile(home, file)) && isLegacyDatabaseBackup(file)) {
        const item = migrationFile(home, file);
        if (item) backups.push(item);
      }
    }
  }
  return backups;
}

function validEntry(value: unknown): value is MigrationFile {
  return Boolean(value && typeof value === "object" && "path" in value && typeof value.path === "string"
    && "hash" in value && typeof value.hash === "string" && /^[a-f0-9]{64}$/u.test(value.hash));
}

function removeEmptyAncestors(start: string, root: string, project: boolean): void {
  const stop = project ? path.join(path.resolve(root), ".easymint") : path.resolve(root);
  let directory = start;
  while (directory !== stop && directory !== path.dirname(directory)) {
    if (!project && directory === path.join(path.resolve(root), "memory")) break;
    try { fs.rmdirSync(directory); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") { directory = path.dirname(directory); continue; }
      if (code === "ENOTEMPTY" || code === "EEXIST") break;
      throw error;
    }
    directory = path.dirname(directory);
  }
}

export function verifyMigrationOutputs(home: string, outputs: MigrationFile[], committed = false): void {
  if (!Array.isArray(outputs) || !outputs.every(validEntry)) throw new Error("记忆迁移目标记录无效");
  for (const output of outputs) {
    const name = OUTPUT.exec(output.path)?.[1];
    if (!name || !OUTPUT_NAMES.has(name)) throw new Error("记忆迁移目标路径无效");
    const file = resolveFile(home, output.path);
    if (migrationFileHash(file) === output.hash) continue;
    // After a verified commit the user or the collector can legitimately edit the new Markdown.
    const current = committed ? readDocument(file) : null;
    if (current === null) throw new Error("迁移后的记忆未通过校验，旧文件尚未清理");
    validateMarkdown(current);
  }
}

/** Validate the complete removal list before unlinking the first source. Backups go last. */
export function cleanMigratedFiles(home: string, plan: MigrationCleanup, projectRoot?: string, resuming = false): void {
  if (!plan || typeof plan !== "object" || !Array.isArray(plan.sources) || !plan.sources.every(validEntry)
      || plan.backups !== undefined && (!Array.isArray(plan.backups) || !plan.backups.every(validEntry))
      || Boolean(plan.projectRoot) !== Boolean(projectRoot)
      || plan.projectRoot !== undefined && (typeof plan.projectRoot !== "string" || !path.isAbsolute(plan.projectRoot)
        || path.resolve(plan.projectRoot) !== path.resolve(projectRoot!))) {
    throw new Error("记忆迁移清理记录无效");
  }
  if (projectRoot && !fs.lstatSync(projectRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("项目当前不可访问，旧经验尚未清理");
  }
  verifyMigrationOutputs(home, plan.outputs, resuming);
  const sourceRoot = plan.projectRoot ?? home;
  const sources = plan.sources.map(source => {
    if (!(plan.projectRoot ? projectSource(source.path) : globalSource(source.path))) {
      throw new Error("记忆迁移来源路径无效");
    }
    return { ...source, file: resolveFile(sourceRoot, source.path), root: sourceRoot, project: Boolean(projectRoot) };
  });
  for (const backup of plan.backups ?? []) {
    const allowed = OWN_BACKUP.test(backup.path) || !projectRoot && (OLD_DB_BACKUP.test(backup.path) || SNAPSHOT_FILE.test(backup.path));
    if (!allowed) throw new Error("记忆迁移备份路径无效");
    sources.push({ ...backup, file: resolveFile(home, backup.path), root: home, project: false });
  }
  for (const source of sources) {
    const current = migrationFileHash(source.file);
    if (current !== null && current !== source.hash) throw new Error("旧记忆在清理前发生变化，原文件已保留");
  }
  for (const source of sources) {
    const file = resolveFile(source.root, source.path);
    const current = migrationFileHash(file);
    if (current === null) continue;
    if (current !== source.hash) throw new Error("旧记忆在清理前发生变化，原文件已保留");
    fs.unlinkSync(file);
  }
  for (const source of sources) removeEmptyAncestors(path.dirname(source.file), source.root, source.project);
  if (!projectRoot) {
    // The old snapshot writer also made a signed directory when there were no files to copy.
    const backups = memoryPath(home, "backups");
    const emptySignature = hashText("{}").slice(0, 16);
    for (const entry of contents(backups)) {
      if (entry.isDirectory() && SNAPSHOT_NAME.test(entry.name) && entry.name.startsWith(emptySignature)) {
        removeEmptyAncestors(path.join(backups, entry.name), home, false);
      }
    }
  }
}
