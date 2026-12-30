import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { mergeVoiceChronology, voiceHistory } from "./mintbot-voice-history";

vi.mock("node:fs",async original=>{
  const real=await original<typeof fs>();
  return {...real,readFileSync:vi.fn(real.readFileSync)};
});

const roots:string[]=[];
afterEach(()=>{
  vi.clearAllMocks();
  for(const root of roots.splice(0))fs.rmSync(root,{recursive:true,force:true});
});
const id=(n:number)=>"00000000-0000-4000-8000-"+n.toString().padStart(12,"0");
const media=1_700_000_000_000;
const fragment=(i:number,start=i)=>({id:"phrase-"+i,role:"user" as const,text:"片段"+i,start,end:start+1});
function fixture(){
  const root=fs.mkdtempSync(path.join(tmpdir(),"mibo-seed-fixture-"));
  roots.push(root);
  return {root,write:voiceHistory(root,"seed"),open:()=>voiceHistory(root,"seed"),
    file:(n:number)=>path.join(root,"voice-v2",Buffer.from("seed").toString("base64url"),id(n)+".json")};
}

it("matches the full scan while warm voice startup reads only candidate media-time archives",()=>{
  const f=fixture(), until=media+130_000;
  const fragments=Array.from({length:12},(_,i)=>({...fragment(i),text:("旧记录"+i+"。").repeat(120)}));
  for(let n=1;n<=120;n++)f.write.append({id:id(n),generation:"seed",completed:true,mediaStarted:media+n*1000,fragments,
    ...(n===120?{handoffs:[{requestId:id(600),fragments:[fragments[0].id]}]}:{})},n===119?"other":"owner");
  f.write.append({id:id(121),generation:"seed",completed:false,mediaStarted:media+121_000,fragments},"owner");
  f.write.append({id:id(122),generation:"seed",completed:true,mediaStarted:media+200_000,fragments},"owner");

  const history=f.open(), canonical=(request:string)=>request===id(600);
  const reads=vi.mocked(fs.readFileSync);
  const readStats=()=>({
    count:reads.mock.calls.length,
    bytes:reads.mock.calls.reduce((acc,[file])=>acc+fs.statSync(file as string).size,0),
  });
  reads.mockClear();
  const baseline=history.rowsFor("owner",until,canonical).slice(-240);
  const original=readStats();
  expect(original.count).toBe(122);
  expect(baseline).toHaveLength(240);
  expect(baseline.some(row=>row.canonicalRequestId===id(600)&&row.mirrored)).toBe(true);

  reads.mockClear();
  expect(history.recentRowsFor("owner",until,canonical,240)).toEqual(baseline);
  expect(readStats()).toEqual(original); // A cold process has no cached bounds until this first scan.

  // A new mtime for an old call must neither reorder nor discard any media.
  expect(f.write.completeSummary(id(4),"迟到的摘要。")).toBe(true);
  reads.mockClear();
  expect(history.recentRowsFor("owner",until,canonical,240)).toEqual(baseline);
  const warm=readStats();
  expect(warm.count).toBe(21);
  expect(warm.bytes).toBeLessThan(original.bytes/4);
  expect(history.recentRowsFor("owner",until,()=>false,240).some(row=>row.mirrored)).toBe(false);
  expect(history.call(id(4))?.fragments).toEqual(fragments);
  expect(history.conversationRows("owner",until,canonical,new Set(),()=>-Infinity)).toEqual(history.rowsFor("owner",until,canonical));
  expect(history.conversationRows("other",until,canonical,new Set(),()=>-Infinity).map(row=>row.callId)).toEqual(fragments.map(()=>id(119)));
  expect(history.conversationRows("missing",until,canonical,new Set(),()=>-Infinity)).toEqual([]);
  expect(history.requestContext(id(600),until,canonical,"owner").rows.some(row=>row.callId===id(4))).toBe(true);
});

