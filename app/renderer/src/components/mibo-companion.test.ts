// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MintBotCompanionState, MintBotStyle } from "@shared/mintbot";
import { petAvatars } from "@shared/mibo-pet";
import { MiBoAvatar, MiBoPreview } from "./MiBoAvatar";
import { MintBotSetup } from "./MintBotSetup";
import { MiBoSettingsPageContent, MintBotSettings } from "./settings/MintBotSettings";
import { uiText } from "../lib/i18n";
import { MintBotLauncher } from "./MintBot";
import { avatarFixture } from "./settings/mibo-avatar-fixture.test-helper";

const mount = vi.hoisted(() => vi.fn((el: HTMLElement, avatar: string) => {
  const canvas = document.createElement("canvas");
  canvas.dataset.rig = avatar;
  el.append(canvas);
  return Object.assign(vi.fn(() => canvas.remove()), {update: vi.fn()});
}));
vi.mock("../pet/preview", () => ({mountPetPreview: mount}));

let host: HTMLDivElement, root: Root;
const saveAppearance = vi.fn(async (style:MintBotStyle) => style);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal("electronAPI", {mintBot: {
    availability: async () => ({enabled:true}), profile:async()=>({name:"MiBo",style:"teacher"}),
    onChange:()=>()=>{}, saveAppearance,
  }});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("loads the setup model and releases it when the screen closes",async()=>{
  await act(async()=>root.render(createElement(MintBotSetup,{offline:true,style:"energy"})));
  await vi.dynamicImportSettled();
  expect(host.querySelector(".mintbot-setup-figure canvas")?.getAttribute("data-rig")).toBe("energy");
  expect(host.querySelector("img")).toBeNull();
  await act(async()=>root.render(null));
  expect(mount.mock.results[0]?.value).toHaveBeenCalledOnce();
});

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const pick = (name: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === uiText(name))!;
const option = (id: string) => dialog().querySelector<HTMLButtonElement>('.mintbot-appearance-grid [data-avatar="'+id+'"]')!.closest("button")!;
const choose = async (key:string, scope?:ParentNode) => act(async()=>pick(key,scope).click());

it("previews the six editable appearances, but requires explicit use and confirms the active shape after reopening the settings page",async()=>{
  let style:MintBotStyle="catgirl-nap";
  let notify:()=>void=()=>{};
  const api=window.electronAPI.mintBot;
  const fixture=avatarFixture();
  await fixture.desktopCompanion.set({enabled:true});
  Object.assign(window.electronAPI,{platform:"darwin"});
  Object.assign(api,{
    ...fixture,
    profile:async()=>({name:"MiBo",style}),
    availability:async()=>({enabled:true,link:{state:"connected",instanceId:"host",access:{manage:true}}}),
    personaSettings:async()=>({bases:{catgirl:"猫娘基础气质原文。",energy:"火力基础气质原文。"}}),
    onChange:(fn:()=>void)=>{notify=fn;return()=>{notify=()=>{}};},
    saveAppearance,
  });
  saveAppearance.mockResolvedValueOnce("catgirl-nap");
  saveAppearance.mockImplementationOnce(async selected=>{style=selected;notify();return selected;});
  const render = () => act(async()=>root.render(createElement(MiBoSettingsPageContent,{section:"desktop",chooseStyle:false})));
  await render();
  await choose("mintbot.appearance",host);
  await vi.dynamicImportSettled();
  expect([...dialog().querySelectorAll(".mintbot-appearance-grid [data-avatar]")].map(el=>el.getAttribute("data-avatar"))).toEqual(petAvatars);
  expect(option("catgirl").textContent).toContain(uiText("mintbot.character.inUse"));
  expect(dialog().textContent).toContain("猫娘基础气质原文。");
  expect(dialog().querySelectorAll("canvas")).toHaveLength(1);
  expect(mount).toHaveBeenCalledExactlyOnceWith(dialog().querySelector(".mintbot-style-preview"),"catgirl");
  await act(async()=>option("energy").click());
  await vi.dynamicImportSettled();
  expect(saveAppearance).not.toHaveBeenCalled();
  expect(option("catgirl").textContent).toContain(uiText("mintbot.character.inUse"));
  expect(dialog().querySelector("canvas")?.getAttribute("data-rig")).toBe("energy");
  expect(dialog().textContent).toContain("火力基础气质原文。");
  await choose("mintbot.character.useAppearance",dialog());
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(uiText("mintbot.character.appearanceUnconfirmed"));
  expect(option("catgirl").textContent).toContain(uiText("mintbot.character.inUse"));
  await choose("mintbot.character.useAppearance",dialog());
  expect(saveAppearance.mock.calls).toEqual([["energy"],["energy"]]);
  expect(option("energy").textContent).toContain(uiText("mintbot.character.inUse"));
  expect(pick("mintbot.character.useAppearance",dialog())).toBeUndefined();
  await act(async()=>root.render(null));
  await render();
  await choose("mintbot.appearance",host);
  expect(option("energy").textContent).toContain(uiText("mintbot.character.inUse"));
  await act(async()=>root.render(createElement(MiBoSettingsPageContent,{section:"general",chooseStyle:false})));
  const profileRow = host.querySelector("#mintbot-settings-name")?.closest(".mintbot-profile-row");
  expect(profileRow?.querySelector(".mintbot-avatar")?.getAttribute("data-avatar")).toBe("maid");
});

