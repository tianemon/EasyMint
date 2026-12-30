import { Menu, shell, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import { workspaceMenus, type WorkspaceCommand } from "../../shared/workspace-menu";
import { mainUiI18n, t } from "./ui-language";


export type WorkspacePanel = "settings" | "about" | "checkUpdates";

export function showWorkspacePanel(win: BrowserWindow, panel: WorkspacePanel) {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return;
  if (panel === "settings") win.webContents.send("win:show-settings");
  else win.webContents.send("win:show-about", panel === "checkUpdates");
}

const helpLinks = {
  handbook: "https://github.com/tianemon/EasyMint/blob/main/resources/prompts/easymint-handbook/index.md",
  feedback: "https://github.com/tianemon/EasyMint/issues",
};

function helpItem(id: keyof typeof helpLinks): MenuItemConstructorOptions {
  return {
    id, label: t(id === "handbook" ? "menu.handbook" : "menu.feedback"),
    click: () => { void shell.openExternal(helpLinks[id]).catch(error => console.error("[menu]", error)); },
  };
}

export function macApplicationMenu(newWindow: () => void, open: (panel: WorkspacePanel) => void): MenuItemConstructorOptions[] {
  const separator = { type: "separator" } as const;
  return [
    { label: "EasyMint", submenu: [
      { label: t("menu.about"), click: () => open("about") },
      { label: t("about.checkUpdates"), click: () => open("checkUpdates") },
      separator,
      { label: t("menu.settings"), accelerator: "Cmd+,", click: () => open("settings") },
      separator, { role: "services" }, separator,
      { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, separator, { role: "quit" },
    ] },
    { label: t("menu.file"), submenu: [
      { label: t("menu.newWindow"), accelerator: "Cmd+N", click: newWindow },
      separator, { role: "close" },
    ] },
    { label: t("menu.edit"), submenu: [
      { role: "undo" }, { role: "redo" }, separator, { role: "cut" }, { role: "copy" },
      { role: "paste" }, { role: "pasteAndMatchStyle" }, { role: "delete" }, { role: "selectAll" },
    ] },
    { label: t("menu.view"), submenu: [
      { role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, separator,
      { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, separator,
      { role: "togglefullscreen", accelerator: "Control+Command+F" },
    ] },
    { label: t("menu.window"), role: "window", submenu: [
      { role: "minimize" }, { role: "zoom" }, separator, { role: "front" },
    ] },
    { label: t("menu.help"), role: "help", submenu: [helpItem("handbook"), helpItem("feedback")] },
  ];
}

function buildWorkspaceMenu(win: BrowserWindow, newWindow: () => void) {
  function command({ id, label }: WorkspaceCommand): MenuItemConstructorOptions {
    const item = { id, label: t(label) };
    if (id === "newWindow") return { ...item, accelerator: "Ctrl+N", click: newWindow };
    if (id === "handbook") return { ...helpItem(id), accelerator: "F1" };
    if (id === "feedback") return helpItem(id);
    if (id === "settings" || id === "about" || id === "checkUpdates") {
      return { ...item, accelerator: id === "settings" ? "Ctrl+," : undefined, click: () => showWorkspacePanel(win, id) };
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
