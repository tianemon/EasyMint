import { describe, expect, it, vi } from "vitest";
import type { AgentSessionEvent } from "./pi-sdk";
import { bridgeSessionEvents, createMessageEntryTracker, entryAppendedEvent, eventWithoutImageData } from "./event-bridge";

describe("Pi settled and response metadata", () => {
  it("forwards encoded tool images to the desktop while keeping replay metadata small", () => {
    const onEvent = vi.fn();
    const image = { type: "image", mimeType: "image/png", data: "YWJj" };
    bridgeSessionEvents({ type: "message_start", message: { role: "toolResult", toolCallId: "read-1", toolName: "read",
      content: [{ type: "text", text: "Read image" }, image, { type: "image", mimeType: "text/html", data: "bad" }], isError: false } } as AgentSessionEvent,
    { onEvent, setPendingResult: vi.fn(), getSession: () => null });
    const event = onEvent.mock.calls[0]![0];
    expect(event).toMatchObject({ type: "tool_result", toolCallId: "read-1", content: "Read image", images: [image], imageCount: 1 });
    expect(eventWithoutImageData(event)).toMatchObject({ type: "tool_result", toolCallId: "read-1", imageCount: 1 });
    expect(eventWithoutImageData(event)).not.toHaveProperty("images");
    expect(event.images).toEqual([image]);
  });
  it("does not end on a retried low-level run and distinguishes final cancellation", () => {
    const setPendingResult = vi.fn(), onEvent = vi.fn();
    const callbacks = { onEvent, setPendingResult, getSession: () => ({ getLastAssistantText: () => "", messages: [{ role: "assistant", stopReason: "error" }] }) };
    bridgeSessionEvents({ type: "agent_end", willRetry: true, messages: [] } as AgentSessionEvent, callbacks);
    expect(setPendingResult).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();
    bridgeSessionEvents({ type: "agent_settled", aborted: true }, callbacks);
    expect(setPendingResult).toHaveBeenLastCalledWith(expect.objectContaining({ type: "turn_end", outcome: "cancelled" }));
    bridgeSessionEvents({ type: "agent_settled", aborted: false }, callbacks);
    expect(setPendingResult).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: "failed" }));
  });
  it.each([
    { type: "compaction_end", aborted: true },
    { type: "compaction_end", aborted: false, errorMessage: "failed" },
    { type: "compaction_end", aborted: false, result: { summary: "summary" } },
  ])("ends the compaction UI lifetime for $aborted / $errorMessage", event => {
    const onEvent = vi.fn();
    bridgeSessionEvents(event as AgentSessionEvent, { onEvent, setPendingResult: vi.fn(), getSession: () => null });
    expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ type: "compaction_finished" }));
    const types = onEvent.mock.calls.map(([event]) => event.type);
    expect(types.includes("compacted")).toBe("result" in event);
    expect(types.includes("error")).toBe("errorMessage" in event);
  });

  it("preserves the physical model and zero response/tool durations", () => {
    const onEvent = vi.fn();
    const callbacks = { onEvent, setPendingResult: vi.fn(), getSession: () => null };
    bridgeSessionEvents({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "done" }], provider: "physical", model: "fast", durationMs: 0 } } as AgentSessionEvent, callbacks);
    expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ provider: "physical", model: "fast", durationMs: 0 }));
    bridgeSessionEvents({ type: "tool_execution_end", toolCallId: "id", toolName: "edit", durationMs: 0 } as AgentSessionEvent, callbacks);
    expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ type: "tool_done", durationMs: 0 }));
  });
});

