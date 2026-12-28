import { sessionRevision } from "./session-revision";
import { stripSelectionContext } from "../../shared/page-state";
import { copyReplyPages } from "../../shared/reply-parts";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createInterface } from "node:readline";
import { marked, type Token } from "marked";

const PREVIEW_LENGTH = 240;

/** Plain text for a compact list row. Never preserve Markdown layout/newlines. */
export function previewText(markdown: string): string {
  const plain = (token: Token): string => {
    switch (token.type) {
      case "space":
      case "hr":
      case "def":
      case "image":
        return "";
      case "html":
        return token.text.replace(/<[^>]*>/g, "");
      case "table":
        return [...token.header, ...token.rows.flat()].map((cell) => cell.tokens.map(plain).join("")).join(" ");
      case "blockquote":
        return (token.tokens ?? []).map(plain).join(" ");
      case "list":
        return token.items.map((item: { tokens: Token[] }) => item.tokens.map(plain).join(" ")).join(" ");
      default:
        if ("tokens" in token && Array.isArray(token.tokens)) return token.tokens.map(plain).join("");
        return "text" in token && typeof token.text === "string" ? token.text : "";
    }
  };
  return Array.from(
    marked
      .lexer(markdown.slice(0, 12_000))
      .map(plain)
      .join(" ")
      .replace(/&#(x[\da-f]+|\d+);/gi, (match, code: string) => {
        const value = code[0].toLowerCase() === "x" ? parseInt(code.slice(1), 16) : Number(code);
        return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : match;
      })
      .replace(
        /&(amp|lt|gt|quot|apos|nbsp);/g,
        (_, name: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " })[name]!,
      )
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, PREVIEW_LENGTH)
    .join("");
}

type PreviewNode = { parent: string | null; role?: "assistant" | "user"; text: string };

/** Display-only data. Never store a manager, raw messages, attachments or reasoning. */
export interface SidebarSession {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
  preview: string;
  revision: string;
}

/** Merge the sidebar summary and the current-branch preview in a single pass.
 * Mirror Pi list metadata (tested against the installed SDK); never replay a session here. */
export async function scanSidebarSession(file: string) {
  const nodes = new Map<string, PreviewNode>();
  let leaf: string | undefined;
  const linear: PreviewNode[] = [];
  let header: { id: string; cwd: string; timestamp: string } | undefined;
  let first = true,
    firstMessage = "",
    messageCount = 0,
    lastActivity = 0;
  let name: string | undefined;
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw Error("会话记录不是普通文件");
    const input = handle.createReadStream({ encoding: "utf8", autoClose: false });
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (!entry || typeof entry !== "object") continue;
        if (first && entry.type === "session" && typeof entry.id === "string") header = entry;
        first = false;
        if (entry.type === "session") continue;
        if (entry.type === "session_info")
          name = typeof entry.name === "string" ? entry.name.trim() || undefined : undefined;
        const message = entry.type === "message" ? entry.message : null;
        if (entry.type === "message") messageCount++;
        const role =
          message?.role === "assistant" || message?.role === "user"
            ? (message.role as "assistant" | "user")
            : undefined;
        const content = role ? message.content : undefined;
        const parts = Array.isArray(content)
          ? content.filter((block) => block?.type === "text").map((block) => block.text)
          : [];
        const text = typeof content === "string" ? content : parts.join("\n");
        if (role && "content" in message) {
          const at = typeof message.timestamp === "number" ? message.timestamp : Date.parse(entry.timestamp);
          if (at > lastActivity) lastActivity = at;
          if (role === "user" && !firstMessage) {
            const raw = typeof content === "string" ? content : parts.join(" ");
            firstMessage = raw.slice(0, 30);
          }
        }
        // Only the last visible user/assistant text on the selected branch is needed.
        const node: PreviewNode = {
          parent: typeof entry.parentId === "string" ? entry.parentId : null,
          role,
          text: (role === "user" ? stripSelectionContext(text) : copyReplyPages(text)).slice(0, 12_000),
        };
        linear.push(node);
        if (typeof entry.id === "string") {
          nodes.set(entry.id, node);
          leaf = entry.id;
        }
      }
    } finally {
      lines.close();
      input.destroy();
    }
    const preview = branchPreview(nodes, leaf, linear);
    if (!header) return { preview };
    const created = new Date(header.timestamp);
    const modified = lastActivity ? new Date(lastActivity) : Number.isNaN(created.getTime()) ? stat.mtime : created;
    const info: SidebarSession = {
      id: header.id,
      cwd: typeof header.cwd === "string" ? header.cwd : "",
      path: file,
      name,
      created,
      modified,
      messageCount,
      firstMessage: firstMessage || "(no messages)",
      preview,
      revision: sessionRevision(stat),
    };
    return { preview, info };
  } finally {
    await handle.close();
  }
}

function branchPreview(nodes: Map<string, PreviewNode>, leaf: string | undefined, linear: PreviewNode[]) {
  // Match session-service's currentBranchEntries: the file tail selects the active branch.
  const branch: PreviewNode[] = [];
  const visited = new Set<string>();
  while (leaf && !visited.has(leaf)) {
    visited.add(leaf);
    const node = nodes.get(leaf);
    if (!node) break;
    branch.push(node);
    leaf = node.parent ?? undefined;
  }
  const newestFirst = branch.length ? branch : linear.reverse();
  for (const role of ["assistant", "user"] as const) {
    for (const node of newestFirst) {
      if (node.role !== role || !node.text) continue;
      const preview = previewText(node.text);
      if (preview) return preview;
    }
  }
  return "";
}

export async function readSessionPreview(file: string): Promise<string> {
  try {
    return (await scanSidebarSession(file)).preview;
  } catch {
    return "";
  }
}

export async function readSessionPreviews(
  infos: Array<{ path: string; preview?: string }>,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, infos.length) }, async () => {
      while (next < infos.length) {
        const info = infos[next++];
        result.set(info.path, info.preview ?? (await readSessionPreview(info.path)));
      }
    }),
  );
  return result;
}
