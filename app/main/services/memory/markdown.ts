import fs from "node:fs";
import path from "node:path";
import { hashText } from "./codec";
import { DOCUMENT_SEED, documentTransaction, readDocument } from "./document-store";

export interface MemoryEdit {
  markdown: string;
  replace?: string;
}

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

export function memoryFile(home: string, projectId?: string, history = false): string {
  const name = history ? "历史.md" : "MEMORY.md";
  return projectId ? memoryPath(home, "projects", hashText(projectId), name) : memoryPath(home, name);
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
    } else if (markdown && !containsMemory(result, markdown)) {
      if (result && !result.endsWith(newline.repeat(2))) result += result.endsWith(newline) ? newline : newline.repeat(2);
      result += markdown + newline;
    }
  }
  return result;
}

export function editMemory(file: string, edits: readonly MemoryEdit[], expected?: string | null): boolean {
  return documentTransaction(file, (saved, write) => {
    if (expected !== undefined && saved !== expected) throw new Error("MEMORY.md 已更新，请重新读取");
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
