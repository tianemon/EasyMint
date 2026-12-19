export const visualMarker = "\uE200visualize\uE202";
import type { JsonValue } from "./page-state";
import type { PagePlacement } from "./reply-parts";
/** Records and IPC values shared by the desktop host, preload and chat. */
export const MAX_INLINE_HTML_BYTES = 16 * 1024 * 1024;
export const INLINE_PAGE_CHANNEL = "easymint.inline-page.v1";
export const assetTypes = ["image", "video", "audio", "document", "page", "diagram"] as const;
export type AssetKind = (typeof assetTypes)[number];
export type AssetTarget = { path: string } | { assetId: string; version: number };
export interface AssetVersion {
  assetId: string;
  version: number;
  kind: AssetKind;
  title: string;
  filename: string;
  sourcePath: string;
  sourceIdentity?: string;
  sessionId: string;
  entryId: string;
  callId: string;
  createdAt: string;
  inlineOnly: boolean;
  display?: "inline" | "card";
  currentFile?: boolean;
  referenceOnly?: boolean;
  replyLinks?: string[];
}
export interface AssetPreview {
  kind: AssetKind;
  name: string;
  path: string;
  url: string;
  mime: string;
  stamp?: AssetVersion;
  extractedText?: string;
  standalone?: boolean;
  diagramSource?: string;
}
export interface AssetOpener {
  id: string;
  name: string;
  preferred: boolean;
}
export type FileAction = "open" | "openWith" | "save" | "reveal" | "copyPath" | "copyText" | "copyFile";
export interface ChatAssetAPI {
  preview(
    project: string,
    target: AssetTarget,
    userInitiated: boolean,
    at?: PagePlacement,
    projectPage?: boolean,
  ): Promise<AssetPreview | null>;
  savePageState(project: string, url: string, raw: string): Promise<void>;
  pageContext(project: string, target: AssetTarget, at: PagePlacement): Promise<JsonValue>;
  diagram(source: string): Promise<{ svg: string; summary: string }>;
  copyInlineImage(project: string, url: string): Promise<void>;
  release(url: string): Promise<void>;
  openers(project: string, target: AssetTarget): Promise<AssetOpener[]>;
  act(project: string, target: AssetTarget, action: FileAction, application?: string): Promise<void>;
  list(project: string, sessionId?: string): Promise<AssetVersion[]>;
  timeline(project: string, sessionId: string): Promise<AssetVersion[]>;
  versions(project: string, assetId: string): Promise<AssetVersion[]>;
  referencePath(project: string, target: AssetTarget): Promise<string>;
  archive(project: string, target: AssetTarget): Promise<AssetVersion>;
  onChange(callback: (project: string) => void): () => void;
}
const formats: Record<string, [AssetKind, string]> = {
  md: ["document", "text/markdown"],
  markdown: ["document", "text/markdown"],
  txt: ["document", "text/plain"],
  csv: ["document", "text/plain"],
  json: ["document", "text/plain"],
  pdf: ["document", "application/pdf"],
  docx: ["document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  doc: ["document", "application/msword"],
  rtf: ["document", "application/rtf"],
  odt: ["document", "application/vnd.oasis.opendocument.text"],
  xlsx: ["document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  pptx: ["document", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ods: ["document", "application/vnd.oasis.opendocument.spreadsheet"],
  odp: ["document", "application/vnd.oasis.opendocument.presentation"],
  png: ["image", "image/png"],
  jpg: ["image", "image/jpeg"],
  jpeg: ["image", "image/jpeg"],
  webp: ["image", "image/webp"],
  gif: ["image", "image/gif"],
  svg: ["image", "image/svg+xml"],
  bmp: ["image", "image/bmp"],
  avif: ["image", "image/avif"],
  ico: ["image", "image/x-icon"],
  mp4: ["video", "video/mp4"],
  m4v: ["video", "video/mp4"],
  mov: ["video", "video/quicktime"],
  webm: ["video", "video/webm"],
  wav: ["audio", "audio/wav"],
  mp3: ["audio", "audio/mpeg"],
  ogg: ["audio", "audio/ogg"],
  m4a: ["audio", "audio/mp4"],
  flac: ["audio", "audio/flac"],
  html: ["page", "text/html"],
  htm: ["page", "text/html"],
  mmd: ["diagram", "text/plain"],
  mermaid: ["diagram", "text/plain"],
};
export function assetFormat(filename: string): [AssetKind, string] | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  return extension && Object.hasOwn(formats, extension) ? formats[extension] : undefined;
}
/** Formats Chromium can display directly; office files and diagram source retain their own handlers. */
export function browserAssetMime(filename: string): string | undefined {
  const format = assetFormat(filename);
  if (!format || format[0] === "diagram") return;
  const [kind, mime] = format;
  if (kind !== "document" || mime === "application/pdf") return mime;
  return mime.startsWith("text/") ? "text/plain" : undefined;
}

export function assetRef(value: string): Extract<AssetTarget, { assetId: string }> | null {
  const match = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\/([1-9]\d{0,8})$/i.exec(
    value,
  );
  return match ? { assetId: match[1]!, version: Number(match[2]) } : null;
}
export function localAssetPath(raw: string): string | null {
  let value: string;
  try {
    value = decodeURIComponent(raw);
  } catch {
    value = raw;
  }
  if (/[\u0000-\u001f]|^(?:[\\/]{2}|#)/.test(value)) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) return null;
  return assetFormat(value) ? value : null;
}

/** Preserve literal examples when removing host-only presentation markers from copied replies. */
export function copyChatAssets(text: string): string {
  if (!/em-card:|em-preview/.test(text)) return text;
  const lines = text.split("\n"),
    output: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence) {
      output.push(line.replace(/(`+).*?\1|(\]\(\s*<?)em-card:/g, (raw, _code, prefix) => prefix || raw));
      continue;
    }
    let end = i + 1;
    for (; end < lines.length; end++) {
      const closing = lines[end]!.trim();
      if (closing.length >= fence[1]!.length && [...closing].every((c) => c === fence[1]![0])) break;
    }
    const ref = lines[i + 1]?.trim() || "";
    if (end < lines.length && fence[2]!.trim() === "em-preview" && assetRef(ref))
      output.push(
        lines
          .slice(i + 2, end)
          .join("\n")
          .trim() || "Asset " + ref,
      );
    else output.push(lines.slice(i, end + 1).join("\n"));
    i = end;
  }
  return output.join("\n");
}
