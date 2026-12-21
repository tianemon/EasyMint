// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { DesktopAppIconChange, DesktopAppIconState } from "@shared/desktop-app-icon";
import { uiText } from "../../lib/i18n";
import { DesktopAppIconSettings } from "./DesktopAppIconSettings";

it("reflects the local app choice only on supported desktops and identifies the protected common Start menu without undoing the desktop icon", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pane = document.body.appendChild(document.createElement("div"));
  const root = createRoot(pane);
  const previous = window.electronAPI;
  let emit: (state: DesktopAppIconState) => void = () => {};
  let persisted = { supported: true as const, platform: "windows" as const, legacy: false, dark: false, issue: undefined as undefined | "commonStartDesktopApplied" };
  const get = vi.fn(async () => persisted);
  const set = vi.fn(async (change: DesktopAppIconChange) => {
    persisted = { ...persisted, ...change, issue: (change.legacy ?? persisted.legacy) ? "commonStartDesktopApplied" : undefined };
    emit(persisted);
    return persisted;
  });
  const unsubscribe = vi.fn();
  const onChange = (fn: typeof emit) => { emit = fn; return unsubscribe; };
  Object.assign(window, { electronAPI: { app: { icon: { get, set, onChange } } } });
  const toggle = () => pane.querySelector<HTMLButtonElement>("[role=switch]")!;
  try {
    await act(async () => root.render(<DesktopAppIconSettings/>));
    expect(toggle().getAttribute("aria-label")).toBe(uiText("settings.appIcon.legacy"));
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await act(async () => toggle().click());
    expect(set).toHaveBeenCalledExactlyOnceWith({legacy:true});
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(pane.querySelector("[role=alert]")?.textContent).toBe(uiText("settings.appIcon.commonStartDesktopApplied"));
    await act(async () => root.render(null)); await act(async () => root.render(<DesktopAppIconSettings/>));
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle().click());
    expect(set).toHaveBeenLastCalledWith({legacy:false});
    expect(pane.querySelector("[role=alert]")).toBeNull();
    await act(async () => emit({ supported: false }));
    expect(toggle()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    expect(unsubscribe).toHaveBeenCalledTimes(2);
    pane.remove();
    Object.assign(window, { electronAPI: previous });
    vi.unstubAllGlobals();
  }
});

it.each(["windows", "mac", "linux"] as const)("shows a restart reminder only for successful Windows toggles in both directions and remembers dismissal (%s)", async platform => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pane = document.body.appendChild(document.createElement("div"));
  const root = createRoot(pane);
  const previous = window.electronAPI;
  const key = "easymint_windows_app_icon_restart_hint_dismissed";
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => storage.get(name) ?? null,
    setItem: (name: string, value: string) => storage.set(name, value),
  });
  let persisted = { supported: true as const, platform, legacy: false, dark: false };
  const get = vi.fn(async () => persisted);
  const set = vi.fn(async (change: DesktopAppIconChange) => (persisted = { ...persisted, ...change }));
  Object.assign(window, { electronAPI: { app: { icon: { get, set, onChange: vi.fn(() => () => {}) } } } });
  const toggle = () => pane.querySelector<HTMLButtonElement>("[role=switch]")!;
  const darkToggle = () => pane.querySelectorAll<HTMLButtonElement>("[role=switch]")[1]!;
  const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
  const acknowledge = () => [...dialog()!.querySelectorAll("button")].find(button =>
    button.textContent === uiText("settings.appIcon.acknowledge"))!.click();
  try {
    await act(async () => root.render(<DesktopAppIconSettings/>));
    expect(dialog()).toBeNull();
    if (platform === "windows") {
      set.mockRejectedValueOnce(new Error("save failed"));
      await act(async () => toggle().click());
      expect(dialog()).toBeNull();
      expect(toggle().getAttribute("aria-checked")).toBe("false");
    }
    await act(async () => toggle().click());
    if (platform !== "windows") {
      expect(dialog()).toBeNull();
      expect(darkToggle().getAttribute("aria-checked")).toBe("false");
      await act(async () => darkToggle().click());
      expect(persisted).toMatchObject({legacy:true,dark:true});
      expect(dialog()).toBeNull();
      await act(async () => toggle().click());
      expect(persisted).toMatchObject({legacy:false,dark:true});
      expect(dialog()).toBeNull();
      return;
    }
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(dialog()?.textContent).toContain(uiText("settings.appIcon.restartHint"));
    await act(async () => acknowledge());
    expect(localStorage.getItem(key)).toBeNull();

    await act(async () => toggle().click());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(dialog()?.textContent).toContain(uiText("settings.appIcon.restartHint"));
    await act(async () => acknowledge());
    await act(async () => darkToggle().click());
    expect(persisted).toMatchObject({legacy:false,dark:true});
    expect(dialog()?.textContent).toContain(uiText("settings.appIcon.restartHint"));
    await act(async () => dialog()!.querySelector<HTMLButtonElement>("[role=checkbox]")!.click());
    await act(async () => acknowledge());

    await act(async () => root.render(null));
    await act(async () => root.render(<DesktopAppIconSettings/>));
    await act(async () => toggle().click());
    expect(set).toHaveBeenLastCalledWith({legacy:true});
    expect(dialog()).toBeNull();
    await act(async () => toggle().click());
    expect(set).toHaveBeenLastCalledWith({legacy:false});
    expect(dialog()).toBeNull();
    await act(async () => darkToggle().click());
    expect(set).toHaveBeenLastCalledWith({dark:false});
    expect(dialog()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    pane.remove();
    Object.assign(window, { electronAPI: previous });
    vi.unstubAllGlobals();
  }
});
