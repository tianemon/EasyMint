import { it, expect } from "vitest";
import {fragmentsBeforeVoiceRequest,spokenPage,spokenQuote,voiceLines,type SpokenCursor} from "./mibo-voice-lines";
import type { VoiceFragment } from "../../shared/mibo-voice";

it("pages the actual pre-request conversation from recent to oldest with intact source provenance",()=>{
  const before:VoiceFragment[]=Array.from({length:20},(_,i)=>({
    id:"row-"+i,role:i%2?"assistant":"user",start:i*2000,end:i*2000+100,
    text:(i%2?"长句 😺":"问题 🦊").repeat(730)+"#"+i,
  }));
  const after:VoiceFragment[]=[
    {id:"request",role:"user",text:"发我之前那句",start:40_000,end:40_100},
    {id:"after",role:"assistant",text:"不是代发内容",start:40_101,end:40_500},
  ];
  const source=fragmentsBeforeVoiceRequest([...after,...before],["request"]);
  const lines=voiceLines(source);
  const pages:ReturnType<typeof spokenPage>[]=[];
  let cursor:SpokenCursor|undefined;
  do {
    const page=spokenPage(lines,cursor,3000);
    pages.push(page);
    cursor=page.nextBefore;
  }while(cursor&&pages.length<100);
  expect(cursor).toBeUndefined();
  expect(pages.length).toBeGreaterThan(12);
  const reassembled=new Map<string,string>();
  for(const {lines} of pages.slice().reverse()) for(const line of lines){
    expect(line.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    expect((reassembled.get(line.lineId)??"").length).toBe(line.offset);
    reassembled.set(line.lineId,(reassembled.get(line.lineId)??"")+line.text);
  }
  expect([...reassembled.values()]).toEqual(before.map(x=>x.text));
  expect(spokenQuote(source,{lineId:"after",quote:"不是代发内容"})).toBeUndefined();
  expect(spokenQuote(source,{lineId:"row-1",quote:"长句 😺"})).toBe("长句 😺");
  expect(()=>spokenPage(lines,{lineId:"after",offset:1})).toThrow("续读位置无效");
});
