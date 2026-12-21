import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { uploadExtension } from "../../shared/chat-upload-types";
import { attachmentCount, attachmentFormat, checkAttachmentSize } from "../../shared/mintbot-attachments";
import { subagentAttachmentKind, type SubagentUpload } from "../../shared/subagent-history";
import { extractDocumentText } from "./doc-extract";
import { attachmentPrompt, uploadedAttachment, type SelectedMintBotAttachment } from "./mintbot-attachments";
import { createExtractionCopy } from "./upload-cache";

/** Long uploaded document text is a journal original, not a cached second copy. */
export interface SubagentDocument { id: string; name: string; text: string }
export const SUBAGENT_DOCUMENT_ENTRY = "em-subagent-document";

export const subagentUploads = z.array(z.object({
  name: z.string().min(1).max(255).refine(name => !/[\\/\0\r\n]/u.test(name) && !!subagentAttachmentKind(name)),
  data: z.instanceof(Uint8Array).refine(data => data.byteLength > 0 && data.byteLength <= 16 * 1024 * 1024),
}).strict()).max(attachmentCount);

/** Pass only the files selected for this child. Confined workers need no extra filesystem grant. */
export async function subagentPrompt(text: string, files: SubagentUpload[], signal: AbortSignal) {
  const selected: SelectedMintBotAttachment[] = [];
  const documents: SubagentDocument[] = [];
  for (const { name, data } of subagentUploads.parse(files)) {
    signal.throwIfAborted();
    if (subagentAttachmentKind(name) === "image") {
      checkAttachmentSize(data.byteLength, attachmentFormat(name));
      selected.push(uploadedAttachment({ name, type: "", data: data.slice().buffer }));
      continue;
    }
    const ext = uploadExtension(name);
    const id = randomUUID();
    let body: string;
    if (["pdf", "doc", "docx", "xls", "xlsx", "pptx"].includes(ext)) {
      // The extractor requires a file. Use an exclusive cache entry, never a caller-provided path.
      const copy=createExtractionCopy(ext,data);
      try {
        const result = await extractDocumentText(copy.file, { fullText: true });
        if (!result?.ok) throw new Error(result?.message ?? `无法读取文档：${name}`);
        body = result.text;
      } finally { copy.release(); }
    } else {
      body = new TextDecoder("utf-8", { fatal: true }).decode(data);
      if (body.includes("\0") || !body.trim()) throw new Error(`无法读取文档：${name}`);
    }
    const fingerprint = createHash("sha256").update(data).digest("hex");
    if (body.length > 20_000) {
      // Page the exact text rather than entering it all into the next model request.
      documents.push({ id, name, text: body });
      selected.push({ id, name, fingerprint, subagentDocumentLength: body.length });
    } else {
      selected.push({ id, name, fingerprint, text: body });
    }
  }
  signal.throwIfAborted();
  return { ...attachmentPrompt(text, selected), documents };
}
