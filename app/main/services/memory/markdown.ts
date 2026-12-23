import {estimateMemoryTokens} from "./context";
import fs from "node:fs";
import path from "node:path";
import { MEMORY_DOCUMENT_FILES, type MemoryDocumentScope } from "../../../shared/memory";
import { parseMemoryMarkdown } from "../../../shared/memory-passages";
import { hashText } from "./codec";
import { DOCUMENT_SEED, documentTransaction, readDocument } from "./document-store";

export interface MemoryEdit {
  /** Host-selected Markdown section for new MiBo entries. */
  section?:string;
  markdown: string;
  replace?: string;
}

export const MEMORY_HISTORY_FILE = "MEMORY_HISTORY.md";
export const LEGACY_MEMORY_HISTORY_FILE = "历史.md";

export const memoryEditParameters = {
  markdown: { type: "string", description: "要保存的简明自然语言 Markdown。" },
  replace: { type: "string", description: "更正时提供当前文档中独一处的原文。新增时省略。" },
} as const;

export function memoryPath(home: string, ...parts: string[]): string {
  let directory = path.join(home, "memory");
  for (const part of ["", ...parts.slice(0, -1)]) {
    directory = path.join(directory, part);
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("记忆目录须为普通目录");
  }
  return path.join(directory, parts.at(-1) ?? "");
}

export function memoryDocumentFile(home: string, scope: MemoryDocumentScope): string {
  return memoryPath(home, MEMORY_DOCUMENT_FILES[scope]);
}

export function memoryFile(home: string, projectId?: string, history = false): string {
  const name = history ? MEMORY_HISTORY_FILE : MEMORY_DOCUMENT_FILES.global;
  return projectId ? memoryPath(home, "projects", hashText(projectId), name) : memoryPath(home, name);
}

export function legacyMemoryHistoryFile(historyFile: string): string {
  return path.join(path.dirname(historyFile), LEGACY_MEMORY_HISTORY_FILE);
}

function combinedHistory(current: string | null, previous: string): string {
  if (current === null || current === previous) return previous;
  const body = previous.replace(/^# MEMORY[ \t]*\r?\n(?:\r?\n)?/u, "");
  if (!body.trim() || current === body || current.includes("\n\n" + body) || current.includes("\r\n\r\n" + body)) return current;
  const separator = /\r?\n\r?\n$/u.test(current) ? "" : current.endsWith("\n") ? "\n" : "\n\n";
  return current + separator + body;
}

export function readMemoryHistory(historyFile: string): string | null {
  const current = readDocument(historyFile);
  try {
    const previous = readDocument(legacyMemoryHistoryFile(historyFile));
    return previous === null ? current : combinedHistory(current, previous);
  } catch (error) {
    if (current !== null) return current;
    throw error;
  }
}

export function migrateMemoryHistoryName(historyFile: string): void {
  const legacy = legacyMemoryHistoryFile(historyFile);
  if (!fs.lstatSync(legacy, { throwIfNoEntry: false })) return;
  documentTransaction(legacy, previous => {
    if (previous === null) return;
    documentTransaction(historyFile, (current, write) => {
      const next = combinedHistory(current, previous);
      if (current !== next) write(next);
      if (readDocument(legacy) !== previous || readDocument(historyFile) !== next) {
        throw new Error("记忆历史在更名期间发生变化，旧文件已保留");
      }
      fs.unlinkSync(legacy);
    }, true);
  });
}

function comparable(text: string): string {
  return text.trim().replace(/^\s*(?:[-+*]|\d+[.)])\s+/gm, "").replace(/\s+/gu, " ").replace(/[。.!！]$/u, "");
}

export function containsMemory(document: string, markdown: string): boolean {
  const value = comparable(markdown);
  return [document, ...document.split(/\r?\n\s*\r?\n/u), ...document.split(/\r?\n/u)]
    .some(block => comparable(block) === value);
}

