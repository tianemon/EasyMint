import { marked, Parser, TextRenderer, type Token } from "marked";
import { assetRef, localAssetPath, visualMarker } from "./chat-assets";

export interface PageReference {
  path: string;
  title?: string;
}
export interface PagePlacement {
  sessionId: string;
  entryId: string;
  slot: number;
}
export const pageCallId = (slot: number) => "reply-page/" + slot;
export { visualMarker };

/** Ordinary Markdown links are also the delivery syntax. Quoted examples and code stay inert. */
export function replyFileLinks(text: string): { path: string; title: string }[] {
  if (!text.includes("[") || !text.includes("]")) return [];
  const links: { path: string; title: string }[] = [];
  const parser = new Parser();
  const renderer = new TextRenderer();
  const visit = (tokens: Token[]) => {
    for (const token of tokens) {
      if (token.type === "link") {
        const path = localAssetPath(token.href);
        if (path && path.length <= 4096)
          links.push({
            path,
            title: parser
              .parseInline(token.tokens ?? [], renderer)
              .replace(/[\x00-\x1f]/g, " ")
              .trim()
              .slice(0, 180),
          });
      } else if (token.type === "table") {
        for (const cell of token.header) visit(cell.tokens);
        for (const row of token.rows) for (const cell of row) visit(cell.tokens);
      } else if (token.type === "list") {
        for (const item of token.items) visit(item.tokens);
      } else if (
        token.type !== "blockquote" &&
        token.type !== "code" &&
        "tokens" in token &&
        Array.isArray(token.tokens)
      ) {
        visit(token.tokens);
      }
    }
  };
  visit(marked.lexer(text));
  return links;
}

export interface ReplyPart {
  type: "html" | "code" | "page" | "pending";
  content: string;
  lang?: string;
  closed?: boolean;
  reference?: PageReference;
  slot?: number;
}
export function openingFence(line: string): string | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
  if (!match || (match[1]![0] === "`" && match[2]!.includes("`"))) return undefined;
  return match[1];
}
export function closesFence(line: string, marker: string): boolean {
  const end = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line)?.[1];
  return !!end && end[0] === marker[0] && end.length >= marker.length;
}
function visualReference(line: string): PageReference | undefined {
  const raw = line.trimEnd().replace(/^ {0,3}/, "");
  if (!raw.startsWith(visualMarker) || !raw.endsWith("\uE201") || raw.length > 8192) return;
  try {
    const obj = JSON.parse(raw.slice(visualMarker.length, -1));
    if (
      typeof obj?.path !== "string" ||
      obj.path.length > 4096 ||
      !/\.html?$/i.test(obj.path) ||
      /[\x00-\x1f]|^(?:[\\/]{2}|~|[a-z][a-z0-9+.-]*:(?![\\/]))/i.test(obj.path) ||
      /:\/\//.test(obj.path)
    )
      return;
    if (
      obj.title !== undefined &&
      (typeof obj.title !== "string" || obj.title.length > 180 || /[\x00-\x1f]/.test(obj.title))
    )
      return;
    return { path: obj.path, title: obj.title };
  } catch {
    return;
  }
}

/** Only a root paragraph may embed a local page. The block and inline lexers
 * keep nested quotes, list items, literal examples and multiline code spans inert. */
export function replyParts(
  text: string,
  onPage?: (start: number, end: number, ref: PageReference) => void,
  streaming = false,
): ReplyPart[] {
  if (!text) return [];
  if (!text.includes(visualMarker[0]!) && !/^ {0,3}(?:`{3,}|~{3,})/m.test(text))
    return [{ type: "html", content: text }];
  const parts: ReplyPart[] = [];
  let prose = "",
    slot = 0;
  const flush = () => {
    if (prose) {
      parts.push({ type: "html", content: prose });
      prose = "";
    }
  };
  let parsed = 0;
  for (const token of marked.lexer(text)) {
    const tokenStart = parsed;
    parsed += token.raw.length;
    if (token.type === "paragraph" && token.raw.includes(visualMarker[0]!)) {
      let start = 0;
      const literals: [number, number][] = [];
      for (const inline of token.tokens ?? []) {
        const end = start + inline.raw.length;
        if (inline.type !== "text" || ("inRawBlock" in inline && inline.inRawBlock))
          literals.push([start, end]);
        start = end;
      }
      let offset = 0;
      for (const line of token.raw.match(/[^\n]+\n?|\n/g) ?? []) {
        const ref = visualReference(line);
        const at = offset + line.indexOf(visualMarker[0]!);
        const literal = literals.some(([lo, hi]) => lo <= at && at < hi);
        const tail = line.trim();
        if (
          streaming &&
          !literal &&
          parsed === text.length &&
          offset + line.length === token.raw.length &&
          tail.startsWith(visualMarker[0]!) &&
          (visualMarker.startsWith(tail) || tail.startsWith(visualMarker)) &&
          !tail.includes("\uE201")
        ) {
          flush();
          parts.push({ type: "pending", content: "" });
        } else if (ref && !literal) {
          flush();
          onPage?.(tokenStart + offset, tokenStart + offset + line.trimEnd().length, ref);
          parts.push({
            type: "page",
            content: line,
            reference: ref,
            slot: slot++,
          });
        } else prose += line;
        offset += line.length;
      }
      continue;
    }
    const lines = token.type === "code" ? token.raw.trimEnd().split("\n") : [];
    const marker = lines[0] && openingFence(lines[0]);
    if (token.type !== "code" || !marker) {
      prose += token.raw;
      continue;
    }
    flush();
    const closed = lines.length > 1 && closesFence(lines[lines.length - 1]!, marker);
    const lang = token.lang?.trim().split(/\s+/)[0]?.toLowerCase();
    const page = closed && lang === "em-preview" && assetRef(token.text.split("\n", 1)[0]?.trim() || "");
    parts.push({
      type: "code",
      lang,
      content: token.text,
      closed,
      ...(page ? { slot: slot++ } : {}),
    });
  }
  flush();
  return parts;
}

export function copyReplyPages(text: string): string {
  if (!text.includes(visualMarker)) return text;
  // Marked normalizes line endings before reporting raw token lengths.
  const source = text.replace(/\r\n?/g, "\n");
  let result = "",
    end = 0;
  replyParts(source, (start, next, ref) => {
    result += source.slice(end, start) + (ref.title || ref.path);
    end = next;
  });
  return end ? result + source.slice(end) : text;
}