it("keeps all desktop controls within the desktop interaction settings, outside general and personalization",async()=>{
  let preferences={enabled:false,size:96,style:"teacher",alwaysOnTop:false,pet3d:true,petModel:false};
  const consumers=new Set<(prefs:typeof preferences)=>void>();
  const set=vi.fn(async patch=>{
    preferences={...preferences,...patch};consumers.forEach(notify=>notify(preferences));
    return preferences;
  });
  Object.assign(window.electronAPI,{platform:"darwin"});
  Object.assign(window.electronAPI.mintBot,{desktopCompanion:{
    get:async()=>preferences,set,onChange:(fn:(prefs:typeof preferences)=>void)=>{consumers.add(fn);return()=>consumers.delete(fn);},
  }});
  await act(async()=>root.render(createElement(MintBotSettings,{profile:{name:"MiBo",style:"teacher"},reachable:true})));
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(0);
  await choose("mintbot.settingsSection.personalization",host);
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(0);
  await choose("mintbot.settingsSection.desktop",host);
  const master=host.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(4);
  expect(master.parentElement?.lastElementChild).toBe(master);
  await act(async()=>master.click());
  expect(set).toHaveBeenCalledExactlyOnceWith({enabled:true});
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(5);
  expect([...host.querySelectorAll('[role="switch"]')].some(el=>el.getAttribute("aria-label")===uiText("mibo.avatar.follow"))).toBe(true);
  expect(host.querySelector(".mintbot-appearance-grid")).toBeNull();
  const pin=[...host.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
    .find(b=>b.getAttribute("aria-label")===uiText("mintbot.companion.onTop"))!;
  expect(pin.parentElement?.lastElementChild).toBe(pin);
  await act(async()=>pin.click());
  expect(set).toHaveBeenLastCalledWith({alwaysOnTop:true});
});

it("renders arbitrarily many message portraits without a renderer or a raw path from the profile",async()=>{
  await act(async()=>root.render(createElement(Fragment,null,...Array.from({length:90},(_,i)=>
    createElement(MiBoAvatar,{key:i,size:32,style:petAvatars[i%petAvatars.length]})))));
  const portraits = [...host.querySelectorAll<HTMLElement>(".mintbot-avatar")];
  expect(portraits).toHaveLength(90);
  expect(new Set(portraits.map(el=>el.style.backgroundImage)).size).toBe(6);
  expect(portraits.every(el=>el.classList.contains("mintbot-color-portrait") && el.style.backgroundImage.includes("/chat/"+(el.dataset.avatar==="catgirl"?"cat":el.dataset.avatar)+".png"))).toBe(true);
  expect(mount).not.toHaveBeenCalled();
});

it("uses the selected SVG for the shared portrait, and follows the desktop character when requested",async()=>{
  const fixture=avatarFixture();
  await fixture.chatAvatar.edit({kind:"select",selected:"catgirl",variant:"svg"});
  Object.assign(window.electronAPI.mintBot,fixture);
  for (const active of [false,true]) {
    await act(async()=>root.render(createElement(MintBotLauncher,{active})));
    const launcher = host.querySelector<HTMLButtonElement>(".mintbot-launcher")!;
    const portrait = launcher.querySelector<HTMLElement>(".mintbot-line-portrait");
    expect(portrait?.style.backgroundImage).toContain(`mibo-line-avatars/catgirl-open.svg`);
    expect(launcher.getAttribute("aria-current")).toBe(active ? "page" : null);
    expect(launcher.querySelector("canvas, img")).toBeNull();
  }
  await act(async()=>{
    Object.assign(window.electronAPI,{platform:"darwin"});
    root.render(createElement(MintBotLauncher,{key:"companion-enabled"}));
    await fixture.desktopCompanion.set({enabled:true});
    await fixture.chatAvatar.edit({kind:"follow",enabled:true});
  });
  expect(host.querySelector<HTMLElement>(".mintbot-launcher .mintbot-color-portrait")?.style.backgroundImage).toContain("/chat/teacher.png");
  await act(async()=>{await fixture.chatAvatar.edit({kind:"follow-variant",variant:"svg"});});
  expect(host.querySelector<HTMLElement>(".mintbot-launcher .mintbot-avatar")?.style.backgroundImage).toContain("/teacher-open.svg");
  await act(async()=>{await fixture.chatAvatar.edit({kind:"follow",enabled:false});});
  expect(host.querySelector<HTMLElement>(".mintbot-launcher .mintbot-line-portrait")?.style.backgroundImage).toContain("/catgirl-open.svg");
  expect(mount).not.toHaveBeenCalled();
});

it("follows live MiBo state on an active preview and ignores a stale snapshot",async()=>{
  let release!:(state:MintBotCompanionState)=>void, push!:(state:MintBotCompanionState)=>void;
  const off = vi.fn();
  const snapshot = new Promise<MintBotCompanionState>(resolve=>{release=resolve;});
  Object.assign(window.electronAPI.mintBot,{
    companionState:()=>snapshot,
    onCompanionChanged:(callback:typeof push)=>{push=callback;return off;},
  });
  await act(async()=>root.render(createElement(MiBoPreview,{followState:true,style:"teacher",className:"mintbot-style-preview"})));
  await vi.dynamicImportSettled();
  expect(host.querySelector("[data-framing=body] canvas")?.getAttribute("data-rig")).toBe("teacher");
  const [first] = mount.mock.results;
  push({generation:"g",phase:"reviewing"});
  release({generation:"g",phase:"idle"});
  await snapshot;
  expect(first!.value.update).toHaveBeenCalledExactlyOnceWith({generation:"g",phase:"reviewing"});
  await act(async()=>root.render(createElement(MiBoAvatar,{style:"teacher",size:24})));
  expect(off).toHaveBeenCalledOnce();
  expect(first!.value).toHaveBeenCalledOnce();
  expect(host.querySelector("canvas")).toBeNull();
});

it("restores the initial snapshot silently instead of replaying an earlier completion",async()=>{
  const earlier = {generation:"g",phase:"idle",notice:{sequence:7,outcome:"completed"}} as const;
  Object.assign(window.electronAPI.mintBot,{companionState:async()=>earlier});
  await act(async()=>root.render(createElement(MiBoPreview,{followState:true,style:"teacher",className:"mintbot-style-preview"})));
  await vi.dynamicImportSettled();
  expect(mount.mock.results[0]!.value.update).toHaveBeenCalledExactlyOnceWith(earlier,true);
});

it("skips hidden previews, disposes offscreen and ignores queued observer events after close",async()=>{
  let notify!:(inView:boolean)=>void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback:(entries:{isIntersecting:boolean}[])=>void) {
      notify = isIntersecting=>callback([{isIntersecting}]);
    }
    observe() {}
    disconnect() {}
  });
  await act(async()=>root.render(createElement(MintBotSetup,{offline:true})));
  expect(mount).not.toHaveBeenCalled();
  notify(true);
  await vi.dynamicImportSettled();
  expect(mount).toHaveBeenCalledOnce();
  notify(false);
  expect(mount.mock.results[0]?.value).toHaveBeenCalledOnce();
  await act(async()=>root.render(null));
  notify(true);
  await vi.dynamicImportSettled();
  expect(mount).toHaveBeenCalledOnce();
});
