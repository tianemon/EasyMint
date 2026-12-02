import { replyParts, visualMarker } from "@shared/reply-parts";
import { mergeConsecutiveText, type ChatMessage } from "../chat-utils";

/** Carry the original Pi entry through folding, segmented answers and virtual
 * rows. Visible text and the copy/edit representation stay byte-for-byte intact. */
export function createPageOriginMapper(sessionId: string) {
  const cache = new WeakMap<ChatMessage, ChatMessage>();
  function annotate(message: ChatMessage): ChatMessage {
    if (
      message.role !== "ai" ||
      !message.entryId ||
      !message.entries ||
      !message.entries.some(
        (e) =>
          e.kind === "text" &&
          (e.text.includes(visualMarker[0]!) ||
            e.text.includes("em-") ||
            (message.entries!.length > 1 && e.text.includes("preview"))),
      )
    )
      return message;
    let slot = 0;
    const entries = mergeConsecutiveText(message.entries).map((entry) => {
      if (entry.kind !== "text" || entry.phase === "commentary") return entry;
      const count = replyParts(entry.text).filter((part) => part.slot !== undefined).length;
      if (!count) return entry;
      const origin = { sessionId, entryId: message.entryId!, slot };
      slot += count;
      return { ...entry, pageOrigin: origin };
    });
    return { ...message, entries };
  }
  return (messages: ChatMessage[]) =>
    messages.map((message) => {
      const found = cache.get(message);
      if (found) return found;
      const tagged = annotate(message);
      cache.set(message, tagged);
      return tagged;
    });
}
