// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { mergeNativeAiEdit, type NativeAiEdit, type NativeAiSettings as Config } from "@shared/native-ai";
import { NativeAiSettings } from "./NativeAiSettings";
import { useSettingsStore } from "../../stores/settings-store";

it("a delayed window saving routing cannot revive image generation, even before the settings broadcast", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const original = window.electronAPI;
  const listeners = new Set<() => void>();
  const roots = [document.createElement("div"), document.createElement("div")];
  const views = roots.map((node) => createRoot(node));
  const old = useSettingsStore.getState();
  let current: Config = { imageEnabled: true, imageModel: { provider: "example", model: "draw" } };
  try {
    useSettingsStore.setState({ loadFromElectron: async () => {} });
    Object.assign(window, {
      electronAPI: {
        settings: {
          get: async () => ({ nativeAi: structuredClone(current) }),
          set: async (key: string, edit: NativeAiEdit) => {
            expect(key).toBe("nativeAi");
            current = mergeNativeAiEdit(current, edit);
          },
          onNativeReady: (cb: () => void) => {
            listeners.add(cb);
            return () => listeners.delete(cb);
          },
        },
        agent: { nativeAiModels: async () => ({ image: [{ provider: "example", model: "draw", name: "draw" }], chat: [] }) },
      },
    });
    await act(async () => {
      for (const view of views) view.render(<NativeAiSettings />);
    });
    const toggle = (i: number) => roots[i]!.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    await act(async () => toggle(0).click());
    expect(current.imageEnabled).toBe(false);
    expect(toggle(1).getAttribute("aria-checked")).toBe("true");
    await act(async () => roots[1]!.querySelector<HTMLButtonElement>("section .btn-accent")!.click());
    expect(current.imageEnabled).toBe(false);
    expect(current.imageModel?.model).toBe("draw");
    await act(async () => toggle(0).click());
    await act(async () => {
      listeners.forEach((notify) => notify());
    });
    expect(toggle(1).getAttribute("aria-checked")).toBe("true");
  } finally {
    await act(async () => {
      for (const view of views) view.unmount();
    });
    useSettingsStore.setState(old);
    Object.assign(window, { electronAPI: original });
    vi.unstubAllGlobals();
  }
});
