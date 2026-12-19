import { randomUUID } from "node:crypto";
import type { BrowserWindow } from "electron";
import { inputEditActions, type InputEditAction, type InputEditMenuRequest } from "../../shared/input-edit-menu";

/** Keep Chromium's editing commands and undo stack; only the menu surface is app-owned. */
export function installInputEditMenu(window: BrowserWindow): void {
  const contents = window.webContents;
  let active: InputEditMenuRequest | undefined;
  const clear = () => { active = undefined; };
  window.on("blur", clear);
  contents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => { if (isMainFrame && !isInPlace) clear(); });
  contents.on("context-menu", (_event, params) => {
    clear();
    if (!params.isEditable || params.frame !== contents.mainFrame) return;
    const flags = params.editFlags;
    active = { id: randomUUID(), x: params.x, y: params.y,
      items: { undo: flags.canUndo, redo: flags.canRedo, cut: flags.canCut, copy: flags.canCopy,
        paste: flags.canPaste, selectAll: flags.canSelectAll } };
    contents.send("win:input-edit-menu", active);
  });
  contents.ipc.handle("win:input-edit-action", (event, id: unknown, value: unknown) => {
    if (event.senderFrame !== contents.mainFrame || !active || id !== active.id) return false;
    const request = active;
    clear();
    if (!inputEditActions.includes(value as InputEditAction) || !request.items[value as InputEditAction] ||
        window.isDestroyed() || !window.isFocused()) return false;
    contents[value as InputEditAction]();
    return true;
  });
}