it("honors media-time ties, cutoff changes and external replacements without a disk index",()=>{
  const f=fixture(), noCanonical=()=>false;
  for(let n=1;n<=3;n++)f.write.append({id:id(n),generation:"seed",completed:true,mediaStarted:media,
    fragments:[fragment(n,0),fragment(n+10,50)]},"owner");
  const history=f.open();
  expect(history.recentRowsFor(undefined,media,noCanonical,2)).toEqual(history.rowsFor(undefined,media,noCanonical).slice(-2));
  expect(history.recentRowsFor("owner",media+50,noCanonical,2)).toEqual(history.rowsFor("owner",media+50,noCanonical).slice(-2));

  const old=JSON.parse(fs.readFileSync(f.file(1),"utf8"));
  fs.writeFileSync(f.file(1),JSON.stringify({...old,mediaStarted:media+51}));
  expect(history.recentRowsFor("owner",media+51,noCanonical,1).map(row=>row.callId)).toEqual([id(1)]);
  expect(history.recentRowsFor("owner",media+50,noCanonical,2)).toEqual(history.rowsFor("owner",media+50,noCanonical).slice(-2));
  fs.rmSync(f.file(1));
  expect(history.recentRowsFor("owner",media+51,noCanonical,2)).toEqual(history.rowsFor("owner",media+51,noCanonical).slice(-2));
});

it("gives ordinary chat only its bound call's live suffix, never another device's live context",()=>{
  const f=fixture(),sent=Date.now()-1000,noCanonical=()=>false;
  const ownCall=id(801), otherCall=id(802), request=id(803);
  f.write.append({id:ownCall,generation:"seed",completed:false,mediaStarted:sent,fragments:[fragment(1)]},"owner");
  f.write.append({id:otherCall,generation:"seed",completed:false,mediaStarted:sent,fragments:[fragment(2)]},"other");
  const history=f.open(),cutoff=Date.now()+1;
  expect(history.requestContext(request,cutoff,noCanonical).forModel()).toEqual([]);
  const bound=history.requestContext(request,cutoff,noCanonical,undefined,{id:ownCall,owner:"owner"});
  expect(bound.fromCall).toBe(false); // typed chat, not speech handed off to Pi
  expect(bound.forModel()).toMatchObject([{callId:ownCall,id:"phrase-1",liveSuffix:true}]);
  expect(history.requestContext(request,cutoff,noCanonical,undefined,{id:otherCall,owner:"owner"}).forModel()).toEqual([]);
  expect(history.requestContext(request,cutoff,noCanonical,"other",{id:ownCall,owner:"owner"}).forModel()).toEqual([]);
  expect(history.modelRows(cutoff,noCanonical)).toEqual([]); // no live text joins the reusable prefix
  const earlier = {role:"user" as const,content:"较早的文字",timestamp:sent};
  const typed = {role:"user" as const,content:"帮我看这张图",timestamp:cutoff};
  const projected=mergeVoiceChronology([earlier,typed],bound.forModel(),undefined,true);
  expect(projected.slice(0,1)).toEqual([earlier]);
  expect(projected.at(-1)).toEqual(typed);
  expect(projected.filter(message=>message.role==="custom")).toHaveLength(1);
  expect(projected[1]).toMatchObject({role:"custom",content:expect.stringContaining("片段1")});

  f.write.append({id:ownCall,generation:"seed",completed:true,mediaStarted:sent,fragments:[]},"owner");
  // The same bound request cannot inject an ended call as live, even when it was
  // accepted before hangup. A later input sees the closed archive exactly once.
  const closed=f.open(),after=Date.now()+1000;
  expect(closed.requestContext(request,cutoff,noCanonical,undefined,{id:ownCall,owner:"owner"}).forModel()
    .some(row=>row.liveSuffix)).toBe(false);
  const archived=closed.requestContext(id(805),after,noCanonical,undefined,{id:ownCall,owner:"owner"}).forModel();
  expect(archived).toMatchObject([{callId:ownCall,id:"phrase-1",archivedAfter:expect.any(Number)}]);
  expect(archived[0]?.liveSuffix).toBeUndefined();
  expect(mergeVoiceChronology([earlier,typed,{...typed,timestamp:after}],archived,undefined,true)
    .filter(message=>message.role==="custom")).toHaveLength(1);
});

