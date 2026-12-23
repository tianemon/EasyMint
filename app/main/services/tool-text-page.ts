/** Default to the whole source. Explicit ranges use UTF-16 positions without splitting pairs. */
export function pageToolText(text: string, offset = 0, size?: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length ||
      isLowSurrogateAt(text, offset)) throw new Error("无效的正文字符偏移。");
  if (size !== undefined && (!Number.isSafeInteger(size) || size < 1)) throw new Error("读取长度须为正整数。");
  let end = size === undefined ? text.length : Math.min(offset + size, text.length);
  if (isLowSurrogateAt(text, end)) end++;
  return { text: text.slice(offset, end), offset, nextOffset: end < text.length ? end : undefined, total: text.length };
}

function isLowSurrogateAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  const prev = text.charCodeAt(index - 1);
  return code >= 0xdc00 && code <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff;
}

/** Search previews use the same UTF-16 positions as explicit reads. */
export function searchExcerpt(text:string,query:string,size=500){
  const hit=query?Math.max(0,text.toLowerCase().indexOf(query.toLowerCase())):0;
  let start=Math.max(0,hit-Math.max(0,Math.floor((size-query.length)/2)));
  if(isLowSurrogateAt(text,start))start--;
  const page=pageToolText(text,start,size);
  return {...page,truncated:start>0||page.nextOffset!==undefined};
}
