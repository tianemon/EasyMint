// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MintBotLauncher } from "./MintBot";
import { MintBotLayoutControls } from "./settings/MintBotLayoutControls";

const open = vi.fn(async () => {});
let host: HTMLElement, root: Root, button: HTMLButtonElement;
const positionKey = "em.mintbot.launcher.position";
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Image", class { decode = async () => {}; });
  const persisted = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => persisted.get(key) ?? null,
    setItem: (key: string, value: string) => persisted.set(key, value),
    removeItem: (key: string) => persisted.delete(key),
  });
  open.mockClear();
  vi.stubGlobal("electronAPI", { mintBot: {
    availability: async () => ({enabled:true}), profile: async () => ({name:"MiBo",style:"maid"}),
    unread: async () => 0, onChange: () => () => {}, open,
  } });
  host = document.createElement("main"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(createElement(Fragment, null, createElement(MintBotLauncher, {}), createElement(MintBotLayoutControls, {}))));
  button = host.querySelector<HTMLButtonElement>(".mintbot-launcher")!;
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(new DOMRect(400, 300, 120, 120));
  vi.spyOn(button.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(2, 32, 960, 640));
  let captured: number | null = null;
  Object.assign(button, {setPointerCapture: (id: number) => {captured = id;},
    hasPointerCapture: (id: number) => captured === id, releasePointerCapture: () => {captured = null;}});
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

function pointer(type: string, x: number, y: number, target: HTMLElement = button) {
  return act(async () => { target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, isPrimary: true, pointerId: 1, pointerType: "mouse", button: 0,
    buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1, clientX: x, clientY: y,
  })); });
}
const click = (detail = 1) => act(async () => { button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail })); });

it("opens on a tap, saves a single bounded placement on drop, and discards a cancelled drag", async () => {
  await pointer("pointerdown", 420, 320); await pointer("pointerup", 422, 320); await click();
  expect(open).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(positionKey)).toBeNull();
  await pointer("pointerdown", 420, 320); await pointer("pointermove", -150, -100);
  expect(button.dataset.dragging).toBe("true");
  expect(localStorage.getItem(positionKey)).toBeNull();
  await pointer("pointerup", -150, -100, document.body); await click();
  expect(JSON.parse(localStorage.getItem(positionKey)!)).toEqual({x:0,y:0});
  expect(open).toHaveBeenCalledTimes(1);
  await pointer("pointerdown", 420, 320); await pointer("pointermove", 900, 700); await pointer("pointercancel", 900, 700);
  expect(button.style.left).toBe("0%"); expect(button.dataset.dragging).toBeUndefined();
  await click(0);
  expect(open).toHaveBeenCalledTimes(2);
});

it("applies size and placement independently across mounted controls and external storage updates", async () => {
  const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
  const reset = [...host.querySelectorAll("button")].find(el => el.textContent === "回到右下角")!;
  const avatar = button.querySelector<HTMLElement>(".mibo-sprite")!;
  const resize = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, value);
    slider.dispatchEvent(new Event("input", {bubbles:true}));
  });
  expect(host.textContent).not.toContain("px");
  localStorage.setItem(positionKey, JSON.stringify({x:.25, y:.75}));
  await act(async () => { window.dispatchEvent(new StorageEvent("storage", {key:positionKey})); });
  expect(button.style.left).toBe("25%"); expect(button.style.top).toBe("75%");
  await resize("104");
  expect(avatar.style.height).toBe("104px");
  expect(button.style.top).toBe("75%");
  await resize(slider.max);
  expect(avatar.style.height).toBe("160px");
  await act(async () => reset.click());
  expect(button.style.left).toBe("");
  expect(localStorage.getItem(positionKey)).toBeNull(); expect(avatar.style.height).toBe("160px");
  await resize(slider.min);
  expect(avatar.style.height).toBe("64px");
});

it("keeps the last dragged position if a release outside the window is first observed as a hover", async () => {
  await pointer("pointerdown", 420, 320);
  await pointer("pointermove", -40, -40, document.body);
  expect(localStorage.getItem(positionKey)).toBeNull();
  await act(async () => { document.body.dispatchEvent(new PointerEvent("pointermove", {
    bubbles: true, pointerId: 1, pointerType: "mouse", buttons: 0, clientX: 800, clientY: 700,
  })); });
  expect(JSON.parse(localStorage.getItem(positionKey)!)).toEqual({x:0,y:0});
  expect(button.style.left).toBe("0%"); expect(button.dataset.dragging).toBeUndefined();
});


it("hides only the artwork, keeps the monogram clickable and restores the saved position", async () => {
  localStorage.setItem(positionKey, JSON.stringify({x:.25,y:.75}));
  await act(async () => { window.dispatchEvent(new StorageEvent("storage", {key:positionKey})); });
  const menu = () => act(async () => { button.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:30,clientY:40})); });
  const items = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  await menu();
  expect(items().map(el=>el.textContent)).toEqual(["设置","隐藏"]);
  await act(async () => items()[1]!.click());
  expect(button.querySelector(".mintbot-monogram")?.textContent).toBe("MiBo");
  expect(button.querySelector(".mibo-sprite")).toBeNull();
  expect(button.style.left).toBe("");
  await click(); expect(open).toHaveBeenCalledOnce();
  await act(async () => { button.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key:"F10",shiftKey:true})); });
  expect(items().map(el=>el.textContent)).toEqual(["设置","显示形象"]);
  await act(async () => items()[1]!.click());
  expect(button.querySelector(".mibo-sprite")).not.toBeNull();
  expect(button.style.left).toBe("25%"); expect(button.style.top).toBe("75%");
});
