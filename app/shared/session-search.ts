import { buildFinalAnswerEntries } from "./chat-turns";
import { projectUserChatText } from "./chat-user-text";
import { copyReplyPages } from "./reply-parts";
import { copyChatAssets } from "./chat-assets";
import { responsePhase, type ResponsePhase } from "./response-phase";

export interface SessionSearchHit {
  sessionId: string;
  title: string;
  timestamp: number;
  kind: "title" | "user" | "assistant";
  entryId?: string;
  excerpt?: string;
}

export interface SessionSearchResult {
  hits: SessionSearchHit[];
  unavailable: number;
}

type Row = { type: string; uuid: string; message: unknown; created_at?: number };
type Block = { type?: string; text?: string; textSignature?: unknown };
type Message = {
  role: "user" | "ai";
  entryId: string;
  timestamp?: number;
  text?: string;
  customType?: string;
  details?: Record<string, unknown>;
  stopReason?: string;
  entries?: { kind: "text"; text: string; phase?: ResponsePhase }[];
};

export interface SearchableEntry {
  entryId: string;
  kind: "user" | "assistant";
  text: string;
  timestamp?: number;
}

export const searchText = (value: string) => value.replace(/\s+/gu, " ").trim();

// Preserve turn boundaries, including automatic continuations. Only visible
// user text and the same conclusions as the chat pane enter the search index.
export function searchableEntries(rows: readonly Row[], busy = false): SearchableEntry[] {
  const messages: Message[] = [];
  for (const row of rows) {
    if (row.type !== "user" && row.type !== "assistant") continue;
    const m = row.message as {
      content?: unknown;
      customType?: string;
      details?: Record<string, unknown>;
      timestamp?: number;
      stopReason?: string;
    };
    const timestamp = m.timestamp ?? row.created_at;
    const blocks: Block[] =
      typeof m.content === "string" ? [{ type: "text", text: m.content }] : Array.isArray(m.content) ? m.content : [];
    const texts = blocks.filter((b) => b?.type === "text" && typeof b.text === "string" && b.text);
    if (row.type === "user") {
      messages.push({
        role: "user",
        entryId: row.uuid,
        timestamp,
        customType: m.customType,
        details: m.details,
        text: m.customType ? undefined : projectUserChatText(texts.map((b) => b.text).join("")).text,
      });
    } else {
      messages.push({
        role: "ai",
        entryId: row.uuid,
        timestamp,
        stopReason: m.stopReason,
        entries: texts.map((b) => ({ kind: "text", text: b.text!, phase: responsePhase(b.textSignature) })),
      });
    }
  }
  const finals = buildFinalAnswerEntries(messages, busy);
  const visible: SearchableEntry[] = [];
  for (const [i, m] of messages.entries()) {
    const text = searchText(
      m.role === "user"
        ? (m.text ?? "")
        : copyChatAssets(
            copyReplyPages(
              finals
                .get(i)
                ?.map((b) => b.text)
                .join("\n") ?? "",
            ),
          ),
    );
    if (text)
      visible.push({
        entryId: m.entryId,
        kind: m.role === "user" ? "user" : "assistant",
        text,
        timestamp: m.timestamp,
      });
  }
  return visible;
}

export function sessionSearchPattern(query: string) {
  return new RegExp(searchText(query).replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"), "iu");
}

// Match the full message first. Only the surrounding excerpt crosses IPC.
export function matchSession(
  session: { sessionId: string; title: string; updatedAt: number },
  entries: readonly SearchableEntry[],
  pattern: RegExp,
): SessionSearchHit[] {
  const { sessionId, title, updatedAt } = session;
  const hits: SessionSearchHit[] = [];
  if (pattern.test(searchText(title))) hits.push({ sessionId, title, timestamp: updatedAt, kind: "title" });
  for (let i = entries.length - 1; i >= 0; i--) {
    const { entryId, kind, text, timestamp } = entries[i]!;
    const match = pattern.exec(text);
    if (!match) continue;
    let start = Math.max(0, match.index - 32);
    let end = Math.min(text.length, match.index + match[0].length + 80);
    if (start > 0 && /[\uDC00-\uDFFF]/u.test(text[start]!)) start--;
    if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1]!)) end++;
    const excerpt = (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
    hits.push({ sessionId, title, timestamp: timestamp ?? updatedAt, entryId, kind, excerpt });
  }
  return hits;
}
