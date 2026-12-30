import { expect, it } from "vitest";
import { mapChatHistory } from "./chat-utils";

it("keeps conversation history and other system messages visible without restoring compaction cards", async () => {
  const history = await mapChatHistory([
    { type: "user", uuid: "question", message: { role: "user", content: "continue", timestamp: 1 } },
    { type: "user", uuid: "compact", message: { role: "user", content: "summary", timestamp: 2,
      customType: "system_message", details: { kind: "summary" } } },
    { type: "user", uuid: "tool", message: { role: "user", content: "tool", timestamp: 3,
      customType: "system_message", details: { kind: "shell" } } },
    { type: "assistant", uuid: "reply", message: { content: [{ type: "text", text: "done" }], timestamp: 4 } },
  ]);
  expect(history.map(message => message.entryId)).toEqual(["question", "tool", "reply"]);
});
