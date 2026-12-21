// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { openEasyMintSshSettings, openMiBoSettings } from "../lib/settings-navigation";
import { uiText } from "../lib/i18n";
import { SettingsDialog } from "./SettingsDialog";

const hostAddOpened = vi.hoisted(() => vi.fn());
vi.mock("./settings/MintBotSettings", () => ({
  MiBoSettingsPageContent: ({ section, initialHostAdd, onHostAddOpened }: {
    section: string; initialHostAdd?: "ssh"; onHostAddOpened?: () => void;
  }) => {
    useEffect(() => {
      if (initialHostAdd) {
        hostAddOpened(section, initialHostAdd);
        onHostAddOpened?.();
      }
    }, [section, initialHostAdd, onHostAddOpened]);
    return <div>{section}</div>;
  },
}));
vi.mock("./settings/EasyMintSshSettings", () => ({ EasyMintSshSettings: () => <div>SSH settings fixture</div> }));
vi.mock("./settings/GeneralTab", () => ({ GeneralTab: () => null }));
vi.mock("./WindowControls", () => ({ WindowControls: () => null }));
vi.mock("../stores/settings-store", () => {
  const state = { loadFromElectron: vi.fn() };
  return { useSettingsStore: (select: (value: typeof state) => unknown) => select(state) };
});

it("returns an empty SSH chooser to MiBo Host / Add / SSH once without altering ordinary SSH settings visits", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const returnButton = () => [...node.querySelectorAll<HTMLButtonElement>("button")]
    .find(button => button.textContent === uiText("mintbot.host.returnAdd"));
  try {
    await act(async () => root.render(<SettingsDialog open onClose={() => {}} />));
    await act(async () => openEasyMintSshSettings());
    expect(node.textContent).toContain("SSH settings fixture");
    expect(returnButton()).toBeUndefined();

    await act(async () => openMiBoSettings("host"));
    await act(async () => openEasyMintSshSettings(true));
    expect(node.textContent).toContain("SSH settings fixture");
    await act(async () => returnButton()?.click());
    expect(node.querySelector("h1")?.textContent).toBe(uiText("settings.workspace.host"));
    expect(hostAddOpened).toHaveBeenCalledExactlyOnceWith("host", "ssh");
    await act(async () => openEasyMintSshSettings());
    expect(returnButton()).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});
