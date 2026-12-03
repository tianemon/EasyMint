// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MintBotWindow } from "./MintBot";
import { uiI18n } from "../lib/i18n";

it("reveals a reply's copy action for two seconds when the pointer enters its bubble", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  const previousApi = window.electronAPI;
  Object.assign(window, { electronAPI: {
    platform: "darwin",
    mintBot: {
      view: async () => ({
        profile: { name: "MintBot", avatar: null }, generation: "initial", sequence: 0,
        messages: [{ ref: "reply", noticeId: "report", role: "assistant", text: "测试答复" }],
        busy: false, hasOlder: false, replyCount: 0, draftAttachments: [], target: null,
      }),
      onChange: () => () => {},
      activity: async () => {},
    },
  } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(MintBotWindow)));
    const bubble = host.querySelector<HTMLDivElement>(".mintbot-reply-bubble")!;
    const actions = host.querySelector<HTMLDivElement>(".mintbot-copy-action")!;
    const replyToReport = host.querySelector<HTMLButtonElement>(".mintbot-reply-actions > button");
    expect(replyToReport?.textContent).toBeTruthy();
    expect(bubble.tabIndex).toBe(0);
    expect(actions.dataset.visible).toBe("false");

    vi.useFakeTimers();
    await act(async () => bubble.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })));
    expect(actions.dataset.visible).toBe("true");
    await act(async () => { vi.advanceTimersByTime(1999); });
    expect(actions.dataset.visible).toBe("true");
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(actions.dataset.visible).toBe("false");

    await act(async () => {
      bubble.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
      bubble.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
    });
    expect(actions.dataset.visible).toBe("true");
    await act(async () => bubble.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body })));
    expect(actions.dataset.visible).toBe("false");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Object.assign(window, { electronAPI: previousApi });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
