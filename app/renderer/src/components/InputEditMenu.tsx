import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { inputEditActions, type InputEditMenuRequest } from "../../../shared/input-edit-menu";
import { uiText } from "../lib/i18n";
import { ContextMenu, type ContextMenuData } from "./ContextMenu";

function inputFocus() {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) ||
      !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field.isContentEditable)) return;
  const input = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field : undefined;
  const start = input?.selectionStart, end = input?.selectionEnd, direction = input?.selectionDirection;
  const selection = !input ? window.getSelection() : undefined;
  const range = selection?.rangeCount && field.contains(selection.getRangeAt(0).commonAncestorContainer) ? selection.getRangeAt(0).cloneRange() : undefined;
  return () => {
    if (!field.isConnected) return false;
    field.focus({ preventScroll: true });
    if (document.activeElement !== field) return false;
    if (input && start != null && end != null && (input.selectionStart !== start || input.selectionEnd !== end))
      input.setSelectionRange(start, end, direction ?? undefined);
    if (range && selection && field.contains(range.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return true;
  };
}

/** Renderer owns layout/keyboard, but copy/paste/undo remain Chromium commands in the original field. */
export function InputEditMenu() {
  const [menu, show] = useState<ContextMenuData | null>(null);
  const current = useRef<{ id: string; restore: () => boolean } | undefined>(undefined);
  const api = window.electronAPI?.win;
  const close = useCallback((reason?: "select" | "escape") => {
    const selected = current.current;
    current.current = undefined;
    show(null);
    if (!selected || reason === "select") return;
    if (reason === "escape") selected.restore();
    void api?.inputEditAction?.(selected.id).catch(() => {});
  }, [api]);
  useEffect(() => {
    return api?.onInputEditMenu?.((request: InputEditMenuRequest) => {
      const restore = inputFocus() ?? current.current?.restore;
      if (!restore) {
        close();
        void api?.inputEditAction?.(request.id).catch(() => {});
        return;
      }
      current.current = { id: request.id, restore };
      show({
        x: request.x, y: request.y,
        items: inputEditActions.map(action => ({
          id: action, label: uiText("inputEdit." + action), disabled: !request.items[action],
          separatorBefore: action === "cut" || action === "selectAll",
          onClick: () => { if (restore()) void api?.inputEditAction?.(request.id, action).catch(() => {}); },
        })),
      });
    });
  }, [api, close]);
  return createPortal(<ContextMenu menu={menu} keyboard borderless ownsEscape onClose={close} />, document.body);
}
