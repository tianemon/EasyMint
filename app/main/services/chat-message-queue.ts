import { randomUUID } from "node:crypto";
import type { ChatQueueItem, ChatQueueSubmission } from "../../shared/chat-message-queue";

export interface QueuedChatMessage extends ChatQueueSubmission {
  id: string;
  projectPath: string;
}

/** One reservation per conversation keeps steering and automatic delivery from using the same item. */
export class ChatMessageQueue {
  private readonly entries = new Map<string, QueuedChatMessage[]>();
  private readonly reserved = new Map<string, QueuedChatMessage>();

  add(sessionId: string, projectPath: string, message: ChatQueueSubmission) {
    const entry = { ...message, projectPath, id: randomUUID() };
    const items = this.entries.get(sessionId);
    if (items) items.push(entry);
    else this.entries.set(sessionId, [entry]);
    return entry;
  }

  list(sessionId: string): ChatQueueItem[] {
    return (this.entries.get(sessionId) ?? []).filter(item => item !== this.reserved.get(sessionId))
      .map(({ id, text, attaches, reference }) => ({
        id, text: text.trim(), filenames: [...attaches.map(file => file.name), ...(reference ? [reference.name] : [])],
      }));
  }

  take(sessionId: string, id: string): QueuedChatMessage | undefined {
    const items = this.entries.get(sessionId);
    const index = items?.findIndex(item => item.id === id && item !== this.reserved.get(sessionId)) ?? -1;
    if (!items || index < 0) return;
    const [item] = items.splice(index, 1);
    if (!items.length) this.entries.delete(sessionId);
    return item;
  }

  reserve(sessionId: string, id?: string): QueuedChatMessage | undefined {
    if (this.reserved.has(sessionId)) return;
    const items = this.entries.get(sessionId);
    const item = id === undefined ? items?.[0] : items?.find(candidate => candidate.id === id);
    if (item) this.reserved.set(sessionId, item);
    return item;
  }

  owns(sessionId: string, item: QueuedChatMessage): boolean {
    return this.reserved.get(sessionId) === item;
  }

  settle(sessionId: string, item: QueuedChatMessage, delivered: boolean): boolean {
    if (!this.owns(sessionId, item)) return false;
    this.reserved.delete(sessionId);
    if (delivered) this.take(sessionId, item.id);
    return true;
  }

  clear(sessionId: string): string[] {
    const dropped = (this.entries.get(sessionId) ?? [])
      .map(item => item.text || item.attaches.map(file => file.name).join(", ") || item.reference?.name || "");
    this.reserved.delete(sessionId);
    this.entries.delete(sessionId);
    return dropped;
  }
}
