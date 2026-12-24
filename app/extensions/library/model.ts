export const categories = ["folder", "image", "document", "code", "video", "audio", "archive", "other"] as const;
export type Kind = (typeof categories)[number];
export interface Item {
  path: string;
  name: string;
  kind: Kind;
  size: number;
  modified: number;
  version: string;
  trashId?: string;
}
export function category(name: string): Kind {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (!name.includes(".")) return "other";
  if (/^(png|jpe?g|gif|webp|svg|avif|heic|bmp)$/.test(ext)) return "image";
  if (/^(txt|pdf|docx?|xlsx?|csv|pptx?|md|html?|rtf|odt|epub)$/.test(ext)) return "document";
  if (/^(py|js|ts|tsx|jsx|json|sh|bat|ps1|css|java|go|rs|cpp|c|sql|ya?ml|xml)$/.test(ext)) return "code";
  if (/^(mp4|mkv|mov|webm|avi)$/.test(ext)) return "video";
  if (/^(mp3|m4a|flac|ogg|wav|aac)$/.test(ext)) return "audio";
  if (/^(zip|rar|7z|tar|gz|xz)$/.test(ext)) return "archive";
  return "other";
}
