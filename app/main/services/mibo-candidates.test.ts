import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { MiBoCandidates, candidateFile, candidateDigest, type CandidateLane, type CandidatePlan, type CandidateRecord, type MiBoCandidate } from "./mibo-candidates";

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const body={scene:"讨论工作流程",action:"直接给结论",response:"用户说这样更好找",reason:"下次做同类汇报时可复用"};
function fixture(){
  let now=new Date(2026,11,18,2,50).getTime(),isIdle=true;
  const base=mkdtempSync(path.join(os.tmpdir(),"mibo-candidates-"));
  roots.push(base);
  const scopes:Record<CandidateLane,string|undefined>={memory:"memory-A",growth:"growth-A"};
  const records:Record<CandidateLane,string>={memory:"独立工作记忆",growth:"独立成长"};
  const source=vi.fn(()=>true);
  const plan=vi.fn<(lane:CandidateLane,record:CandidateRecord,rows:readonly MiBoCandidate[],ref:string,signal:AbortSignal)=>Promise<CandidatePlan>>(
    async(lane,doc,rows)=>({next:doc.text+"+新结论",used:rows.map(row=>row.id),commit:()=>{records[lane]=doc.text+"+新结论";}}));
  const open=()=>new MiBoCandidates({base,now:()=>now,idle:()=>isIdle,scope:lane=>scopes[lane],source,
    record:lane=>({revision:candidateDigest(records[lane]),text:records[lane]}),plan});
  const owner={clientId:randomUUID(),requestId:randomUUID()};
  const put=(inbox:MiBoCandidates,lane:CandidateLane,change:Partial<typeof body>={})=>inbox.put(lane,owner,{...body,...change},inbox.grant(lane)!);
  return {base,open,scopes,plan,put,owner,source,records,time:(date:Date)=>{now=date.getTime();},idle:(value:boolean)=>{isIdle=value;}};
}
const at=(d:number,h:number,m=0)=>new Date(2026,11,d,h,m);

it("runs one isolated batch per lane after local 03:00 only when idle; empty days use no model",async()=>{
  const f=fixture(),inbox=f.open();
  try{
    expect(f.put(inbox,"memory")).toMatchObject({queued:true});
    expect(f.put(inbox,"memory")).toMatchObject({queued:true,duplicate:true});
    expect(f.put(inbox,"growth",{scene:"私人相处"})).toMatchObject({queued:true});
    await inbox.pump();
    expect(f.plan).not.toHaveBeenCalled();
    f.time(at(18,3));f.idle(false);
    await inbox.pump();
    expect(f.plan).not.toHaveBeenCalled();
    f.idle(true);
    await inbox.pump();
    expect(f.plan.mock.calls.map(([lane,record,rows])=>[lane,record.text,rows[0]!.body.scene])).toEqual([
      ["memory","独立工作记忆","讨论工作流程"],["growth","独立成长","私人相处"]]);
    expect(inbox.usage("memory")).toEqual({calls:1,pending:0,failed:false});
    expect(inbox.usage("growth")).toEqual({calls:1,pending:0,failed:false});
    f.time(at(19,13));await inbox.pump();
    expect(f.plan).toHaveBeenCalledTimes(2);
  }finally{await inbox.close();}
});

it("catches up a missed boundary after restart, and never pays twice on the same day after failure",async()=>{
  const f=fixture(),first=f.open();
  f.put(first,"memory");
  await first.close();
  f.time(at(19,1));
  let inbox=f.open();
  f.plan.mockRejectedValueOnce(new Error("provider completed but transport interrupted"));
  await inbox.pump();
  expect(inbox.usage("memory")).toEqual({calls:1,pending:1,failed:true});
  await inbox.close();
  inbox=f.open();
  try{
    f.time(at(19,3,10));await inbox.pump();
    expect(f.plan).toHaveBeenCalledOnce();
    f.time(at(20,3));await inbox.pump();
    expect(f.plan).toHaveBeenCalledTimes(2);
    expect(inbox.usage("memory").pending).toBe(0);
  }finally{await inbox.close();}
});

