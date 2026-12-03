import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { getSessionDataHelpers } from "../pi-sdk";
import { eventOwner } from "../mintbot-event-journal";
import { hashText } from "./codec";
import { selectionConsent } from "./intent-clauses";

export interface MemoryUserAnswer {
  question: string;
  answer: string;
}

export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
}

/** Use the active SDK branch and apply context edits. Older unprocessed rounds
 * remain accessible when the chat has since been compressed. */
async function messagesOnBranch(entries: SessionEntry[]) {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const branch: SessionEntry[] = [];
  const seen = new Set<string>();
  let entry = entries.at(-1);
  while (entry && !seen.has(entry.id)) {
    seen.add(entry.id);
    if (entry.type !== "compaction" && entry.type !== "branch_summary") branch.push(entry);
    entry = entry.parentId ? byId.get(entry.parentId) : undefined;
  }
  const linked = branch.reverse().map((item, i) => ({ ...item, parentId: i ? branch[i - 1]!.id : null }));
  const helpers = await getSessionDataHelpers();
  return helpers.buildSessionProjection(linked, linked.at(-1)?.id).entries;
}

function asUserInput(message: Awaited<ReturnType<typeof messagesOnBranch>>[number]["messages"][number]) {
  if (message.role === "user") return { text: messageText(message.content), selection: false };
  if (message.role !== "toolResult" || message.toolName !== "ask_user") return;
  const details = message.details;
  if (!details || typeof details !== "object" || !("memoryUserAnswers" in details)
      || !("memoryUserEvidence" in details) || details.memoryUserEvidence !== messageText(message.content)) return;
  const text = selectionConsent(details.memoryUserAnswers);
  if (text.trim()) return { text, selection: true };
}

export async function lastUserInput(entries: SessionEntry[]) {
  const projected = await messagesOnBranch(entries);
  for (const entry of projected.reverse()) {
    for (let i = entry.messages.length - 1; i >= 0; i--) {
      const user = asUserInput(entry.messages[i]!);
      if (user) return user;
    }
  }
}

export interface RoundPointer {
  sessionId: string;
  sessionFile: string;
  entryId: string;
  messageEntryIds: string[];
}

export interface MemoryRound {
  entryId: string;
  messageEntryIds: string[];
  startedAt: number;
  sourceTurn?: { ref: string; at: number };
  user: string;
  assistant: string;
  hash: string;
}

/** Only successful turns beginning with real user input can be collected. */
export async function completedMemoryRounds(entries: SessionEntry[], mintBot = false): Promise<MemoryRound[]> {
  const rounds: MemoryRound[] = [];
  let user: Array<{ id: string; text: string; time: number }> = [];
  let sourceTurn: MemoryRound["sourceTurn"];
  let review: string | undefined;
  for (const { sourceEntry, messages } of await messagesOnBranch(entries)) {
    if (mintBot) {
      const next = eventOwner(sourceEntry, review);
      const boundary = sourceEntry.type === "custom" &&
        (sourceEntry.customType === "mintbot-input" || sourceEntry.customType === "mintbot-input-end");
      if (boundary || next !== review) {
        user = [];
        sourceTurn = undefined;
      }
      review = next;
      if (review) continue;
    }
    if (sourceEntry.type !== "message") continue;
    for (const message of messages) {
      const input = asUserInput(message);
      if (input) {
        const time = Date.parse(sourceEntry.timestamp);
        user.push({ id: sourceEntry.id, text: input.text, time });
        if (message.role === "user") sourceTurn = { ref: sourceEntry.id, at: time };
        continue;
      }
      if (message.role !== "assistant" || message.stopReason === "toolUse") continue;
      const assistant = messageText(message.content).trim();
      const request = user.map(item => item.text).filter(Boolean).join("\n\n");
      if (message.stopReason === "stop" && assistant && request && user.length) {
        rounds.push({
          entryId: sourceEntry.id,
          messageEntryIds: [...new Set([...user.map(item => item.id), sourceEntry.id])],
          startedAt: user[0]!.time,
          sourceTurn,
          user: request,
          assistant,
          hash: hashText(JSON.stringify([request, assistant])),
        });
      }
      user = [];
      sourceTurn = undefined;
    }
  }
  return rounds;
}
