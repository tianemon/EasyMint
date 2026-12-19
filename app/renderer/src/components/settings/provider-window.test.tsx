// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProviderForm, type ProviderFormHandle } from "./ProviderSettings";
import { uiText } from "../../lib/i18n";

vi.mock("../ui/Toast", () => ({ toast: vi.fn() }));
vi.mock("../../stores/settings-store", () => ({ useSettingsStore: vi.fn() }));

it.each([
  {provider:"openai-codex", model:"gpt-6.3-astra", sdkDefault:272000, choices:[272000,500000,872000]},
  {provider:"openai-codex", model:"gpt-5.6-terra", sdkDefault:272000, choices:[272000,500000,872000]},
  {provider:"openai-codex", model:"gpt-6.2-sol", sdkDefault:500000, choices:[500000,872000]},
  {provider:"openai", model:"gpt-6.3-astra", sdkDefault:272000, choices:[]},
  {provider:"openai-codex", model:"gpt-custom", sdkDefault:undefined, choices:[]},
])("$provider/$model offers the SDK default and higher presets only", async ({provider,model,sdkDefault,choices}) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const ref = createRef<ProviderFormHandle>();
  const save = vi.fn();
  const previous = window.electronAPI;
  Object.assign(window, { electronAPI: {
    provider: { authStatus: async () => [] },
    agent: { getPiProviders: async () => [], getPiProviderInfo: async () => null,
      getPiModels: async () => [{id:model, name:model, contextWindow:sdkDefault??128000, defaultContextWindow:sdkDefault}], getModelThinkingSupport: async () => null },
  } });
  try {
    await act(async () => root.render(<ProviderForm ref={ref} onSave={save} onCancel={vi.fn()}
      initial={{ id:provider, presetId:provider, name:provider, model, models:[model], apiKey:"", createdAt:1,
        modelOverrides:{[model]:{reasoning:true}} }} />));
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${uiText("ui.ProviderSettings.codexWindow")}"]`);
    if (!choices.length) { expect(button).toBeNull(); return; }
    expect(button?.textContent).toContain(`${choices[0]! / 1000}K`);
    for (const i of [...choices.slice(1).keys()].map(i=>i+1).concat(0)) {
      await act(async () => button!.click());
      const options = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'));
      expect(options.map(o => o.textContent?.trim())).toEqual(choices.map(value=>`${value / 1000}K`));
      await act(async () => options[i]!.click());
      expect(await ref.current!.save()).toBe(true);
      expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ model, modelOverrides: {
        [model]: {reasoning:true, contextWindow:choices[i]},
      } }));
    }
  } finally {
    await act(async () => root.unmount());host.remove();
    Object.assign(window, {electronAPI:previous});vi.unstubAllGlobals();
  }
});
