// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { MiBoWebUpdate } from "@shared/web-access";
import { MintBotWebSettings } from "./MintBotWebSettings";

it("saves one write-only Key without sending other drafts or changing provider selections", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div")), root = createRoot(container);
  const host = { instanceId: "fixture-host", revision: "old-revision", provider: "tavily", fetchProvider: "tavily",
    configured: { tavily: true, deepseek: false, baidu: false, doubao: false } };
  const saveHostWebSettings = vi.fn(async (_change: MiBoWebUpdate) => ({ ...host }));
  const electronAPI = window.electronAPI;
  Object.assign(window, { electronAPI: { mintBot: { hostWebSettings: async () => host, saveHostWebSettings } } });
  try {
    await act(async () => root.render(createElement(MintBotWebSettings)));
    expect(container.querySelectorAll('input[type="password"]')).toHaveLength(4);
    const key = container.querySelector<HTMLInputElement>("#mintbot-host-key-tavily")!;
    expect([key.type, key.value, key.placeholder]).toEqual(["password", "", "••••••••"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(key, "fixture-replacement-key");
      key.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const eye = key.parentElement!.querySelector("button")!;
    await act(async () => eye.click());
    expect([key.type, key.value]).toEqual(["text", "fixture-replacement-key"]);
    const other = container.querySelector<HTMLInputElement>("#mintbot-host-key-doubao")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(other, "unsaved-other-key");
      other.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => key.closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    expect(saveHostWebSettings).toHaveBeenCalledWith({ instanceId: "fixture-host", revision: "old-revision",
      action: "saveKey", provider: "tavily", key: "fixture-replacement-key" });
    expect([key.type,key.value,key.placeholder]).toEqual(["password","","••••••••"]);
    expect(key.parentElement!.querySelector("button")).toBeNull();
    expect(other.value).toBe("unsaved-other-key");
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/已保存|key saved/);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Object.assign(window, { electronAPI });
    vi.unstubAllGlobals();
  }
});
