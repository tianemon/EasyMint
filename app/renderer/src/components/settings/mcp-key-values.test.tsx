// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { PluginsTab } from "./PluginsTab";

afterEach(() => { vi.unstubAllGlobals(); });

it("edits the saved key rather than an MCP configuration status", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const save = vi.fn(async () => {});
  vi.stubGlobal("electronAPI", undefined);
  Object.defineProperty(window, "electronAPI", { configurable: true, value: {
    skill: { list: async () => [], getStats: async () => ({}) },
    settings: { get: async () => ({ apiKeys: { VISION_API_KEY: "actual-secret", OTHER_API_KEY: "keep" } }), set: save },
    mcp: { list: async () => [], status: async () => [], requiredKeys: async () => ({ custom: { VISION_API_KEY: "已配置" } }) },
  } });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PluginsTab, { projectPath: "/project" })));
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "MCP")!.click());
    const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(input.value).toBe("actual-secret");
    await act(async () => { input.value = "updated-secret"; input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(save).toHaveBeenCalledWith("apiKeys", { VISION_API_KEY: "updated-secret", OTHER_API_KEY: "keep" });
  } finally {
    await act(async () => root.unmount()); host.remove();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  }
});
