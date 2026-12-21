import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveTurn } from "./mibo-live-turn";
import { voiceRecord } from "../../shared/mibo-voice";
import { randomUUID } from "node:crypto";
import { clearVoiceHistory,mergeVoiceChronology,voiceHistory } from "./mintbot-voice-history";

afterEach(()=>vi.useRealTimers());

describe("MiBo opt-in Live turn boundary",()=>{
  it("uses the corrected transcript after early delegation, rejects a stale confirmation and accepts once",()=>{
    const call=new LiveTurn();
    call.connected();
    call.transcript({id:"before",role:"user",text:"跑 Mac 的测试……",start:300,end:920});
    call.delegate("action-A",1000);
    const first=call.state().pending!;
    call.transcript({id:"correction",role:"user",text:"不，跑 Windows 的，别发布",start:1200,end:2100});
    expect(call.transcript({id:"correction",role:"user",text:"duplicate",start:1200,end:2100})).toBe(false);
    call.delegate("action-A",1000);
    expect(()=>call.confirm(first.id,first.revision,first.text)).toThrow("转写有新内容");
    const corrected=call.state().pending!;
    expect(corrected.text).toBe("跑 Mac 的测试……不，跑 Windows 的，别发布");
    const receipt=call.confirm(corrected.id,corrected.revision,"跑 Windows 的，别发布");
    expect(call.state().submitted).toBe(receipt.requestId);
    expect(()=>call.confirm(corrected.id,corrected.revision,corrected.text)).toThrow();
    call.delegate("action-A",1000);
    expect(call.settled(receipt.requestId)).toBe(true);
    call.delegate("different-event-same-speech",1200);
    expect(call.state().pending).toBeUndefined();
    expect(call.settled(receipt.requestId)).toBe(false);
  });

  it("interrupting playback cannot complete/cancel a real request or leak to the next call",()=>{
    const old=new LiveTurn();
    old.connected();
    old.transcript({id:"sample",role:"user",text:"看上次的结果",start:300,end:920});
    old.delegate("sample",1200);
    const pending=old.state().pending!;
    const admitted=old.confirm(pending.id,pending.revision,pending.text);
    old.noteAudio();
    old.interrupt();
    expect(old.recentAudio()).toBe(false);
    expect(old.state().heard).toBe("interrupted");
    expect(old.state().submitted).toBe(admitted.requestId);
    old.end();
    expect(old.transcript({id:"late",role:"assistant",text:"stale from old call",start:1300,end:1800})).toBe(false);
    const fresh=new LiveTurn();
    fresh.connected();
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.settled(admitted.requestId)).toBe(false);
    expect(fresh.state().fragments).toEqual([]);
    expect(fresh.state().heard).toBe("unknown");
  });

  it("validates transcript timestamps, preserves detailed rows and projects raw chronological data for Pi",()=>{
    vi.useFakeTimers();
    vi.setSystemTime(8000);
    const tmp=mkdtempSync(path.join(tmpdir(),"mibo-alpha-"));
    try{
      const store=voiceHistory(tmp,"genA"),turn=new LiveTurn();
      const record={generation:"genA",id:turn.id};
      store.append({...record,fragments:[],completed:false});
      const fragments=[
        {id:"b",role:"assistant" as const,text:"上一次是 Windows。",start:1200,end:2100},
        {id:"a",role:"user" as const,text:"先别发布。",start:100,end:920}
      ];
      store.append({...record,fragments,completed:false});
      voiceHistory(tmp,"genA").append({...record,fragments:[fragments[0]],completed:true});
      expect(store.calls()).toMatchObject([{id:record.id,completed:true,count:2,summary:"先别发布。 / 上一次是 Windows。"}]);
      expect(store.call(record.id)?.fragments).toEqual(fragments);
      expect(store.rows(9100).map(x=>x.id)).toEqual(["a"]);
      const modelMessages=mergeVoiceChronology([
        {role:"user",content:"上次处理哪个？",timestamp:7000},
        {role:"user",content:"现在开始测试。",timestamp:11000},
      ],store.rows(11000));
      expect(modelMessages.map(x=>"content" in x ? x.content : undefined)).toEqual([
        "上次处理哪个？",
        JSON.stringify({kind:"call_transcript_history",role:"user",text:"先别发布。"}),
        JSON.stringify({kind:"call_transcript_history",role:"assistant",text:"上一次是 Windows。"}),
        "现在开始测试。",
      ]);
      expect(turn.transcript({id:"long-call",role:"user",text:"long-call fragment",start:720001,end:720002})).toBe(true);
      expect(turn.transcript({id:"negative",role:"user",text:"bad timestamp",start:-1,end:20})).toBe(false);
    } finally{rmSync(tmp,{force:true,recursive:true});}
  });
  it("never reads unscoped or previous generation calls, and removes only the cleared scope",()=>{
    const tmp=mkdtempSync(path.join(tmpdir(),"mibo-scope-"));
    try{
      const id=new LiveTurn().id;
      mkdirSync(path.join(tmp,"voice-alpha"));
      writeFileSync(path.join(tmp,"voice-alpha",id+".json"),JSON.stringify({id,started:Date.now(),completed:true,fragments:[]}));
      const old=voiceHistory(tmp,"old"), next=voiceHistory(tmp,"new");
      const f={id:"private",role:"user" as const,text:"historical only",start:0,end:200};
      const r={id,generation:"old",completed:true,complete:true,fragments:[f]};
      old.append(r);
      expect(next.calls()).toEqual([]);
      expect(next.call(id)).toBeUndefined();
      expect(next.rows(Date.now())).toEqual([]);
      expect(()=>next.append(r)).toThrow();
      next.append({...r,generation:"new"});
      clearVoiceHistory(tmp,"old");
      expect(old.call(id)).toBeUndefined();
      expect(next.call(id)?.fragments[0]?.id).toBe("private");
    }finally{rmSync(tmp,{recursive:true,force:true});}
  });

  it("keeps raw details but mirrors unchanged speech only after Pi accepts the matching request",()=>{
    const tmp=mkdtempSync(path.join(tmpdir(),"mibo-handoff-"));
    try{
      const id=new LiveTurn().id, requestId=new LiveTurn().id, store=voiceHistory(tmp,"original");
      store.append({id,generation:"original",completed:true,fragments:[
        {id:"quoted",role:"user",text:"请继续当前任务",start:0,end:100}
      ],handoffs:[{requestId,fragments:["quoted"]}]});
      expect(store.rows(Infinity)[0]?.mirrored).toBe(false);
      expect(store.rows(Infinity,x=>x===requestId)[0]?.mirrored).toBe(true);
      expect(store.call(id)?.fragments[0]?.text).toBe("请继续当前任务");
    }finally{rmSync(tmp,{recursive:true,force:true});}
  });

  it("does not group speech across a typed interruption",()=>{
    const base={role:"user" as const,callId:"old",mirrored:false};
    const items=mergeVoiceChronology([
      {role:"user",content:"中间的文字",timestamp:5600},
      {role:"user",content:"尾部的文字",timestamp:5900},
    ],[
      {...base,id:"before",text:"前面的语音",start:250,end:330,timestamp:5250},
      {...base,id:"after",text:"后面的语音",start:800,end:850,timestamp:5800}
    ]);
    expect(items.map(message=>"content" in message&&message.content)).toEqual([
      expect.stringContaining("前面的语音"),"中间的文字",expect.stringContaining("后面的语音"),"尾部的文字",
    ]);
  });

  it("updates the same closed call with a display-only summary, without changing projected raw history",()=>{
    const tmp=mkdtempSync(path.join(tmpdir(),"mibo-summary-"));
    try{
      const id=new LiveTurn().id, store=voiceHistory(tmp,"gen");
      const fragments=[{id:"raw",role:"assistant" as const,text:"原始用词不变",start:0,end:100}];
      expect(store.append({id,generation:"gen",completed:true,complete:true,fragments})).toBe(true);
      expect(store.append({id,generation:"gen",completed:true,complete:true,fragments})).toBe(false);
      expect(store.completeSummary(id,"通话主要确定了交付日")).toBe(true);
      expect(store.completeSummary(id,"不能覆盖")).toBe(false);
      expect(store.calls()).toMatchObject([{id,generated:true,summary:"通话主要确定了交付日"}]);
      expect(store.rows(Infinity).map(x=>x.text)).toEqual(["原始用词不变"]);
      clearVoiceHistory(tmp,"gen");
      expect(store.completeSummary(id,"迟到的摘要")).toBe(false);
    }finally{rmSync(tmp,{recursive:true,force:true});}
  });

});

