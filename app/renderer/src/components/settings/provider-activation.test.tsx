// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ApiProvidersData, ProviderConfig } from "@shared/platform-presets";
import { uiText } from "../../lib/i18n";
import { useSettingsStore } from "../../stores/settings-store";
import { ProviderList, ProvidersManager } from "./ProviderSettings";

vi.mock("./ProviderUsagePreview", () => ({ ProviderUsagePreview: () => null }));
vi.mock("../ui/ConfirmDialog", () => ({ confirmDialog: async () => true }));

const provider = (id: string): ProviderConfig => ({
  id, presetId:"custom", name:id, apiKey:"fixture", createdAt:1,
  model:"test-model", models:["test-model"],
});
const initial: ApiProvidersData = {
  current:"custom-a",revision:"r1",
  configs:{"custom-a":provider("custom-a"),"custom-b":provider("custom-b")},
};

it("desktop enable sends explicit intent, retains previous selection on failure, then selects the requested provider on success", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  let saved = initial;
  const set = vi.fn()
    .mockRejectedValueOnce(new Error("无法启用该供应商：请检查凭据及默认模型配置"))
    .mockImplementation(async (_key,data:ApiProvidersData) => {
      saved = {...initial,current:data.current};
    });
  const get = vi.fn(async () => ({apiProviders:saved}));
  vi.stubGlobal("electronAPI",{platform:"darwin",settings:{get,set}});
  const enable = () => [...host.querySelectorAll("button")].find(b => b.textContent === uiText("ui.ProviderSettings.enable"))!;
  const active = () => host.querySelector('[data-provider-active="true"]')?.textContent;
  try {
    await act(async () => {useSettingsStore.setState({apiProviders:initial});root.render(<ProvidersManager/>);});
    expect(active()).toContain("custom-a");
    await act(async () => enable().click());
    expect(set).toHaveBeenLastCalledWith("apiProviders",{...initial,current:"custom-b",explicitActivation:true});
    expect(active()).toContain("custom-a");
    await act(async () => enable().click());
    expect(active()).toContain("custom-b");
    await act(async () => {await useSettingsStore.getState().setApiProviders(initial);});
    expect(set).toHaveBeenLastCalledWith("apiProviders",initial);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("the shared MiBo list without a desktop activation callback uses the original persist contract", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const persist = vi.fn(async () => true);
  try {
    await act(async () => root.render(<ProviderList compactHeader apiProviders={initial} persist={persist} readSaved={async()=>initial} reload={async()=>{}}/>));
    const enable = [...host.querySelectorAll("button")].find(b => b.textContent === uiText("ui.ProviderSettings.enable"))!;
    await act(async () => enable.click());
    expect(persist).toHaveBeenCalledWith({...initial,current:"custom-b"});
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
