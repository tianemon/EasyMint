export const workspaceMenus = [
  {
    id: "file", label: "menu.file",
    commands: [
      { id: "newWindow", label: "menu.newWindow", shortcut: "Ctrl+N" },
      { id: "settings", label: "menu.settings", shortcut: "Ctrl+," },
      { id: "close", label: "menu.closeWindow", shortcut: "Alt+F4", separatorBefore: true },
      { id: "quit", label: "tray.quit" },
    ],
  },
  {
    id: "edit", label: "menu.edit",
    commands: [
      { id: "undo", label: "inputEdit.undo", shortcut: "Ctrl+Z" },
      { id: "redo", label: "inputEdit.redo", shortcut: "Ctrl+Y" },
      { id: "cut", label: "inputEdit.cut", shortcut: "Ctrl+X", separatorBefore: true },
      { id: "copy", label: "inputEdit.copy", shortcut: "Ctrl+C" },
      { id: "paste", label: "inputEdit.paste", shortcut: "Ctrl+V" },
      { id: "delete", label: "menu.delete", shortcut: "Del" },
      { id: "selectAll", label: "inputEdit.selectAll", shortcut: "Ctrl+A", separatorBefore: true },
    ],
  },
  {
    id: "view", label: "menu.windowsView",
    commands: [
      { id: "reload", label: "menu.reload", shortcut: "Ctrl+R" },
      { id: "forceReload", label: "menu.forceReload", shortcut: "Ctrl+Shift+R" },
      { id: "toggleDevTools", label: "menu.toggleDevTools", shortcut: "Ctrl+Shift+I" },
      { id: "resetZoom", label: "menu.resetZoom", shortcut: "Ctrl+0", separatorBefore: true },
      { id: "zoomIn", label: "menu.zoomIn", shortcut: "Ctrl++" },
      { id: "zoomOut", label: "menu.zoomOut", shortcut: "Ctrl+-" },
      { id: "togglefullscreen", label: "menu.toggleFullscreen", shortcut: "F11", separatorBefore: true },
    ],
  },
  {
    id: "help", label: "menu.help",
    commands: [
      { id: "handbook", label: "menu.handbook", shortcut: "F1" },
      { id: "feedback", label: "menu.feedback" },
      { id: "checkUpdates", label: "about.checkUpdates", separatorBefore: true },
      { id: "about", label: "menu.about" },
    ],
  },
] as const;

export type WorkspaceCommand = typeof workspaceMenus[number]["commands"][number];
export type WorkspaceCommandId = WorkspaceCommand["id"];
