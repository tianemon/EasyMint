import { stripSelectionContext } from "./page-state";
import { IMAGE_PARTIAL_PATH_NOTE, IMAGE_PATH_ONLY_NOTE } from "./image-context";
import { isPastedTextPath, LEGACY_PASTED_TEXT_NOTE, PRIOR_PASTED_TEXT_NOTE, PASTED_TEXT_NOTE } from "./pasted-text";

/** 附件项（图片或文档） */
export interface AttachItem {
  name: string;
  path: string;
  dataUrl?: string;
  kind: "image" | "doc";
}

/** 解析消息文本中的附件标记 [Image #1: path] / [File #1: path] */
function parseAttachMarkers(text: string): { attaches: AttachItem[]; cleanText: string } {
  const attaches: AttachItem[] = [];
  const re = /\[(Image|File)\s+#(\d+):\s*([^\]]+)\]/g;
  let clean = text;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const kind = m[1] === "Image" ? "image" : "doc";
    const path = m[3]!;
    attaches.push({ kind, name: path.split(/[/\\]/u).pop() || path, path });
    clean = clean.replace(m[0], "");
  }
  return { attaches, cleanText: clean.trim() };
}

export function projectUserChatText(source: string) {
  const visible = stripSelectionContext(source);
  const { attaches, cleanText } = parseAttachMarkers(visible);
  const withoutImageNotes = cleanText.replace(IMAGE_PATH_ONLY_NOTE, "").replace(IMAGE_PARTIAL_PATH_NOTE, "");
  const text = attaches.some((file) => isPastedTextPath(file.path))
    ? withoutImageNotes
        .replace(PASTED_TEXT_NOTE, "")
        .replace(PRIOR_PASTED_TEXT_NOTE, "")
        .replace(LEGACY_PASTED_TEXT_NOTE, "")
    : withoutImageNotes;
  return {
    attaches,
    text: text.trim(),
    imagesPathOnly: cleanText.includes(IMAGE_PATH_ONLY_NOTE),
    assetContext: visible === source ? undefined : source.slice(visible.length + 1),
  };
}
