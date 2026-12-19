/** Window choices for stock Codex GPT models, from the SDK default upwards. */
export function codexContextWindows(provider: string | null | undefined, model: string, sdkDefault: number | undefined): number[] {
  if (provider !== "openai-codex" || !model.startsWith("gpt-") || typeof sdkDefault !== "number"
      || !Number.isSafeInteger(sdkDefault) || sdkDefault <= 0) return [];
  return [sdkDefault, ...[500_000, 872_000].filter(window => window > sdkDefault)];
}
