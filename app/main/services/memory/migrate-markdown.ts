import fs from "node:fs";
import path from "node:path";
import { hashText } from "./codec";
import { DOCUMENT_SEED, documentTransaction, readDocument, writeDocument } from "./document-store";
import { applyMemoryEdits, legacyMemoryHistoryFile, memoryFile, MEMORY_HISTORY_FILE, memoryPath,
  migrateMemoryHistoryName, validateMarkdown, type MemoryEdit } from "./markdown";
import { readLegacySnapshot, type LegacyRecord } from "./legacy-snapshot";
import { hasLegacyExperienceDirectory, readExperienceCatalogs } from "./legacy-experiences";
import { cleanMigratedFiles, migrationBackups, textFingerprint, verifyMigrationOutputs, type MigrationCleanup, type MigrationFile } from "./migration-cleanup";

const ENTRY = /^([ \t]*)(\\?[-*])([ \t]+)(.+?)[ \t]+\\?<!--[ \t]*(?:memory|m):([0-9a-zA-Z:!./_-]+)(?:[ \t]+r:(\d+))?[ \t]*-->(?:\\)?[ \t]*$/u;
const MARKER = /[ \t]*\\?<!--[ \t]*(?:memory|m):([0-9a-zA-Z:!./_-]+)(?:[ \t]+r:(\d+))?[ \t]*-->(?:\\)?[ \t]*$/u;
const COMMENT = /^(?:[ \t]|&#x20;)*\\?<!--[ \t]*memory-(body|meta)[ \t]+(.*?)[ \t]*-->(?:\\)?[ \t]*$/u;
const INLINE_COMMENT = /[ \t]+\\?<!--[ \t]*memory-(body|meta)[ \t]+(.*?)[ \t]*-->(?:\\)?[ \t]*$/u;
const ATTACHMENT = /^ {2}(?:详情：|摘要：|> )/u;
const EXPERIENCE_STAMP = /<!-- id [\da-f]{8} · 记录 (\d{4}-\d{2}-\d{2}) · 更新 (\d{4}-\d{2}-\d{2}) -->/u;
const FENCE = /^ {0,3}(\x60{3,}|~{3,})/u;

interface ParsedEntry {
  key: string;
  revision?: number;
  markdown: string;
  metadata?: LegacyRecord;
  pending: boolean;
}

interface ParsedDocument {
  /** The source document with every recognizable owned marker removed. */
  lines: Array<string | ParsedEntry>;
  marked: boolean;
}

function legacyObject(payload: string): LegacyRecord {
  const value: unknown = JSON.parse(payload);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("旧记忆附注格式无效");
  return value as LegacyRecord;
}

function bodyLines(body: LegacyRecord): string[] {
  const lines: string[] = [];
  for (const [label, value] of [["详情", body.details], ["摘要", body.summary]] as const) {
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") throw new Error("旧记忆附注必须是文本");
    if (value.trim()) lines.push("  " + label + "：" + value.replace(/\r?\n/gu, "\n  > "));
  }
  return lines;
}

function parseDocument(content: string): ParsedDocument {
  const result: ParsedDocument = { lines: [], marked: false };
  const lines = content.split(/\r?\n/u);
  const encoded = lines.some(line => /^\\[-*][ \t].*\\<!--[ \t]*(?:memory|m):/u.test(line));
  let pending = false;
  let fence: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    const delimiter = FENCE.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length && line.trim() === delimiter) fence = undefined;
      result.lines.push(line);
      continue;
    }
    if (fence) {
      result.lines.push(line);
      continue;
    }
    if (EXPERIENCE_STAMP.test(line)) {
      result.marked = true;
      line = line.replace(EXPERIENCE_STAMP, "记录于 $1，更新于 $2。");
    }
    if (encoded && /^(?:\\|&#x20;[ \t]*\\?)[ \t]*$/u.test(line.trim())) {
      result.lines.push("");
      continue;
    }
    if (/^##\s/u.test(line)) pending = /^##\s+待生效\s*$/u.test(line);
    const comment = COMMENT.exec(line);
    if (comment) {
      result.marked = true;
      const data = legacyObject(comment[2]!);
      if (comment[1] === "body") result.lines.push(...bodyLines(data));
      continue;
    }
    let current = line;
    let inline = INLINE_COMMENT.exec(current);
    let inlineMetadata: LegacyRecord | undefined;
    const inlineBody: string[] = [];
    while (inline) {
      result.marked = true;
      const data = legacyObject(inline[2]!);
      if (inline[1] === "meta") inlineMetadata = data;
      else inlineBody.unshift(...bodyLines(data));
      current = current.slice(0, inline.index);
      inline = INLINE_COMMENT.exec(current);
    }
    const entry = ENTRY.exec(current);
    const marker = entry ? null : MARKER.exec(current);
    if (entry || marker) {
      result.marked = true;
      const key = (entry ? entry[5] : marker![1])!;
      const revision = entry ? entry[6] : marker![2];
      const body = entry ? entry[1]! + entry[2]!.replace("\\", "") + entry[3]! + entry[4]! : current.slice(0, marker!.index);
      const notes = body.trim() ? [body, ...inlineBody] : inlineBody;
      let metadata = inlineMetadata;
      while (lines[i + 1] !== undefined) {
        const next = lines[i + 1]!;
        const comment = COMMENT.exec(next);
        if (comment) {
          i++;
          const data = legacyObject(comment[2]!);
          if (comment[1] === "meta") metadata = data;
          else notes.push(...bodyLines(data));
        } else if (ATTACHMENT.test(next)) {
          i++;
          notes.push(next.replace(EXPERIENCE_STAMP, "记录于 $1，更新于 $2。"));
        } else break;
      }
      if (notes.length) result.lines.push({
        key, ...(revision ? { revision: Number(revision) } : {}), markdown: notes.join("\n"), metadata, pending,
      });
      continue;
    }
    result.lines.push(current, ...inlineBody);
  }
  return result;
}

