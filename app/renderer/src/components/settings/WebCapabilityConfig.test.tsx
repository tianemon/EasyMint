// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ProviderConfig } from "@shared/platform-presets";
import { uiI18n } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { WebAccessSection } from "./WebAccessSection";

it("shows each provider's quota and Key console even with saved keys", async () => {
  const oldApi = window.electronAPI;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const update = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(window, { electronAPI: { settings: { webAccess: {
    get: async () => ({ provider: "tavily", fetchProvider: "doubao", keys: { deepseek: "d", tavily: "t", baidu: "b", doubao: "v" } }), update,
  } } } });
  const providers = [
    { label: "Tavily", amount: "1,000", url: "https://app.tavily.com/home" },
    { label: "百度千帆", amount: "1,500", url: "https://console.bce.baidu.com/qianfan/ais/console/apiKey" },
    { label: "火山豆包", amount: "共用额度", url: "https://console.volcengine.com/search-infinity/api-key" },
  ];
  try {
    await uiI18n.changeLanguage("zh-CN");
    await act(async () => root.render(createElement(WebAccessSection)));
    for (const { label, amount, url } of providers) {
      const help = host.querySelector<HTMLButtonElement>(`[aria-label="${label} 的 Key 和免费额度"]`)!;
      const explanation = document.getElementById(help.getAttribute("aria-controls")!)!;
      expect(explanation.hidden).toBe(true);
      await act(async () => help.click());
      expect(help.getAttribute("aria-expanded")).toBe("true");
      expect(explanation.hidden).toBe(false);
      expect(explanation.textContent).toContain(amount);
      expect(explanation.textContent).toContain("这台电脑");
      expect(explanation.querySelector("a")?.href).toBe(url);
      await act(async () => help.click());
      expect(explanation.hidden).toBe(true);
    }
    expect(host.querySelector<HTMLInputElement>('input[name$="-search"][value="tavily"]')?.checked).toBe(true);
    expect(update).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.assign(window, { electronAPI: oldApi });
    vi.unstubAllGlobals();
  }
});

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
