// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoChatMessage, UserBubble } from "./ChatPanel";
import { MessageTime } from "./ChatBubbleActions";
import { mapSessionMessages, type ChatMessage } from "./chat-utils";
import { useChatStore } from "../stores/chat-store";

vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "TEXT", tokenizeLines: () => [] }));

const sent = Date.parse("2026-12-04T06:26:10Z");
const started = Date.parse("2026-12-04T06:26:20Z");
const finished = Date.parse("2026-12-04T06:28:05Z");

describe("message times", () => {
  it("formats the same instant in the local time zone, including daylight saving", () => {
    const previous = process.env.TZ;
    const summer = Date.parse("2026-07-04T06:26:00Z");
    const render = (timestamp: number) => renderToStaticMarkup(createElement(MessageTime, { timestamp }));
    try {
      process.env.TZ = "Asia/Shanghai";
      expect(render(summer)).toContain(">14:26</time>");
      process.env.TZ = "America/New_York";
      expect(render(summer)).toContain(">02:26</time>");
      expect(render(Date.parse("2026-12-04T06:26:00Z"))).toContain(">01:26</time>");
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it("keeps the sent time and persisted completion time when history is reopened", () => {
    const [user, assistant, fallback, missing] = mapSessionMessages([
      { type: "user", message: { content: "question", timestamp: sent }, created_at: started, persisted_at: started },
      { type: "assistant", message: { content: [{ type: "text", text: "answer" }], timestamp: started }, created_at: finished, persisted_at: finished },
      { type: "user", message: { content: "older" }, created_at: sent },
      { type: "user", message: { content: "unknown", timestamp: NaN } },
    ]);
    expect(user?.timestamp).toBe(sent);
    expect(assistant).toMatchObject({ timestamp: started, completedAt: finished });
    expect(fallback?.timestamp).toBe(sent);
    expect(missing?.timestampUnavailable).toBe(true);
  });

  it("uses persisted acknowledgement times without changing assistant ordering time", () => {
    const sid = "message-time-test";
    useChatStore.getState().loadSession(sid, [
      { id: 1, role: "user", timestamp: sent - 2000 },
      { id: 2, role: "ai", timestamp: started, piTs: started },
    ]);
    useChatStore.getState().setMessageEntryId(sid, 1, "user", { messageTimestamp: sent, persistedAt: started });
    useChatStore.getState().setMessageEntryId(sid, 2, "assistant", { messageTimestamp: started, persistedAt: finished });
    expect(useChatStore.getState().messagesBySession[sid]).toMatchObject([
      { timestamp: sent, entryId: "user" },
      { timestamp: started, piTs: started, completedAt: finished, entryId: "assistant" },
    ]);
    useChatStore.getState().evictSession(sid);
  });
});

describe("message footer", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

  it("shows and hides the user time together with the actions, and enables edit on focus", async () => {
    const edit = vi.fn();
    const msg: ChatMessage = { id: 1, role: "user", text: "短", timestamp: sent, entryId: "user" };
    await act(async () => root.render(createElement(MemoChatMessage, {
      msg, streaming: false, busy: false, sid: "message-time-ui", onPin: () => {}, onRegenerate: () => {}, onContextMenu: () => {},
      userBubble: (message, actions) => createElement(UserBubble, { msg: message, actions, onStartEdit: edit }),
    })));
    const time = container.querySelector("time")!;
    expect(time.getAttribute("datetime")).toBe(new Date(sent).toISOString());
    expect(time.closest(".bubble-actions-controls")?.hasAttribute("inert")).toBe(true);
    expect(time.nextElementSibling?.querySelector("button")).not.toBeNull();
    const shell = container.querySelector<HTMLElement>(".user-message-shell")!;
    await act(async () => shell.focus());
    expect(time.closest(".bubble-actions-controls")?.hasAttribute("inert")).toBe(false);
    const button = container.querySelector<HTMLButtonElement>('.user-message-footer button[aria-label="编辑消息"]');
    expect(button).not.toBeNull();
    await act(async () => button!.click());
    expect(edit).toHaveBeenCalledOnce();
    await act(async () => shell.blur());
    expect(time.closest(".bubble-actions-controls")?.hasAttribute("inert")).toBe(true);
  });

  it("places assistant actions before the completion time and reveals both on hover", async () => {
    const entries = [{ kind: "text" as const, text: "answer", timestamp: started }];
    const msg: ChatMessage = { id: 2, role: "ai", timestamp: started, completedAt: finished, durationMs: 100, entries, stopReason: "stop" };
    await act(async () => root.render(createElement(MemoChatMessage, {
      msg, conclusions: entries, streaming: false, busy: false, sid: "message-time-ui",
      userBubble: () => createElement("div"), onPin: () => {}, onRegenerate: () => {}, onContextMenu: () => {},
    })));
    const time = container.querySelector("time")!;
    expect(time.getAttribute("datetime")).toBe(new Date(finished).toISOString());
    const controls = time.closest<HTMLElement>(".bubble-actions-controls")!;
    expect(controls.hasAttribute("inert")).toBe(true);
    expect(controls.firstElementChild?.querySelector('button[aria-label="复制"]')).not.toBeNull();
    expect(controls.lastElementChild).toBe(time);
    expect(controls.nextElementSibling?.classList.contains("bubble-actions-metadata")).toBe(true);
    const conclusion = container.querySelector<HTMLElement>(".msg-conclusion")!;
    await act(async () => conclusion.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(controls.hasAttribute("inert")).toBe(false);
    vi.useFakeTimers();
    try {
      await act(async () => conclusion.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })));
      await act(async () => vi.advanceTimersByTime(1000));
      expect(controls.hasAttribute("inert")).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});
