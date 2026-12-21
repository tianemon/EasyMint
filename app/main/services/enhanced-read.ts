import { pageToolText } from "./tool-text-page";
/**
 * 增强 Read 工具 — 让模型 Read 二进制文档（pdf/docx/xlsx/pptx 等）时自动抽取文本。
 *
 * 设计（对齐 Pi SDK 扩展机制）：SDK 的 read 工具支持通过 operations 定制读取层
 * （ReadOperations：readFile/access/detectImageMimeType），但文档抽取需要在
 * execute 层拦截（原生文本路径是 buffer.toString("utf-8")，二进制会乱码）。
 * 因此按 EM 增强 bash/edit 的同一模式：包装原生 read 定义——文档格式走 doc-extract，
 * 其余（文本/图片/offset/limit/截断/渲染）全部委托原生，行为零回归。
 */

import { extractDocumentText } from "./doc-extract";
import { pastedTextIdForPath, pastedTextStore } from "./pasted-text";

export async function createEnhancedReadTool(
  cwd: string,
  codingTools: any[],
): Promise<any> {
  const native = codingTools.find((t) => t?.name === "read");
  if (!native) {
    // 原生 read 不在列表（异常情况）：不阻断，返回空对象由上层过滤
    return null;
  }

  const nativeExecute = native.execute as ((...args: any[]) => Promise<any>) | undefined;

  return {
    ...native,
    parameters: {
      ...native.parameters,
      properties: { ...native.parameters.properties,
        documentOffset: { ...native.parameters.properties.offset, description: "Extracted document character offset. Reuse documentOffset from the previous result." },
        pasteOffset: { ...native.parameters.properties.offset, description: "For an EM pasted-text attachment, resume from the previous nextOffset (UTF-16 index)." },
      },
    },
    // 描述即能力契约：模型 100% 按描述判断工具边界。原生描述只写 text+images，
    // PDF 等不在白名单 → 模型预判失败就不会尝试。扩充格式清单 + 兜底策略句，
    // 让模型知道「不确定也可以直接试，失败返回明确错误，不会乱码污染上下文」。
    description:
      `Read the contents of a file. Supports text files, images (jpg, png, gif, webp, bmp), `
      + `and common documents (pdf, docx, xlsx, pptx, csv, rtf) — document formats are `
      + `auto-detected (by content signature) and parsed to text. Images are sent as attachments. `
      + `If you are unsure whether a format is readable, try reading it directly: failures return `
      + `a clear error message and never produce garbled content. `
      + `For text files, output is truncated to 2000 lines or 50KB (whichever is hit first). `
      + `Use offset/limit for large files. When you need the full file, continue with offset until complete. `
      + `For extracted documents, offset/limit select lines (offset starts at 1); for full text use documentOffset and continue with the returned documentOffset. `
      + `For EM pasted-text attachments, the first read returns a chunk and nextOffset; continue using pasteOffset, even for a single long line.`,
    async execute(toolCallId: string, args: any, signal?: AbortSignal, onUpdate?: any, ctx?: any) {
      // 文档格式 → 抽取文本返回（路径可能是相对 cwd 的）
      const rawPath = typeof args?.path === "string" ? args.path : "";
      let pastedId: string | undefined;
      if (rawPath) {
        const absolute = rawPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(rawPath)
          ? rawPath
          : require("node:path").resolve(cwd, rawPath);
        pastedId = pastedTextIdForPath(absolute);
        if (pastedId && (args.pasteOffset !== undefined || (args.offset === undefined && args.limit === undefined))) {
          const result = await pastedTextStore().read(pastedId, args.pasteOffset ?? 0);
          return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
        }
        const result = await extractDocumentText(absolute, { fullText: true });
        signal?.throwIfAborted();
        if (result && result.ok) {
          // pptx 只含文字层——明确告知不含图/表/版式视觉内容,模型据此如实向用户说明能力边界
          const visualNote = result.format === "pptx"
            ? "\n(注:仅抽取到文字内容——图片/图表/版式等视觉信息不在其中;如需看图可让用户把相关页导出为图片或 PDF)"
            : "";
          let start = args.documentOffset ?? 0;
          let size = 20_000;
          if (args.documentOffset === undefined && (args.offset !== undefined || args.limit !== undefined)) {
            const first = args.offset ?? 1;
            if (!Number.isSafeInteger(first) || first < 1 || (args.limit !== undefined && (!Number.isSafeInteger(args.limit) || args.limit < 1))) {
              throw new Error("文档行号及行数须为正整数。");
            }
            let end = start;
            for (let line = 1; line < first; line++) {
              const newline = result.text.indexOf("\n", start);
              if (newline === -1) throw new Error("文档起始行超出范围。");
              start = newline + 1;
            }
            if (args.limit !== undefined) {
              end = start;
              for (let line = 0; end < result.text.length && line < args.limit; line++) {
                const newline = result.text.indexOf("\n", end);
                end = newline === -1 ? result.text.length : newline + 1;
              }
              size = Math.min(size, end - start);
            }
          }
          const page = pageToolText(result.text, start, size);
          const more = page.nextOffset === undefined ? "" : `\n\n[后续正文可用 documentOffset=${page.nextOffset} 读取。]`;
          return { content: [{ type: "text" as const, text: `Read document [${result.format}]\n` + page.text + visualNote + more }], details: { documentOffset: page.nextOffset, total: page.total } };
        }
        if (result && !result.ok) {
          // 格式已知但解析失败 → 明确报错，让模型如实告知用户（不静默）
          return { content: [{ type: "text" as const, text: result.message }] };
        }
      }
      // 非文档格式 → 完整委托原生 read（文本/图片/截断/offset/limit 行为不变）
      if (nativeExecute) {
        const result = await nativeExecute(toolCallId, args, signal, onUpdate, ctx);
        if (pastedId && result?.details?.truncation?.firstLineExceedsLimit) {
          const text = await pastedTextStore().readAll(pastedId);
          let start = 0;
          const line = Number.isInteger(args.offset) && args.offset > 1 ? args.offset : 1;
          for (let current = 1; current < line; current++) {
            const newline = text.indexOf("\n", start);
            if (newline < 0) throw new Error("粘贴文本在读取时发生变化，请重试。");
            start = newline + 1;
          }
          signal?.throwIfAborted();
          const page = await pastedTextStore().read(pastedId, start);
          return { content: [{ type: "text" as const, text: JSON.stringify(page) }] };
        }
        return result;
      }
      return { content: [{ type: "text" as const, text: "read 工具不可用" }] };
    },
  };
}
