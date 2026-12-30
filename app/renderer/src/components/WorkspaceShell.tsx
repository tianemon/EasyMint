import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { workspaceMenus, type WorkspaceCommand } from "@shared/workspace-menu";
import { ContextMenu } from "./ContextMenu";
import { WindowControls } from "./WindowControls";
import { useDisplayWidth } from "../lib/useDisplayWidth";

const widthKey = "em.sidebar.screenPercent";
const menuKeys = { file: "f", edit: "e", view: "v", help: "h" } as const;

function WorkspaceMenu() {
  const { t } = useTranslation();
  const [open, setOpen] = useState<number>();
  const triggers = useRef<Array<HTMLButtonElement | null>>([]);
  const previousFocus = useRef<HTMLElement | null>(null);
  const headings = workspaceMenus.map(({ id, label }) => ({ id, label: t(label) }));
  const group = open === undefined ? undefined : workspaceMenus[open];
  const anchor = open === undefined ? null : triggers.current[open];

  const show = useCallback((index: number) => {
    if (open === undefined) {
      previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    setOpen(index);
  }, [open]);

  useEffect(() => {
    function accessMenu(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const index = event.altKey
        ? workspaceMenus.findIndex(menu => menuKeys[menu.id] === event.key.toLowerCase())
        : event.key === "F10" ? 0 : -1;
      if (index < 0 || !triggers.current[index]?.getClientRects().length ||
          document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      show(index);
    }
    window.addEventListener("keydown", accessMenu);
    return () => window.removeEventListener("keydown", accessMenu);
  }, [show]);

  function close(reason?: "escape" | "select") {
    setOpen(undefined);
    if (reason) previousFocus.current?.focus({ preventScroll: true });
  }

  return (
    <div className="workspace-menu" role="menubar" aria-label={t("menu.application")}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const current = open ?? triggers.current.indexOf(event.target as HTMLButtonElement);
        const count = workspaceMenus.length;
        const next = (current + (event.key === "ArrowRight" ? 1 : -1) + count) % count;
        if (open === undefined) triggers.current[next]?.focus();
        else show(next);
      }}>
      {headings.map(({ id, label }, index) => (
        <button key={id} ref={button => { triggers.current[index] = button; }}
          type="button" role="menuitem" aria-haspopup="menu" aria-keyshortcuts={`Alt+${menuKeys[id].toUpperCase()}`} aria-expanded={open === index}
          onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => { if (open !== undefined && open !== index) show(index); }}
          onClick={() => open === index ? close("escape") : show(index)}
          onKeyDown={event => {
            if (event.key === "ArrowDown") { event.preventDefault(); show(index); }
          }}>
          {label}
        </button>
      ))}
      {group && anchor && <ContextMenu key={group.id} keyboard ownsEscape onClose={close} menu={{
        anchor, align: "start", x: 0, y: 0,
        items: group.commands.map((command: WorkspaceCommand) => ({
          id: command.id, label: t(command.label),
          shortcut: "shortcut" in command ? command.shortcut : undefined,
          separatorBefore: "separatorBefore" in command,
          onClick: () => { void window.electronAPI.win.runWorkspaceCommand(command.id); },
        })),
      }} />}
    </div>
  );
}

export function WorkspaceShell({ children, miBoOpen, settingsOpen }: {
  children: ReactNode;
  miBoOpen: boolean;
  settingsOpen: boolean;
}) {
  const { t } = useTranslation();
  const mac = window.electronAPI?.platform === "darwin";
  const minPercent = mac ? 15 : 10;
  const defaultPercent = mac ? 22 : 15;
  const maxPercent = mac ? 28 : 20;

  function clamp(percent: number) {
    return Math.max(minPercent, Math.min(maxPercent, percent));
  }

  function readPercent() {
    try {
      const saved = Number(localStorage.getItem(widthKey));
      if (saved >= minPercent && saved <= maxPercent) return saved;
    } catch { /* Storage can be unavailable in a secondary window. */ }
    return defaultPercent;
  }

  const displayWidth = useDisplayWidth();
  const [screenPercent, setScreenPercent] = useState(readPercent);
  const drag = useRef<{ id: number; x: number; initial: number; last: number } | null>(null);

  const moved = useRef(false);

  function save(value: number) {
    const next = clamp(value);
    setScreenPercent(next);
    try {
      localStorage.setItem(widthKey, String(next));
    } catch { /* Keep the chosen size for this window. */ }
  }

  function dragPercent(id: number, x: number) {
    const start = drag.current;
    if (!start || start.id !== id || !displayWidth) return;
    return clamp(start.initial + (x - start.x) * 100 / displayWidth);
  }

  function finishDrag(id: number) {
    const start = drag.current;
    if (!start || start.id !== id) return;
    drag.current = null;
    save(start.last);
  }

  const displayedPercent = Number(screenPercent.toFixed(2));
  // Both views use one divider. The preferred chat column stays fixed during a drag.
  const railWidth = Math.round(displayWidth * screenPercent / 100);
  const railDelta = railWidth - Math.round(displayWidth * defaultPercent / 100);
  return (
    <div className="shell-v3" data-mibo-open={miBoOpen || undefined} data-settings-open={settingsOpen || undefined}
      style={{ "--em-workspace-rail": `${railWidth}px`, "--chat-rail-delta": `${railDelta}px` } as CSSProperties}>
      {window.electronAPI?.platform === "win32" && (
        <header className="workspace-caption">
          <WorkspaceMenu />
          <WindowControls />
        </header>
      )}
      {children}
      <div
        className="sb-resizer"
        role="separator"
        aria-label={t("ui.Sidebar.resize")}
        aria-orientation="vertical"
        aria-valuemin={minPercent}
        aria-valuemax={maxPercent}
        aria-valuenow={displayedPercent}
        aria-valuetext={`${displayedPercent}%`}
        tabIndex={0}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          moved.current = false;
          drag.current = { id: event.pointerId, x: event.clientX, initial: screenPercent, last: screenPercent };
        }}
        onPointerMove={event => {
          const next = dragPercent(event.pointerId, event.clientX);
          if (next === undefined || !drag.current) return;
          if (Math.abs(event.clientX - drag.current.x) > 2) moved.current = true;
          drag.current.last = next;
          setScreenPercent(next);
        }}
        onPointerUp={event => finishDrag(event.pointerId)}
        onLostPointerCapture={event => finishDrag(event.pointerId)}
        onDoubleClick={() => { if (!moved.current) save(defaultPercent); }}
        onKeyDown={event => {
          let next: number;
          switch (event.key) {
            case "ArrowLeft": next = screenPercent - 1; break;
            case "ArrowRight": next = screenPercent + 1; break;
            case "Home": next = minPercent; break;
            case "End": next = maxPercent; break;
            default: return;
          }
          event.preventDefault();
          save(next);
        }}
      />
    </div>
  );
}
