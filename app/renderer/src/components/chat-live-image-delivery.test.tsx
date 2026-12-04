// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatMessage } from "./chat-utils";

vi.mock("./ChatInput", () => ({ ChatInput: () => null, AttachPreview: () => null }));
vi.mock("../lib/diff-highlight", () => ({ inferLang: () => "text", tokenizeLines: () => [] }));
vi.mock("@tanstack/react-virtual", () => ({ useVirtualizer: () => ({
  getVirtualItems: () => [], getTotalSize: () => 0, scrollToIndex: () => {}, resizeItem: () => {}, measure: () => {}, measureElement: () => {},
}) }));

let stream: ((event: StreamEvent) => void) | undefined;
const noopSubscription = () => () => {};
const defaultApi = new Proxy({}, { get: (_target, key: string) => key.startsWith("on") ? noopSubscription : async () => undefined });
afterEach(() => { vi.unstubAllGlobals(); stream = undefined; });

it("updates the original tool call and reconciles queued normalized images in the live chat", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  const { ChatPanel } = await import("./ChatPanel");
  const { useChatStore } = await import("../stores/chat-store");
  const now = Date.now();
  const agent = new Proxy({
    onStream: (callback: (event: StreamEvent) => void) => { stream = callback; return () => {}; },
    getBufferedStream: async () => [], getDelegations: async () => [], readChatQueue: async () => [],
    busyState: async () => ({ busy: true, running: true, compacting: false, chatId: "run" }),
    contextImageStats: async () => ({ ok: true, candidates: [], encodedBytes: 0 }),
    getThinkingLevels: async () => ({ levels: [] }), getModelThinkingSupport: async () => false,
  }, { get: (target, key: string) => key in target ? target[key as keyof typeof target] : (defaultApi as Record<string, unknown>)[key] });
  Object.defineProperty(window, "electronAPI", { configurable: true, value: {
    platform: "darwin", agent, settings: { get: async () => ({}), set: async () => {} },
    sessionCache: { read: async () => null, write: async () => {} },
    conv: { messages: async () => [{ type: "assistant", message: { timestamp: now - 100,
      content: [{ type: "tool_use", id: "read-1", name: "read", input: { path: "/shot.png" } }] } }] },
    conversation: { getModes: async () => [], get: async () => ({ main: {}, modes: [] }), onChanged: noopSubscription }, memory: { sessionMode: async () => "off" },
    project: defaultApi, file: defaultApi, shell: defaultApi, assets: defaultApi, voice: defaultApi,
  } });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ChatPanel, { projectPath: "/project", sessionId: "images", tabId: "tab" })));
    expect(stream).toBeDefined();
    const send = async (event: Partial<StreamEvent>) => act(async () => stream!({ type: "message", seq: 1, runId: "run", chatId: "run", sessionId: "images", ...event }));
    const image = { type: "image" as const, mimeType: "image/jpeg", data: "bm9ybWFsaXplZA==" };
    await send({ type: "tool_result", toolCallId: "read-1", images: [image], imageCount: 1 });
    let messages: ChatMessage[] = useChatStore.getState().messagesBySession.images!;
    expect(messages[0]?.entries?.find(entry => entry.kind === "tool_result")).toMatchObject({ images: [image] });

    await send({ type: "user_message", text: "look", timestamp: now, details: { messageId: "queued",
      queuedDraft: { attaches: [{ kind: "image", name: "shot.png", path: "/shot.png", dataUrl: "data:image/png;base64,b3JpZ2luYWw=" }] } } });
    messages = useChatStore.getState().messagesBySession.images!;
    expect(messages.find(message => message.role === "user")?.inputImages).toBeUndefined();
    await send({ type: "entry_appended", entryRole: "user", entryId: "persisted", timestamp: now + 10, images: [image], imageCount: 1 });
    messages = useChatStore.getState().messagesBySession.images!;
    expect(messages.find(message => message.role === "user")).toMatchObject({ entryId: "persisted", inputImages: [image] });

    // A different window can persist its message before its user bubble is announced here.
    const remoteImage = { type: "image" as const, mimeType: "image/png", data: "cmVtb3Rl" };
    await send({ type: "entry_appended", entryRole: "user", entryId: "remote-entry", timestamp: now + 20, images: [remoteImage], imageCount: 1 });
    await send({ type: "user_message", text: "remote", timestamp: now + 21, details: { messageId: "remote",
      attachments: [{ kind: "image", name: "remote.png", path: "/remote.png" }] } });
    messages = useChatStore.getState().messagesBySession.images!;
    expect(messages.find(message => message.text === "remote")).toMatchObject({ inputImages: [remoteImage] });
    expect(messages.find(message => message.text === "remote")?.entryId).toBeUndefined();
  } finally {
    await act(async () => root.unmount()); host.remove(); useChatStore.getState().evictSession("images");
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  }
});
