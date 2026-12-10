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
