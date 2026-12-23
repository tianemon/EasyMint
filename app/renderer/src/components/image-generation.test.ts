import { expect, it } from "vitest";
import type { ChatMessage } from "./chat-utils";
import { imageGenerationRows } from "./ImageGeneration";
import { deliveryRows } from "./chat-assets/delivery-timeline";
import { buildTurnPresentations } from "./chat-turn-presentation";
import { mapSessionMessages } from "./chat-utils";
import { toolActivity } from "./tool-activity";
import type { AssetVersion } from "@shared/chat-assets";

const call = {
  kind: "tool_use" as const,
  id: "draw",
  name: "generate_image",
  input: { size: "1080p" },
  timestamp: 1,
  collapsed: false,
};
const item: ChatMessage = { id: 1, role: "ai", entryId: "entry", timestamp: 1, entries: [call] };
it("draws one placeholder for active work, never for an aborted, failed or interrupted call", () => {
  const turns = buildTurnPresentations([item], true);
  expect(imageGenerationRows([item], turns, true).get(0)).toEqual([{ id: "draw", ratio: 16 / 9, paths: [] }]);
  expect(imageGenerationRows([item], turns, false).size).toBe(0);
  const failed: ChatMessage = {
    ...item,
    entries: [call, { kind: "tool_result", toolUseId: "draw", isError: true, content: "failed", timestamp: 2 }],
  };
  expect(imageGenerationRows([failed], turns, true).size).toBe(0);
  expect(toolActivity("generate_image", {}).icon).toBe("generate_image");
});
it("shows the batch inline on replay, without duplicating its delivery card", () => {
  const paths = ["/project/one.png", "/project/two.png"];
  const messages = mapSessionMessages([
    {
      type: "assistant",
      uuid: "entry",
      message: { role: "assistant", content: [{ type: "tool_use", id: call.id, name: call.name, input: call.input }] },
    },
    {
      type: "toolResult",
      message: {
        toolCallId: call.id,
        toolName: call.name,
        details: { generatedImagePath: paths[0], generatedImagePaths: paths },
        content: [],
      },
    },
  ]);
  const stamp = { assetId: "art", entryId: "entry", version: 1, callId: "draw", referenceOnly: true } as AssetVersion;
  expect(imageGenerationRows(messages, new Map(), false).get(0)?.[0]?.paths).toEqual(paths);
  expect(deliveryRows(messages, new Map(), [stamp]).size).toBe(0);
  expect(deliveryRows([{ ...item, entries: [{ ...call, name: "chat_asset" }] }], new Map(), [stamp]).size).toBe(1);
});
