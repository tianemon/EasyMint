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
const companion = () => document.querySelector<HTMLButtonElement>(".mintbot-floating-companion");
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
  expect(button.querySelector<HTMLElement>(".mintbot-launcher-portrait")?.style.maskImage).toMatch("/mibo-line-avatars/maid.svg");
  await act(async () => label.click());
  expect(open).toHaveBeenCalledExactlyOnceWith("current-session");
  expect(companion()).toBeNull();
});

it("refreshes the configured nickname and artwork alongside unread updates", async () => {
  localStorage.setItem("em.mintbot.launcher.style","catgirl"); // formerly masked the host forever
  profile = { name: "小薄荷", style: "energy" };
  unread = 105;
  await act(async () => notifyProfileChange());
  expect(button.querySelector(".sb-action-label")?.textContent).toBe("小薄荷");
  expect(button.querySelector<HTMLElement>(".mintbot-launcher-portrait")?.style.maskImage).toMatch("/mibo-line-avatars/energy.svg");
  expect(companion()).toBeNull();
  expect(button.querySelector(".mintbot-unread")?.textContent).toBe("99+");
  expect(button.getAttribute("aria-label")).toContain("105");
  unread = 0;
  await act(async () => notifyProfileChange());
  expect(button.querySelector(".mintbot-unread")).toBeNull();
  expect(button.getAttribute("aria-label")).toBe("小薄荷");
});

it("keeps the sidebar menu and never recreates the removed overlay from legacy coordinates", async () => {
  localStorage.setItem("em.mintbot.launcher.position",'{"x":0.25,"y":0.75}');
  await act(async () => button.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,key:"F10",shiftKey:true})));
  const items=host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
  expect([...items].map(el=>el.textContent)).toEqual(["设置"]);
  await act(async()=>items[0]!.click());
  expect(open).toHaveBeenCalledWith("current-session",true);
  expect(document.querySelector(".mintbot-dock")).toBeNull();
  expect(host.querySelector("input[type=range]")).toBeNull();
});

it("coalesces changes while launcher reads are in flight and refreshes the final state", async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const read = vi.spyOn(window.electronAPI.mintBot, "profile").mockImplementationOnce(async () => {
    await pending;
    return { ...profile, name: "obsolete" } as MintBotProfile;
  });
  await act(async () => { notifyProfileChange(); });
  await act(async () => { for (let i = 0; i < 20; i++) notifyProfileChange(); });
  expect(read).toHaveBeenCalledTimes(1);
  profile = { name: "最新", style: "maid" };
  await act(async () => { release(); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(button.querySelector(".sb-action-label")?.textContent).toBe("最新");
});
