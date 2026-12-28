import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MintBotHandoff } from "../mintbot-handoff";
import { MintBotInputs } from "../mintbot-inputs";
import { DialogueStore } from "./store";

let dir:string, ledger:MintBotHandoff;
const main=randomUUID(), requestId=randomUUID(), peer=randomUUID();
const reopen=()=>new MintBotHandoff(path.join(dir,"tasks.json"),()=>{});
const foreground={requestId,through:1,bindings:{weixin:"original"}};
function change(taskId:string,action:Parameters<MintBotHandoff["dialogueTask"]>[0]["action"],executionId:string=requestId,sessionId:string=main){
  return ledger.dialogueTask({
    main,sessionId,requestId,taskId,action,executionId,operation:randomUUID(),
    title:action==="create"?"核对文件":undefined,text:action,
    foreground:sessionId===main?foreground:undefined,
  });
}
const claim=()=>ledger.claimMainWork(main,3,()=>false);
beforeEach(()=>{
  dir=mkdtempSync(path.join(os.tmpdir(),"mibo-work-"));
  ledger=reopen();
});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));

it("only arms a wake on actual newer input, not ordinary progress or a stale task",()=>{
  const id=randomUUID();
  change(id,"create");
  change(id,"progress");
  ledger.finishMainWork(requestId,1);
  expect(claim()).toBeUndefined();
  ledger=reopen();
  expect(claim()).toBeUndefined();
  expect(ledger.details(id)[0]?.state).toBe("running");
});

it("batches interrupted work by commission, survives restart before admission, and never loops on progress alone",()=>{
  const ids=[randomUUID(),randomUUID()];
  for(const id of ids)change(id,"create");
  ledger.finishMainWork(requestId,3);
  ledger=reopen();
  const reserved=claim()!;
  expect(reserved.tasks.map(t=>t.taskId).sort()).toEqual([...ids].sort());
  expect(reserved.bindings).toEqual(foreground.bindings);
  expect(claim()).toBeUndefined();
  ledger=reopen();
  for(const id of ledger.activeMainWork())ledger.finishMainWork(id,3);
  const fresh=claim()!;
  expect(fresh.id).not.toBe(reserved.id);
  expect(ledger.startMainWork(reserved,()=>false)).toEqual([]);
  expect(ledger.startMainWork(fresh,()=>false)).toHaveLength(2);
  expect(ledger.startMainWork(fresh,()=>false)).toEqual([]);
  change(ids[0]!,"progress",fresh.id);
  ledger.finishMainWork(fresh.id,3);
  ledger=reopen();
  expect(claim()).toBeUndefined();
  expect(ledger.activeMainWork()).toEqual([]);
});

it.each(["wait","pause","complete","fail","stop"] as const)("withdraws pending review on %s, even between claim and model admission",action=>{
  const id=randomUUID(),orig=change(id,"create");
  ledger.finishMainWork(requestId,2);
  const reserved=claim()!;
  change(id,action);
  expect(ledger.startMainWork(reserved,()=>false)).toEqual([]);
  ledger.finishMainWork(reserved.id,4);
  expect(claim()).toBeUndefined();
  if(action==="pause"||action==="wait"){
    const held=ledger.details(id)[0]!;
    if(action==="pause"){
      expect(held.paused).toBe(true);
      expect(change(id,"progress").paused).toBe(true);
      ledger.finishMainWork(requestId,4);
      expect(claim()).toBeUndefined();
    }else expect(held.state).toBe("waiting");
    expect(()=>change(id,"continue")).toThrow("进行");
    expect(change(id,"resume")).toMatchObject({runId:orig.runId,state:"running"});
    ledger.finishMainWork(requestId,3);
    expect(claim()?.tasks[0]?.runId).toBe(orig.runId);
  }
});

it("keeps the main wake out of a live delegation and lets only the worker terminal event through",()=>{
  const rooms=new DialogueStore(dir,main),actor={sessionId:main,requestId,settings:{}};
  const to=rooms.create(randomUUID(),actor,"校对",{}).sessionId;
  const taskId=randomUUID();
  change(taskId,"create");
  ledger.finishMainWork(requestId,2);
  const message=rooms.post(randomUUID(),actor,{to,taskId,text:"检查页码",delivery:"steer"});
  expect(ledger.claimMainWork(main,2,id=>rooms.hasActiveHandoff(id))).toBeUndefined();
  change(taskId,"progress",message.messageId,to);
  rooms.change(message.messageId,{state:"completed"});
  expect(rooms.hasActiveHandoff(taskId)).toBe(false);
  expect(claim()).toBeUndefined();
  change(taskId,"complete",message.messageId,to);
  expect(ledger.claimMainEvent()?.taskId).toBe(taskId);
  expect(ledger.claimMainEvent()).toBeUndefined();
});

it("retains a pending task on an owner-channel interruption, but respects explicit stop and stale revisions",()=>{
  const taskId=randomUUID();
  change(taskId,"create");
  ledger.finishMainWork(requestId,1,{channelPending:true});
  const old=claim()!;
  change(taskId,"complete");
  const next=change(taskId,"continue");
  expect(ledger.startMainWork(old,()=>false)).toEqual([]);
  ledger.finishMainWork(requestId,5,{issue:"用户已停止本次回复"});
  expect(claim()).toBeUndefined();
  expect(ledger.details(taskId)[0]).toMatchObject({state:"attention",runId:next.runId});
  expect(ledger.details(taskId)[0]?.reports?.at(-1)?.sender).toBe("host");
});

