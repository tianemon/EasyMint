// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DeclarativeTooltips, Tooltip } from "./Tooltip";

it("dismisses on window blur, cancels queued tips, and opens on a fresh hover", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Tooltip tip="Context usage"><button>Context</button></Tooltip>));
    const target = host.querySelector("button")!;
    const tip = () => host.querySelector('[role="tooltip"]');
    const hover = () => target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await act(async () => { hover(); await vi.advanceTimersByTimeAsync(250); });
    expect(tip()).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(tip()).toBeNull();
    await act(async () => {
      hover();
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(tip()).toBeNull();
    await act(async () => { hover(); await vi.advanceTimersByTimeAsync(250); });
    expect(tip()).not.toBeNull();
    await act(async () => target.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(tip()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("shows only the branded tooltip for a declarative anchor, without changing layout or accessible name", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<><button data-em-tooltip="Long explanation" aria-label="Details"><span>?</span></button><DeclarativeTooltips /></>));
    const button = host.querySelector("button")!;
    const icon = button.querySelector("span")!;
    const find = () => document.body.querySelector('[role="tooltip"]');
    expect(button.parentElement).toBe(host);
    expect(button.getAttribute("aria-label")).toBe("Details");
    expect(button.hasAttribute("title")).toBe(false);
    await act(async () => {
      icon.dispatchEvent(new PointerEvent("pointerover", { pointerType: "mouse", bubbles: true }));
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(find()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(find()?.textContent).toBe("Long explanation");
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(find()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
