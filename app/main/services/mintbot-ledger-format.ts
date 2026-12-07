const VERSION = 2;
const MIN_SHARED_BYTES = 96;
const TEXT_FIELDS = new Set([
  "text", "result", "instruction", "followUp", "error", "prompt",
  "materials", "handoffMaterials", "quote", "requiredQuote", "interrupted",
]);
const REFERENCE = "$miboText";

function visitFields(value: unknown, visit: (owner: Record<string, unknown>, key: string, value: unknown) => void): void {
  if (!value || typeof value !== "object") return;
  const fields = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(fields)) {
    visit(fields, key, child);
    visitFields(child, visit);
  }
}

export function encodeMintBotLedger(rows: readonly unknown[]): string {
  const counts = new Map<string, number>();
  visitFields(rows, (_owner, key, value) => {
    if (TEXT_FIELDS.has(key) && typeof value === "string" && Buffer.byteLength(value) >= MIN_SHARED_BYTES) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  });
  const texts: string[] = [];
  const indexes = new Map<string, number>();
  for (const [value, count] of counts) {
    if (count < 2) continue;
    indexes.set(value, texts.length);
    texts.push(value);
  }
  if (!texts.length) return JSON.stringify(rows);
  return JSON.stringify({ version: VERSION, texts, rows }, (key, value) => {
    const index = TEXT_FIELDS.has(key) && typeof value === "string" ? indexes.get(value) : undefined;
    return index === undefined ? value : { [REFERENCE]: index };
  });
}

export function decodeMintBotLedger<T = unknown>(content: string): T[] {
  const stored: unknown = JSON.parse(content);
  if (Array.isArray(stored)) return stored;
  const snapshot = stored as { version?: unknown; texts?: unknown; rows?: unknown } | null;
  if (snapshot?.version !== VERSION || !Array.isArray(snapshot.texts) ||
      !snapshot.texts.every(text => typeof text === "string") || !Array.isArray(snapshot.rows)) {
    throw new Error("无法读取 MiBo 任务账本格式。");
  }
  const texts: string[] = snapshot.texts;
  visitFields(snapshot.rows, (owner, key, value) => {
    if (!TEXT_FIELDS.has(key) || !value || typeof value !== "object" || !Object.hasOwn(value, REFERENCE)) return;
    const index = (value as Record<string, unknown>)[REFERENCE];
    if (Object.keys(value).length !== 1 || typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || index >= texts.length) {
      throw new Error("MiBo 任务账本的正文引用无效。");
    }
    owner[key] = texts[index];
  });
  return snapshot.rows;
}

/** Upgrade a legacy array only when sharing text actually saves bytes. */
export function compactLegacyMintBotLedger(content: string): string | undefined {
  if (!content.trimStart().startsWith("[")) return;
  const packed = encodeMintBotLedger(decodeMintBotLedger(content));
  if (packed.startsWith("{") && Buffer.byteLength(packed) < Buffer.byteLength(content)) return packed;
}
