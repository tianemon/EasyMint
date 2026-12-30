// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { PluginsTab } from "./PluginsTab";

afterEach(() => { vi.unstubAllGlobals(); });

it.each([false, true])("saves the actual key and preserves other entries (first write fails: %s)", async (failOnce) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const save = vi.fn(async () => {});
  if (failOnce) save.mockRejectedValueOnce(new Error("write failed"));
  vi.stubGlobal("electronAPI", undefined);
  Object.defineProperty(window, "electronAPI", { configurable: true, value: {
    skill: { list: async () => [], getStats: async () => ({}) },
    settings: { get: async () => ({ apiKeys: { VISION_API_KEY: "actual-secret", OTHER_API_KEY: "keep" } }), set: save },
    mcp: { list: async () => [], status: async () => [], requiredKeys: async () => ({ custom: { VISION_API_KEY: "已配置", OTHER_API_KEY: "已配置", ENV_ONLY: 23 } }) },
  } });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PluginsTab, { projectPath: "/project" })));
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "MCP")!.click());
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(input.value).toBe("actual-secret");
    const other = host.querySelector<HTMLInputElement>('input[aria-label="OTHER_API_KEY"]')!;
    const env = host.querySelector<HTMLInputElement>('input[aria-label="ENV_ONLY"]')!;
    expect([env.type,env.value,env.placeholder]).toEqual(["password","","•".repeat(23)]);
    expect(env.parentElement!.querySelector("button")).toBeNull();
    const eye = input.parentElement!.querySelector("button")!;
    await act(async () => eye.click());
    expect([input.type, other.type, env.type]).toEqual(["text","password","password"]);
    await act(async () => eye.click());
    expect(input.type).toBe("password");
    expect(save).not.toHaveBeenCalled();
    await act(async () => { input.value = "updated-secret"; input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    if (failOnce) {
      expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy();
      expect(input.value).toBe("updated-secret");
      await act(async () => { input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    }
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(save).toHaveBeenCalledTimes(failOnce ? 2 : 1);
    await act(async () => { input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(save).toHaveBeenCalledTimes(failOnce ? 2 : 1);
    expect(save).toHaveBeenCalledWith("apiKeys", { VISION_API_KEY: "updated-secret", OTHER_API_KEY: "keep" });
  } finally {
    await act(async () => root.unmount()); host.remove();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  }
});
