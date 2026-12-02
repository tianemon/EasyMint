import { expect, it } from "vitest";
import type { AssetVersion } from "@shared/chat-assets";
import type { ChatMessage } from "../chat-utils";
import type { TurnPresentation } from "../chat-turn-presentation";
import { deliveryRows } from "./delivery-timeline";
it("restores a missing delivery marker once on the final reply and respects rewind", () => {
  const asset: AssetVersion = {
    assetId: "35c2dfe4-17fd-4b6d-8356-2abcf596079b",
    version: 1,
    callId: "host-call",
    sessionId: "A",
    entryId: "from",
    inlineOnly: false,
    kind: "document",
    filename: "a.md",
    sourcePath: "a.md",
    title: "Plan",
    createdAt: "now",
  };
  const first: ChatMessage = {
    role: "ai",
    id: 10,
    timestamp: 0,
    entryId: "from",
    entries: [
      { kind: "tool_use", name: "chat_asset", id: "host-call", input: {}, collapsed: true, timestamp: 0 },
    ],
  };
  const final: ChatMessage = {
    role: "ai",
    id: 11,
    timestamp: 1,
    entries: [{ kind: "text", text: "Saved", timestamp: 1 }],
  };
  const turn: TurnPresentation = {
    key: "k",
    first: 0,
    last: 1,
    indices: [0, 1],
    finalEntries: new Map([[1, final.entries!]]),
  };
  const turns = new Map([
    [0, turn],
    [1, turn],
  ]);
  expect(deliveryRows([first, final], turns, [asset]).get(1)).toEqual([asset]);
  expect(deliveryRows([final], new Map(), [asset]).size).toBe(0);
  const href = "em-asset:" + asset.assetId + "/1";
  const card = "[Note](em-card:" + href + ")";
  for (const [text, expected] of [
    [card, 0],
    ["~~~em-preview\n" + asset.assetId + "/1\n~~~", 0],
    ["Saved with ID `" + asset.assetId + "/1`", 1],
    ["~~~md\n" + card + "\n~~~", 1],
    ["[Other](em-card:" + href + "0)", 1],
    ["~~~em-preview\n" + asset.assetId + "/1", 1],
  ] as const) {
    final.entries = [{ kind: "text", text, timestamp: 1 }];
    turn.finalEntries.set(1, final.entries);
    expect(deliveryRows([first, final], turns, [asset]).size).toBe(expected);
  }
});
