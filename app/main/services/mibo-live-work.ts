/** Small slice of the actual answer for Live to summarize, never a generated conclusion. */
export function spokenEvidence(text:string):string {
  let inCode=false, preferNext=false;
  const favored:string[]=[], other:string[]=[];
  for(const line of text.split(/\r?\n/u).slice(0,160)){
    if(/^\s*[`~]{3,}/u.test(line)){inCode=!inCode;continue;}
    if(inCode||!line.trim()||/^\s*(?:\||[-=]{3,}\s*$)/u.test(line))continue;
    const heading=/^\s*#{1,6}\s+(.*)$/u.exec(line)?.[1];
    const conclusion=/^(?:总体)?(?:结论|总结|建议|关键发现|结语|结果|回答|bottom line|conclusion|result|recommendation|summary)\s*[:：]?/iu;
    if(heading){preferNext=conclusion.test(heading.trim());continue;}
    const clean=line.trim().replace(/^(?:[-*+>]\s+|\d+[.)、]\s*)/u,"")
      .replace(/!\[[^\]]*\]\([^)]*\)/gu,"").replace(/\[([^\]]+)\]\([^)]*\)/gu,"$1")
      .replace(/\*\*|__/gu,"").trim();
    if(clean.length<2)continue;
    (preferNext||conclusion.test(clean)?favored:other).push(clean);
  }
  return [...favored,...other].slice(0,3).join("\n");
}
