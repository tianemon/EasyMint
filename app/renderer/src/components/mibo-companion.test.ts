// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import layout from "../assets/mibo/frames.json";
import { MINTBOT_NAP_STYLE, type MintBotCompanionState, type MintBotStyle } from "@shared/mintbot";
import { MiBoAvatar } from "./MiBoAvatar";

const size = 96;
let host: HTMLDivElement, root: Root, pet: HTMLElement, sprite: HTMLElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Image", class { decode = async () => {}; });
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(MiBoAvatar, { size, companion: true })));
  pet = host.querySelector<HTMLElement>(".mibo-companion")!;
  sprite = pet.querySelector<HTMLElement>(".mibo-sprite")!;
  vi.spyOn(sprite, "getBoundingClientRect").mockReturnValue(new DOMRect(176, 172, 88, 96));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function pointer(target: EventTarget, type: string, x: number, y: number, pointerType = "mouse") {
  await act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: type === "pointermove", pointerType, clientX: x, clientY: y }));
  });
}
const elapse = async (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
function expectFrame(state: "idle" | "waving" | "look", position = 0) {
  const frame = layout.cells.find(cell => cell.state === state &&
    (state === "look" ? cell.angleDegrees === position : cell.column === position))!;
  const [x, y] = sprite.style.backgroundPosition.split(/\s+/).map(parseFloat);
  expect(sprite.style.backgroundImage).toContain("mibo-atlas");
  expect(x).toBeCloseTo(-frame.x * size / layout.cellHeight);
  expect(y).toBeCloseTo(-frame.y * size / layout.cellHeight);
}

it("follows movement elsewhere in the window for six seconds after leaving, with a fresh grace period on re-entry", async () => {
  await pointer(document.body, "pointermove", 500, 220);
  expectFrame("idle");
  await pointer(pet, "pointerenter", 260, 203);
  expectFrame("waving");
  await pointer(pet, "pointerleave", 300, 220);
  await pointer(document.body, "pointermove", 500, 220);
  await elapse(140);
  expectFrame("waving", 1);
  await elapse(180);
  expectFrame("waving", 2);
  await elapse(260);
  expectFrame("waving", 3);
  await elapse(180);
  expectFrame("idle");
  await elapse(159);
  expectFrame("idle");
  await elapse(1);
  expectFrame("look", 90);
  await elapse(4_080);
  await pointer(pet, "pointerenter", 220, 180);
  expectFrame("look", 67.5);
  await elapse(28 * 3);
  expectFrame("look", 0);
  await elapse(1_100);
  expectFrame("look", 0);
  await pointer(pet, "pointerleave", 100, 220);
  await elapse(5_999);
  await pointer(document.body, "pointermove", 10, 220);
  expectFrame("look", 337.5);
  await elapse(1);
  await pointer(document.body, "pointermove", 500, 220);
  expectFrame("idle");
  await pointer(pet, "pointerenter", 260, 203);
  expectFrame("waving");
});

it("ignores touch and releases tracking immediately when the window loses focus", async () => {
  await pointer(pet, "pointerenter", 260, 220, "touch");
  await pointer(document.body, "pointermove", 500, 220, "touch");
  expectFrame("idle");
  await pointer(pet, "pointerenter", 260, 203);
  await elapse(920);
  expectFrame("look", 90);
  // Eyes are at (220, 203). The center of the body is already below the face.
  await pointer(document.body, "pointermove", 220, 203);
  expectFrame("idle");
  await pointer(document.body, "pointermove", 220, 220);
  expectFrame("look", 180);
  await act(async () => { window.dispatchEvent(new Event("blur")); });
  await pointer(document.body, "pointermove", 220, 400);
  expectFrame("idle");
});

it.each([["maid",6,96],["catgirl",30,94]] as const)("anchors the unread badge to the %s head at both size limits",async(style:MintBotStyle,top,x)=>{
  for (const height of [64,160]) {
    await act(async()=>root.render(createElement(MiBoAvatar,{style,size:height,companion:true,badge:createElement("svg",{"aria-label":"3"})})));
    const anchor=host.querySelector<HTMLElement>(".mibo-sprite > .mibo-head-anchor")!;
    expect(anchor.querySelector("svg")).not.toBeNull();
    expect(parseFloat(anchor.style.top)).toBeCloseTo(top*height/layout.cellHeight);
    expect(parseFloat(anchor.style.left)).toBeCloseTo(x*height/layout.cellHeight);
  }
});

function expectNapFrame(state:string,position=0) {
  const node=host.querySelector<HTMLElement>(".mibo-sprite")!;
  const frame=layout.cells.find(cell=>cell.state===state &&
    (state === "look" ? cell.angleDegrees === position : cell.column === position))!;
  const [x,y]=node.style.backgroundPosition.split(/\s+/).map(parseFloat);
  expect(node.style.backgroundImage).toContain("catgirl-nap-atlas");
  expect(x).toBeCloseTo(-frame.x * size / layout.cellHeight);
  expect(y).toBeCloseTo(-frame.y * size / layout.cellHeight);
}

it("keeps the original catgirl and plays the nap variant's wave on activation",async()=>{
  await act(async()=>root.render(createElement(MiBoAvatar,{style:"catgirl",size,companion:true})));
  expect(host.querySelector<HTMLElement>(".mibo-sprite")?.style.backgroundImage).toContain("/catgirl-atlas");

  await act(async()=>root.render(createElement(MiBoAvatar,{style:MINTBOT_NAP_STYLE,size,companion:true})));
  expectNapFrame("idle");
  await elapse(1679);
  expectNapFrame("idle");
  await elapse(1);
  expectNapFrame("idle",1);

  await act(async()=>root.render(createElement(MiBoAvatar,{style:MINTBOT_NAP_STYLE,size,companion:true,activation:1})));
  expectNapFrame("waving");
  await elapse(700);
  expectNapFrame("idle");
});

it("wakes on hover, tracks all sixteen directions after greeting, and naps six seconds after the mouse leaves",async()=>{
  await act(async()=>root.render(createElement(MiBoAvatar,{style:MINTBOT_NAP_STYLE,size,companion:true})));
  const nap = host.querySelector<HTMLElement>(".mibo-companion")!;
  const art = nap.querySelector<HTMLElement>(".mibo-sprite")!;
  vi.spyOn(art,"getBoundingClientRect").mockReturnValue(new DOMRect(176,172,88,96));
  const centerX=220, centerY=172 + 67 * 96 / layout.cellHeight;

  await pointer(nap,"pointerenter",centerX,centerY);
  await elapse(200);
  await pointer(nap,"pointerleave",centerX-55,centerY);
  await elapse(250);
  expectNapFrame("idle");

  await pointer(nap,"pointerenter",centerX,centerY);
  await elapse(449);
  expectNapFrame("idle");
  await elapse(1);
  expectNapFrame("waving");
  await pointer(document.body,"pointermove",centerX+150,centerY);
  await elapse(699);
  expectNapFrame("waving",3);
  await elapse(1);
  expectNapFrame("look",90);

  await pointer(nap,"pointerleave",centerX+55,centerY);
  for (let angle=0; angle<360; angle+=22.5) {
    const radians=angle*Math.PI/180;
    await pointer(document.body,"pointermove",centerX+150*Math.sin(radians),centerY-150*Math.cos(radians));
    if (angle === 0) await elapse(28 * 3);
    expectNapFrame("look",angle);
  }
  await elapse(5999 - 28 * 3);
  expectNapFrame("look",337.5);
  await pointer(nap,"pointerenter",centerX+20,centerY);
  await elapse(6000);
  expectNapFrame("look",90);
  await pointer(nap,"pointerleave",centerX+55,centerY);
  await elapse(6000);
  await pointer(document.body,"pointermove",centerX-150,centerY);
  expectNapFrame("idle");
});

it("shows current work and a new result once without replaying the initial snapshot",async()=>{
  const baseline:MintBotCompanionState = {
    generation:"initial",phase:"idle",notice:{sequence:4,outcome:"completed"},
  };
  let receive: ((state:MintBotCompanionState)=>void) | undefined;
  const stateSource={
    companionState:async()=>baseline,
    onCompanionChanged:(listener:typeof receive)=>{
      receive=listener;
      return ()=>{ receive=undefined; };
    },
  };
  await act(async()=>root.render(createElement(MiBoAvatar,{style:MINTBOT_NAP_STYLE,size,companion:true,stateSource})));
  expectNapFrame("idle");
  await act(async()=>{receive?.({...baseline,phase:"working"});});
  expectNapFrame("running");
  await act(async()=>{receive?.({...baseline,phase:"reviewing"});});
  expectNapFrame("review");
  await act(async()=>{receive?.({...baseline,phase:"waiting"});});
  expectNapFrame("waiting");
  const failure:MintBotCompanionState = {...baseline,notice:{sequence:5,outcome:"failed"}};
  await act(async()=>{receive?.(failure);});
  expectNapFrame("failed");
  await elapse(1220);
  expectNapFrame("idle");
  await act(async()=>{receive?.(failure);});
  expectNapFrame("idle");
  await act(async()=>{receive?.({...baseline,notice:{sequence:6,outcome:"completed"}});});
  expectNapFrame("jumping");
  await elapse(840);
  expectNapFrame("idle");
});

it.each(["maid",MINTBOT_NAP_STYLE] as const)("suspends all animation timers when hidden and resumes %s after visibility returns",async style=>{
  await act(async()=>root.render(createElement(MiBoAvatar,{style,size,companion:true})));
  const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(true);
  await act(async()=>document.dispatchEvent(new Event("visibilitychange")));
  const art=host.querySelector<HTMLElement>(".mibo-sprite")!,still=art.style.backgroundPosition;
  expect(vi.getTimerCount()).toBe(0);
  await elapse(20_000);expect(art.style.backgroundPosition).toBe(still);
  hidden.mockReturnValue(false);
  await act(async()=>document.dispatchEvent(new Event("visibilitychange")));
  expect(vi.getTimerCount()).toBeGreaterThan(0);
});

it("turns through neighboring gaze frames by the shortest route across zero", async () => {
  const {miboLookStep}=await import("./mibo-art");
  expect(miboLookStep(337.5,45)).toBe(0);
  expect(miboLookStep(0,45)).toBe(22.5);
  expect(miboLookStep(22.5,45)).toBe(45);
  expect(miboLookStep(0,315)).toBe(337.5);
  expect(miboLookStep(45,undefined)).toBeUndefined();
});