it("persists server ingestion of late call fragments across reopen without changing their original timing or scope",()=>{
  vi.useFakeTimers();
  const dir=mkdtempSync(path.join(tmpdir(),"mibo-voice-position-"));
  try{
    const id=new LiveTurn().id;
    const req=new LiveTurn().id;
    const record={generation:"gen",id,completed:false,mediaStarted:1000,handoffs:[{requestId:req,fragments:[]}]};
    const first={id:"a",role:"user" as const,text:"one",start:10,end:11};
    const late={id:"b",role:"user" as const,text:"two",start:12,end:13};
    vi.setSystemTime(2000);
    voiceHistory(dir,"gen").append({...record,fragments:[first]},"owner");
    vi.setSystemTime(3000);
    voiceHistory(dir,"gen").append({...record,fragments:[first,late]},"owner");
    const reopened=voiceHistory(dir,"gen");
    expect(reopened.modelRows(2500,()=>false,"owner",req)).toMatchObject([{id:"a",timestamp:1010,ingestedAt:2000}]);
    expect(reopened.modelRows(3500,()=>false,"owner",req)).toMatchObject([
      {id:"a",timestamp:1010,ingestedAt:2000},{id:"b",timestamp:1012,ingestedAt:3000}]);
    expect(reopened.requestContext("turn",3500,()=>false,"other").rows).toEqual([]);
    expect(voiceHistory(dir,"next").requestContext("turn",3500,()=>false,"owner").rows).toEqual([]);
  }finally{rmSync(dir,{recursive:true,force:true});vi.useRealTimers();}
});

