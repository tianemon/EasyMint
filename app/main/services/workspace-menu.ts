import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import { workspaceMenus, type WorkspaceCommand } from "../../shared/workspace-menu";
import { mainUiI18n, t } from "./ui-language";


export function showWorkspaceAbout(win: BrowserWindow, checkUpdates: boolean) {
  if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send("win:show-about", checkUpdates);
}

function buildWorkspaceMenu(win: BrowserWindow, newWindow: () => void) {
  function command({ id, label }: WorkspaceCommand): MenuItemConstructorOptions {
    const item = { id, label: t(label) };
    if (id === "newWindow") return { ...item, accelerator: "Ctrl+N", click: newWindow };
    if (id === "about" || id === "checkUpdates") {
      return { ...item, click: () => showWorkspaceAbout(win, id === "checkUpdates") };
    }
    return { ...item, role: id };
  }

  return Menu.buildFromTemplate(workspaceMenus.map(({ id, label, commands }) => ({
    id, label: t(label),
    submenu: commands.flatMap((entry: WorkspaceCommand): MenuItemConstructorOptions[] => {
      const item = command(entry);
      return "separatorBefore" in entry ? [{ type: "separator" }, item] : [item];
    }),
  })));
}

/** The hidden menu owns native role commands and accelerators. Only its labelled
 * children can be invoked by the focused workspace's custom Windows menu. */
export function installWorkspaceMenu(win: BrowserWindow, newWindow: () => void) {
  const contents = win.webContents;
  let menu: Menu;
  const refresh = () => {
    menu = buildWorkspaceMenu(win, newWindow);
    win.setMenu(menu);
    win.setMenuBarVisibility(false);
  };
  refresh();
  mainUiI18n.on("languageChanged", refresh);
  win.once("closed", () => mainUiI18n.off("languageChanged", refresh));

  contents.ipc.handle("win:workspace-command", (event, id: unknown) => {
    if (win.isDestroyed() || !win.isFocused() || event.senderFrame !== contents.mainFrame || typeof id !== "string") return;
    const item = menu.items.flatMap(group => group.submenu?.items ?? []).find(entry => entry.id === id);
    if (item?.enabled && item.visible && item.type !== "separator") item.click({}, win, contents);
  });
}
