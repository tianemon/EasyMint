import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AgentSession } from "./pi-sdk";
import { sumUsage, type UsageEntry } from "./usage-totals";

export type MiBoUsage = {
  feature: string; reference: string; provider: string; model: string; usage: UsageEntry["usage"];
};
export type MiBoUsageSink = (release: MiBoUsage) => void;

export function countMiBoUsage(sink: MiBoUsageSink | undefined, feature: string, reference: string, message: AssistantMessage) {
  if (!sink || !message.usage?.totalTokens) return;
  sink({ feature, reference, provider: message.provider, model: message.model, usage: sumUsage([{usage:message.usage}]) });
}

export function watchMiBoUsage(session: AgentSession, sink: MiBoUsageSink | undefined, feature: string, reference: string) {
  if (!sink || typeof session.subscribe !== "function") return;
  session.subscribe(event => {
    if (event.type === "message_end" && event.message.role === "assistant") countMiBoUsage(sink,feature,reference,event.message);
  });
}
