import type { Model, SystemMessage, UserMessage } from "@earendil-works/pi-ai";
import { stream } from "@earendil-works/pi-ai/api/openai-completions";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { DEEPSEEK_MODELS } from "@earendil-works/pi-ai/providers/deepseek.models";
import { expect, it } from "vitest";

interface Payload {
  messages: Array<{ role: string; content: unknown }>;
  tools: unknown[];
}

async function requestPayload(model: Model<"openai-completions">, messages: Array<SystemMessage | UserMessage>) {
  const captured = new Error("test intercept before HTTP");
  let payload: Payload | undefined;
  const result = await stream(model, normalizeContext({ messages }), {
    apiKey: "offline-fixture",
    onPayload(value) {
      payload = value as Payload;
      throw captured;
    },
  }).result();
  expect(result.stopReason).toBe("error");
  expect(result.errorMessage).toContain(captured.message);
  expect(payload).toBeDefined();
  return payload!;
}

it("Pi serializes MiBo routing in place when supported, and as latest trusted context otherwise", async () => {
  const model = DEEPSEEK_MODELS["deepseek-flash"];
  expect(model.compat?.supportsMidConvoSystemMessages).toBe(true);
  const turn = (value: string, timestamp: number): SystemMessage => ({
    role: "system", content: "", sections: { mibo_turn: `<mibo_turn>\n${value}\n</mibo_turn>` }, timestamp,
  });
  const head: SystemMessage = {
    ...turn("typed-turn", 0),
    sections: { preamble: "stable MiBo profile", ...turn("typed-turn", 0).sections },
    toolsAdded: [{ name: "mibo_todo", description: "Manage todos", parameters: { type: "object", properties: {} } }],
  };
  const user: UserMessage = { role: "user", timestamp: 1, content: "literal user text" };
  const initial = await requestPayload(model, [head, user]);
  const previous = [head, user] as Array<SystemMessage | UserMessage>;
  for (const [index, route] of ["voice-route", "scheduled-route", "task-receipt-route", "follow-up-route"].entries()) {
    const current = [...previous, turn(route, index + 2)];
    const native = await requestPayload(model, current);
    expect(native.messages.slice(0, initial.messages.length)).toEqual(initial.messages);
    expect(native.messages.at(-1)).toMatchObject({ role: "system" });
    expect(JSON.stringify(native.messages.at(-1)?.content)).toContain(route);
    expect(native.tools).toEqual(initial.tools);

    const fallback = await requestPayload({ ...model, compat: { ...model.compat, supportsMidConvoSystemMessages: false } }, current);
    expect(fallback.messages).toHaveLength(initial.messages.length);
    expect(fallback.messages[0]).toMatchObject({ role: "system" });
    const rendered = JSON.stringify(fallback.messages[0]?.content);
    expect(rendered).toContain(route);
    expect(rendered).not.toContain("typed-turn");
    expect(rendered).toContain("stable MiBo profile");
    expect(fallback.tools).toEqual(initial.tools);
    previous.push(current.at(-1)!);
  }

  const cleared: SystemMessage = { role: "system", timestamp: 20, content: "", sections: { mibo_turn: null } };
  const fallback = await requestPayload({ ...model, compat: { ...model.compat, supportsMidConvoSystemMessages: false } },
    [...previous, cleared, { ...user, timestamp: 21 }]);
  expect(JSON.stringify(fallback.messages[0]?.content)).not.toContain("mibo_turn");
  expect(fallback.tools).toEqual(initial.tools);
});
