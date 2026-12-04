import { describe, expect, it, vi } from "vitest";

const windows = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [{
  isDestroyed: () => false, webContents: { id: 1, isDestroyed: () => false, send: windows.send },
}] } }));

import { broadcastEvent } from "./ipc-broadcast";
import { appEventBus } from "./app-event-bus";

describe("desktop image events", () => {
  it("delivers encoded images to desktop windows without putting them in remote replay", () => {
    const metadata = { type: "tool_result", sessionId: "s", imageCount: 1 };
    const local = { ...metadata, images: [{ type: "image", mimeType: "image/png", data: "a".repeat(5 * 1024 * 1024) }] };
    const cursor = appEventBus.currentSequence();
    const sent = broadcastEvent("agent:stream", metadata, local);
    expect(windows.send).toHaveBeenCalledWith("agent:stream", local);
    expect(sent.data).toEqual(metadata);
    expect(appEventBus.eventsAfter(cursor)?.[0]?.data).toEqual(metadata);
  });
});
