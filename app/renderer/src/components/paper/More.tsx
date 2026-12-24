import { useEffect, useId, useRef, useState } from "react";
import { BookHeart, Ellipsis, NotebookPen } from "lucide-react";
import type { Section } from "@shared/paper/model";
import { uiText } from "../../lib/i18n";
import { ComposerPopover } from "../ui/ComposerPopover";

export function MiBoMore({ active, onOpen }: { active: boolean; onOpen: (which: Section) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);
  const label = uiText("mibo.paper.more");
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className="sb-menu-btn"
        aria-label={label}
        data-em-tooltip={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        onClick={(event) => {
          setOpen((value) => !value);
          if (event.detail === 0) requestAnimationFrame(() => panel.current?.querySelector("button")?.focus());
        }}
      >
        <Ellipsis size={19} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && active && (
        <ComposerPopover
          id={id}
          panel={panel}
          anchor={anchor}
          align="end"
          side="bottom"
          aria-label={label}
          className="mibo-more-grid"
          onDismiss={(reason) => {
            setOpen(false);
            if (reason === "escape") anchor.current?.focus();
          }}
          onKeyDown={(e) => {
            if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
              e.preventDefault();
              const buttons = panel.current!.querySelectorAll("button");
              buttons[document.activeElement === buttons[0] ? 1 : 0]?.focus();
            }
          }}
        >
          {(["notes", "journal"] as const).map((key) => {
            const Icon = key === "notes" ? NotebookPen : BookHeart;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpen(key);
                }}
              >
                <Icon size={22} strokeWidth={1.75} aria-hidden="true" />
                {uiText(key === "notes" ? "mibo.paper.notes" : "mibo.paper.journal")}
              </button>
            );
          })}
        </ComposerPopover>
      )}
    </>
  );
}