it("fences old candidates on withdraw, user opt-out/re-enable, and revoke during inference without affecting the other lane",async()=>{
  const f=fixture(),inbox=f.open();
  try{
    f.put(inbox,"memory");f.put(inbox,"growth");
    const prior=inbox.grant("memory")!;
    inbox.invalidate("memory");
    expect(()=>inbox.put("memory",f.owner,body,prior)).toThrow("授权");
    expect(inbox.usage("growth").pending).toBe(1);
    f.put(inbox,"memory",{action:"只待整理"});
    f.scopes.memory=undefined;inbox.grantsChanged();
    f.scopes.memory="memory-A";inbox.grantsChanged();
    expect(inbox.usage("memory").pending).toBe(0);
    expect(inbox.usage("growth").pending).toBe(1);
    f.time(at(18,3,10));
    const commit=vi.fn();
    f.plan.mockImplementationOnce(async(_lane,_record,rows)=>{
      f.source.mockReturnValue(false);
      return {next:"不是有效授权",used:rows.map(row=>row.id),commit};
    });
    await inbox.pump();
    expect(commit).not.toHaveBeenCalled();
    expect(f.records.growth).toBe("独立成长");
    expect(f.plan).toHaveBeenCalledOnce();
    f.time(at(19,3));await inbox.pump();
    expect(inbox.usage("growth").pending).toBe(0);
    expect(f.plan).toHaveBeenCalledOnce();
  }finally{await inbox.close();}
});

it("acknowledges an interrupted disk commit without repeating a provider call and retains unprocessed candidates",async()=>{
  const f=fixture(),first=f.open();
  f.put(first,"memory");
  f.put(first,"memory",{scene:"另一个排队候选"});
  await first.close();
  f.time(at(18,3,10));
  const pathToQueue=path.join(f.base,candidateFile("memory"));
  const state=JSON.parse(readFileSync(pathToQueue,"utf8"));
  const applied="崩溃之前已经写入记忆";
  state.day="2026-12-18";
  state.attempt={id:randomUUID(),day:state.day,ids:[state.pending[0].id],digest:candidateDigest(applied)};
  f.records.memory=applied;
  writeFileSync(pathToQueue,JSON.stringify(state));
  const reopened=f.open();
  try{
    await reopened.pump();
    expect(f.plan).not.toHaveBeenCalled();
    expect(reopened.usage("memory").pending).toBe(1);
    f.time(at(19,3,10));await reopened.pump();
    expect(f.plan.mock.calls[0]?.[2].map(row=>row.body.scene)).toEqual(["另一个排队候选"]);
  }finally{await reopened.close();}
});

it("isolates a damaged memory candidate file from growth, then securely clears it on explicit withdrawal",async()=>{
  const f=fixture(),inbox=f.open();
  try{
    const memory=path.join(f.base,candidateFile("memory"));
    writeFileSync(memory,"{broken","utf8");
    expect(inbox.grant("memory")).toBeUndefined();
    expect(inbox.usage("memory").failed).toBe(true);
    expect(f.put(inbox,"growth")).toMatchObject({queued:true});
    inbox.grantsChanged();
    expect(readFileSync(memory,"utf8")).toBe("{broken");
    f.time(at(18,3,10));
    await inbox.pump();
    expect(f.plan.mock.calls.map(([lane])=>lane)).toEqual(["growth"]);
    expect(f.records.growth).toBe("独立成长+新结论");
    inbox.invalidate("memory");
    expect(inbox.usage("memory")).toMatchObject({pending:0,calls:1,failed:false});
    expect(JSON.parse(readFileSync(memory,"utf8")).pending).toEqual([]);
  }finally{await inbox.close();}
});

it("quarantines entire unfit queues without counting a model call or starving a later fitting candidate",async()=>{
  const f=fixture(),first=f.open(),commit=vi.fn();
  try{
    for(let i=0;i<96;i++)expect(f.put(first,"memory",{scene:"不可放入"+i})).toMatchObject({queued:true});
    f.time(at(18,3,5));
    f.plan.mockImplementationOnce(async(_lane,record,rows)=>({next:record.text,used:[],oversized:rows.map(row=>row.id),commit}));
    await first.pump();
    expect(commit).not.toHaveBeenCalled();
    expect(first.usage("memory")).toEqual({pending:0,calls:0,failed:false});
    const stored=JSON.parse(readFileSync(path.join(f.base,candidateFile("memory")),"utf8"));
    expect(stored.oversized).toHaveLength(96);
    expect(stored.recent).toEqual([]);
    expect(f.put(first,"memory",{scene:"不可放入0"})).toMatchObject({queued:false,duplicate:true});
    expect(f.put(first,"memory",{scene:"真正很短"})).toMatchObject({queued:true});
    await first.close();
    const restarted=f.open();
    try{
      f.time(at(19,3));await restarted.pump();
      expect(f.plan.mock.calls[1]![2].map(row=>row.body.scene)).toEqual(["真正很短"]);
      restarted.invalidate("memory");
      expect(JSON.parse(readFileSync(path.join(f.base,candidateFile("memory")),"utf8")).oversized).toEqual([]);
    }finally{await restarted.close();}
  }finally{await first.close();}
});