export function validateMarkdown(text: string): void {
  if (/\0|<!--\s*(?:m:|memory[:\-]|id [\da-f]{8} · 记录 \d{4}-)|\[memory:(?:global\/|project:)|\beasymint-role\b/u.test(text)) {
    throw new Error("请使用自然语言 Markdown，移除记忆内部标记");
  }
  if (/^\s*[\[{]/u.test(text)) {
    let value: unknown;
    try { value = JSON.parse(text); } catch { /* A Markdown link or ordinary prose can begin with these characters. */ }
    if (value && typeof value === "object") throw new Error("记忆请使用自然语言 Markdown");
  }
}

export function applyMemoryEdits(current: string, edits: readonly MemoryEdit[]): string {
  const newline = current.includes("\r\n") ? "\r\n" : "\n";
  const lineEndings = (value: string) => value.replace(/\r\n?|\n/gu, newline);
  let result = current;
  for (const edit of edits) {
    validateMarkdown(edit.markdown);
    const markdown = lineEndings(edit.markdown.trim());
    const replace = edit.replace === undefined ? undefined : lineEndings(edit.replace.trim());
    if (replace !== undefined) {
      if (!replace) throw new Error("请提供要更正的记忆原文");
      const start = result.indexOf(replace);
      if (start < 0 || result.indexOf(replace, start + 1) >= 0) {
        throw new Error("记忆原文已变更或有多处匹配，请读取后再修改");
      }
      result = result.slice(0, start) + markdown + result.slice(start + replace.length);
    } else if (markdown && (edit.section || !containsMemory(result, markdown))) {
      let entry = markdown, at = result.length;
      if (edit.section) {
        // Keep chronological order within a section. Headings inside fenced
        // examples are ignored by the same parser used for retrieval.
        const { headings } = parseMemoryMarkdown(result);
        const index = headings.map(item => item.title).lastIndexOf(edit.section);
        if (index < 0) entry = "## " + edit.section + newline + newline + markdown;
        else at = headings[index + 1]?.offset ?? at;
      }
      let prefix = result.slice(0, at);
      if (prefix && !prefix.endsWith(newline.repeat(2))) prefix += prefix.endsWith(newline) ? newline : newline.repeat(2);
      result = prefix + entry + newline + (at < result.length ? newline + result.slice(at) : "");
    }
  }
  return result;
}

export function editMemory(file: string, edits: readonly MemoryEdit[], expected?: string | null): boolean {
  return documentTransaction(file, (saved, write) => {
    if (expected !== undefined && saved !== expected) throw new Error(path.basename(file) + " 已更新，请重新读取");
    const current = saved ?? DOCUMENT_SEED;
    const next = applyMemoryEdits(current, edits);
    if (next === current) return false;
    write(next);
    return true;
  });
}

export function readMemory(file: string) {
  const content = readDocument(file) ?? DOCUMENT_SEED;
  return { file, content, hash: hashText(content) };
}

/** Prefer whole Markdown paragraphs. A long note remains readable on demand. */
export function memoryExcerpt(document: string, budget: number, query = ""): string {
  const body = document.replace(/^# MEMORY\s*(?=\r?\n|$)/iu, "").trim();
  if (!query && body.length <= budget) return body;
  const words = query.toLocaleLowerCase().match(/[a-z0-9_./-]{2,}|[\p{Script=Han}]{2,}/gu) ?? [];
  const terms = words.flatMap(word => /\p{Script=Han}/u.test(word)
    ? Array.from({ length: word.length - 1 }, (_, index) => word.slice(index, index + 2))
    : [word]);
  const passages = body.split(/\r?\n[ \t]*\r?\n/u).map((text, index) => {
    const lower = text.toLocaleLowerCase();
    return { text, index, rank: terms.filter(term => lower.includes(term)).length };
  });
  const selected: typeof passages = [];
  let remaining = budget;
  for (const passage of passages.sort((a, b) => b.rank - a.rank || b.index - a.index)) {
    if (!passage.text || query && !passage.rank || passage.text.length > remaining) continue;
    selected.push(passage);
    remaining -= passage.text.length + 2;
  }
  return selected.sort((a, b) => a.index - b.index).map(passage => passage.text).join("\n\n");
}

/** Share one context budget across the permitted Markdown documents. Reads never run a migration. */
export function readMemoryExcerpts(sources: {title: string; file: string; archive?: boolean}[],
    limit: number, query: string, automatic = false): string {
  const documents = sources.flatMap(item => {
    const text = item.archive ? readMemoryHistory(item.file) : readDocument(item.file);
    const body = text?.replace(/^# MEMORY(\r?\n|$)/iu, "").trim();
    if (!body) return [];
    validateMarkdown(body);
    return [{ ...item, body }];
  });
  const perDocument = Math.floor((automatic?Math.min(limit,3200):limit) / Math.max(documents.length, 1));
  return documents.flatMap(({ title, body }) => {
    const budget = Math.max(0, perDocument - title.length - 10);
    if(automatic && estimateMemoryTokens(body)>budget){
      const {headings,passages}=parseMemoryMarkdown(body);
      const sections=[...new Set(headings.map(h=>h.title))];
      const chosen:string[]=[];
      let left=budget-80;
      for(const note of passages){
        if(!/^(常驻约定|always include)$/iu.test(note.section??note.title))continue;
        const cost=estimateMemoryTokens(note.text)+2;
        if(cost<=left){chosen.push(note.text);left-=cost;}
      }
      const index:string[]=[];
      for(const name of sections){
        const cost=estimateMemoryTokens(name)+2;
        if(cost<=left){index.push(name);left-=cost;}
      }
      return [[`## ${title}（未载入全文，共 ${passages.length} 段、${sections.length} 个章节，原文可按需查询）`,
        ...chosen,...(index.length?["章节索引："+index.join("、")]:[])].join("\n\n")];
    }
    const excerpt = automatic ? body : memoryExcerpt(body, budget, query);
    return excerpt ? ["## " + title + "\n\n" + excerpt] : [];
  }).join("\n\n");
}
