// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "../../lib/i18n";
import { WindowCloseNoticeSetting } from "./WindowCloseNoticeSetting";

const original = window.electronAPI;
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
let disk: boolean | undefined, notify: ((next: boolean) => void) | undefined;
const get = vi.fn(async () => ({ closeToTrayNoticeDismissed: disk }));
const set = vi.fn(async (key: string, next: boolean) => {
  expect(key).toBe("closeToTrayNoticeDismissed");
  disk = next;
  notify?.(next);
});
const mount = () => act(async () => root.render(<WindowCloseNoticeSetting />));
const choice = (value: string) => host.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;

beforeEach(() => {
  disk = undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  Object.assign(window, {electronAPI: {settings: {get, set, onCloseToTrayNoticeChanged: (fn: typeof notify) => {
    notify = fn; return () => { notify = undefined; };
  }}}});
});

afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  Object.assign(window, {electronAPI: original}); vi.clearAllMocks(); vi.unstubAllGlobals();
});

it("offers both options before any dismissal, and changes the native persistence key in either direction", async () => {
  await mount();
  expect(host.querySelectorAll('input[type="radio"]')).toHaveLength(2);
  expect(choice("on").checked).toBe(true);
  await act(async () => choice("off").click());
  expect(set).toHaveBeenLastCalledWith("closeToTrayNoticeDismissed", true);
  expect(choice("off").checked).toBe(true);
  await act(async () => choice("on").click());
  expect(set).toHaveBeenLastCalledWith("closeToTrayNoticeDismissed", false);
  expect(choice("on").checked).toBe(true);
});

it("immediately reflects a native dismissal and does not replace it with a late settings snapshot", async () => {
  let resolve!: (settings: { closeToTrayNoticeDismissed: boolean }) => void;
  get.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  await mount();
  await act(async () => notify!(true));
  await act(async () => resolve({closeToTrayNoticeDismissed:false}));
  expect(choice("off").checked).toBe(true); expect(choice("on").disabled).toBe(false);
  expect(set).not.toHaveBeenCalled();
});

it("lets a previously dismissed user turn it back on; save failure leaves the saved selection intact", async () => {
  disk = true; await mount();
  expect(choice("off").checked).toBe(true);
  set.mockRejectedValueOnce(new Error("write failed"));
  await act(async () => choice("on").click());
  expect(choice("off").checked).toBe(true); expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => choice("on").click());
  expect(choice("on").checked).toBe(true); expect(host.querySelector('[role="alert"]')).toBeNull();
});