it("commits only the actually sent candidates, separately quarantining those too large for an empty request",async()=>{
  const f=fixture(),inbox=f.open();
  try{
    const [large,sent,deferred]=["超限","已发送","下次继续"].map(scene=>f.put(inbox,"memory",{scene}));
    f.plan.mockImplementationOnce(async(_lane,record,_rows)=>({next:record.text,used:[sent!.id!],oversized:[large!.id!],commit(){}}));
    f.time(at(18,3));await inbox.pump();
    const saved=JSON.parse(readFileSync(path.join(f.base,candidateFile("memory")),"utf8"));
    expect(saved.recent).toEqual([sent!.id]);
    expect(saved.oversized.map((row:MiBoCandidate)=>row.id)).toEqual([large!.id]);
    expect(saved.pending.map((row:MiBoCandidate)=>row.id)).toEqual([deferred!.id]);
    expect(inbox.usage("memory")).toEqual({pending:1,calls:1,failed:false});
  }finally{await inbox.close();}
});

it("only settles explicitly adjudicated rows and does not rerun deferred evidence the same day",async()=>{
  const f=fixture(),inbox=f.open();
  try{
    const ids=["已判定","待核实","模型未提及"].map(scene=>f.put(inbox,"memory",{scene}).id!);
    f.plan.mockImplementationOnce(async(_lane,record)=>({next:record.text,used:ids,settled:[ids[0]!],commit(){}}));
    f.time(at(18,3));await inbox.pump();
    expect(inbox.usage("memory")).toEqual({calls:1,pending:2,failed:false});
    f.time(at(18,12));await inbox.pump();
    expect(f.plan).toHaveBeenCalledTimes(1);
    f.time(at(19,3));await inbox.pump();
    expect(f.plan.mock.calls[1]![2].map(row=>row.id)).toEqual(ids.slice(1));
  }finally{await inbox.close();}
});

it("leaves all candidates queued when the document changes during background reasoning",async()=>{
  const f=fixture(),inbox=f.open(),commit=vi.fn();
  try{
    const id=f.put(inbox,"memory").id!;
    f.plan.mockImplementationOnce(async()=>{
      f.records.memory="用户在设置编辑后的原文";
      return {next:"基于旧版本的稿件",used:[id],settled:[id],commit};
    });
    f.time(at(18,3));await inbox.pump();
    expect(commit).not.toHaveBeenCalled();
    expect(f.records.memory).toBe("用户在设置编辑后的原文");
    expect(inbox.usage("memory")).toEqual({calls:1,pending:1,failed:true});
  }finally{await inbox.close();}
});

it("commits the full admitted batch even when more than 40 candidates were processed",async()=>{
  const f=fixture(),inbox=f.open();
  try{
    for(let i=0;i<41;i++)expect(f.put(inbox,"memory",{scene:"反馈"+i}).queued).toBe(true);
    f.time(at(18,3,5));
    await inbox.pump();
    expect(f.plan.mock.calls[0]![2]).toHaveLength(41);
    expect(inbox.usage("memory")).toEqual({pending:0,calls:1,failed:false});
    expect(f.records.memory).toContain("新结论");
  }finally{await inbox.close();}
});

it("keeps excess candidates across a restart for the next processing window",async()=>{
  const f=fixture(),first=f.open();
  try{
    for(let i=0;i<97;i++)expect(f.put(first,"memory",{scene:"排队"+i}).queued).toBe(true);
    f.time(at(18,3,5));await first.pump();
    expect(first.usage("memory").pending).toBe(1);
  }finally{await first.close();}
  const next=f.open();
  try{
    f.time(at(19,3,5));await next.pump();
    expect(f.plan.mock.calls[1]![2][0]!.body.scene).toBe("排队96");
    expect(next.usage("memory").pending).toBe(0);
  }finally{await next.close();}
});
