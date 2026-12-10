import type { ComponentProps, ReactNode } from "react";
import { chatSendPath } from "../lib/chat-control-icons";
import { uiText, useUiLocale } from "../lib/i18n";

export function ChatInputCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`input-card ${className}`.trim()}>{children}</div>;
}

export function ChatTextarea(props: ComponentProps<"textarea">) {
  return <textarea {...props} className="chat-input" />;
}

export function ChatSendButton({ disabled, onClick }: { disabled: boolean; onClick?: () => void }) {
  useUiLocale();
  return (
    <button type="button" className="send-btn" aria-label={uiText("common.send")} disabled={disabled} onClick={onClick}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
        <path d={chatSendPath} />
      </svg>
    </button>
  );
}