describe("message entry tracking", () => {
  it.each([null, 0, "", "0", "2026-12-04", "2026-02-30T06:00:00Z", "invalid"])("does not invent a persisted time from %s", timestamp => {
    const event = entryAppendedEvent({ type: "message", id: "assistant", parentId: null, timestamp,
      message: { role: "assistant", content: [], timestamp: 1 } } as never);
    expect(event).not.toHaveProperty("persistedAt");
  });

  it("preserves an explicit epoch timestamp", () => {
    const event = entryAppendedEvent({ type: "message", id: "assistant", parentId: null, timestamp: "1970-01-01T00:00:00.000Z",
      message: { role: "assistant", content: [], timestamp: 1 } } as never);
    expect(event?.persistedAt).toBe(0);
  });

  it.each(["2026-12-04T14:26:00+08:00", "2026-12-04T14:26:00+0800"])("accepts an explicit timezone offset: %s", timestamp => {
    const event = entryAppendedEvent({ type: "message", id: "assistant", parentId: null, timestamp,
      message: { role: "assistant", content: [], timestamp: 1 } } as never);
    expect(event?.persistedAt).toBe(Date.parse("2026-12-04T06:26:00Z"));
  });

  it("accepts a valid leap-day timestamp", () => {
    const event = entryAppendedEvent({ type: "message", id: "assistant", parentId: null, timestamp: "2024-02-29T00:00:00.000Z",
      message: { role: "assistant", content: [], timestamp: 1 } } as never);
    expect(event?.persistedAt).toBe(Date.parse("2024-02-29T00:00:00Z"));
  });

  it("ignores already-persisted custom messages and non-bubble roles", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const emit = vi.fn();
      const tracker = trackerFor([{ type: "custom_message", id: "custom", customType: "system_message", content: "setup", display: true }], emit);
      for (const role of ["custom", "toolResult", "system", "compactionSummary"]) {
        tracker.observe({ type: "message_end", message: { role, content: "setup" } } as AgentSessionEvent);
      }
      await Promise.resolve();
      tracker.observe({ type: "agent_end", willRetry: false, messages: [] } as AgentSessionEvent);
      expect(warn).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  it("backfills user and assistant identities after persistence, even with matching timestamps", async () => {
    const emit = vi.fn(), entries: unknown[] = [];
    const user = { role: "user", content: "hello", timestamp: 1 };
    const assistant = { role: "assistant", content: [], timestamp: 1 };
    const tracker = trackerFor(entries, emit);
    tracker.observe({ type: "message_end", message: user } as AgentSessionEvent);
    entries.push({ type: "message", id: "user-id", timestamp: "2026-12-04T06:26:00.000Z", message: user });
    await Promise.resolve();
    tracker.observe({ type: "message_end", message: assistant } as AgentSessionEvent);
    entries.push({ type: "message", id: "assistant-id", timestamp: "2026-12-04T06:27:00.000Z", message: assistant });
    await Promise.resolve();
    tracker.flush();
    expect(emit.mock.calls.map(([event]) => [event.entryId, event.entryRole])).toEqual([["user-id", "user"], ["assistant-id", "assistant"]]);
    expect(emit.mock.calls[1]?.[0]).toMatchObject({ timestamp: 1, persistedAt: Date.parse("2026-12-04T06:27:00.000Z") });
  });

  it("keeps the warning for a genuinely missing user message", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const tracker = trackerFor([], vi.fn());
      tracker.observe({ type: "message_end", message: { role: "user", content: "missing", timestamp: 1 } } as AgentSessionEvent);
      tracker.observe({ type: "agent_end", willRetry: false, messages: [] } as AgentSessionEvent);
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toContain("1 条消息");
    } finally { warn.mockRestore(); }
  });
});

function trackerFor(entries: unknown[], emit: (event: import("./event-bridge").PiChatEvent) => void) {
  return createMessageEntryTracker({ getSession: () => ({ sessionManager: { getEntries: () => entries } as unknown as import("./pi-sdk").SessionManager }), emit });
}

describe("current streaming activity", () => {
  it.each([['thinking_delta', 'thinking'], ['text_delta', 'text'], ['toolcall_delta', 'tool']])("preserves %s despite earlier content of another kind", (deltaType, activity) => {
    const onEvent = vi.fn();
    const message = { role: "assistant", content: [{type:"text",text:"earlier progress"}, {type:"thinking",thinking:"current reasoning"}] };
    bridgeSessionEvents({ type:"message_update", message, assistantMessageEvent:{type:deltaType, contentIndex:1, delta:"more", partial:message} } as AgentSessionEvent,
      {onEvent,setPendingResult:vi.fn(),getSession:()=>null});
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ activity, partial:true }));
  });
});
