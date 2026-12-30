import { AGENT_CORE, CHAT_REPLY_RULES, INLINE_PAGE_RULES } from "./agent-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentService } from "./agent-service";
import type { Store } from "./store";
import type { AgentSessionEvent } from "./pi-sdk";
import { broadcast } from "./ipc-broadcast";

import { getAgentDeliveryRules } from "./agent-context-rules";
import { PERMISSION_RULES_PROMPT } from "./prompt-sections";
import * as piSessions from "./pi-session";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp" }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));


function create(session?: object) {
  const service = new AgentService({ getSettings: () => ({ memory: { enabled: false } }) } as unknown as Store);
  const internals = service as unknown as {
    activeChats: Map<string, unknown>;
    buildSystemPrompt(path: string): string;
  };
  if (session) internals.activeChats.set("chat-health", { chatId: "chat-health", sessionId: "session-health", session, abortController: new AbortController() });
  return { service, internals };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe("final prompt assembly", () => {
  it("routes a background worker as a task even with a custom main-role prompt", async () => {
    const { service } = create();
    const execution = service as unknown as {
      getModel(): Promise<unknown>;
      buildExtraTools(): Promise<unknown>;
      promptAndBridge(): Promise<void>;
    };
    vi.spyOn(execution, "getModel").mockResolvedValue({ id: "fixture" });
    vi.spyOn(execution, "buildExtraTools").mockResolvedValue({ tools: [] });
    vi.spyOn(execution, "promptAndBridge").mockResolvedValue();
    const factory = vi.spyOn(piSessions, "createPiSession").mockResolvedValue({ sessionId: "worker" } as never);
    const dispose = vi.spyOn(piSessions, "disposePiSession").mockResolvedValue();
    await service.runWorker("/tmp/health-project", "AUTHORIZED_TASK", {} as never);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce());
    expect(factory).toHaveBeenCalledOnce();
    expect(factory.mock.calls[0][0]).toMatchObject({ deliveryMode: "task", systemPrompt: expect.stringContaining("EasyMint") });
  });
  it("owns user-facing formats in a single core section and advertises only supported page rendering", () => {
    const {internals} = create();
    expect(internals.buildSystemPrompt("/tmp/visual-project")).not.toContain(CHAT_REPLY_RULES);
    const projectChat = getAgentDeliveryRules("conversation", true);
    for (const section of [CHAT_REPLY_RULES, INLINE_PAGE_RULES]) expect(projectChat.split(section)).toHaveLength(2);
    expect(getAgentDeliveryRules("conversation")).toContain(CHAT_REPLY_RULES);
    expect(getAgentDeliveryRules("conversation")).not.toContain(INLINE_PAGE_RULES);
    expect(getAgentDeliveryRules("task", true)).not.toContain(CHAT_REPLY_RULES);
    expect(getAgentDeliveryRules("task", true)).not.toContain(INLINE_PAGE_RULES);
  });
  it("keeps the runtime base separate from editable role and thinking language preferences", () => {
    const { internals } = create();
    const prompt = internals.buildSystemPrompt("/tmp/health-project");
    expect(prompt).not.toContain("项目经理 + 架构师");
    expect(prompt).toContain("/tmp/health-project");
    expect(prompt.split(PERMISSION_RULES_PROMPT)).toHaveLength(2);
    expect(prompt).not.toContain(AGENT_CORE);
    expect(prompt).not.toContain("<thinking_language>");
  });
});

describe("manual compaction during a reply", () => {
  it.each([true, false])("waits for the owning prompt and runs only on completion (%s)", async completed => {
    const compact = vi.fn(async () => {});
    const session = { model: {}, compact, subscribe: () => () => {} };
    const { service } = create(session);
    const chat = service.findActiveChat("session-health")!;
    const host = service as unknown as {
      activePromptSessions: Set<string>;
      launchPrompt(session: object, sid: string, id: string, text: string, chat: object): void;
      promptAndBridge(): Promise<boolean>;
      advanceChatQueue(sid: string): void;
    };
    let finish!: (ok: boolean) => void;
    vi.spyOn(host, "promptAndBridge").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const advance = vi.spyOn(host, "advanceChatQueue").mockImplementation(() => {});
    host.activePromptSessions.add(chat.sessionId);
    host.launchPrompt(session, chat.sessionId, chat.chatId, "hello", chat);
    const done = chat.promptDone;
    await service.compact(chat.sessionId);
    await service.compact(chat.sessionId);
    expect(compact).not.toHaveBeenCalled();
    host.activePromptSessions.delete(chat.sessionId);
    finish(completed);
    await done;
    expect(compact).toHaveBeenCalledTimes(completed ? 1 : 0);
    expect(advance).toHaveBeenCalledTimes(completed ? 1 : 0);
    if (completed) expect(compact).toHaveBeenCalledBefore(advance);
    expect(chat.manualCompactPending).toBe(false);
  });
});

