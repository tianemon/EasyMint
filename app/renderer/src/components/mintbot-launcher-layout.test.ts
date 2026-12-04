// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MintBotProfile } from "@shared/mintbot";
import { MintBotLauncher } from "./MintBot";
import { MintBotLayoutControls } from "./settings/MintBotLayoutControls";

const open = vi.fn(async () => {});
let host: HTMLElement, root: Root, button: HTMLButtonElement;
let notifyProfileChange: () => void;
let profile: Pick<MintBotProfile, "name" | "style">;
let unread: number;
const sizeKey = "em.mintbot.launcher.size";
const positionKey = "em.mintbot.launcher.position";
const companion = () => document.querySelector<HTMLButtonElement>(".mintbot-floating-companion");
const updateStorage = (key: string, value: string) => act(async () => {
  localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent("storage", {key}));
});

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
  profile = { name: "MiBo", style: "maid" };
  unread = 0;
  vi.stubGlobal("electronAPI", { mintBot: {
    availability: async () => ({enabled:true}), profile: async () => profile,
    unread: async () => unread, onChange: (listener: () => void) => { notifyProfileChange = listener; return () => {}; }, open,
  } });
  host = document.createElement("aside"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(createElement(Fragment, null,
    createElement(MintBotLauncher, { sessionId: "current-session" }), createElement(MintBotLayoutControls, {}))));
  button = host.querySelector<HTMLButtonElement>(".mintbot-launcher")!;
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it("opens MiBo for the current session when the sidebar label is clicked", async () => {
  const label = button.querySelector<HTMLElement>(".sb-action-label")!;
  expect(label.textContent).toBe("MiBo");
  expect(button.querySelector<HTMLElement>(".mintbot-avatar")?.style.backgroundImage).toMatch(/mibo-idle\.png/);
  await act(async () => label.click());
  expect(open).toHaveBeenCalledExactlyOnceWith("current-session");
  await act(async () => companion()!.click());
  expect(open).toHaveBeenNthCalledWith(2, "current-session");
});

it("restores the floating size from a saved sidebar size and keeps the sidebar portrait fixed", async () => {
  const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
  const avatar = companion()!.querySelector<HTMLElement>(".mibo-sprite")!;
  const resize = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, value);
    slider.dispatchEvent(new Event("input", {bubbles:true}));
  });
  await updateStorage(sizeKey, "30");
  expect(slider.value).toBe("144");
  expect(avatar.style.height).toBe("144px");
  await resize(slider.min);
  expect(avatar.style.height).toBe("64px");
  expect(button.querySelector<HTMLElement>(".mintbot-avatar")?.style.height).toBe("24px");
  expect(localStorage.getItem(sizeKey)).toBe("64");
});

it("refreshes the configured nickname and artwork alongside unread updates", async () => {
  profile = { name: "小薄荷", style: "energy" };
  unread = 105;
  await act(async () => notifyProfileChange());
  expect(button.querySelector(".sb-action-label")?.textContent).toBe("小薄荷");
  expect(button.querySelector<HTMLElement>(".mintbot-avatar")?.style.backgroundImage).toMatch(/energy-idle\.png/);
  expect(companion()!.querySelector<HTMLElement>(".mibo-sprite")?.style.backgroundImage).toMatch(/energy-(idle|atlas)\.png/);
  expect(button.querySelector(".mintbot-unread")?.textContent).toBe("99+");
  expect(button.getAttribute("aria-label")).toContain("105");
  unread = 0;
  await act(async () => notifyProfileChange());
  expect(button.querySelector(".mintbot-unread")).toBeNull();
  expect(button.getAttribute("aria-label")).toBe("小薄荷");
});

it("hides the whole floating entry and restores it from settings with its previous position", async () => {
  const items = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  await updateStorage(positionKey, '{"x":0.25,"y":0.75}');
  expect(companion()?.style.left).toBe("25%");
  await act(async () => companion()!.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:30,clientY:40})));
  expect(items().map(el=>el.textContent)).toEqual(["隐藏","设置"]);
  await act(async () => items()[0]!.click());
  expect(companion()).toBeNull();
  expect(document.querySelector(".mintbot-dock")).toBeNull();
  expect(button.querySelector(".sb-action-label")?.textContent).toBe("MiBo");
  expect(button.querySelector(".mintbot-avatar")).not.toBeNull();
  await act(async () => button.click());
  expect(open).toHaveBeenCalledOnce();
  await act(async () => { button.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key:"F10",shiftKey:true})); });
  expect(items().map(el=>el.textContent)).toEqual(["设置"]);
  await act(async () => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  expect(companion()?.style.left).toBe("25%");
  expect(companion()?.style.top).toBe("75%");
});
