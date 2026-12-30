import { EventEmitter } from "node:events";
import type { BrowserWindow, MenuItemConstructorOptions } from "electron";
import { expect, it, vi } from "vitest";
import { mainUiI18n } from "./ui-language";
import { workspaceMenus } from "../../shared/workspace-menu";
import { installWorkspaceMenu, macApplicationMenu } from "./workspace-menu";

vi.mock("./ui-language", async () => ({
  mainUiI18n: new (await import("node:events")).EventEmitter(),
  t: (key: string) => key,
}));
vi.mock("electron", () => ({
  shell: { openExternal: vi.fn(async () => {}) },
  Menu: { buildFromTemplate: (groups: MenuItemConstructorOptions[]) => ({
    items: groups.map(group => ({
      id: group.id,
      submenu: { items: (group.submenu as MenuItemConstructorOptions[]).map(item => ({
        enabled: true, visible: true, ...item, click: item.click ?? vi.fn(),
      })) },
    })),
  }) },
}));

function workspace() {
  const mainFrame = {};
  const ipc = { handle: vi.fn() };
  const win = Object.assign(new EventEmitter(), {
    webContents: { ipc, mainFrame, send: vi.fn(), isDestroyed: () => false },
    isDestroyed: () => false, isFocused: vi.fn(() => true),
    setMenu: vi.fn(), setMenuBarVisibility: vi.fn(),
  });
  const newWindow = vi.fn();
  installWorkspaceMenu(win as unknown as BrowserWindow, newWindow);
  const run = (id: string, senderFrame = mainFrame) => ipc.handle.mock.calls[0]![1]({ senderFrame }, id);
  const groups = win.setMenu.mock.calls[0]![0].items as Array<{
    id: string; submenu: { items: MenuItemConstructorOptions[] };
  }>;
  return { win, groups, run, newWindow };
}

it("keeps the native command menu and accelerators hidden across language changes", () => {
  const { win, groups, newWindow } = workspace();
  expect(groups.map(group => group.id)).toEqual(["file", "edit", "view", "help"]);
  expect(groups[0]!.submenu.items[0]).toMatchObject({ accelerator: "Ctrl+N", click: newWindow });
  expect(workspaceMenus[0].commands.find(item => item.id === "close")).toMatchObject({ shortcut: "Alt+F4" });
  expect(workspaceMenus[0].commands.find(item => item.id === "quit")).not.toHaveProperty("shortcut");
  expect(groups[1]!.submenu.items).toContainEqual(expect.objectContaining({ role: "paste" }));
  expect(groups[2]!.submenu.items).toContainEqual(expect.objectContaining({ role: "togglefullscreen" }));
  expect(groups[3]!.submenu.items.flatMap(item => item.id ?? [])).toEqual(["handbook", "feedback", "checkUpdates", "about"]);
  mainUiI18n.emit("languageChanged", "en");
  expect(win.setMenuBarVisibility.mock.calls).toEqual([[false], [false]]);
  win.emit("closed");
  mainUiI18n.emit("languageChanged", "zh-CN");
  expect(win.setMenu).toHaveBeenCalledTimes(2);
});

it("executes only listed commands from the focused main frame and targets its own About dialog", () => {
  const { win, groups, run, newWindow } = workspace();
  run("newWindow", {});
  win.isFocused.mockReturnValueOnce(false);
  run("newWindow");
  run("unlisted");
  expect(newWindow).not.toHaveBeenCalled();
  run("newWindow");
  expect(newWindow).toHaveBeenCalledOnce();
  run("paste");
  expect(groups[1]!.submenu.items.find(item => item.role === "paste")?.click).toHaveBeenCalledOnce();
  run("settings");
  run("about");
  run("checkUpdates");
  expect(win.webContents.send.mock.calls).toEqual([["win:show-settings"], ["win:show-about", false], ["win:show-about", true]]);
  win.emit("closed");
});

it("keeps Mac application actions separate from window and help commands", () => {
  const open = vi.fn();
  const groups = macApplicationMenu(vi.fn(), open);
  expect(groups.map(group => group.label)).toEqual([
    "EasyMint", "menu.file", "menu.edit", "menu.view", "menu.window", "menu.help",
  ]);
  const items = (index: number) => groups[index]!.submenu as MenuItemConstructorOptions[];
  const settings = items(0).find(item => item.accelerator === "Cmd+,");
  expect(settings?.click).toBeDefined();
  (settings!.click as () => void)();
  expect(open).toHaveBeenCalledWith("settings");
  expect(items(0).map(item => item.role)).toEqual(expect.arrayContaining(["hide", "hideOthers", "unhide", "quit"]));
  expect(items(1)).toContainEqual({ role: "close" });
  expect(items(3)).toContainEqual({ role: "togglefullscreen", accelerator: "Control+Command+F" });
  expect(groups[4]?.role).toBe("window");
  expect(items(4).map(item => item.role)).toEqual(expect.arrayContaining(["minimize", "zoom", "front"]));
  expect(items(5).map(item => item.id)).toEqual(["handbook", "feedback"]);
});

it("binds Windows shortcuts and opens only the fixed help destinations", async () => {
  const { shell } = await import("electron");
  const { win, groups, run } = workspace();
  expect(groups[0]!.submenu.items.find(item => item.id === "settings")?.accelerator).toBe("Ctrl+,");
  expect(groups[3]!.submenu.items[0]?.accelerator).toBe("F1");
  run("handbook", {});
  run("feedback");
  run("handbook");
  expect(vi.mocked(shell.openExternal).mock.calls).toEqual([
    ["https://github.com/tianemon/EasyMint/issues"],
    ["https://github.com/tianemon/EasyMint/blob/main/resources/prompts/easymint-handbook/index.md"],
  ]);
  win.emit("closed");
});
