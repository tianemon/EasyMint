// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { TurnFileChangeSummary } from "@shared/turn-file-changes";

vi.mock("./ChatInput", () => ({ ChatInput: () => null, AttachPreview: () => null }));
vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "text", tokenizeLines: () => [] }));
let options: { count: number; estimateSize: (index: number) => number };
const resizeItem = vi.fn();
const virtualizer = {
  getVirtualItems: () => Array.from({ length: options.count }, (_, index) => ({ index, key: index, start: index * 100 })),
  getTotalSize: () => options.count * 100, scrollToIndex: () => {}, resizeItem, measure: () => {}, measureElement: () => {},
};
vi.mock("@tanstack/react-virtual", () => ({ useVirtualizer: (value: typeof options) => { options = value; return virtualizer; } }));

it("keeps a supplemental diff-only row measurable and spaced after an interrupted tool run, and collapses it again on removal", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  const noopSubscription = () => () => {};
  const defaults = new Proxy({}, { get: (_target, key: string) => key.startsWith("on") ? noopSubscription : async () => undefined });
  const agent = new Proxy({
    getBufferedStream: async () => [], getDelegations: async () => [], readChatQueue: async () => [],
    busyState: async () => ({ busy: false, running: false, compacting: false, pendingAsks: [] }),
    contextImageStats: async () => ({ ok: true, candidates: [], encodedBytes: 0 }),
    getThinkingLevels: async () => ({ levels: [] }), getModelThinkingSupport: async () => false,
  }, { get: (target, key: string) => key in target ? target[key as keyof typeof target] : (defaults as Record<string, unknown>)[key] });
  let records: TurnFileChangeSummary[] = [];
  let changed: (root: string, sid: string) => void = () => {};
  const now = Date.now();
  const history = [
    { type: "user", uuid: "question", message: { timestamp: now - 3000, content: "修改文件" } },
    { type: "assistant", uuid: "edit", message: { timestamp: now - 2000, stopReason: "toolUse", content: [
      { type: "tool_use", id: "edit-1", name: "edit", input: { path: "probe.py" } },
    ] } },
    { type: "assistant", uuid: "tail", message: { timestamp: now - 1000, stopReason: "aborted", content: [
      { type: "thinking", thinking: "Stopped before final answer." },
    ] } },
    { type: "user", uuid: "follow-up", message: { timestamp: now, content: "继续" } },
  ];
  Object.defineProperty(window, "electronAPI", { configurable: true, value: {
    platform: "darwin", agent, settings: { get: async () => ({}), set: async () => {} },
    sessionCache: { read: async () => null, write: async () => {} }, conv: { messages: async () => history },
    conversation: { getModes: async () => [], get: async () => ({ main: {}, modes: [] }), onChanged: noopSubscription },
    memory: { sessionMode: async () => "off" }, project: defaults, file: defaults, shell: defaults,
    assets: { ...defaults, timeline: async () => [], onChange: noopSubscription }, voice: defaults,
    turnFileChanges: { list: async () => records, onChange: (cb: typeof changed) => { changed = cb; return () => {}; }, onError: noopSubscription },
  } });
  const { ChatPanel } = await import("./ChatPanel");
  const { useChatStore } = await import("../stores/chat-store");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const row = () => host.querySelector<HTMLElement>('[data-index="2"]')!;
  try {
    await act(async () => root.render(createElement(ChatPanel, { projectPath: "/project", sessionId: "diff-layout", tabId: "tab" })));
    expect(row()).toBeTruthy();
    expect(row().classList.contains("chat-flow-row")).toBe(false);
    expect(options.estimateSize(2)).toBe(0);
    expect(host.querySelector('[data-index="3"] .msg-bubble-user')?.textContent).toContain("继续");
    records = [{ id: "edit-run", anchorEntryId: "edit", expiresAt: now + 60000, files: Array.from({ length: 5 }, (_, index) => ({
      path: `probe${index}.py`, added: 23, removed: 0, hasDiff: false, state: "applied" as const,
    })) }];
    resizeItem.mockClear();
    await act(async () => changed("/project", "diff-layout"));
    expect(row().querySelector(".turn-file-changes")).not.toBeNull();
    expect(row().querySelector(".msg-ai-flow")).toBeNull();
    expect(row().classList.contains("chat-flow-row")).toBe(true);
    expect(options.estimateSize(2)).toBeGreaterThan(0);
    expect(resizeItem.mock.calls.some(([index, height]) => index === 2 && height > 0)).toBe(true);
    await act(async () => row().querySelector<HTMLButtonElement>(".turn-file-changes-more")!.click());
    expect(row().querySelectorAll(".turn-file-changes-path")).toHaveLength(5);
    records = [];
    resizeItem.mockClear();
    await act(async () => changed("/project", "diff-layout"));
    expect(row().classList.contains("chat-flow-row")).toBe(false);
    expect(options.estimateSize(2)).toBe(0);
    expect(resizeItem).toHaveBeenCalledWith(2, 0);
  } finally {
    await act(async () => root.unmount()); host.remove(); useChatStore.getState().evictSession("diff-layout");
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    vi.unstubAllGlobals();
  }
});
