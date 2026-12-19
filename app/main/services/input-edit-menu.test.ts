import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";
import { inputEditActions, type InputEditMenuRequest } from "../../shared/input-edit-menu";
import { installInputEditMenu } from "./input-edit-menu";

function fixture() {
  type Action = (event: {senderFrame:unknown}, id: unknown, value?: unknown) => boolean;
  let action!: Action;
  const frame = {};
  const ipc = { handle: vi.fn((_channel: string, fn: Action) => { action = fn; }) };
  const commands = Object.fromEntries(inputEditActions.map(key => [key, vi.fn()]));
  const web = Object.assign(new EventEmitter(), { mainFrame: frame, ipc, send: vi.fn(), ...commands });
  const win = Object.assign(new EventEmitter(), { webContents: web, isFocused: vi.fn(() => true), isDestroyed: () => false });
  installInputEditMenu(win as unknown as BrowserWindow);
  const open = (params?: Record<string, unknown>) => {
    web.emit("context-menu", {}, { isEditable: true, frame, x: 12, y: 18, selectionText: "do not send",
      editFlags: { canUndo: true, canRedo: false, canPaste: true, canCopy: true, canCut: true, canSelectAll: true }, ...params });
    return web.send.mock.calls.at(-1)?.[1] as InputEditMenuRequest;
  };
  return { open, win, web, run: (id: unknown, value?: unknown, senderFrame: unknown = frame) => action({ senderFrame }, id, value), commands };
}

it("opens an app menu from the editable main frame without copying selection data into IPC", () => {
  const f = fixture();
  f.open({ isEditable: false }); f.open({ frame: {} });
  expect(f.web.send).not.toHaveBeenCalled();
  const menu = f.open();
  expect(menu).toEqual({ id: expect.any(String), x: 12, y: 18,
    items: { undo: true, redo: false, paste: true, copy: true, cut: true, selectAll: true } });
  expect(f.web.send).toHaveBeenCalledWith("win:input-edit-menu", menu);
});

it("dispatches exactly one enabled Chromium edit command to its original workspace", () => {
  const f = fixture();
  const menu = f.open();
  expect(f.run(menu.id, "paste", {})).toBe(false);
  expect(f.run(menu.id, "paste")).toBe(true);
  expect(f.commands.paste).toHaveBeenCalledOnce();
  expect(f.run(menu.id, "undo")).toBe(false);
  expect(f.run(f.open().id, "redo")).toBe(false);
  expect(f.run(f.open().id, "constructor")).toBe(false);
  expect(f.commands.redo).not.toHaveBeenCalled();
});

it("disarms an abandoned menu on dismiss, focus loss, reload, or a new menu", () => {
  const f = fixture();
  const first = f.open(), second = f.open();
  expect(f.run(first.id, "cut")).toBe(false);
  f.run(second.id);
  expect(f.run(second.id, "cut")).toBe(false);
  const blurred = f.open(); f.win.emit("blur");
  expect(f.run(blurred.id, "cut")).toBe(false);
  const navigated = f.open(); f.web.emit("did-start-navigation", {}, "file:///next", false, true);
  expect(f.run(navigated.id, "cut")).toBe(false);
  expect(f.commands.cut).not.toHaveBeenCalled();
});