function filesIn(directory: string): fs.Dirent[] {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory()) throw new Error("旧记忆目录须为普通目录，原文件已保留");
  return fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
}

function experienceDocuments(directory: string): string[] {
  if (!hasLegacyExperienceDirectory(directory)) return [];
  const files = (folder: string) => filesIn(folder)
    .filter(entry => entry.isFile() && entry.name.endsWith(".md"))
    .map(entry => path.join(folder, entry.name));
  return [...files(directory), ...files(path.join(directory, "history")), ...files(path.join(directory, "archive"))];
}

function olderDocuments(home: string): string[] {
  const deep = memoryPath(home, "deep");
  const dated = filesIn(deep)
    .filter(entry => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/u.test(entry.name))
    .map(entry => path.join(deep, entry.name, "MEMORY.md"));
  const experience = path.join(home, "experiences");
  return [...dated, ...experienceDocuments(experience)];
}

function visibleDocuments(home: string): string[] {
  const projectRoot = memoryPath(home, "projects");
  const projects = filesIn(projectRoot).filter(entry => entry.isDirectory() && /^[a-f0-9]{64}$/u.test(entry.name)).flatMap(entry => [
    memoryPath(home, "projects", entry.name, "MEMORY.md"),
    memoryPath(home, "projects", entry.name, MEMORY_HISTORY_FILE),
  ]);
  return [memoryFile(home), memoryFile(home, undefined, true), ...projects].flatMap(file =>
    path.basename(file) === MEMORY_HISTORY_FILE ? [file, legacyMemoryHistoryFile(file)] : [file]);
}

function projectFor(key: string, record?: LegacyRecord): string | undefined {
  const fromKey = /^project:([^/]+)\//u.exec(key)?.[1];
  const fromRecord = typeof record?.projectId === "string" && record.projectId ? record.projectId : undefined;
  if (fromKey && fromRecord && fromKey !== fromRecord) throw new Error("旧记忆项目归属不一致，原文件已保留");
  const id = fromKey ?? fromRecord;
  if (!id && record?.scope === "project") throw new Error("旧项目记忆缺少项目归属，原文件已保留");
  return id;
}

