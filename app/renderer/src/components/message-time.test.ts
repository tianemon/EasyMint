// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoChatMessage, UserBubble } from "./ChatPanel";
import { mapSessionMessages, type ChatMessage } from "./chat-utils";
import { useChatStore } from "../stores/chat-store";

vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "TEXT", tokenizeLines: () => [] }));

const sent = Date.parse("2026-12-04T06:26:10Z");
const started = Date.parse("2026-12-04T06:26:20Z");
const finished = Date.parse("2026-12-04T06:28:05Z");

describe("message times", () => {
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

  it("shows the user time while hiding actions, and enables edit on focus", async () => {
    const edit = vi.fn();
    const msg: ChatMessage = { id: 1, role: "user", text: "短", timestamp: sent, entryId: "user" };
    await act(async () => root.render(createElement(MemoChatMessage, {
      msg, streaming: false, busy: false, sid: "message-time-ui", onPin: () => {}, onRegenerate: () => {}, onContextMenu: () => {},
      userBubble: (message, actions) => createElement(UserBubble, { msg: message, actions, onStartEdit: edit }),
    })));
    expect(container.querySelector("time")?.getAttribute("datetime")).toBe(new Date(sent).toISOString());
    expect(container.querySelector(".user-message-footer [inert]")).not.toBeNull();
    const shell = container.querySelector<HTMLElement>(".user-message-shell")!;
    await act(async () => shell.focus());
    expect(container.querySelector(".user-message-footer [inert]")).toBeNull();
    const button = container.querySelector<HTMLButtonElement>('.user-message-footer button[aria-label="编辑消息"]');
    expect(button).not.toBeNull();
    await act(async () => button!.click());
    expect(edit).toHaveBeenCalledOnce();
  });

  it("renders assistant completion instead of its earlier creation time", async () => {
    const entries = [{ kind: "text" as const, text: "answer", timestamp: started }];
    const msg: ChatMessage = { id: 2, role: "ai", timestamp: started, completedAt: finished, entries, stopReason: "stop" };
    await act(async () => root.render(createElement(MemoChatMessage, {
      msg, conclusions: entries, streaming: false, busy: false, sid: "message-time-ui",
      userBubble: () => createElement("div"), onPin: () => {}, onRegenerate: () => {}, onContextMenu: () => {},
    })));
    expect(container.querySelector("time")?.getAttribute("datetime")).toBe(new Date(finished).toISOString());
  });
});
