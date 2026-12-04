import { useEffect, useRef, type RefObject } from "react";
import { uiText } from "../../lib/i18n";
import { ComposerPopover } from "./ComposerPopover";

const option = "composer-option flex w-full items-center gap-2.5 rounded-none px-3 py-2 text-xs whitespace-nowrap text-text-primary hover:bg-surface-hover transition-colors";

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
      className="w-max"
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
        <svg aria-hidden="true" className="shrink-0" width="15" height="15" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
          <circle cx="9" cy="9" r="2" />
          <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
        </svg>
        <span>{imageLabel}</span>
      </button>
      <button type="button" className={option} onClick={() => choose("file")}>
        <svg aria-hidden="true" className="shrink-0" width="15" height="15" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
          <path d="M14 2v5a1 1 0 0 0 1 1h5" />
          <path d="M10 9H8" />
          <path d="M16 13H8" />
          <path d="M16 17H8" />
        </svg>
        <span>{fileLabel}</span>
      </button>
    </ComposerPopover>
  );
}