it("continues five spoken, three typed, six spoken and six typed exchanges as twenty rounds",async()=>{
  const {prepareVoiceContinuation,voiceWindowStart,withoutPublishedQuotes}=await import("./mibo-live-seed");
  const f=fixture();
  const messages:import("../../shared/mintbot").MintBotChatMessage[]=[];
  const spoken=(call:number,first:number,count:number)=>{
    const fragments=Array.from({length:count},(_,i)=>[
      {id:"q"+i,role:"user" as const,start:i*5000,end:i*5000+50,text:"问"},
      {id:"tail"+i,role:"user" as const,start:i*5000+60,end:i*5000+100,text:String(first+i)},
      {id:"a"+i,role:"assistant" as const,start:i*5000+150,end:i*5000+300,text:"答"+(first+i)},
    ]).flat();
    f.write.append({generation:"seed",id:id(call),completed:true,mediaStarted:media+first*5000,fragments},"owner");
  };
  const typed=(first:number,count:number)=>{
    for(let n=first;n<first+count;n++){
      messages.push({ref:"q"+n,role:"user",text:"问"+n,timestamp:media+n*5000,requestId:id(100+n)},
        {ref:"a"+n,role:"assistant",text:"答"+n,timestamp:media+n*5000+100,replyToRequestId:id(100+n)});
    }
  };
  spoken(1,1,5);typed(6,3);spoken(2,9,6);typed(15,6);
  messages.push({ref:"seed:voice/pub",role:"assistant",text:"答1",timestamp:media+6000});
  const read=async(history:ReturnType<typeof f.open>,format:"openai"|"qwen")=>{
    const rows=history.conversationRows("owner",media+200000,()=>false,new Set(),parts=>voiceWindowStart(messages,parts));
    const visible=withoutPublishedQuotes(messages,rows,"seed",[{operation:"pub",callId:id(1),lineId:"a0",text:"答1"}]);
    const result=await prepareVoiceContinuation(visible,{rows},format);
    return result.input.map(m=>m.content[0]!.text);
  };
  const expected=Array.from({length:20},(_,i)=>["问"+(i+1),"答"+(i+1)]).flat();
  const history=f.open();
  expect(await read(history,"openai")).toEqual(expected);
  expect(await read(history,"qwen")).toEqual(expected);
  typed(21,1);
  expect(await read(history,"qwen")).toEqual([...expected.slice(2),"问21","答21"]);
});

it("continues across more than twenty calls without counting covered, active or other-device turns",async()=>{
  const {prepareVoiceContinuation,voiceWindowStart}=await import("./mibo-live-seed");
  const f=fixture();
  for(let i=1;i<=24;i++)f.write.append({generation:"seed",id:id(i),completed:i!==24,mediaStarted:media+i*1000,
    fragments:[fragment(i,0)]},i===23?"other":"owner");
  const history=f.open();
  const read=()=>history.conversationRows("owner",media+30000,()=>false,new Set([id(22)+":phrase-22"]),rows=>voiceWindowStart([],rows));
  for(const rows of [read(),read()]){
    const seed=await prepareVoiceContinuation([],{rows},"qwen");
    expect(seed.input.map(m=>m.content[0]!.text)).toEqual(Array.from({length:20},(_,i)=>"片段"+(i+2)));
  }
});

it("keeps both speakers in a brief fallback without shortening the transcript",()=>{
  const {write}=fixture();
  const fragments=[{...fragment(1),text:"甲".repeat(120)},{...fragment(2),role:"assistant" as const,text:"乙".repeat(120)}];
  write.append({id:id(1),generation:"seed",completed:true,complete:true,fragments});
  expect(write.calls()[0]).toMatchObject({generated:false,summary:"甲".repeat(47)+"… / "+"乙".repeat(47)+"…"});
  expect(write.call(id(1))?.fragments).toEqual(fragments);
});