function eligible(record: LegacyRecord | undefined, now: number): boolean {
  if (!record) return true;
  const confidence = record.confidence ?? record.state;
  return (confidence === undefined || confidence === "confirmed")
    && (record.lifecycle === undefined || record.lifecycle === "active")
    && record.invalidatedAt == null && record.revokedAt == null && !record.mergedInto
    && !(typeof record.effectiveAt === "number" && record.effectiveAt > now)
    && !(typeof record.expiresAt === "number" && record.expiresAt <= now);
}

function recordMarkdown(record: LegacyRecord): string | undefined {
  if (typeof record.text !== "string" || !record.text.trim()) return;
  const text = record.text.trim().split(/\r?\n/u);
  const lines = ["- " + text[0], ...text.slice(1).map(line => "  " + line)];
  lines.push(...bodyLines(record));
  return cleanMarkdown(lines.join("\n"));
}

function cleanMarkdown(markdown: string): string {
  return parseDocument(markdown).lines.map(line => typeof line === "string" ? line : line.markdown).join("\n");
}

function historicalMarkdown(markdown: string, record: LegacyRecord | undefined, now: number, pending = false): string {
  const status = record?.confidence ?? record?.state;
  let reason = "";
  if (record?.revokedAt != null) reason = "用户已撤销";
  else if (pending || typeof record?.effectiveAt === "number" && record.effectiveAt > now) reason = "尚未生效";
  else if (typeof record?.expiresAt === "number" && record.expiresAt <= now) reason = "已过期";
  else if (record?.invalidatedAt != null) reason = "原依据已失效";
  else if (status && status !== "confirmed") reason = status === "rejected" ? "已否决" : "待核实";
  return reason ? "> " + reason + "的旧记忆。\n\n" + markdown : markdown;
}

function enrichEntry(entry: ParsedEntry, record?: LegacyRecord): string {
  if (!record || typeof record.text !== "string") return cleanMarkdown(entry.markdown);
  const line = entry.markdown.split("\n", 1)[0]!.replace(/^\s*[-*]\s+/u, "").replace(/^\[\d{4}-\d{2}-\d{2}\]\s+/u, "");
  if (line.trim() !== record.text.trim()) return cleanMarkdown(entry.markdown);
  const extra = bodyLines({ ...record, summary: record.summary === record.text ? undefined : record.summary })
    .filter(detail => !entry.markdown.includes(detail));
  return cleanMarkdown([entry.markdown, ...extra].join("\n"));
}

