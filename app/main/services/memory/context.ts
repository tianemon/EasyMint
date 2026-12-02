export function estimateMemoryTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3);
}

export function memoryAllowance(usage?: { tokens: number | null; contextWindow: number }, limit = 1_500): number {
  if (!usage) return limit;
  if (usage.tokens === null) return 0;
  return Math.min(limit, Math.max(0, usage.contextWindow - usage.tokens - Math.min(4_000, Math.floor(usage.contextWindow / 3))));
}
