import {mkdtempSync,rmSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {expect,it,vi} from "vitest";
import {fauxAssistantMessage,fauxProvider} from "@earendil-works/pi-ai/providers/faux";
import {adjudicateDiscovery} from "./mintbot-follow-up-proposals";
import {MintBotInputs} from "./mintbot-inputs";

const hour=3_600_000,day=24*hour;
const t=new Date(2026,11,18,4).getTime();
const owner={clientId:randomUUID(),requestId:randomUUID()};
const question={title:"核对公开新格式",condition:"官方稳定版公开支持新格式。",baseline:"目前只发现预览版。",
  decision:"决定是否把新格式纳入导出。",scenario:"正在选择下一版的导出格式。",sources:["https://example.test/releases"]};
function fixture(){
  const base=mkdtempSync(path.join(os.tmpdir(),"mibo-discovery-inbox-")),gen=randomUUID();
  const open=()=>new MintBotInputs(base,gen);
  return {open,close:()=>rmSync(base,{recursive:true,force:true})};
}

it("deduplicates pending proposals and atomically adopts exactly once despite replay and restart",()=>{
  const f=fixture();
  try{
    let inputs=f.open();
    const first=inputs.discovery.put(owner,question,t-hour);
    expect(inputs.discovery.put(owner,question,t-hour)).toMatchObject({duplicate:true});
    expect(inputs.discovery.pending()).toBe(1);
    expect(inputs.followUps.list()).toEqual([]);
    expect(inputs.discovery.claim(t-1,()=>true)).toBeUndefined();
    const attempt=inputs.discovery.claim(t,()=>true)!;
    expect(attempt.rows.map(row=>row.id)).toEqual([first.proposalId]);
    const adopt={id:first.proposalId!,action:"adopt" as const,question:{title:question.title,condition:question.condition,
      decision:question.decision,baseline:question.baseline,sources:question.sources,firstCheckInHours:2,deadlineInHours:28}};
    expect(()=>inputs.discovery.resolve(attempt,attempt.rows.map(row=>row.id),[adopt],()=>{throw new Error("write failed");})).toThrow("write failed");
    expect(inputs.discovery.pending()).toBe(1);
    expect(inputs.followUps.list()).toEqual([]);
    inputs=f.open();
    expect(inputs.discovery.claim(t+1000,()=>true)).toBeUndefined();
    const [id]=inputs.discovery.resolve(attempt,attempt.rows.map(row=>row.id),[adopt],(db,row,spec)=>inputs.followUps.adoptDiscovery(db,row,spec,t));
    expect(id).toBeDefined();
    expect(inputs.discovery.resolve(attempt,attempt.rows.map(row=>row.id),[adopt],(db,row,spec)=>inputs.followUps.adoptDiscovery(db,row,spec,t))).toEqual([]);
    expect(inputs.followUps.list()).toMatchObject([{id,nextAt:t+2*hour,automatic:{expiresAt:t+28*hour},settings:{intervalMinutes:1440,notification:"changes"}}]);
    expect(inputs.discovery.claim(t+day,()=>true)).toBeUndefined();
    // Adopted daily checks are not subject to the old six-hour research window.
    expect(inputs.followUps.claimResearch(t+2*hour,"cycle")).toEqual([]);
    const current=inputs.followUps.claimCheck(t+2*hour,false,true)!;
    expect(current.id).toBe(id);
    expect(inputs.followUps.finishCheck(current,{kind:"failed",summary:"暂时拿不到公告。"},t+2*hour)).toBe(false);
    expect(inputs.followUps.read(id!)?.nextAt).toBe(t+2*hour+day);
    expect(inputs.followUps.claimCheck(t+28*hour,false,true)).toBeUndefined();
  }finally{f.close();}
});

it("cannot repopulate after opt-out and close on one adopted concern suppresses stale checks but leaves another active",()=>{
  const f=fixture();
  try{
    const inputs=f.open();
    expect(inputs.discovery.claim(t,()=>true)).toBeUndefined();
    const first=inputs.discovery.put(owner,question,t-hour);
    const attempt=inputs.discovery.claim(t,()=>true)!;
    const spec={title:question.title,condition:question.condition,decision:question.decision,baseline:question.baseline,sources:question.sources};
    inputs.discovery.clearPending();
    expect(inputs.discovery.resolve(attempt,attempt.rows.map(row=>row.id),[{id:first.proposalId!,action:"adopt",question:spec}],
      (db,row,chosen)=>inputs.followUps.adoptDiscovery(db,row,chosen,t))).toEqual([]);
    expect(inputs.followUps.list()).toEqual([]);
    const newCandidate=inputs.discovery.put({...owner,requestId:randomUUID()},question,t+hour);
    const next=inputs.discovery.claim(t+day,()=>true)!;
    const [id]=inputs.discovery.resolve(next,next.rows.map(row=>row.id),[{id:newCandidate.proposalId!,action:"adopt",question:spec}],
      (db,row,chosen)=>inputs.followUps.adoptDiscovery(db,row,chosen,t+day));
    const checking=inputs.followUps.claimCheck(t+day,false,true)!;
    const manual=inputs.followUps.add({title:"用户已安排的事项",condition:"官方另一个公告",sources:[]},{requestId:"manual",operation:"manual"});
    inputs.followUps.manage(id!,checking.version,"close");
    expect(inputs.followUps.finishCheck(checking,{kind:"failed",summary:"已经停止的晚到回执。"},t+day)).toBe(false);
    expect(inputs.followUps.claimNotice(true,t+day)).toBeUndefined();
    expect(inputs.followUps.read(id!)).toMatchObject({closed:true,nextAt:null});
    expect(inputs.followUps.read(manual.id)).toMatchObject({closed:false});
  }finally{f.close();}
});

it.each([false,true])("withdraws a concrete proposal even if its audit commits after lookup: %s",adoptBeforeWithdraw=>{
  const f=fixture();
  try{
    const inputs=f.open(),original=inputs.discovery.put(owner,question,t-hour);
    const [pending]=inputs.discovery.list("公开新格式");
    expect(pending).toMatchObject({id:original.proposalId,state:"pending_review"});
    const attempt=inputs.discovery.claim(t,()=>true)!;
    const spec={title:question.title,condition:question.condition,decision:question.decision,baseline:question.baseline,sources:question.sources};
    const adopt=()=>inputs.discovery.resolve(attempt,attempt.rows.map(row=>row.id),[{id:pending!.id,action:"adopt",question:spec}],
      (db,row,chosen)=>inputs.followUps.adoptDiscovery(db,row,chosen,t));
    const id=adoptBeforeWithdraw?adopt()[0]:undefined;
    if(id){
      // Exact repeat through manual follow-up uses the existing item rather
      // than starting another schedule for the same public change.
      expect(inputs.followUps.add(spec,{requestId:"explicit",operation:"record"}).id).toBe(id);
      expect(inputs.followUps.list()).toHaveLength(1);
    }
    expect(inputs.discovery.withdraw(pending!.id,(db,id)=>inputs.followUps.closeDiscovery(db,id)))
      .toMatchObject({closed:true,watchId:id});
    expect(adopt()).toEqual([]);
    expect(inputs.discovery.put(owner,question,t+hour)).toMatchObject({queued:false});
    expect(inputs.discovery.put({...owner,requestId:randomUUID()},question,t+hour)).toMatchObject({queued:false});
    expect(inputs.followUps.claimCheck(t+day,false,true)).toBeUndefined();
    if(id)expect(inputs.followUps.read(id)).toMatchObject({closed:true,nextAt:null});
  }finally{f.close();}
});

it("screens a fitting subset, retires only impossible rows, and gives the model manually stopped concerns",async()=>{
  const f=fixture();
  try{
    const inputs=f.open(),manual=inputs.followUps.add({
      title:"已有手动关注",condition:"核对这个公开变化是否出现。",sources:[],
    },{requestId:"manual",operation:"record"});
    inputs.followUps.manage(manual.id,manual.version,"close");
    const huge=inputs.discovery.put(owner,{
      title:"大".repeat(120),condition:"大".repeat(450),baseline:"大".repeat(400),decision:"大".repeat(400),
      scenario:"大".repeat(450),reportWhen:"大".repeat(220),stopWhen:"大".repeat(220),sources:[],
    },t-2*hour);
    const small=inputs.discovery.put(owner,question,t-hour);
    const attempt=inputs.discovery.claim(t,()=>true)!;
    expect(attempt.rows.map(row=>row.id)).toEqual([huge.proposalId,small.proposalId]);
    const model=fauxProvider({provider:"discovery-fixture",models:[{id:"local",contextWindow:3600,maxTokens:800}]}).getModel();
    const complete=vi.fn<Parameters<typeof adjudicateDiscovery>[3]>();
    complete.mockResolvedValue(fauxAssistantMessage(JSON.stringify({decisions:[
      {id:small.proposalId,action:"merge",into:manual.id},
    ]})));
    const signal=new AbortController().signal;
    const {used,oversized,decisions}=await adjudicateDiscovery(model,attempt.rows,inputs.followUps.existingForDiscovery(t),complete,signal);
    expect(used).toEqual([small.proposalId]);
    expect(oversized).toEqual([huge.proposalId]);
    expect(JSON.parse(String(complete.mock.calls[0]![1].messages[0]!.content))).toMatchObject({
      candidates:[{id:small.proposalId}],existing:[{id:manual.id,closed:true}],
    });
    expect(inputs.discovery.resolve(attempt,used,decisions,(db,row,spec)=>inputs.followUps.adoptDiscovery(db,row,spec,t),oversized)).toEqual([]);
    expect(f.open().discovery.list()).toEqual([]);
    expect(inputs.followUps.list()).toMatchObject([{id:manual.id,closed:true}]);
  }finally{f.close();}
});

it("clears an inbox full of impossible rows without spending a request",async()=>{
  const f=fixture();
  try{
    const inputs=f.open();
    const ids=Array.from({length:32},(_,i)=>inputs.discovery.put(owner,{
      title:"大".repeat(110)+i,condition:"大".repeat(450),baseline:"大".repeat(400),decision:"大".repeat(400),
      scenario:"大".repeat(450),reportWhen:"大".repeat(220),stopWhen:"大".repeat(220),sources:[],
    },t-hour).proposalId);
    expect(inputs.discovery.put(owner,question,t-hour).queued).toBe(false);
    const attempt=inputs.discovery.claim(t,()=>true)!;
    const model=fauxProvider({provider:"discovery-fixture",models:[{id:"local",contextWindow:3600,maxTokens:800}]}).getModel();
    const complete=vi.fn<Parameters<typeof adjudicateDiscovery>[3]>();
    const {used,oversized,decisions}=await adjudicateDiscovery(model,attempt.rows,[],complete,new AbortController().signal);
    expect({used,oversized,decisions}).toEqual({used:[],oversized:ids,decisions:[]});
    expect(complete).not.toHaveBeenCalled();
    expect(inputs.discovery.resolve(attempt,used,decisions,()=>{throw new Error("unexpected adoption");},oversized)).toEqual([]);
    expect(f.open().discovery.pending()).toBe(0);
    expect(f.open().discovery.put(owner,question,t+1).queued).toBe(true);
  }finally{f.close();}
});

it("keeps individually fitting candidates beyond the actual batch for the next slot",async()=>{
  const f=fixture();
  try{
    const inputs=f.open();
    const ids=Array.from({length:11},(_,i)=>inputs.discovery.put(owner,{...question,title:question.title+i},t-hour).proposalId);
    const attempt=inputs.discovery.claim(t,()=>true)!;
    const model=fauxProvider({provider:"discovery-fixture",models:[{id:"local",contextWindow:32000,maxTokens:800}]}).getModel();
    const complete=vi.fn<Parameters<typeof adjudicateDiscovery>[3]>().mockResolvedValue(fauxAssistantMessage('{"decisions":[]}'));
    const {used,oversized,decisions}=await adjudicateDiscovery(model,attempt.rows,[],complete,new AbortController().signal);
    expect(used).toEqual(ids.slice(0,10));
    expect(oversized).toEqual([]);
    inputs.discovery.resolve(attempt,used,decisions,()=>{throw new Error("unexpected adoption");},oversized);
    expect(f.open().discovery.list()).toMatchObject([{id:ids[10]}]);
  }finally{f.close();}
});
