import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { DOCUMENT_MAX_BYTES, DOCUMENT_SEED, readDocument, writeDocument } from "./document-store";
import { editMemory, memoryFile } from "./markdown";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function file(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memdoc-"));
  roots.push(root);
  return memoryFile(root);
}

it("stores the model’s actual Markdown and leaves repeated or differently punctuated identical notes alone", () => {
  const target = file();
  expect(editMemory(target, [{ markdown: "- 先给结论。" }])).toBe(true);
  expect(readDocument(target)).toBe("# MEMORY\n\n- 先给结论。\n");
  const before = fs.statSync(target).mtimeMs;
  expect(editMemory(target, [{ markdown: "先给结论" }])).toBe(false);
  expect(fs.statSync(target).mtimeMs).toBe(before);
});

it("only changes the unique requested passage and preserves unrelated user edits", () => {
  const target = file();
  const original = "# MEMORY\r\n\r\n> 用户原文\r\n\r\n- 第一条\r\n- 第二条\r\n";
  writeDocument(target, original);
  expect(editMemory(target, [{ replace: "- 第一条\n- 第二条", markdown: "- 更正" }], original)).toBe(true);
  expect(readDocument(target)).toBe("# MEMORY\r\n\r\n> 用户原文\r\n\r\n- 更正\r\n");
  expect(() => editMemory(target, [{ markdown: "- 旧的后台结果" }], original)).toThrow("已更新");
  expect(() => editMemory(target, [{ markdown: "- 测试 <!-- memory:global/a r:2 -->" }])).toThrow("内部标记");
  expect(readDocument(target)).toBe("# MEMORY\r\n\r\n> 用户原文\r\n\r\n- 更正\r\n");
});

it("rejects symlinks and oversized writes", () => {
  const target = file();
  const real = path.join(path.dirname(path.dirname(target)), "real.md");
  fs.writeFileSync(real, "# MEMORY\n");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(real, target);
  expect(() => writeDocument(target, DOCUMENT_SEED)).toThrow("符号链接");
  fs.unlinkSync(target);
  expect(() => writeDocument(target, "x".repeat(DOCUMENT_MAX_BYTES + 1))).toThrow("大小上限");
});