it("keeps open calls out of ordinary projections, then appends final text and any late supplement at their host arrival",()=>{
  vi.useFakeTimers();
  const dir=mkdtempSync(path.join(tmpdir(),"mibo-finalized-tail-"));
  try{
    const id=new LiveTurn().id, req=new LiveTurn().id;
    const record={generation:"gen",id,mediaStarted:1000};
    const first={id:"a",role:"assistant" as const,text:"live",start:25,end:30};
    const late={id:"b",role:"assistant" as const,text:"late",start:35,end:40};
    vi.setSystemTime(2000);
    const history=voiceHistory(dir,"gen");
    history.append({...record,completed:false,fragments:[first],handoffs:[{requestId:req,fragments:[]}]}, "owner");
    expect(history.modelRows(2500,()=>false,"owner")).toEqual([]);
    expect(history.modelRows(2500,()=>false,"owner",req)).toMatchObject([{id:"a",timestamp:1025}]);
    expect(history.modelRows(2500,()=>false,"other",req)).toEqual([]);
    vi.setSystemTime(3000);
    history.append({...record,completed:true,mediaEnded:2500,fragments:[first]}, "owner");
    vi.setSystemTime(4000);
    history.append({...record,completed:true,mediaEnded:2500,fragments:[first,late]}, "owner");
    const reopened=voiceHistory(dir,"gen");
    expect(reopened.modelRows(3500,()=>false,"owner")).toMatchObject([{id:"a",archivedAfter:3000}]);
    expect(reopened.modelRows(4500,()=>false,"owner")).toMatchObject([{id:"a",archivedAfter:3000},{id:"b",archivedAfter:3000,ingestedAt:4000}]);
  }finally{rmSync(dir,{force:true,recursive:true});vi.useRealTimers();}
});