it("ties actions to the live original authority, leaves no fake user turn, and revokes files on clear",()=>{
  const inputs=new MintBotInputs(dir,main);
  const run=randomUUID(), clientId=randomUUID(),task={taskId:randomUUID(),runId:randomUUID()};
  inputs.accept({id:requestId,clientId,text:"原始委托",files:[]});
  inputs.claimNext();
  inputs.finish(requestId,"done");
  inputs.beginMainWork(run,requestId,task);
  expect(inputs.executingChat(run)).toBe(true);
  expect(inputs.ownsHistoryRequest(run,clientId)).toBe(true);
  expect(inputs.ownsHistoryRequest(run,peer)).toBe(false);
  expect(inputs.current(run)).toBe(false);
  expect(inputs.frontier()).toEqual({accepted:1,finished:1});
  inputs.bindExecutionDevice(run,peer);
  expect(inputs.executionBindings([requestId],[]).deviceId).toBe(peer);
  inputs.endMainWork(run);
  expect(inputs.currentDelivery(run)).toBe(true);
  expect(inputs.executingChat(run)).toBe(false);
  expect(()=>inputs.bindExecutionDevice(run,main)).toThrow();
  expect(()=>inputs.reserveOfficeFile({id:randomUUID(),owner:run,name:"check.xlsx",sha256:"x"})).toThrow();
  inputs.clearHistory();
  expect(inputs.currentDelivery(run)).toBe(false);
  expect(()=>inputs.beginMainWork(randomUUID(),requestId,task)).toThrow();
});

it("does not replay a started execution without a new interruption after a crash",()=>{
  const id=randomUUID();
  change(id,"create");
  ledger.finishMainWork(requestId,2);
  const started=claim()!;
  ledger.startMainWork(started,()=>false);
  ledger=reopen();
  for(const key of ledger.activeMainWork())ledger.finishMainWork(key,3,{recovering:true});
  expect(claim()).toBeUndefined();
  const task=ledger.details(id)[0]!;
  expect(task.state).toBe("attention");
  expect(task.reports?.at(-1)?.text).toContain("核对已执行的操作");
});

it.each(["queued","channel"])("keeps started recovery uncertain despite a newer %s input",source=>{
  const id=randomUUID();
  change(id,"create");
  ledger.finishMainWork(requestId,2);
  const started=claim()!;
  ledger.startMainWork(started,()=>false);
  ledger=reopen();
  ledger.finishMainWork(started.id,source==="queued"?4:3,{recovering:true,channelPending:source==="channel"});
  expect(ledger.details(id)[0]?.state).toBe("attention");
  expect(claim()).toBeUndefined();
});

it("does not turn a platform continuation into an ordinary chat file grant",()=>{
  const inputs=new MintBotInputs(dir,main),source=randomUUID(),run=randomUUID();
  const task={taskId:randomUUID(),runId:randomUUID()};
  inputs.rememberTaskRequest({id:source,...task,text:"平台私聊委托"});
  inputs.beginMainWork(run,source,task);
  expect(inputs.currentDelivery(run)).toBe(false);
  inputs.registerFile({id:randomUUID(),name:"private.txt",owner:run,size:32,sha256:"fixture"},undefined,true);
  inputs.endMainWork(run);
  expect(inputs.currentDelivery(run)).toBe(false);
  expect(inputs.deliveredInputRows({at:Date.now(),throughRow:1})).toEqual([]);
});

it("keeps the accepted owner commission across a restart without promoting a generic task or stale device",()=>{
  const inputs=new MintBotInputs(dir,main),source=randomUUID(),alias=randomUUID();
  const controller=new AbortController(),time=Date.now();
  const close=inputs.openOwnerTurn(source,"继续项目",time,controller.signal);
  expect(inputs.executingChat(source)).toBe(true);
  inputs.retainOwnerCommission(source);
  inputs.retainOwnerCommission(source);
  expect(inputs.ownerCandidateAt(source,"record")).toBe(time);
  expect(inputs.ownerCandidateAt(source,"process")).toBeUndefined();
  close(true);
  expect(inputs.executingChat(source)).toBe(false);
  const restored=new MintBotInputs(dir,main);
  expect(restored.ownerCandidateAt(source,"process")).toBe(time);
  const task={taskId:randomUUID(),runId:randomUUID()};
  restored.beginMainWork(alias,source,task);
  expect(restored.ownerCommission(alias)).toBe(true);
  expect(restored.executingChat(alias)).toBe(true);
  expect(restored.currentDelivery(alias)).toBe(false);
  restored.bindExecutionDevice(alias,peer);
  expect(restored.executionBindings([source],[]).deviceId).toBe(peer);
  restored.endMainWork(alias);
  expect(restored.executingChat(alias)).toBe(false);
  const other=randomUUID();
  restored.rememberTaskRequest({id:other,...task,text:"other"});
  expect(restored.ownerCommission(other)).toBe(false);
  expect(new MintBotInputs(dir,randomUUID()).ownerCommission(source)).toBe(false);
  restored.clearHistory();
  expect(restored.ownerCommission(source)).toBe(false);
  expect(restored.ownerCommission(alias)).toBe(false);
  expect(restored.ownerCandidateAt(source,"process")).toBeUndefined();
});

it("does not grant an aborted owner turn fresh execution or background personalization",()=>{
  const inputs=new MintBotInputs(dir,main),id=randomUUID(),controller=new AbortController();
  const close=inputs.openOwnerTurn(id,"已中断",Date.now(),controller.signal);
  controller.abort();
  expect(inputs.executingChat(id)).toBe(false);
  expect(()=>inputs.retainOwnerCommission(id)).toThrow();
  close(false);
  expect(inputs.ownerCommission(id)).toBe(false);
  expect(inputs.ownerCandidateAt(id,"process")).toBeUndefined();
});
