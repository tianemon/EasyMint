import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { assetFormat } from "../../shared/chat-assets";
import type { FileReadResult } from "../../shared/file-read";
import { MAX_PROJECT_TEXT_BYTES, type ProjectFileInspection, type ProjectFileProblem } from "../../shared/project-files";
import { htmlDeliverySource } from "./chat-html";

type Failure = { ok: false; reason: ProjectFileProblem };
const fail = (reason: ProjectFileProblem): Failure => ({ ok: false, reason });
const textProbeSize = 8192;
const binaryExtensions = /\.(?:exe|com|msi|dll|so|dylib|node|bin|dmg|appimage|deb|rpm|apk|wasm|class|pyc|jar|zip|tar|gz|xz|bz2|rar|7z|iso)$/i;

async function withProjectFile<T>(
  requested: string, allowed: (file: string) => boolean,
  use: (file: FileHandle, resolved: string, size: number) => Promise<T>,
): Promise<T | Failure> {
  if (!allowed(requested)) return fail("outside-project");
  try {
    const resolved = await realpath(requested);
    if (!allowed(resolved)) return fail("outside-project");
    const initial = await stat(resolved);
    if (!initial.isFile()) return fail("unsupported");
    const file = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const actual = await file.stat();
      if (!actual.isFile() || actual.dev !== initial.dev || actual.ino !== initial.ino || await realpath(requested) !== resolved)
        return fail("unavailable");
      return await use(file, resolved, actual.size);
    } finally {
      await file.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return fail(code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unavailable");
  }
}

function isText(buffer: Buffer, partial = false): boolean {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer, { stream: partial });
    // Tab, line breaks and form feed are valid in source files and logs.
    return !/[\x00-\x08\x0e-\x1a\x1c-\x1f\x7f]/.test(text);
  } catch {
    return false;
  }
}

async function readText(file: FileHandle, size: number): Promise<FileReadResult> {
  if (size > MAX_PROJECT_TEXT_BYTES) return fail("too-large");
  const buffer = Buffer.allocUnsafe(size + 1);
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
    if (!bytesRead) break;
    offset += bytesRead;
  }
  if (offset > size) return fail(offset > MAX_PROJECT_TEXT_BYTES ? "too-large" : "unavailable");
  const contents = buffer.subarray(0, offset);
  if (!isText(contents)) return fail("unsupported");
  return { ok: true, content: contents.toString("utf8"), hash: createHash("sha256").update(contents).digest("hex") };
}

function signatureMatches(mime: string, head: Buffer, file: string, size: number): boolean {
  const starts = (signature: string, offset = 0) => head.toString("latin1", offset, offset + signature.length) === signature;
  const zip = () => starts("PK\x03\x04");
  const isoMedia = () => starts("ftyp", 4);
  switch (mime) {
    case "image/png": return starts("\x89PNG\r\n\x1a\n");
    case "image/jpeg": return starts("\xff\xd8\xff");
    case "image/gif": return starts("GIF87a") || starts("GIF89a");
    case "image/bmp": return starts("BM") && head.length >= 14;
    case "image/webp": return starts("RIFF") && starts("WEBP", 8);
    case "image/x-icon": return starts("\0\0\x01\0") && head.length >= 6;
    case "image/avif": return isoMedia() && /avif|avis/.test(head.toString("latin1", 8, 32));
    case "image/svg+xml": return isText(head, head.length < size) && /<svg(?:\s|>)/i.test(head.toString("utf8"));
    case "video/mp4": case "audio/mp4": return isoMedia();
    case "video/quicktime": return isoMedia() || starts("moov", 4) || starts("mdat", 4);
    case "video/webm": return starts("\x1a\x45\xdf\xa3");
    case "audio/wav": return (starts("RIFF") || starts("RF64")) && starts("WAVE", 8);
    case "audio/mpeg": return starts("ID3") || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0);
    case "audio/ogg": return starts("OggS");
    case "audio/flac": return starts("fLaC");
    case "application/pdf": return starts("%PDF-");
    case "application/msword": return starts("\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1");
    case "application/rtf": return starts("{\\rtf");
    default: return /\.(docx|xlsx|pptx|odt|ods|odp)$/i.test(file) && zip();
  }
}

export function inspectProjectFile(filePath: string, allowed: (file: string) => boolean): Promise<ProjectFileInspection> {
  return withProjectFile<ProjectFileInspection>(filePath, allowed, async (file, resolved, size) => {
    const buffer = Buffer.allocUnsafe(Math.min(size, textProbeSize));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const head = buffer.subarray(0, bytesRead);
    const format = assetFormat(resolved);
    if (format && !format[1].startsWith("text/")) {
      const [kind, mime] = format;
      return kind !== "page" && signatureMatches(mime, head, resolved, size)
        ? { ok: true, kind, path: resolved }
        : fail("unsupported");
    }
    if (binaryExtensions.test(resolved) || !isText(head, bytesRead < size)) return fail("unsupported");
    if (size > MAX_PROJECT_TEXT_BYTES) return fail("too-large");
    const value = await readText(file, size);
    if (!value.ok) return value;
    if (format?.[0] === "page") {
      if (!value.content.trim()) return { ok: true, kind: "text", path: resolved };
      const { currentFile } = htmlDeliverySource(value.content, false);
      return { ok: true, kind: currentFile ? "html-project" : "html", path: resolved };
    }
    return { ok: true, kind: format?.[0] === "diagram" ? "diagram" : "text", path: resolved };
  });
}

export function readProjectTextFile(filePath: string, allowed: (file: string) => boolean): Promise<FileReadResult> {
  return withProjectFile(filePath, allowed, (file, resolved, size) =>
    binaryExtensions.test(resolved) ? Promise.resolve(fail("unsupported")) : readText(file, size));
}
