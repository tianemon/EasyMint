import type { ChatQueueAction, ChatQueueItem } from "@shared/chat-message-queue";
import { uiText } from "../lib/i18n";

const paths = {
  guide: "M4 5v5a4 4 0 0 0 4 4h12m-5-5 5 5-5 5",
  delete: "M4 7h16M6 7l1 14h10l1-14M9 7V4h6v3m-5 4v6m4-6v6",
  edit: "M14 6l4 4M5 19l4-1L20 7a2.8 2.8 0 0 0-4-4L5 14l-1 5z",
};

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
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 4v13h15m-4-4 4 4-4 4M8 7h8M8 11h5" /></svg>
        <span className="chat-queued-text" title={text}>{text}</span>
        <div className="chat-queued-actions">
          {([["guide", guide], ["delete", remove], ["edit", edit]] as const).map(([action, label]) =>
            <button type="button" key={action} className="chat-queued-action" aria-label={label} title={label}
              onClick={() => onAction(item.id, action)}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
                strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[action]} /></svg>
              {action === "guide" && label}
            </button>,
          )}
        </div>
      </div>;
    })}
  </div>;
}
