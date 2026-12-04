// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ProviderConfig } from "@shared/platform-presets";
import { uiI18n } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { WebAccessSection } from "./WebAccessSection";

it("offers model-key reuse after saving a DeepSeek provider in onboarding", async () => {
  const oldApi = window.electronAPI;
  const oldProviders = useSettingsStore.getState().apiProviders;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  let configured = false;
  const initial = {
    provider: "tavily", fetchProvider: "tavily", keys: { deepseek: "", tavily: "tavily-fixture", baidu: "", doubao: "" },
  };
  const get = vi.fn(async () => initial);
  const useDeepSeekKey = vi.fn(async () => ({
    ...initial, keys: { ...initial.keys, deepseek: "model-fixture" },
  }));
  Object.assign(window, { electronAPI: { settings: { webAccess: {
    get, useDeepSeekKey, canReuseDeepSeekKey: async () => configured,
  } } } });
  const reuseButton = () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "使用现有 Key");
  const deepSeekKey = () => host.querySelector<HTMLInputElement>('input[aria-label="DeepSeek API Key"]')!;
  try {
    await uiI18n.changeLanguage("zh-CN");
    await act(async () => root.render(createElement(WebAccessSection)));
    expect(reuseButton()).toBeUndefined();

    await act(async () => {
      configured = true;
      useSettingsStore.setState({ apiProviders: {
        current: "deepseek", configs: { deepseek: { id: "deepseek" } as ProviderConfig },
      } });
    });
    expect(reuseButton()).toBeDefined();
    expect(host.textContent).toContain("是否使用 DeepSeek 模型的 API Key？");
    expect(useDeepSeekKey).not.toHaveBeenCalled();
    expect(deepSeekKey().value).toBe("");
    await act(async () => reuseButton()?.click());

    expect(useDeepSeekKey).toHaveBeenCalledOnce();
    expect(deepSeekKey().value).toBe("model-fixture");
    expect(deepSeekKey().type).toBe("password");
    expect(host.querySelector<HTMLInputElement>('input[type="radio"][value="tavily"]')?.checked).toBe(true);
    expect(reuseButton()).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    useSettingsStore.setState({ apiProviders: oldProviders });
    host.remove();
    Object.assign(window, { electronAPI: oldApi });
    vi.unstubAllGlobals();
  }
});

it("shows a restart message when the dev renderer has an older settings backend", async () => {
  const oldApi = window.electronAPI;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const update = vi.fn();
  const canReuseDeepSeekKey = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(window, { electronAPI: { settings: { webAccess: {
    get: async () => ({ provider: "deepseek", keys: { deepseek: "", tavily: "" } }),
    update, canReuseDeepSeekKey,
  } } } });
  try {
    await uiI18n.changeLanguage("zh-CN");
    await act(async () => root.render(createElement(WebAccessSection)));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("请重启 EasyMint");
    const baidu = host.querySelector<HTMLInputElement>('input[name$="-search"][value="baidu"]')!;
    expect(baidu.disabled).toBe(true);
    await act(async () => baidu.click());
    expect(update).not.toHaveBeenCalled();
    expect(canReuseDeepSeekKey).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.assign(window, { electronAPI: oldApi });
    vi.unstubAllGlobals();
  }
});
