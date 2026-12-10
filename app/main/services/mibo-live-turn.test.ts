import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveTurn } from "./mibo-live-turn";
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
