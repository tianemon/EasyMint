import { performance } from "node:perf_hooks";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

/**
 * Approximate observed decode throughput for a single streamed provider response.
 * Excludes time to first delta, the final usage/transport event and sibling tool execution.
 * Provider output usage may include reasoning, so measure thinking, text and tool arguments alike.
 */
export function createGenerationRateTracker(now = () => performance.now()) {
  let first: number | undefined;
  let last: number | undefined;
  let samples = 0;
  let sawThinking = false;
  const reset = () => { first = undefined; last = undefined; samples = 0; sawThinking = false; };

  return (event: AgentSessionEvent): number | undefined => {
    if ("parentToolCallId" in event && event.parentToolCallId) return;
    if (event.type === "turn_start" || event.type === "agent_end") reset();
    if (!("message" in event) || event.message.role !== "assistant") return;
    if (event.type === "message_start") {
      reset();
    } else if (event.type === "message_update") {
      const delta = event.assistantMessageEvent;
      if ((delta.type === "text_delta" || delta.type === "thinking_delta" || delta.type === "toolcall_delta") && delta.delta.length > 0) {
        if (delta.type === "thinking_delta") sawThinking = true;
        const time = now();
        if (!Number.isFinite(time) || (last !== undefined && time <= last)) return;
        first ??= time;
        last = time;
        samples++;
      }
    } else if (event.type === "message_end") {
      const elapsedMs = first === undefined || last === undefined ? 0 : last - first;
      const enoughSamples = samples >= 3 && elapsedMs >= 500;
      const hiddenReasoning = (event.message.usage?.reasoning ?? 0) > 0 && !sawThinking;
      reset();
      if (!enoughSamples || hiddenReasoning || (event.message.stopReason !== "stop" && event.message.stopReason !== "toolUse")) return;
      const output = event.message.usage?.output;
      if (!Number.isSafeInteger(output) || output < 16) return;
      return output / (elapsedMs / 1000);
    }
    return undefined;
  };
}
