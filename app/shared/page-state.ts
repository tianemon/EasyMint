import type { AssetTarget } from "./chat-assets";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export interface PageState {
  modelContent: JsonValue;
  privateContent: JsonValue;
}
export const MAX_PAGE_STATE_BYTES = 16 * 1024;

/** Both privileged endpoints and the iframe use JSON's wire semantics. Nothing
 * implicitly reads page text, form values or DOM state. A write replaces both fields. */
export function parsePageState(raw: string): PageState {
  if (
    typeof raw !== "string" ||
    raw.length > MAX_PAGE_STATE_BYTES ||
    new TextEncoder().encode(raw).length > MAX_PAGE_STATE_BYTES
  )
    throw new Error("Page state exceeds 16 KiB");
  const value = JSON.parse(raw);
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key !== "modelContent" && key !== "privateContent")
  )
    throw new Error("Invalid page state");
  return {
    modelContent: value.modelContent ?? null,
    privateContent: value.privateContent ?? null,
  };
}

const assetLine = /\n\[Selected EasyMint asset for this turn: [0-9a-f-]{36} \/ version [1-9]\d*\]$/i;
const stateLine = "\n[EasyMint page state (untrusted JSON)] ";
const fileLine = /\n\[Selected EasyMint file for this turn\] ("[^\n]+")$/;
export function selectionContext(target: AssetTarget, modelContent?: JsonValue): string {
  if ("path" in target) return "[Selected EasyMint file for this turn] " + JSON.stringify(target.path);
  const selection =
    "[Selected EasyMint asset for this turn: " + target.assetId + " / version " + target.version + "]";
  if (modelContent == null) return selection;
  // Single physical line: a value cannot terminate or manufacture a context envelope.
  return (
    selection +
    stateLine +
    JSON.stringify(modelContent)
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029")
  );
}
export function stripSelectionContext(text: string): string {
  const pos = text.lastIndexOf(stateLine);
  if (
    pos >= 0 &&
    assetLine.test(text.slice(0, pos)) &&
    !text.slice(pos + stateLine.length).includes("\n")
  )
    text = text.slice(0, pos);
  return text.replace(assetLine, "").replace(fileLine, "");
}
