import { expect, it, vi } from "vitest";
import path from "node:path";
vi.mock("./pi-session-dir", () => ({}));
vi.mock("./session-service", () => ({}));
import { legacyImages } from "./legacy-chat-assets";
import { readonlyDenyReason } from "./permission/agent-permission-service";

it("projects only successful generated files with their matching historical call", () => {
  const project = { id: "p", path: path.resolve("example") },
    img = path.join(project.path, "first.png");
  const call = {
    id: "a",
    type: "message",
    message: { role: "assistant", content: [{ type: "toolCall", id: "call", name: "generate_image" }] },
  };
  const message = {
    role: "toolResult",
    toolName: "generate_image",
    toolCallId: "call",
    details: { generatedImagePath: img },
  };
  const entries = [
    call,
    { id: "ref", type: "message", message: { role: "assistant", content: [{ type: "text", text: img }] } },
    { id: "ok", type: "message", message },
    { id: "unmatched", type: "message", message: { ...message, toolCallId: "other" } },
    { id: "failed", type: "message", message: { ...message, isError: true } },
    {
      id: "outside",
      type: "message",
      message: { ...message, details: { generatedImagePath: path.resolve("elsewhere.png") } },
    },
  ];
  expect(legacyImages(project, "sid", entries)).toMatchObject([
    { currentFile: true, filename: "first.png", sourcePath: "first.png", entryId: "a", sessionId: "sid" },
  ]);
});
it("keeps the retired model tool outside the readonly whitelist", () => {
  for (const action of ["read", "list", "publish", "inline"])
    expect(readonlyDenyReason("chat_asset", { action })).not.toBeNull();
});