it("reopens byte-stable finished chunks and appends same-tick supplements without crossing other sources or interruptions",async()=>{
  const {voiceProjectionTime,withVoiceReceipts}=await import("./mintbot-voice-history");
  vi.useFakeTimers();
  const dir=mkdtempSync(path.join(tmpdir(),"mibo-sealed-speech-"));
  try{
    const gen="gen",id=new LiveTurn().id;
    const fragment=(key:string,start:number,role:"user"|"assistant"="user")=>({id:key,role,start,end:start+1,text:key});
    const record={generation:gen,id,completed:true,complete:true,mediaStarted:1000};
    const initial=[fragment("a",1),fragment("b",2),fragment("c",3),fragment("d",5),fragment("e",6,"assistant"),
      fragment("f",8,"assistant"),fragment("g",9,"assistant"),fragment("h",16010,"assistant"),fragment("i",18010,"assistant")];
    const user=(timestamp:number,content:string)=>({role:"user" as const,timestamp,content});
    const history=voiceHistory(dir,gen);
    vi.setSystemTime(20000);
    history.append({...record,fragments:initial},"owner");
    const earlyTyped=user(1003,"typed between b and c"),first=user(20001,"first request");
    const receipt={operation:"op",callId:id,lineId:"pi/op",text:"receipt",timestamp:1009};
    const projection=(store:typeof history,until:number,more:ReturnType<typeof user>[]=[])=>
      mergeVoiceChronology([earlyTyped,first,...more],withVoiceReceipts(store.modelRows(until,()=>false,"owner"),[receipt]),undefined,true);
    const prefix=projection(history,20001);
    const speech=(rows:typeof prefix)=>rows.flatMap(x=>x.role==="custom"&&typeof x.content==="string"?[JSON.parse(x.content)]:[])
      .filter(x=>x.kind==="call_transcript_history").map(x=>x.text);
    expect(speech(prefix)).toEqual(["ab","cd","ef","g","h","i"]);
    history.append({...record,fragments:[...initial,fragment("lateA",10),fragment("lateB",11)]},"owner");
    history.append({...record,fragments:[...initial,fragment("lateA",10),fragment("lateB",11),fragment("lateC",12)]},"owner");
    const reopened=voiceHistory(dir,gen);
    expect(reopened.call(id,"owner")).not.toHaveProperty("supplements");
    const rows=reopened.modelRows(20003,()=>false,"owner");
    expect(rows.filter(x=>x.id.startsWith("late")).map(voiceProjectionTime)).toEqual([20001,20001,20002]);
    const next=projection(reopened,20003,[user(20003,"next request")]);
    expect(next.slice(0,prefix.length)).toEqual(prefix);
    expect(speech(next).slice(-2)).toEqual(["lateAlateB","lateC"]);
    expect(reopened.modelRows(20003,()=>false,"different-owner")).toEqual([]);
    expect(voiceHistory(dir,"new-generation").modelRows(20003,()=>false,"owner")).toEqual([]);
  }finally{rmSync(dir,{recursive:true,force:true});vi.useRealTimers();}
});

it("keeps a correction long after the native turn position without reviving an unrelated, expired transcript",()=>{
  const t=new LiveTurn(true);t.connected();
  t.transcript({id:"first",role:"user",text:"先不要修改配置。",start:0,end:200});
  expect(t.delegate("job",200)).toBe(true);
  t.transcript({id:"continued",role:"user",text:"只查状态。",start:14_000,end:14_300});
  const p=t.state(false).pending!;
  expect(p.text).toBe("先不要修改配置。只查状态。");
  expect(t.confirm(p.id,p.revision,p.text).fragments).toEqual(["first","continued"]);
  t.transcript({id:"stale",role:"user",text:"不能当成新请求。",start:15_000,end:15_300});
  expect(t.delegate("lost",21_000)).toBe(true);
  expect(t.state(false).pending).toBeUndefined();
});

it("saves more than 80 real handoffs in one archive without altering their transcript linkage",()=>{
  const temp=mkdtempSync(path.join(tmpdir(),"mibo-handoff-volume-"));
  try{
    const id=randomUUID(),generation="mibo",rows=Array.from({length:81},(_,index)=>{
      const fragment={id:"delta-"+index,text:String(index),role:"user" as const,start:index,end:index+1};
      return {fragment,handoff:{requestId:randomUUID(),fragments:[fragment.id],delivery:"voice" as const}};
    });
    const store=voiceHistory(temp,generation);
    store.append(voiceRecord.parse({id,generation,completed:false,fragments:rows.slice(0,80).map(x=>x.fragment),handoffs:rows.slice(0,80).map(x=>x.handoff)}));
    store.append(voiceRecord.parse({id,generation,completed:true,fragments:rows.slice(80).map(x=>x.fragment),handoffs:rows.slice(80).map(x=>x.handoff)}));
    const stored=store.call(id);
    for(const row of [rows[0]!,rows[79]!,rows[80]!])expect(store.callHandoff(id,row.handoff.requestId)).toEqual(row.handoff);
    expect(stored?.fragments).toEqual(rows.map(x=>x.fragment));
  }finally{rmSync(temp,{force:true,recursive:true});}
});
