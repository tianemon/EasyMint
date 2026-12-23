import { afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createCanvas } from "@napi-rs/canvas";
import { publishAsset } from "./chat-asset-store";
import { generatedImagePreviews } from "./remote-image-preview";

vi.mock("./session-service", () => ({
  getSessionMessages: async () => [
    {
      uuid: "entry",
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "generate_image", id: "draw" }] },
    },
  ],
}));
afterEach(() => vi.unstubAllEnvs());
it("only previews generated files for their original session and rejects later replacements", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "em-preview-check-")));
  vi.stubEnv("EASYMINT_HOME", path.join(root, "state"));
  try {
    const project = { id: "project", path: root };
    const file = path.join(root, "saved.png");
    await fs.writeFile(file, createCanvas(8, 8).toBuffer("image/png"));
    await publishAsset(
      project,
      { sessionId: "s", entryId: "entry", callId: "draw" },
      { path: file, referenceOnly: true },
      async () => {},
    );
    const get = (sid = "s", id = "draw", open = true) => generatedImagePreviews(project, sid, id, () => open);
    expect(await get()).toEqual([expect.stringMatching(/^data:image\/webp;base64,/)]);
    await expect(get("other")).rejects.toThrow();
    await expect(get("s", "other")).rejects.toThrow();
    await expect(get("s", "draw", false)).rejects.toThrow();
    await fs.writeFile(file, "new content");
    await expect(get()).rejects.toThrow();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
