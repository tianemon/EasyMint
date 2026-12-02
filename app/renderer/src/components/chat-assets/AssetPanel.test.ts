// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AssetPanelContent } from "./AssetPanel";

vi.mock("./AssetReader", () => ({ AssetReader: () => null }));
vi.mock("./asset-context", () => ({
  useAssets: () => ({
    root: "/project",
    viewing: { target: { path: "document.docx" }, name: "document.docx" },
  }),
}));

let shell: HTMLDivElement, root: Root, measure: () => void, shellWidth: number;
const separator = () => shell.querySelector<HTMLElement>('[role="separator"]')!;
const width = () => Number(separator().getAttribute("aria-valuenow"));
const press = (key: string) =>
  act(() => {
    separator().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        measure = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  });
  shellWidth = 1440;
  shell = document.createElement("div");
  Object.defineProperty(shell, "clientWidth", { get: () => shellWidth });
  document.body.append(shell);
  root = createRoot(shell);
  await act(async () =>
    root.render(
      createElement(
        Fragment,
        null,
        createElement("div", {
          className: "sidebar",
          ref: (el: HTMLDivElement | null) => {
            if (el) el.getBoundingClientRect = () => new DOMRect(0, 0, 220, 800);
          },
        }),
        createElement(AssetPanelContent),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  shell.remove();
  vi.unstubAllGlobals();
});

it("retains the requested width when the window temporarily needs more room for chat", async () => {
  await press("End");
  expect(width()).toBe(760);
  shellWidth = 1024;
  await act(measure);
  expect(width()).toBe(344);
  expect(shell.querySelector("aside")!.hasAttribute("data-overlay")).toBe(false);
  shellWidth = 820;
  await act(measure);
  expect(shell.querySelector("aside")!.hasAttribute("data-overlay")).toBe(true);
  shellWidth = 1440;
  await act(measure);
  expect(width()).toBe(760);
});

it("supports keyboard resizing and restores automatic sizing on double click", async () => {
  const initial = width();
  await press("Home");
  expect(width()).toBe(280);
  await press("ArrowLeft");
  expect(width()).toBe(296);
  await press("ArrowRight");
  expect(width()).toBe(280);
  await act(() => {
    separator().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(width()).toBe(initial);
  expect(localStorage.getItem("em.asset-preview.width")).toBeNull();
});
