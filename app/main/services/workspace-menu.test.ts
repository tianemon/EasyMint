import { EventEmitter } from "node:events";
import type { BrowserWindow, MenuItemConstructorOptions } from "electron";
import { expect, it, vi } from "vitest";
import { mainUiI18n } from "./ui-language";
import { workspaceMenus } from "../../shared/workspace-menu";
import { installWorkspaceMenu } from "./workspace-menu";

vi.mock("./ui-language", async () => ({
  mainUiI18n: new (await import("node:events")).EventEmitter(),
  t: (key: string) => key,
}));
vi.mock("electron", () => ({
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
  expect(groups[3]!.submenu.items.map(item => item.id)).toEqual(["checkUpdates", "about"]);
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
  run("about");
  run("checkUpdates");
  expect(win.webContents.send.mock.calls).toEqual([["win:show-about", false], ["win:show-about", true]]);
  win.emit("closed");
});
