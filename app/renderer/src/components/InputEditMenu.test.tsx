// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InputEditMenuRequest } from "../../../shared/input-edit-menu";
import { InputEditMenu } from "./InputEditMenu";
import { Modal } from "./ui/Modal";

let frame: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let onMenu!: (request: InputEditMenuRequest) => void;
const action = vi.fn(async (_id: string, _action?: string) => true);
const cancelModal = vi.fn();
const request = { id: "menu", x: 16, y: 22,
  items: { undo: false, redo: false, cut: true, copy: true, paste: true, selectAll: true } };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { win: { onInputEditMenu: (handler: typeof onMenu) => { onMenu = handler; return () => {}; },
    inputEditAction: action } });
  frame = document.createElement("div");
  document.body.append(frame);
  root = createRoot(frame);
  action.mockClear(); cancelModal.mockClear();
});
afterEach(() => { act(() => root.unmount()); frame.remove(); vi.unstubAllGlobals(); });

function open() {
  act(() => root.render(<><Modal onClose={cancelModal}><textarea defaultValue="abcde" /></Modal><InputEditMenu /></>));
  const field = document.querySelector("textarea")!;
  field.focus();
  field.setSelectionRange(1, 4);
  act(() => onMenu(request));
  return { field, buttons: [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')] };
}
it("never runs disabled editing actions, and restores the original input and selection for the chosen command", () => {
  const { field, buttons } = open();
  expect(buttons).toHaveLength(6);
  expect(buttons[0]!.getAttribute("aria-disabled")).toBe("true");
  act(() => buttons[0]!.click());
  expect(action).not.toHaveBeenCalled();
  act(() => buttons[3]!.click());
  expect(action).toHaveBeenCalledExactlyOnceWith("menu", "copy");
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([1, 4]);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("lets the keyboard reach edit items and closes only the top menu on Escape", () => {
  const { field, buttons } = open();
  expect(document.activeElement).toBe(buttons[0]);
  act(() => buttons[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })));
  expect(document.activeElement).toBe(buttons[5]);
  act(() => buttons[5]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
  expect(cancelModal).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field);
  expect(action).toHaveBeenCalledExactlyOnceWith("menu");
  expect(document.querySelector('[role="menu"]')).toBeNull();
});
