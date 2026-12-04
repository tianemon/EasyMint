// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { uiI18n } from "../../lib/i18n";
import { VoiceInputSettingsDialog } from "./VoiceInputSettings";

it("shows a saved key as dots and only checks the reuse option before a key is configured", async () => {
  const oldApi = window.electronAPI;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const canReuseDeepSeekKey = vi.fn(async () => true);
  const close = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(window, { electronAPI: { voiceInput: { canReuseDeepSeekKey } } });
  try {
    await uiI18n.changeLanguage("zh-CN");
    await act(async () => root.render(createElement(VoiceInputSettingsDialog, { configured: true, onClose: close })));
    const key = () => document.querySelector<HTMLInputElement>('input[type="password"]')!;
    const dialog = () => document.querySelector('[role="dialog"]')!;
    expect(key().placeholder).toMatch(/^•+$/u);
    expect(key().value).toBe("");
    expect(key().nextElementSibling?.tagName).toBe("P");
    expect(dialog().textContent).not.toContain("是否使用");
    expect(canReuseDeepSeekKey).not.toHaveBeenCalled();

    await act(async () => root.render(createElement(VoiceInputSettingsDialog, { configured: false, onClose: close })));
    expect(key().placeholder).toBe("sk-…");
    expect(dialog().textContent).toContain("是否使用 DeepSeek 模型的 API Key？");
    expect(canReuseDeepSeekKey).toHaveBeenCalledOnce();

    await act(async () => root.render(createElement(VoiceInputSettingsDialog, { configured: true, onClose: close })));
    expect(dialog().textContent).not.toContain("使用现有 Key");
    expect(canReuseDeepSeekKey).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.assign(window, { electronAPI: oldApi });
    vi.unstubAllGlobals();
  }
});
