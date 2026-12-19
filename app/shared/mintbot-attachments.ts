import { uploadExtension } from "./chat-upload-types";
import type { MintBotAttachmentKind } from "./mintbot";

export const attachmentCount = 6;
const imageTypes: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
export const imageExtensions = Object.keys(imageTypes);
export const textExtensions = ["txt", "md", "csv", "tsv", "json", "jsonl", "log", "yaml", "yml", "xml", "html", "css", "js", "ts", "tsx", "py", "sql", "toml", "ini"];

export function checkAttachmentCount(count: number) {
  if (count > attachmentCount) throw new Error("最多添加 6 个附件。");
}

export function attachmentFormat(name: string, type = "", kind?: MintBotAttachmentKind) {
  const extension = uploadExtension(name);
  const imageMime = type.toLowerCase();
  if (extension === "xlsx" && kind !== "image" && !imageMime.startsWith("image/")) {
    return { workbook: true as const, mime: undefined, limit: 4 * 1024 * 1024 };
  }
  const mime = Object.hasOwn(imageTypes, extension) ? imageTypes[extension]
    : !extension ? Object.values(imageTypes).find(value => value === imageMime) : undefined;
  if ((kind === "image" || imageMime.startsWith("image/")) && !mime) throw new Error("请选择支持的图片文件。");
  if ((kind === "file" && mime) || (!mime && !textExtensions.includes(extension))) {
    throw new Error(kind === "file" ? "请选择支持的文档" : "请选择支持的图片或文档");
  }
  return { mime, limit: mime ? 4 * 1024 * 1024 : 16 * 1024 };
}

export function checkAttachmentSize(size: number, format: ReturnType<typeof attachmentFormat>) {
  if (format.workbook && size > format.limit) throw new Error("单个 XLSX 不能超过 4 MB");
  if (size > format.limit) throw new Error(format.mime ? "单张图片不能超过 4 MB。" : "单个文本附件不能超过 16 KB。");
}
