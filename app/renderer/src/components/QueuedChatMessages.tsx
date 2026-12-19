import { CornerDownRight, ListEnd, Pencil, Trash2 } from "lucide-react";
import type { ChatQueueAction, ChatQueueItem } from "@shared/chat-message-queue";
import { uiText } from "../lib/i18n";

export function QueuedChatMessages({ items, onAction }: {
  items: ChatQueueItem[];
  onAction: (id: string, action: ChatQueueAction) => void;
}) {
  if (!items.length) return null;
  const guide = uiText("ui.ChatInput.queueGuide");
  const remove = uiText("ui.ChatInput.queueDelete");
  const edit = uiText("ui.ChatInput.queueEdit");

  return <div className="chat-queued-messages" role="list" aria-label={uiText("ui.ChatInput.queueTitle")}>
    {items.map(item => {
      const text = [item.text, ...item.filenames].filter(Boolean).join(" · ");
      return <div className="chat-queued-message" key={item.id} role="listitem">
        <ListEnd size={15} strokeWidth={1.7} aria-hidden="true" />
        <span className="chat-queued-text" data-em-tooltip={text}>{text}</span>
        {!item.nativeFollowUp && <div className="chat-queued-actions">
          {([["guide", guide, CornerDownRight], ["delete", remove, Trash2], ["edit", edit, Pencil]] as const).map(([action, label, ActionIcon]) =>
            <button type="button" key={action} className="chat-queued-action" aria-label={label} data-em-tooltip={label}
              onClick={() => onAction(item.id, action)}>
              <ActionIcon size={15} strokeWidth={1.7} aria-hidden="true" />
              {action === "guide" && label}
            </button>,
          )}
        </div>}
      </div>;
    })}
  </div>;
}
