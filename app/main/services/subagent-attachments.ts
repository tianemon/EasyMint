import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { uploadExtension } from "../../shared/chat-upload-types";
import { attachmentCount, attachmentFormat, checkAttachmentSize } from "../../shared/mintbot-attachments";
import { subagentAttachmentKind, type SubagentUpload } from "../../shared/subagent-history";
import { emHome } from "../utils/paths";
import { extractDocumentText } from "./doc-extract";
import { attachmentPrompt, uploadedAttachment, type SelectedMintBotAttachment } from "./mintbot-attachments";
import { trackUpload } from "./upload-cache";

export const subagentUploads = z.array(z.object({
  name: z.string().min(1).max(255).refine(name => !/[\\/\0\r\n]/u.test(name) && !!subagentAttachmentKind(name)),
  data: z.instanceof(Uint8Array).refine(data => data.byteLength > 0 && data.byteLength <= 16 * 1024 * 1024),
}).strict()).max(attachmentCount);

/** Pass only the files selected for this child. Confined workers need no extra filesystem grant. */
export async function subagentPrompt(text: string, files: SubagentUpload[], signal: AbortSignal) {
  const selected: SelectedMintBotAttachment[] = [];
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
      const dir = path.join(emHome(), "uploads");
      await mkdir(dir, { recursive: true });
      if (!(await lstat(dir)).isDirectory()) throw new Error("上传缓存目录不可用。");
      const filename = `${id}.${ext}`;
      const file = path.join(dir, filename);
      await writeFile(file, data, { flag: "wx", mode: 0o600 });
      trackUpload(filename, data.byteLength);
      const result = await extractDocumentText(file);
      if (!result?.ok) throw new Error(result?.message ?? `无法读取文档：${name}`);
      if (result.truncated) throw new Error(`文档过长，请拆分后发送：${name}`);
      body = result.text;
    } else {
      body = new TextDecoder("utf-8", { fatal: true }).decode(data);
      if (body.includes("\0") || !body.trim()) throw new Error(`无法读取文档：${name}`);
    }
    if (body.length > 100_000) throw new Error(`文档过长，请拆分后发送：${name}`);
    selected.push({ id, name, text: body, fingerprint:createHash("sha256").update(data).digest("hex") });
  }
  signal.throwIfAborted();
  return attachmentPrompt(text, selected);
}
