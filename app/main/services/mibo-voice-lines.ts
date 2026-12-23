import type {VoiceFragment,VoiceCitation} from "../../shared/mibo-voice";

/** Align speaker fragments from the provider clock; a citation is a verbatim span, never an instruction. */
export function voiceLines(parts:readonly VoiceFragment[]) {
  const lines:{lineId:string;role:VoiceFragment["role"];text:string;end:number}[]=[];
  for(const p of [...parts].sort((a,b)=>a.start-b.start||a.end-b.end)){
    const last=lines.at(-1);
    if(last?.role===p.role&&p.start<=last.end+1500&&last.text.length+p.text.length<=4000){
      last.text+=p.text;last.end=Math.max(last.end,p.end);
    }else lines.push({lineId:p.id,role:p.role,text:p.text,end:p.end});
  }
  return lines;
}
export type SpokenCursor = {lineId:string;offset:number};

/** The cursor walks a stable, provenance-filtered snapshot backwards. Text in
 * each returned page is chronological, and a long line can span pages. */
export function spokenPage(lines:ReturnType<typeof voiceLines>,before?:SpokenCursor,pageChars=Infinity) {
  let index=before?lines.findIndex(line=>line.lineId===before.lineId):lines.length-1;
  let end=before?.offset??lines[index]?.text.length??0;
  if(before&&(index<0||end<0||end>(lines[index]?.text.length??0)))throw new Error("通话原文的续读位置无效。");
  let capacity=pageChars;
  const page:{lineId:string;speaker:VoiceFragment["role"];text:string;offset:number;totalChars:number}[]=[];
  while(index>=0){
    const line=lines[index]!;
    if(end>0){
      let start=Math.max(0,end-capacity);
      // Keep a UTF-16 pair intact even when it crosses a page boundary.
      if(start>0&&/[\uDC00-\uDFFF]/u.test(line.text[start]!)&&/[\uD800-\uDBFF]/u.test(line.text[start-1]!))start++;
      if(start<end)page.push({lineId:line.lineId,speaker:line.role,text:line.text.slice(start,end),offset:start,totalChars:line.text.length});
      if(start>0)return {lines:page.reverse(),nextBefore:{lineId:line.lineId,offset:start}};
      capacity-=end;
    }
    index--;
    end=lines[index]?.text.length??0;
  }
  return {lines:page.reverse()};
}

export function spokenQuote(parts:readonly VoiceFragment[],source:VoiceCitation) {
  const row=voiceLines(parts).find(x=>x.lineId===source.lineId&&x.role==="assistant");
  return row&&source.quote.trim()&&row.text.includes(source.quote)?source.quote:undefined;
}


/** Select by the provider audio clock, not by receipt order. Late fragments spoken
 * before the user asked to copy are eligible; a new spoken acknowledgment is not. */
export function fragmentsBeforeVoiceRequest(parts:readonly VoiceFragment[],requestIds:readonly string[]) {
  const ids=new Set(requestIds);
  const cutoff=parts.reduce((first,part)=>part.role==="user"&&ids.has(part.id)?Math.min(first,part.start):first,Infinity);
  if(!Number.isFinite(cutoff))return [];
  return parts.filter(part=>part.start<cutoff&&part.end<=cutoff);
}
