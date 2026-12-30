import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Ellipsis, ChevronLeft, type LucideIcon } from "lucide-react";
import { Btn, Dialog, useBack, usePaper } from "./common";

export function BackAction() {
  const { mobile, goBack, words } = usePaper();
  return mobile ? <Btn icon={ChevronLeft} quiet label={words.back} onClick={goBack} /> : null;
}

export function LifeHeader({ title, leading, next, children }: { title: string; leading?:ReactNode; next?: ReactNode; children?: ReactNode }) {
  return (
    <header className="pp-row pp-nav life-heading">
      <BackAction />
      {leading}
      <h1>{title}</h1>
      {next}
      <div className="life-actions">
        {children}
      </div>
    </header>
  );
}

export function MoreMenu({ children, disabled }: { children: ReactNode; disabled?: boolean }) {
  const { words } = usePaper();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="pp-btn pp-quiet" aria-label={words.menu} title={words.menu}
      aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}>
      <Ellipsis size={18} strokeWidth={1.8} aria-hidden="true" />
    </button>
    {open && <Dropdown close={() => setOpen(false)}>{children}</Dropdown>}
  </>;
}

export function Dropdown({ close, children, point }: { close: () => void; children: ReactNode; point?: { x: number; y: number } }) {
  const { words } = usePaper();
  const ref = useRef<HTMLDialogElement>(null);
  const pressedInside = useRef(false);
  useBack(() => { close(); return true; });
  useLayoutEffect(() => {
    const menu = ref.current!;
    const trigger = menu.previousElementSibling!;
    const place = () => {
      if (point) {
        const left = Math.max(8, Math.min(point.x, innerWidth - menu.offsetWidth - 8));
        const top = point.y + 6 + menu.offsetHeight < innerHeight - 8
          ? point.y + 6 : Math.max(8, point.y - menu.offsetHeight - 6);
        menu.style.left = left + "px";
        menu.style.top = top + "px";
        return;
      }
      const box = trigger.getBoundingClientRect();
      menu.style.right = Math.max(8, innerWidth - box.right) + "px";
      menu.style.top = box.bottom + 6 + "px";
      menu.style.maxHeight = Math.max(0, innerHeight - box.bottom - 18) + "px";
    };
    menu.showModal();
    place();
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      menu.close();
    };
  }, [point]);
  return (
    <dialog ref={ref} className="life-dropdown" aria-label={words.menu}
      onCancel={e => { e.preventDefault(); close(); }}
      onPointerDownCapture={() => { pressedInside.current = true; }}
      onContextMenu={e => e.preventDefault()}
      onClickCapture={e => {
        // A touch released after the hold may synthesize a click on the new dialog.
        if (point && e.detail && !pressedInside.current) {
          e.preventDefault();
          e.stopPropagation();
        }
        pressedInside.current = false;
      }}
      onClick={e => {
        if (e.target === e.currentTarget || (e.target as Element).closest("button:enabled")) close();
      }}>
      {children}
    </dialog>
  );
}

export function LifeDock({
  hint,
  context,
  studio,
  icon: Icon,
  label,
  action,
  text,
  disabled,
}: {
  hint: string;
  context?: string;
  studio?: () => void;
  icon: LucideIcon;
  label: string;
  text?: string;
  action: () => void;
  disabled?: boolean;
}) {
  const { words, onChat } = usePaper();
  const [asking, show] = useState(false);
  const [draft, write] = useState("");
  return (
    <div className="life-dock">
      <button
        type="button"
        className="life-mibo"
        onClick={studio ?? (() => show(true))}
        aria-label={studio ? hint : words.life.askTitle}
      >
        <b>MiBo</b>
        <span>{hint}</span>
      </button>
      <button type="button" className="life-create" aria-label={label} onClick={action} disabled={disabled}>
        <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
        {text ?? label}
      </button>
      {asking && (
        <Dialog title={words.life.askTitle} close={() => show(false)}>
          <div className="pp-stack">
            <textarea
              autoFocus
              value={draft}
              aria-label={hint}
              placeholder={hint}
              onChange={(e) => write(e.target.value)}
            />
            <small>{words.life.draftHint}</small>
            <Btn
              primary
              icon={ArrowUpRight}
              label={words.life.toChat}
              onClick={() => {
                const content = draft.trim() || hint;
                show(false);
                onChat(context ? context + "\n" + content : content);
              }}
            >
              {words.life.toChat}
            </Btn>
          </div>
        </Dialog>
      )}
    </div>
  );
}
