/** Tool-context page, not an output cap. UTF-16 positions round-trip through JSON. */
export function pageToolText(text: string, offset = 0, size = 20_000) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length ||
      isLowSurrogateAt(text, offset)) throw new Error("无效的正文字符偏移。");
  let end = Math.min(offset + size, text.length);
  if (isLowSurrogateAt(text, end)) end--;
  return { text: text.slice(offset, end), offset, nextOffset: end < text.length ? end : undefined, total: text.length };
}

function isLowSurrogateAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  const prev = text.charCodeAt(index - 1);
  return code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff;
}
