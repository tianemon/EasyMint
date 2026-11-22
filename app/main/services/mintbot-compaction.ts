/** Compact before context pressure is high, preserving recent complete rounds when they fit. */
export function mintBotCompaction(contextWindow: number, maxOutput: number, recentTurnTokens: number) {
  const window = Math.floor(contextWindow);
  const reserveTokens = Math.max(Math.ceil(window * 0.2), Math.min(maxOutput, Math.floor(window * 0.4)));
  const tailBudget = Math.max(1, Math.floor((window - reserveTokens) * 0.65));
  return { enabled: true, reserveTokens, keepRecentTokens: Math.max(1, Math.min(tailBudget, recentTurnTokens)) };
}
