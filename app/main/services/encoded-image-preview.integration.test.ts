import { copyFileSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createReadTool, SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import type { AgentSessionEvent } from "./pi-sdk";
import { bridgeSessionEvents } from "./event-bridge";

it("recovers the actual read-tool image from a reopened session after the source file disappears", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "em-inline-image-"));
  try {
    const source = path.join(dir, "screenshot.png");
    copyFileSync(path.resolve(process.cwd(), "assets/icon.png"), source);
    const result = await createReadTool(dir).execute("call-1", { path: source });
    const image = result.content.find(block => block.type === "image");
    expect(image).toMatchObject({ type: "image", mimeType: "image/png" });

    const manager = SessionManager.create(dir, dir);
    manager.appendMessage({ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: source } }] } as never);
    manager.appendMessage({ role: "toolResult", timestamp: 2, toolName: "read", toolCallId: "call-1", isError: false, content: result.content } as never);
    const file = manager.getSessionFile()!;
    unlinkSync(source);
    const reopened = SessionManager.open(file, dir, dir);
    const entry = reopened.getEntries().find(item => item.type === "message" && item.message.role === "toolResult");
    expect(entry?.type).toBe("message");
    if (!entry || entry.type !== "message") throw new Error("tool result missing");
    const onEvent = vi.fn();
    bridgeSessionEvents({ type: "message_start", message: entry.message } as AgentSessionEvent,
      { onEvent, setPendingResult: vi.fn(), getSession: () => null });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: "call-1", imageCount: 1, images: [image] }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
