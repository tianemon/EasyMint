import fs from "node:fs";
import path from "node:path";
import { readDocument } from "./document-store";

// Fields written by both versions of the retired experience library. Unexpected data stays on disk.
const INDEX_FIELDS = new Set(["id", "title", "file", "tags", "kind", "createdAt", "updatedAt", "usageCount",
  "lastUsedAt", "injectedCount", "lastInjectedAt", "retiredAt", "retiredReason"]);
const RECORD_FIELDS = new Set(["id", "memory", "context", "project", "kind", "createdAt", "updatedAt",
  "usageCount", "lastUsedAt", "injectedCount", "lastInjectedAt", "retiredAt", "retiredReason"]);

function asText(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new Error("旧经验中有无法转换的文本");
  return value.trim();
}

function experienceNote(value: unknown, indexed: boolean): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("旧经验条目格式无效");
  const row = value as Record<string, unknown>;
  const fields = indexed ? INDEX_FIELDS : RECORD_FIELDS;
  if (!Object.keys(row).every(field => fields.has(field)) || typeof row.id !== "string") throw new Error("旧经验条目含有未知数据");
  if (indexed && typeof row.file !== "string") throw new Error("旧经验索引缺少文件名");
  const title = indexed ? asText(row.title) || path.basename(row.file as string, ".md") : asText(row.memory);
  if (!title) throw new Error("旧经验缺少正文");
  const lines = ["- " + title];
  const context = asText(row.context);
  if (context) lines.push("  背景：" + context);
  if (row.tags != null) {
    if (!Array.isArray(row.tags) || !row.tags.every(tag => typeof tag === "string")) throw new Error("旧经验标签格式无效");
    if (row.tags.length) lines.push("  标签：" + row.tags.join("、"));
  }
  const reason = asText(row.retiredReason);
  if (reason) lines.push("  归档原因：" + reason);
  return lines.join("\n");
}

type LegacyCatalog = { file: string; content: string; notes: string[] };

export function hasLegacyExperienceDirectory(directory: string): boolean {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  // An empty placeholder has no entries to import. Leave the file in place.
  if (!stat || (stat.isFile() && stat.size === 0)) return false;
  if (!stat.isDirectory()) throw new Error("旧记忆目录须为普通目录，原文件已保留");
  return true;
}

/** The first format kept bodies in JSON. The subsequent format added separate Markdown files. */
export function readExperienceCatalogs(directory: string): LegacyCatalog[] {
  const parent = path.dirname(directory);
  const locations = [
    { file: path.join(parent, "experiences.json"), format: "records" },
    { file: path.join(parent, "experiences-archive.json"), format: "records" },
  ];
  if (hasLegacyExperienceDirectory(directory)) {
    const archive = path.join(directory, "archive");
    const stat = fs.lstatSync(archive, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("旧经验目录须为普通目录，原文件已保留");
    locations.unshift(
      { file: path.join(directory, "index.json"), format: "index" },
      { file: path.join(archive, "index.json"), format: "archive" },
    );
  }
  return locations.flatMap(({ file, format }) => {
    const content = readDocument(file);
    if (content === null) return [];
    try {
      let rows: unknown = JSON.parse(content);
      if (format === "index") {
        if (!rows || typeof rows !== "object" || !("items" in rows)
            || !Object.keys(rows).every(key => ["version", "updatedAt", "items"].includes(key))
            || "version" in rows && rows.version !== 1) throw new Error("旧经验索引版本无法识别");
        rows = rows.items;
      }
      if (!Array.isArray(rows)) throw new Error("旧经验记录不是列表");
      return [{ file, content, notes: rows.map(row => experienceNote(row, format !== "records")) }];
    } catch (error) {
      throw new Error("旧经验文件无法转换，原文件已保留：" + file, { cause: error });
    }
  });
}
