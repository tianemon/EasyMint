import { useEffect, useRef, type RefObject } from "react";
import { uiText } from "../../lib/i18n";
import { ComposerPopover } from "./ComposerPopover";

const option = "composer-option flex w-full items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-2 text-xs whitespace-nowrap text-text-primary hover:bg-surface-hover transition-colors";

export function ChatAttachmentMenu({ anchor, id, imageLabel, fileLabel, onClose, onChoose }: {
  anchor: RefObject<HTMLButtonElement | null>;
  id: string;
  imageLabel: string;
  fileLabel: string;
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
    <ComposerPopover anchor={anchor} panel={panel} id={id} aria-label={uiText("ui.ChatInput.attachments")}
      className="w-max min-w-28 p-1.5"
      onDismiss={reason => { onClose(); if (reason === "escape") anchor.current?.focus(); }}
      onKeyDown={event => {
        if (event.key === "Tab") {
          anchor.current?.focus();
          onClose();
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
          const offset = event.key === "ArrowUp" ? -1 : 1;
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons[(current + offset + buttons.length) % buttons.length]?.focus();
        }
      }}>
      <button type="button" className={option} onClick={() => choose("image")}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><circle cx="5" cy="6" r="1.2"/><path d="M1.5 11l3.5-3.5 2.5 2.5 3-4 4 5"/></svg>
        <span>{imageLabel}</span>
      </button>
      <button type="button" className={option} onClick={() => choose("file")}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M3 2h7l4 4v9a1 1 0 01-1 1H3a1 1 0 01-1-1V3a1 1 0 011-1z"/><path d="M10 2v4h4M6 9h4M6 12h4"/></svg>
        <span>{fileLabel}</span>
      </button>
    </ComposerPopover>
  );
}
