import type { AgentSession } from "./pi-sdk";

// Pi checks this policy before each model request (including after tool results)
// and at the final response. Calling session.compact() mid-prompt would abort it.
const requested = new WeakSet<AgentSession>();

export function configureChatCompaction(session: AgentSession, readThreshold: () => number) {
  const settings = session.settingsManager;
  const original = settings.getCompactionSettings.bind(settings);
  settings.getCompactionSettings = model => {
    const base = original(model);
    const contextWindow = session.model?.contextWindow;
    if (!contextWindow || !Number.isSafeInteger(contextWindow) || contextWindow < 1) return base;
    const trigger = Math.ceil(contextWindow * readThreshold() / 100);
    return {
      ...base,
      enabled: true,
      // Pi uses tokens > window - reserveTokens. Include the exact threshold.
      reserveTokens: requested.has(session) ? contextWindow : contextWindow - trigger + 1,
      // Small windows must leave room for a summary and a reducible prefix.
      keepRecentTokens: Math.min(base.keepRecentTokens, Math.floor(trigger / 2)),
    };
  };
}

/** A confirmed manual request during a prompt uses the same safe boundary once. */
export function requestChatCompaction(session: AgentSession) {
  requested.add(session);
}

export function clearChatCompactionRequest(session: AgentSession) {
  requested.delete(session);
}
