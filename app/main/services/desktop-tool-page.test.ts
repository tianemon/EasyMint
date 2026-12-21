import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createEnhancedReadTool } from "./enhanced-read";
import { pageToolText } from "./tool-text-page";

vi.mock("./doc-extract", () => ({
  extractDocumentText: async (file: string, options: { fullText?: boolean }) => {
    const full = await fs.readFile(file, "utf8");
    return { ok: true, format: "rtf", text: options.fullText ? full : full.slice(0, 100_000), truncated: !options.fullText };
  },
}));

it("returns retrievable Unicode pages without silently clipping one giant document line", async () => {
  const doc = "开始\n" + "a".repeat(19_996) + "🙂" + "字".repeat(98_000) + "\n结尾";
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "em-read-doc-page-"));
  try {
    await fs.writeFile(path.join(folder, "doc.rtf"), doc);
    const execute = vi.fn();
    const tool = await createEnhancedReadTool(folder, [{ name: "read", parameters: { properties: { offset: { type: "integer" } } }, execute }]);
    const chunks: string[] = [];
    let offset: number | undefined;
    do {
      const page: { content: [{text: string}]; details: {documentOffset?: number} } = await tool.execute("call", { path: "doc.rtf", documentOffset: offset });
      expect(page.content[0].text).toMatch(/^Read document \[rtf\]\n/);
      chunks.push(page.content[0].text.replace(/^Read document \[rtf\]\n/, "").replace(/\n\n\[后续正文可用 documentOffset=\d+ 读取。\]$/, ""));
      offset = page.details.documentOffset;
    } while (offset !== undefined);
    expect(chunks.join("")).toBe(doc);
    expect(chunks[0]?.endsWith("a")).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    const start = await tool.execute("row", { path: "doc.rtf", offset: 1, limit: 1 });
    expect(start.content[0].text).toContain("开始\n");
    expect(start.content[0].text).not.toContain("aaaa");
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
});

it("leaves the surrogate pair intact for a continuation", () => {
  const first = pageToolText("a🙂字", 0, 2);
  expect(first.text).toBe("a");
  expect(first.nextOffset).toBe(1);
  expect(pageToolText("a🙂字", first.nextOffset).text).toBe("🙂字");
});
