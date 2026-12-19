import { LoaderCircle, Send } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { uiText, useUiLocale } from "../lib/i18n";

export function ChatInputCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`input-card ${className}`.trim()}>{children}</div>;
}

export function ChatTextarea(props: ComponentProps<"textarea">) {
  return <textarea {...props} className="chat-input" />;
}

export function ChatSendButton({ disabled, transcribing, onClick }: { disabled: boolean; transcribing?: boolean; onClick?: () => void }) {
  useUiLocale();
  return (
    <button type="button" className="send-btn" aria-label={uiText("common.send")}
      aria-busy={transcribing} aria-description={transcribing ? uiText("voiceInput.transcribing") : undefined}
      disabled={disabled} onClick={onClick}>
      {transcribing ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
        : <Send size={16} aria-hidden="true" />}
    </button>
  );
}
