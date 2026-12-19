// Mint's existing picker formats, also enforced for pasted/dropped files and IPC.
const images = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"];
const documents = ["pdf", "doc", "docx", "md", "txt", "csv", "xls", "xlsx", "ts", "tsx",
  "js", "jsx", "py", "java", "json", "yaml", "yml", "toml", "html", "css", "sh", "env", "cfg"];

export const chatImageAccept = images.map(ext => "." + ext).join(",");
export const chatDocumentAccept = documents.map(ext => "." + ext).join(",");
export const chatUploadTypeError = "请选择支持的图片或文档";

export function uploadExtension(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function chatUploadKind(name: string): "image" | "doc" | undefined {
  const ext = uploadExtension(name);
  return images.includes(ext) ? "image" : documents.includes(ext) ? "doc" : undefined;
}
