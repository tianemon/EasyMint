// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import layout from "../assets/mibo/frames.json";
import type { MintBotStyle } from "@shared/mintbot";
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
  expectFrame("look", 0);
  await elapse(1_100);
  expectFrame("look", 0);
  await pointer(pet, "pointerleave", 100, 220);
  await elapse(5_999);
  await pointer(document.body, "pointermove", 10, 220);
  expectFrame("look", 270);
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
