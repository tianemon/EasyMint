import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { createGenerationRateTracker } from "./generation-rate";
import { bridgeSessionEvents, type PiChatEvent } from "./event-bridge";

const start = { type: "message_start", message: { role: "assistant", content: [] } } as unknown as AgentSessionEvent;
const end = (output?: number, stopReason = "stop", reasoning = 0) => ({
  type: "message_end", message: { role: "assistant", stopReason,
    content: [{ type: "text", text: "Final" }], usage: output === undefined ? undefined : { output, reasoning } },
}) as AgentSessionEvent;
const chunk = (type: string, delta = "x") => ({
  type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "partial" }] },
  assistantMessageEvent: { type, delta },
}) as AgentSessionEvent;

describe("observed streamed provider output rate", () => {
  it("uses one response's real generation deltas only, then publishes on finalized usage", () => {
    let now = 0;
    const events: PiChatEvent[] = [];
    const callbacks = {
      generationRate: createGenerationRateTracker(() => now),
      onEvent: (event: PiChatEvent) => events.push(event),
    };
    const send = (at: number, event: AgentSessionEvent) => { now = at; bridgeSessionEvents(event, callbacks); };
    send(0, start);
    send(12_000, chunk("thinking_delta"));
    send(12_400, chunk("toolcall_delta"));
    send(13_000, chunk("text_delta"));
    send(18_000, chunk("text_end")); // not another generated delta
    expect(events.every(event => !event.usage?.outputTokensPerSecond)).toBe(true);
    send(20_000, end(42, "stop", 10)); // delayed provider accounting is not decode time
    expect(events.at(-1)?.usage).toMatchObject({ outputTokens: 42, outputTokensPerSecond: 42 });

    send(62_000, start); // tool wall time is not added to the next request
    send(70_000, chunk("text_delta"));
    send(70_500, chunk("text_delta"));
    send(71_000, chunk("text_delta"));
    send(71_200, end(27));
    expect(events.at(-1)?.usage).toMatchObject({ outputTokens: 27, outputTokensPerSecond: 27 });
  });

  it.each([
    ["single chunk", [0], 42, "stop", 0],
    ["buffered burst", [0, 1, 2], 42, "stop", 0],
    ["missing usage", [0, 300, 700], undefined, "stop", 0],
    ["unreported output", [0, 300, 700], 0, "stop", 0],
    ["aborted response", [0, 300, 700], 42, "aborted", 0],
    ["reasoning billed but not seen in the stream", [0, 300, 700], 42, "stop", 20],
  ] as const)("does not manufacture a rate for %s", (_case, ticks, output, reason, thinking) => {
    let now = 0;
    const observe = createGenerationRateTracker(() => now);
    observe(start);
    for (const tick of ticks) { now = tick; observe(chunk("text_delta")); }
    expect(observe(end(output, reason, thinking))).toBeUndefined();
  });
});
