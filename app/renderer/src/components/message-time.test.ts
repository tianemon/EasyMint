// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoChatMessage, UserBubble } from "./ChatPanel";
import { MessageTime } from "./ChatBubbleActions";
import { claimEntryBubble, mapSessionMessages, type ChatMessage } from "./chat-utils";
import { buildTurnTimings } from "./chat-turn-presentation";
import { uiI18n } from "../lib/i18n";
import { useChatStore } from "../stores/chat-store";

vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "TEXT", tokenizeLines: () => [] }));

const sent = Date.parse("2026-12-04T06:26:10Z");
const started = Date.parse("2026-12-04T06:26:20Z");
const finished = Date.parse("2026-12-04T06:28:05Z");

describe("message times", () => {
  it("uses the runtime's local time zone when displaying a message", () => {
    const expected = new Intl.DateTimeFormat(uiI18n.resolvedLanguage, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(sent);
    expect(renderToStaticMarkup(createElement(MessageTime, { timestamp: sent }))).toContain(`>${expected}</time>`);
  });

  it("formats the same instant in the local time zone, including daylight saving", () => {
    const summer = Date.parse("2026-07-04T06:26:00Z");
    const render = (timestamp: number) => renderToStaticMarkup(createElement(MessageTime, { timestamp }));
    const NativeDateTimeFormat = Intl.DateTimeFormat;
    let localZone = "Asia/Shanghai";
    // Simulate the runtime's local zone only when the component has not explicitly selected one.
    // Unlike changing process.env.TZ, this also works in Vitest worker threads.
    const format = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locales, options) {
      return new NativeDateTimeFormat(locales, { ...options, timeZone: options?.timeZone ?? localZone });
    });
    try {
      expect(render(summer)).toContain(">14:26</time>");
      localZone = "America/New_York";
      expect(render(summer)).toContain(">02:26</time>");
      expect(render(Date.parse("2026-12-04T06:26:00Z"))).toContain(">01:26</time>");
    } finally { format.mockRestore(); }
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

  it("keeps the local send and execution start times when a later entry is acknowledged", () => {
    const sid = "message-time-test";
    const localSend = sent - 2000;
    useChatStore.getState().loadSession(sid, [
      { id: 1, role: "user", timestamp: localSend },
      { id: 2, role: "ai", timestamp: started, piTs: started, streaming: true,
        entries: [{ kind: "text", text: "answer", timestamp: started }] },
    ]);
    const pending = [{ id: 1, ts: localSend }];
    const target = claimEntryBubble(useChatStore.getState().messagesBySession[sid] ?? [], { entryRole: "user", entryId: "user", timestamp: sent }, pending, sent);
    expect(target?.id).toBe(1);
    useChatStore.getState().setMessageEntryId(sid, 1, "user", { persistedAt: started });
    useChatStore.getState().setMessageEntryId(sid, 2, "assistant", { persistedAt: finished });
    expect(useChatStore.getState().messagesBySession[sid]).toMatchObject([
      { timestamp: localSend, entryId: "user" },
      { timestamp: started, piTs: started, completedAt: finished, entryId: "assistant" },
    ]);
    expect(buildTurnTimings(useChatStore.getState().messagesBySession[sid] ?? [], true).get(1)?.startedAt).toBe(localSend);
    useChatStore.getState().setMessageEntryId(sid, 1, undefined, { resendAt: finished });
    expect(useChatStore.getState().messagesBySession[sid]?.[0]?.timestamp).toBe(finished);
    useChatStore.getState().evictSession(sid);
  });

  it("recovers a streaming reply after history replaces its old bubble without guessing its time", () => {
    const sid = "message-time-recovery";
    const store = useChatStore.getState();
    const question = { id: 1, role: "user" as const, text: "question", timestamp: sent };
    const oldEntries = [{ kind: "text", text: "older answer", timestamp: sent }];
    const finalEntries = [{ kind: "text", text: "new answer", timestamp: started }];
    store.loadSession(sid, [question]);
    const oldLiveId = store.insertUserMsgAt(sid, { role: "ai", entries: finalEntries, timestamp: started, streaming: true }, started);
    // The disk snapshot reuses the old live id for a completed historical answer.
    store.loadSession(sid, [question, { id: oldLiveId, role: "ai", entries: oldEntries, timestamp: sent }]);
    const recoveredId = store.replaceAiEntriesById(sid, oldLiveId, finalEntries, { piTs: started });
    expect(recoveredId).not.toBe(oldLiveId);
    expect(useChatStore.getState().messagesBySession[sid]?.find(m => m.id === oldLiveId)?.entries).toEqual(oldEntries);
    expect(claimEntryBubble(useChatStore.getState().messagesBySession[sid] ?? [], { entryRole: "assistant", entryId: "new" }, [])).toBeUndefined();
    const target = claimEntryBubble(useChatStore.getState().messagesBySession[sid] ?? [], { entryRole: "assistant", entryId: "new", timestamp: started }, []);
    expect(target?.id).toBe(recoveredId);
    expect(target?.completedAt).toBeUndefined();
    store.setMessageEntryId(sid, recoveredId, "new", { persistedAt: finished });
    expect(useChatStore.getState().messagesBySession[sid]?.find(m => m.id === recoveredId)).toMatchObject({ piTs: started, completedAt: finished });
    useChatStore.getState().evictSession(sid);
  });

  it("uses the new send time when resending a message that had an earlier ordering time", () => {
    const sid = "message-time-resend";
    const store = useChatStore.getState();
    store.loadSession(sid, [
      { id: 1, role: "user", timestamp: sent, piTs: sent, entryId: "old" },
      { id: 2, role: "ai", timestamp: finished, streaming: true,
        entries: [{ kind: "text", text: "answer", timestamp: finished }] },
    ]);
    store.setMessageEntryId(sid, 1, undefined, { resendAt: started });
    const messages = useChatStore.getState().messagesBySession[sid] ?? [];
    expect(messages[0]).toMatchObject({ timestamp: started });
    expect(messages[0]?.piTs).toBeUndefined();
    expect(buildTurnTimings(messages, true).get(1)?.startedAt).toBe(started);
    store.evictSession(sid);
  });

  it("does not assign a completion time when the assistant identity is ambiguous", () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const messages: ChatMessage[] = [
        { id: 1, role: "ai", timestamp: started, piTs: started },
        { id: 2, role: "ai", timestamp: started, piTs: started },
      ];
      const event = { entryRole: "assistant", entryId: "entry", timestamp: started };
      expect(claimEntryBubble(messages, event, [])).toBeUndefined();
      expect(messages.every(message => message.entryId === undefined && message.completedAt === undefined)).toBe(true);
      messages[0]!.entryId = "already-claimed";
      expect(claimEntryBubble(messages, event, [])?.id).toBe(2);
    } finally { warning.mockRestore(); }
  });

  it.each([undefined, NaN, Infinity, -Infinity, 9e15])("does not match an invalid assistant timestamp: %s", timestamp => {
    const messages: ChatMessage[] = [{ id: 1, role: "ai", timestamp: started, piTs: timestamp }];
    expect(claimEntryBubble(messages, { entryRole: "assistant", entryId: "entry", timestamp }, [])).toBeUndefined();
  });

  it.each([undefined, NaN, Infinity])("keeps the user pending when its timestamp is invalid: %s", timestamp => {
    const messages: ChatMessage[] = [{ id: 1, role: "user", timestamp: sent, text: "question" }];
    const pending = [{ id: 1, ts: sent }];
    expect(claimEntryBubble(messages, { entryRole: "user", entryId: "entry", timestamp }, pending, sent)).toBeUndefined();
    expect(pending).toHaveLength(1);
    expect(claimEntryBubble(messages, { entryRole: "user", entryId: "entry", timestamp: sent }, pending, sent)?.id).toBe(1);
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

  it("keeps MiBo attribution outside the copied text and never infers it from a quoted label", async () => {
    const text = "MiBo 转发：检查本次修改";
    const [direct, forwarded] = mapSessionMessages([
      { type: "user", uuid: "one", message: { content: text } },
      { type: "user", uuid: "two", message: { content: text, details: { source: "mintbot", messageId: "run-id" } } },
    ]);
    expect(forwarded).toMatchObject({ sourceMessageId: "run-id", text });
    for (const msg of [direct!, forwarded!]) {
      await act(async () => root.render(createElement(UserBubble, { msg, actions: { text, sid: "one", visible: false } })));
      expect(container.querySelector(".msg-bubble-user")?.textContent.trimEnd()).toBe(text);
      expect(container.querySelector(".lucide-forward") !== null).toBe(msg === forwarded);
    }
  });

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
    expect(container.querySelector('button[aria-label="钉住"]')).toBeNull();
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
    const pin=vi.fn();
    const msg: ChatMessage = { id: 2, entryId:"assistant-entry", role: "ai", timestamp: started, completedAt: finished, durationMs: 100, usage: {inputTokens:90, outputTokens:20, cacheReadTokens:10}, entries, stopReason: "stop" };
    await act(async () => root.render(createElement(MemoChatMessage, {
      msg, conclusions: entries, streaming: false, busy: false, sid: "message-time-ui",
      userBubble: () => createElement("div"), onPin: pin, onRegenerate: () => {}, onContextMenu: () => {},
    })));
    const time = container.querySelector("time")!;
    expect(time.getAttribute("datetime")).toBe(new Date(finished).toISOString());
    const controls = time.closest<HTMLElement>(".bubble-actions-controls")!;
    expect(controls.hasAttribute("inert")).toBe(true);
    expect(controls.firstElementChild?.querySelector('button[aria-label="复制"]')).not.toBeNull();
    expect(controls.lastElementChild).toBe(time);
    expect(controls.nextElementSibling?.classList.contains("bubble-actions-metadata")).toBe(true);
    expect(controls.nextElementSibling?.textContent).toContain("10.00%");
    expect(controls.nextElementSibling?.textContent).not.toContain("0.1s");
    const conclusion = container.querySelector<HTMLElement>(".msg-conclusion")!;
    await act(async () => conclusion.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(controls.hasAttribute("inert")).toBe(false);
    const pinButton=controls.querySelector<HTMLButtonElement>('button[aria-label="钉住"]');
    expect(pinButton).not.toBeNull();
    await act(async()=>pinButton!.click()); expect(pin).toHaveBeenCalledWith("answer","assistant-entry");
    vi.useFakeTimers();
    try {
      await act(async () => conclusion.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })));
      await act(async () => vi.advanceTimersByTime(1000));
      expect(controls.hasAttribute("inert")).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});