function nonemptyProse(lines: string[]): string {
  const text = lines.join("\n").replace(/^\s*#\s*(?:MEMORY|记忆|经验)\s*(?:\r?\n|$)/iu, "").trim();
  const meaningful = text.split(/\r?\n/u).some(line => {
    const value = line.trim();
    return value && !/^#{1,6}\s*(?:MEMORY|记忆|经验|待生效|当前关注|关于用户|近期项目)\s*$/iu.test(value)
      && !/^[-*_]{3,}$/u.test(value);
  });
  return meaningful ? text : "";
}

function backupFile(home: string, scope: string, content: string): string {
  return memoryPath(home, "legacy", scope, "MEMORY-" + hashText(content).slice(0, 16) + ".md");
}

function backup(home: string, scope: string, content: string): void {
  const file = backupFile(home, scope, content);
  const existing = readDocument(file);
  if (existing === null) writeDocument(file, content, true);
  else if (existing !== content) throw new Error("旧记忆备份与原文不一致，原文件已保留");
}

function save(home: string, file: string, expected: string | null, content: string, scope = "global"): void {
  validateMarkdown(content);
  if (content === expected) return;
  if (expected !== null) backup(home, scope, expected);
  documentTransaction(file, (current, write) => {
    if (current !== expected) throw new Error("旧记忆在转换期间变化，请重新打开 EasyMint");
    write(content);
  }, true);
}

function finishCleanup(home: string, pendingFile: string, plan: MigrationCleanup, projectRoot?: string, resuming = false): string | undefined {
  try {
    cleanMigratedFiles(home, plan, projectRoot, resuming);
    fs.unlinkSync(pendingFile);
  } catch (error) {
    const retry = projectRoot ? "下次访问该项目时" : "下次启动时";
    return "旧记忆已迁移，清理将在" + retry + "重试：" + (error instanceof Error ? error.message : String(error));
  }
  return undefined;
}

// Earlier builds used an empty completion marker and left every original in place.
const VERIFIED = "verified\n";
interface Checkpoint {
  before: string | null;
  after: string | null;
  cleanup?: MigrationCleanup;
}
interface ScopeFiles { home: string; marker: string; pending: string; target: string; projectRoot?: string }

function markVerified(files: ScopeFiles, cleanup: MigrationCleanup): string | undefined {
  verifyMigrationOutputs(files.home, cleanup.outputs);
  writeDocument(files.marker, VERIFIED, true);
  return finishCleanup(files.home, files.pending, cleanup, files.projectRoot);
}

/** Old completion markers lack per-file fingerprints. They cannot attest to later source edits. */
function newerOriginal(root: string, receipt: string, originals: MigrationFile[]): string | undefined {
  const completedAt = fs.statSync(receipt).mtimeMs;
  for (const item of originals) {
    if (!item.path.endsWith(".md") && !item.path.endsWith(".sqlite")
        && !(item.path.endsWith(".sqlite-wal") && item.hash !== hashText(""))) continue;
    const stat = fs.lstatSync(path.join(root, item.path), { throwIfNoEntry: false });
    if (stat && stat.mtimeMs > completedAt) return "已保留上次迁移后修改的旧文件，请先核对其中的改动：" + item.path;
  }
  return undefined;
}

function resumeMigration(files: ScopeFiles): { done: boolean; previouslyMigrated?: boolean; warning?: string } {
  const marker = readDocument(files.marker);
  const raw = readDocument(files.pending);
  if (marker !== null && marker !== "" && marker !== VERIFIED) throw new Error("无法识别记忆迁移状态，原文件已保留");
  if (raw === null) return { done: marker === VERIFIED, previouslyMigrated: marker === "" };
  const state = JSON.parse(raw) as Checkpoint;
  const valid = (hash: unknown) => hash === null || typeof hash === "string" && /^[a-f0-9]{64}$/u.test(hash);
  if (!state || !valid(state.before) || !valid(state.after)) throw new Error("记忆迁移恢复记录无效，原文件已保留");
  if (marker === VERIFIED && state.cleanup) {
    return { done: true, warning: finishCleanup(files.home, files.pending, state.cleanup, files.projectRoot, true) };
  }
  const current = readDocument(files.target);
  const hash = current === null ? null : hashText(current);
  if (hash === state.after) {
    if (state.cleanup) return { done: true, warning: markVerified(files, state.cleanup) };
    // A checkpoint from the earlier converter. Its outputs are authoritative.
    if (marker === null) writeDocument(files.marker, "", true);
    fs.unlinkSync(files.pending);
    return { done: false, previouslyMigrated: true };
  }
  if (hash !== state.before) throw new Error("记忆迁移期间正文发生变化，原文件已保留");
  return { done: false, previouslyMigrated: marker === "" };
}

function installMigration(files: ScopeFiles, scope: string, before: string | null, after: string | null, plan: MigrationCleanup): string | undefined {
  if (after !== null) plan.outputs.push(textFingerprint(files.home, files.target, after));
  plan.backups = migrationBackups(files.home, scope);
  if (before !== null && before !== after) {
    const backup = textFingerprint(files.home, backupFile(files.home, scope, before), before);
    if (!plan.backups.some(entry => entry.path === backup.path)) plan.backups.push(backup);
  }
  const state: Checkpoint = {
    before: before === null ? null : hashText(before),
    after: after === null ? null : hashText(after),
    cleanup: plan,
  };
  // All other documents are already installed. This checkpoint makes replacing the last one recoverable.
  writeDocument(files.pending, JSON.stringify(state), true);
  if (after !== null) save(files.home, files.target, before, after, scope);
  else if (readDocument(files.target) !== null) throw new Error("记忆正文在转换期间变化，原文件已保留");
  return markVerified(files, plan);
}

function normalizedExperience(text: string): string {
  return text
    .split(/\r?\n/u)
    .map(line => line.trim()
      .replace(/^[-*>+]\s*/u, "")
      .replace(/^(?:详情|摘要)：\s*/u, "")
      .replace(/^#{1,6}\s*/u, ""))
    .join("")
    .replace(/\s+/gu, "");
}

function containsExperience(document: string, markdown: string): boolean {
  const target = normalizedExperience(markdown);
  if (!target) return false;
  const blocks = document.split(/\r?\n[ \t]*\r?\n/u);
  const offsets = [0];
  let combined = "";
  for (const block of blocks) {
    combined += normalizedExperience(block);
    offsets.push(combined.length);
    const lines = block.split(/\r?\n/u);
    const detail = lines.findIndex(line => /^ {2}详情：/u.test(line));
    if (detail >= 0) {
      const content = [lines[detail]!.replace(/^ {2}详情：/u, "")];
      for (let i = detail + 1; i < lines.length && /^ {2}> /u.test(lines[i]!); i++) {
        content.push(lines[i]!.slice(4));
      }
      if (normalizedExperience(nonemptyProse(content)) === target) return true;
    }
  }
  const boundaries = new Set(offsets);
  return offsets.some(start => boundaries.has(start + target.length) && combined.startsWith(target, start));
}

export function migrateLegacyProject(home: string, project: { id: string; path: string }): string | undefined {
  const history = memoryFile(home, project.id, true);
  const legacy = legacyMemoryHistoryFile(history);
  const pending = path.join(path.dirname(history), "legacy-experience-cleanup");
  const globalPending = fs.existsSync(memoryPath(home, "markdown-migration-pending"));
  // Old checkpoints verify the original output path before the archive can move.
  const legacyTarget = (fs.existsSync(pending) || globalPending) && readDocument(legacy) !== null;
  if (!legacyTarget && !globalPending) migrateMemoryHistoryName(history);
  const warning = convertLegacyProject(home, project, legacyTarget ? legacy : history);
  if (!warning && legacyTarget && !fs.existsSync(pending) && !globalPending) migrateMemoryHistoryName(history);
  return warning;
}

/** Earlier releases kept project experiences inside the registered project. */
function convertLegacyProject(home: string, project: { id: string; path: string }, target: string): string | undefined {
  const scope = "project-" + hashText(project.id);
  const projectRoot = path.resolve(project.path);
  const files = { home, target, projectRoot, marker: path.join(path.dirname(target), "legacy-experience-migrated"),
    pending: path.join(path.dirname(target), "legacy-experience-cleanup") };
  const resumed = resumeMigration(files);
  if (resumed.done) return resumed.warning;
  const metadata = path.join(projectRoot, ".easymint");
  const directory = path.join(metadata, "experiences");
  const rootStat = fs.lstatSync(projectRoot, { throwIfNoEntry: false });
  if (!rootStat) return;
  if (!rootStat.isDirectory()) throw new Error("旧项目所在路径须为普通目录，原文件已保留");
  const metaStat = fs.lstatSync(metadata, { throwIfNoEntry: false });
  if (!metaStat && !resumed.previouslyMigrated) return;
  if (metaStat && !metaStat.isDirectory()) throw new Error("旧项目经验目录须为普通目录，原文件已保留");
  const sources = experienceDocuments(directory).map(file => {
    const content = readDocument(file);
    if (content === null) throw new Error("旧项目经验在转换期间变化，原文件已保留");
    return { file, content };
  });
  const indexes = readExperienceCatalogs(directory);
  if (!sources.length && !indexes.length && !resumed.previouslyMigrated) return;
  const originals = [...sources, ...indexes].map(source => textFingerprint(projectRoot, source.file, source.content));
  if (resumed.previouslyMigrated) {
    const changed = newerOriginal(projectRoot, files.marker, originals);
    if (changed) return changed;
  }
  const existing = readDocument(target);
  const document = existing ?? DOCUMENT_SEED;
  const parsed = parseDocument(document);
  const newline = document.includes("\r\n") ? "\r\n" : "\n";
  let next = parsed.marked ? parsed.lines.map(line => typeof line === "string" ? line : line.markdown).join(newline) : document;
  for (const source of resumed.previouslyMigrated ? [] : sources) {
    const parsedSource = parseDocument(source.content);
    const markdown = nonemptyProse(parsedSource.lines.map(line => typeof line === "string" ? line : line.markdown));
    if (markdown && !containsExperience(next, markdown)) next = applyMemoryEdits(next, [{ markdown }]);
  }
  for (const note of indexes.flatMap(index => index.notes.map(cleanMarkdown))) {
    if (!containsExperience(next, note)) next = applyMemoryEdits(next, [{ markdown: note }]);
  }
  validateMarkdown(next);
  return installMigration(files, scope, existing, existing === null && next === DOCUMENT_SEED ? null : next,
    { projectRoot, outputs: [], sources: originals });
}

/** Convert the previous release's user-facing Markdown without re-importing old archives. */
function cleanMigratedDocuments(home: string, exclude: ReadonlySet<string> = new Set()) {
  const outputs: MigrationFile[] = [];
  let changed = false;
  for (const file of visibleDocuments(home)) {
    if (exclude.has(file)) continue;
    const current = readDocument(file);
    if (current === null) continue;
    const parsed = parseDocument(current);
    if (!parsed.marked) {
      validateMarkdown(current);
      outputs.push(textFingerprint(home, file, current));
    } else {
      const newline = current.includes("\r\n") ? "\r\n" : "\n";
      const cleaned = parsed.lines.map(line => typeof line === "string" ? line : line.markdown).join(newline);
      save(home, file, current, cleaned);
      outputs.push(textFingerprint(home, file, cleaned));
      changed ||= cleaned !== current;
    }
  }
  return { outputs, changed };
}

function sourceScopes(file: string, home: string, records: Iterable<LegacyRecord>): Set<string> {
  const relativeHome = path.relative(home, file).split(path.sep).join("/");
  const relative = relativeHome.startsWith("memory/") ? relativeHome.slice("memory/".length) : "../" + relativeHome;
  const scopes = new Set<string>();
  for (const record of records) {
    if (record.bodyFile === relative) scopes.add(projectFor(record.key ?? "", record) ?? "");
  }
  return scopes;
}

function readGlobalSources(home: string, previouslyMigrated: boolean) {
  const main = memoryFile(home);
  const snapshot = readLegacySnapshot(home, previouslyMigrated);
  const oldPaths = olderDocuments(home);
  const indexes = readExperienceCatalogs(path.join(home, "experiences"));
  const originals = [...snapshot.cleanupFiles, ...indexes.map(index => textFingerprint(home, index.file, index.content))];
  const physicalMain = readDocument(main);
  const effectiveMain = snapshot.files.has(main) ? snapshot.files.get(main)! : physicalMain;
  const paths = [...new Set([main, ...oldPaths, ...snapshot.files.keys()])];
  const sources = paths.flatMap(file => {
    const disk = file === main ? physicalMain : readDocument(file);
    if (file !== main && disk !== null) originals.push(textFingerprint(home, file, disk));
    if (previouslyMigrated) return [];
    const content = snapshot.files.has(file) ? snapshot.files.get(file)! : disk;
    return content === null ? [] : [{ file, content, parsed: parseDocument(content) }];
  });
  return { snapshot, indexes, originals, physicalMain, effectiveMain, sources };
}

export function migrateLegacyMemory(home: string): string | undefined {
  const warning = convertLegacyMemory(home);
  if (warning || fs.existsSync(memoryPath(home, "markdown-migration-pending"))) return warning;
  try {
    for (const file of visibleDocuments(home)) {
      if (path.basename(file) === MEMORY_HISTORY_FILE &&
          !fs.existsSync(path.join(path.dirname(file), "legacy-experience-cleanup"))) migrateMemoryHistoryName(file);
    }
  } catch (error) {
    return "记忆历史更名未完成，已保留旧文件：" + (error as Error).message;
  }
}

/** Convert legacy data and remove originals only after the new documents have been verified. */
function convertLegacyMemory(home: string): string | undefined {
  const main = memoryFile(home);
  const files = { home, target: main, marker: memoryPath(home, "markdown-migrated-v2"), pending: memoryPath(home, "markdown-migration-pending") };
  const resumed = resumeMigration(files);
  if (resumed.done) return resumed.warning;
  const oldMarker = memoryPath(home, "markdown-migrated");
  const oldReceipt = readDocument(oldMarker);
  const previouslyMigrated = Boolean(resumed.previouslyMigrated || oldReceipt === "");
  const visible = previouslyMigrated ? cleanMigratedDocuments(home) : undefined;
  let inputs: ReturnType<typeof readGlobalSources>;
  try { inputs = readGlobalSources(home, previouslyMigrated); }
  catch (error) {
    if (!previouslyMigrated) throw error;
    return "已迁移的 Markdown 可继续使用，旧文件尚未清理：" + (error instanceof Error ? error.message : String(error));
  }
  const { snapshot, indexes, originals, physicalMain, effectiveMain, sources } = inputs;
  if (oldReceipt === "") originals.push(textFingerprint(home, oldMarker, oldReceipt));
  if (visible) {
    // Respect edits and deletions made in the new documents since the previous successful import.
    const { outputs } = visible;
    const changed = newerOriginal(home, resumed.previouslyMigrated ? files.marker : oldMarker, originals);
    if (changed) return changed;
    const history = memoryFile(home, undefined, true);
    const edits = indexes.flatMap(index => index.notes.map(note => ({ markdown: cleanMarkdown(note) })));
    if (edits.length) {
      const existing = readDocument(history);
      const next = applyMemoryEdits(existing ?? DOCUMENT_SEED, edits);
      save(home, history, existing, next);
      const updated = textFingerprint(home, history, next);
      const index = outputs.findIndex(item => item.path === updated.path);
      if (index >= 0) outputs[index] = updated;
      else outputs.push(updated);
    }
    const current = readDocument(main);
    return installMigration(files, "global", current, current, { sources: originals, outputs });
  }
  const bodyKeys = new Map(sources.map(source => [
    path.resolve(source.file),
    new Set(source.parsed.lines.flatMap(line => typeof line === "string" ? [] : [line.key])),
  ]));
  const verifyBody = (file: string | undefined, key: string | undefined) => {
    if (!file) return;
    const target = path.resolve(memoryPath(home, ""), ...file.split("/"));
    if (!key || !bodyKeys.get(target)?.has(key)) throw new Error("旧记忆正文缺失，原文件已保留");
  };
  for (const [key, record] of snapshot.records) {
    if (!record.text) verifyBody(record.bodyFile ?? "MEMORY.md", record.bodyKey ?? key);
    if (!record.pending?.patch?.text) verifyBody(record.pending?.bodyFile, record.pending?.bodyKey);
  }
  for (const record of snapshot.revisions) {
    if (!record.text) verifyBody(record.bodyFile ?? "MEMORY.md", record.bodyKey ?? record.key);
  }
  if (!sources.some(source => source.parsed.marked) && !originals.length && !snapshot.files.size) {
    const current = cleanMigratedDocuments(home);
    if (current.changed || filesIn(memoryPath(home, "legacy", "global")).length) {
      return installMigration(files, "global", physicalMain, physicalMain, { outputs: current.outputs, sources: [] });
    }
    return;
  }

  const extra = new Map<string, MemoryEdit[]>();
  const seenKeys = new Map<string, string>();
  const queue = (file: string, markdown: string) => {
    if (!markdown.trim()) return;
    const edits = extra.get(file) ?? [];
    edits.push({ markdown });
    extra.set(file, edits);
  };
  const now = Date.now();
  let newMain = effectiveMain === null && physicalMain !== null && snapshot.files.has(main)
    ? DOCUMENT_SEED : effectiveMain;
  for (const source of sources) {
    const remaining: string[] = [];
    const scopes = sourceScopes(source.file, home, snapshot.records.values());
    for (const line of source.parsed.lines) {
      if (typeof line === "string") {
        remaining.push(line);
        continue;
      }
      const row = snapshot.records.get(line.key);
      const status = row ?? line.metadata;
      const projectId = projectFor(line.key, status);
      scopes.add(projectId ?? "");
      seenKeys.set(line.key, line.markdown);
      const sameRevision = !row || line.revision === undefined || row.revision === line.revision;
      const active = source.file === main && !line.pending && sameRevision && eligible(status, now)
        && (status?.scope !== "project" || Boolean(projectId));
      const markdown = enrichEntry(line, row);
      if (active && !projectId) remaining.push(markdown);
      else queue(memoryFile(home, projectId, !active), active ? markdown : historicalMarkdown(markdown, status, now, line.pending));
    }
    if (source.file === main) {
      const newline = source.content.includes("\r\n") ? "\r\n" : "\n";
      newMain = remaining.join(newline);
    } else {
      const prose = nonemptyProse(remaining);
      if (prose && scopes.size > 1) throw new Error("旧历史中的手写内容项目归属不明确，原文件已保留");
      if (prose) queue(memoryFile(home, scopes.size === 1 ? [...scopes][0] || undefined : undefined, true), prose);
    }
  }

  for (const [key, record] of snapshot.records) {
    const projectId = projectFor(key, record);
    const planned = record.pending?.patch;
    if (planned) {
      const pendingMarkdown = recordMarkdown({ ...planned, text: planned.text ? "尚未生效：" + planned.text : undefined });
      if (pendingMarkdown) queue(memoryFile(home, projectId, true), pendingMarkdown);
    }
    const markdown = recordMarkdown(record);
    if (!markdown) continue;
    const seen = seenKeys.get(key);
    if (seen) {
      const firstLine = seen.split("\n", 1)[0]!.replace(/^\s*[-*]\s+/u, "").replace(/^\[\d{4}-\d{2}-\d{2}\]\s+/u, "");
      if (firstLine.trim() !== record.text?.trim()) queue(memoryFile(home, projectId, true), markdown);
      continue;
    }
    const active = eligible(record, now) && (record.confidence === "confirmed" || record.state === "confirmed")
      && record.kind !== "lesson" && (record.scope !== "project" || Boolean(projectId));
    const file = memoryFile(home, projectId, !active);
    if (!active && record.kind === "lesson" && typeof record.details === "string") {
      const body = nonemptyProse(cleanMarkdown(record.details).split("\n"));
      const existing = [readDocument(file) ?? "", ...(extra.get(file) ?? []).map(item => item.markdown)].join("\n\n");
      if (body && containsExperience(existing, body)) {
        const title = typeof record.text === "string" ? record.text.trim() : "";
        if (title && !containsExperience(existing, title)) {
          queue(file, historicalMarkdown(cleanMarkdown("- " + title), record, now));
        }
        continue;
      }
    }
    queue(file, active ? markdown : historicalMarkdown(markdown, record, now));
  }
  for (const record of snapshot.revisions) {
    const current = record.key && snapshot.records.get(record.key);
    if (current && current.revision === record.revision && current.text === record.text) continue;
    const markdown = recordMarkdown(record);
    if (markdown) queue(memoryFile(home, projectFor(record.key ?? "", record), true), historicalMarkdown(markdown, record, now));
  }
  for (const index of indexes) {
    for (const note of index.notes) queue(memoryFile(home, undefined, true), cleanMarkdown(note));
  }

  if (newMain !== null) validateMarkdown(newMain);
  const { outputs } = cleanMigratedDocuments(home, new Set([main, ...extra.keys()]));
  for (const [file, edits] of extra) {
    const existing = file === main ? newMain : readDocument(file);
    const document = existing ?? DOCUMENT_SEED;
    const parsed = parseDocument(document);
    const newline = document.includes("\r\n") ? "\r\n" : "\n";
    const base = parsed.marked
      ? parsed.lines.map(line => typeof line === "string" ? line : line.markdown).join(newline)
      : document;
    const next = applyMemoryEdits(base, edits);
    validateMarkdown(next);
    if (file === main) newMain = next;
    else {
      save(home, file, existing, next);
      outputs.push(textFingerprint(home, file, next));
    }
  }
  return installMigration(files, "global", physicalMain, newMain, { outputs, sources: originals });
}
