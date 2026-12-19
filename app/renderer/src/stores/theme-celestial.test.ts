// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mountThemeCelestial } from "./theme-celestial";

const root = document.documentElement;
let reduceMotion = false;

beforeEach(() => {
  reduceMotion = false;
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: reduceMotion })));
  vi.stubGlobal("CSS", { supports: vi.fn(() => true) });
});

afterEach(() => {
  document.querySelectorAll(".em-theme-celestial").forEach(plane => plane.remove());
  delete root.dataset.themeCelestial;
  vi.unstubAllGlobals();
});

it("creates a single disk, exactly eight short rays and a compact decorative glow", () => {
  const close = mountThemeCelestial(root, "dark");
  expect(root.dataset.themeCelestial).toBe("dark");
  const planes = [...document.querySelectorAll(".em-theme-celestial")];
  expect(planes.map(plane => plane.getAttribute("aria-hidden"))).toEqual(["true", "true", "true"]);
  expect(document.querySelectorAll(".em-theme-celestial--rays line")).toHaveLength(8);
  expect(document.querySelector(".em-theme-celestial--disk svg")?.getAttribute("viewBox")).toBe("0 0 96 96");
  expect(document.querySelectorAll(".em-theme-celestial--disk circle")).toHaveLength(1);
  close();
  expect(document.querySelectorAll(".em-theme-celestial")).toHaveLength(0);
  expect(root.dataset.themeCelestial).toBeUndefined();
});

it("rapid replacements cannot remove a newer animation or duplicate named planes", () => {
  const stale = mountThemeCelestial(root, "dark");
  const current = mountThemeCelestial(root, "light");
  stale();
  expect(document.querySelectorAll(".em-theme-celestial")).toHaveLength(3);
  expect(root.dataset.themeCelestial).toBe("light");
  current();
  expect(document.querySelectorAll(".em-theme-celestial")).toHaveLength(0);
});

it("avoids the artwork when motion is reduced or masks are unavailable", () => {
  reduceMotion = true;
  mountThemeCelestial(root, "light")();
  expect(document.querySelectorAll(".em-theme-celestial")).toHaveLength(0);
  reduceMotion = false;
  vi.stubGlobal("CSS", { supports: vi.fn(() => false) });
  mountThemeCelestial(root, "dark")();
  expect(document.querySelectorAll(".em-theme-celestial")).toHaveLength(0);
});
