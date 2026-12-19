// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import "../../lib/i18n";
import { LinkBrowserSetting } from "./LinkBrowserSetting";

it("默认选中内置，保存失败保留原值，支持切换和重开回显", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const set = vi.fn().mockRejectedValueOnce(new Error("failed")).mockResolvedValue(undefined);
  const get = vi.fn().mockResolvedValueOnce({}).mockResolvedValue({ linkBrowser: "system" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { settings: { get, set } });
  const choice = (value: string) => host.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
  try {
    await act(async () => root.render(<LinkBrowserSetting />));
    expect(choice("internal").checked).toBe(true);
    await act(async () => choice("system").click());
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(choice("internal").checked).toBe(true);
    await act(async () => choice("system").click());
    expect(set).toHaveBeenLastCalledWith("linkBrowser", "system");
    expect(choice("system").checked).toBe(true);
    await act(async () => root.render(<LinkBrowserSetting key="reopen" />));
    expect(choice("system").checked).toBe(true);
    await act(async () => choice("internal").click());
    expect(set).toHaveBeenLastCalledWith("linkBrowser", "internal");
    expect(choice("internal").checked).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