describe("bounded stale SDK recovery", () => {
  it("steer returns a recoverable error instead of hanging or queuing into stale busy state", async () => {
    vi.useFakeTimers();
    const never = new Promise<void>(() => {});
    const steer = vi.fn();
    const { service } = create({ isStreaming: true, abort: () => never, waitForIdle: () => never, steer });
    const result = service.steer("session-health", "new message").catch(error => error);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await result).toMatchObject({ message: expect.stringContaining("会话尚未停止") });
    expect(steer).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("compact recovery failure releases its subscription and closes the UI waiting state", async () => {
    vi.useFakeTimers();
    const never = new Promise<void>(() => {});
    const unsub = vi.fn(); const compact = vi.fn();
    const { service } = create({ isStreaming: true, abort: () => never, waitForIdle: () => never, compact, subscribe: () => unsub });
    const result = service.compact("session-health");
    await vi.advanceTimersByTimeAsync(8000); await result;
    expect(unsub).toHaveBeenCalledOnce(); expect(compact).not.toHaveBeenCalled();
    expect(broadcast).toHaveBeenCalledWith("agent:context-summarizing", expect.objectContaining({ type: "done" }));
    expect(broadcast).toHaveBeenCalledWith("agent:stream", expect.objectContaining({ type: "error", canRetry: true }));
    expect(vi.getTimerCount()).toBe(0);
  });
  it("successful compaction releases its subscription without leaking timers", async () => {
    vi.useFakeTimers();
    const unsub = vi.fn();
    const { service } = create({ isStreaming: false, compact: async () => {}, subscribe: () => unsub });
    await service.compact("session-health");
    expect(unsub).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
  });
  it.each(["success", "failure"] as const)("keeps a single manual compaction active until the SDK reports %s", async outcome => {
    vi.useFakeTimers();
    let finishSdk!: () => void;
    const sdkPending = new Promise<void>(resolve => { finishSdk = resolve; });
    let listener: ((event: AgentSessionEvent) => void) | undefined;
    const unsubscribe = vi.fn(() => { listener = undefined; });
    const subscribe = vi.fn((next: typeof listener) => { listener = next; return unsubscribe; });
    const abortCompaction = vi.fn();
    const errorMessage = "SDK summarization failed";
    const summary = "SDK summary";
    const compact = vi.fn(async () => {
      listener?.({ type: "compaction_start", reason: "manual" });
      await sdkPending;
      const terminal = { type: "compaction_end", reason: "manual", aborted: false, willRetry: false } as const;
      if (outcome === "failure") {
        listener?.({ ...terminal, result: undefined, errorMessage });
        throw new Error(errorMessage); // Pi rejects after emitting the failure event.
      }
      listener?.({ ...terminal, result: { summary, firstKeptEntryId: "kept", tokensBefore: 100 } });
    });
    const { service } = create({ isStreaming: false, compact, abortCompaction, subscribe, getContextUsage: () => undefined });
    const events = () => vi.mocked(broadcast).mock.calls.map(([channel, payload]) =>
      [channel, (payload as { type?: string })?.type]);
    const first = service.compact("session-health");
    const waiting = [["agent:context-summarizing", "compact"], ["agent:stream", "compacting"]];
    expect(events()).toEqual(waiting);

    // Cross the old host deadline without settling. A second request must not clear this run.
    await vi.advanceTimersByTimeAsync(120_001);
    await expect(service.compact("session-health")).rejects.toThrow("会话正在处理另一项操作");
    expect(compact).toHaveBeenCalledOnce();
    expect(subscribe).toHaveBeenCalledOnce();
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(abortCompaction).not.toHaveBeenCalled();
    expect(events()).toEqual(waiting);

    finishSdk();
    await first;
    const completed = [
      ...waiting,
      ["agent:stream", outcome === "success" ? "compacted" : "error"],
      ["agent:stream", "compaction_finished"],
      ["agent:context-summarizing", "done"],
    ];
    expect(events()).toEqual(completed);
    expect(broadcast).toHaveBeenCalledWith("agent:stream", expect.objectContaining(outcome === "success"
      ? { type: "compacted", summary }
      : { type: "error", message: errorMessage, operation: "compaction" }));
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_001);
    expect(events()).toEqual(completed);
    expect(abortCompaction).not.toHaveBeenCalled();
  });
});
