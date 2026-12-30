import { appText, useUiLocale } from "../lib/i18n";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface ContextMenuItem {
  id?: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  separatorBefore?: boolean;
  shortcut?: string;
  danger?: boolean;
  onClick: () => void;
}

export interface ContextMenuData {
  x: number;
  y: number;
  items: ContextMenuItem[];
  anchor?: HTMLElement;
  align?: "start" | "end";
}

export function contextMenuPosition(x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number) {
  return {
    left: Math.max(4, Math.min(x, viewportWidth - width - 4)),
    top: Math.max(4, Math.min(y, viewportHeight - height - 4)),
  };
}

/** 轻量右键菜单：fixed 定位在鼠标处，点击外部/Escape/失焦关闭 */
export function ContextMenu({ menu, onClose, keyboard = false, borderless = true, ownsEscape = false }: {
  menu: ContextMenuData | null;
  onClose: (reason?: "escape" | "select") => void;
  keyboard?: boolean;
  borderless?: boolean;
  ownsEscape?: boolean;
}): JSX.Element | null {
  const locale = useUiLocale();
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: menu?.x ?? 0, top: menu?.y ?? 0 });
  useLayoutEffect(() => {
    if (!menu) return;
    const place = () => {
      const rect = ref.current?.getBoundingClientRect();
      if (!rect) return;
      const anchor = menu.anchor?.getBoundingClientRect();
      if (anchor && (anchor.bottom < 0 || anchor.top > window.innerHeight || !menu.anchor?.isConnected)) {onClose(); return;}
      const x = anchor ? (menu.align === "start" ? anchor.left : anchor.right - rect.width) : menu.x;
      const y = anchor ? (anchor.bottom + 5 + rect.height <= window.innerHeight ? anchor.bottom + 5 : anchor.top - rect.height - 5) : menu.y;
      setPosition(contextMenuPosition(x, y, rect.width, rect.height, window.innerWidth, window.innerHeight));
    };
    place();
    window.addEventListener("resize", place);
    if (menu.anchor) window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [menu, locale]);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest("[data-context-menu]") || menu.anchor?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); if (ownsEscape) e.stopImmediatePropagation(); onClose("escape"); return; }
      if(!keyboard || !["ArrowDown","ArrowUp","Home","End"].includes(e.key))return;
      const buttons=Array.from(ref.current?.querySelectorAll("button") ?? []);
      if(!buttons.length)return;
      e.preventDefault();const index=buttons.findIndex(b=>b===document.activeElement);
      const next=e.key==="Home"?0:e.key==="End"?buttons.length-1:(index+(e.key==="ArrowUp"?-1:1)+buttons.length)%buttons.length;
      buttons[next]?.focus();
    };
    if(keyboard && !ref.current?.contains(document.activeElement))ref.current?.querySelector("button")?.focus();
    const focusAway = (event: FocusEvent) => {
      if (event.target instanceof Node && event.target !== document.body && !ref.current?.contains(event.target) && !menu.anchor?.contains(event.target)) onClose();
    };
    if (menu.anchor || ownsEscape) document.addEventListener("focusin",focusAway);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    const blur = () => onClose();
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("focusin",focusAway);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", blur);
    };
  }, [menu, onClose, keyboard, ownsEscape]);

  if (!menu) return null;
  return (
    <div
      ref={ref}
      role={keyboard ? "menu" : undefined}
      data-anchored={menu.anchor ? "" : undefined}
      data-overlay-escape={ownsEscape ? "true" : undefined}
      data-context-menu
      className={`fixed z-dropdown w-max max-w-[calc(100vw-8px)] max-h-[calc(100vh-8px)] py-0 overflow-x-hidden overflow-y-auto rounded-[var(--radius-lg)] bg-surface-elevated shadow-xl ${borderless ? "em-flat-menu" : "border border-border"}`}
      style={position}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((item, i) => (
        <button
          key={item.id ?? i}
          role={keyboard ? "menuitem" : undefined}
          aria-disabled={item.disabled || undefined}
          data-danger={item.danger || undefined}
          data-separator-before={item.separatorBefore || undefined}
          className={`w-full flex items-center px-3 py-1.5 text-xs transition-colors text-left ${item.disabled ? "text-text-muted" : item.danger ? "text-danger" : "text-text-primary"}`}
          onClick={() => { if (!item.disabled) { onClose("select"); item.onClick(); } }}
        >
          {item.icon && <span className="em-menu-icon" aria-hidden="true">{item.icon}</span>}{appText(item.label)}
          {item.shortcut && <span className="ms-auto ps-6 text-text-secondary">{item.shortcut}</span>}
        </button>
      ))}
    </div>
  );
}
