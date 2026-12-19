import { FileText, Image as ImageIcon } from "lucide-react";
import { useEffect, useRef, type RefObject } from "react";
import { uiText } from "../../lib/i18n";
import { ComposerPopover } from "./ComposerPopover";

const option = "chat-attachment-glass-action";

export function ChatAttachmentMenu({ anchor, id, imageLabel, fileLabel, appearance = "drawer", onClose, onChoose }: {
  anchor: RefObject<HTMLButtonElement | null>;
  id: string;
  imageLabel: string;
  fileLabel: string;
  appearance?: "drawer" | "balance";
  onClose: () => void;
  onChoose: (kind: "image" | "file") => void;
}): JSX.Element {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.querySelector("button")?.focus(); }, []);

  function choose(kind: "image" | "file") {
    onClose();
    anchor.current?.focus();
    onChoose(kind);
  }

  return (
    <ComposerPopover anchor={anchor} panel={panel} id={id} align="center" gap={11} aria-label={uiText("ui.ChatInput.attachments")}
      className={`chat-attachment-glass-menu ${appearance === "balance" ? "plan-usage-surface" : "em-glass"}`}
      onDismiss={reason => { onClose(); if (reason === "escape") anchor.current?.focus(); }}
      onKeyDown={event => {
        if (event.key === "Tab") {
          anchor.current?.focus();
          onClose();
        } else if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
          const offset = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons[(current + offset + buttons.length) % buttons.length]?.focus();
        }
      }}>
      <button type="button" className={option} onClick={() => choose("image")}>
        <ImageIcon size={15} className="chat-attachment-foreground shrink-0" aria-hidden="true" />
        <span className="chat-attachment-foreground">{imageLabel}</span>
      </button>
      <button type="button" className={option} onClick={() => choose("file")}>
        <FileText size={15} className="chat-attachment-foreground shrink-0" aria-hidden="true" />
        <span className="chat-attachment-foreground">{fileLabel}</span>
      </button>
    </ComposerPopover>
  );
}
