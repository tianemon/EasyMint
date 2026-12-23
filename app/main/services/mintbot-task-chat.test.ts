import { adoptPendingReports } from "./__fixtures__/mintbot-main-event";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AgentSession } from "./pi-sdk";
import { MintBotHandoff } from "./mintbot-handoff";
import { attachProjectTurn, ownedConversation, trackedConversation, projectOutcome, type ProjectTurnControl } from "./mintbot-task-chat";
import type { MintBotTaskRun } from "../../shared/mintbot";

const dirs:string[] = [];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function fixture(alreadyRunning = false) {
  const dir=mkdtempSync(path.join(tmpdir(),"mintbot-bound-turn-")); dirs.push(dir);
  const id=randomUUID(), task:MintBotTaskRun={id,runId:id,kind:"session",trackedSession:true,revision:1,
    projectId:"project",sessionId:"session",title:"Scoped task",instruction:"original",state:"recorded"};
  const ledger=new MintBotHandoff(path.join(dir,"tasks.json"),()=>{}); ledger.record(task);
  const entries:unknown[]=[], controls=new Map<string,ProjectTurnControl>();
  type Event = {type:"agent_settled";aborted:boolean} | {type:"message_start";message:{role:"user"}} |
    {type:"message_end";message:{role:"assistant";stopReason:"toolUse";content:unknown}};
  let listener:((e:Event)=>void)|undefined;
  const session={sessionId:"session",isStreaming:true,sendCustomMessage:vi.fn(async (_message:unknown,_options:unknown)=>{}), agent:{transformContext:vi.fn(async(messages:unknown[])=>messages),onResponse:vi.fn(),onPayload:vi.fn()},sessionManager:{
    getBranch:()=>entries,appendCustomEntry:(customType:string,data:unknown)=>entries.push({id:randomUUID(),type:"custom",customType,data}),
  },subscribe:(fn:typeof listener)=>{listener=fn;return ()=>{listener=undefined;};}};
  const control={owns:vi.fn(()=>true),live:vi.fn(()=>true),stop:vi.fn()};
  const release=attachProjectTurn(task,ledger,controls,()=>{},alreadyRunning)(session as unknown as AgentSession,control);
  return {id,ledger,entries,controls,control,session,release,settle:(aborted=false)=>listener!({type:"agent_settled",aborted}),
    stage:(content:unknown)=>listener!({type:"message_end",message:{role:"assistant",stopReason:"toolUse",content}}),
    user:(text:string)=>{listener!({type:"message_start",message:{role:"user"}});entries.push({type:"message",id:randomUUID(),message:{role:"user",content:text}});},
    addReply:(text:string)=>entries.push({type:"message",id:randomUUID(),message:{role:"assistant",content:[{type:"text",text}],stopReason:"stop"}})};
}

it("collects a followed turn's visible intermediate text and settles before a later user turn", () => {
  const f = fixture(true);
  f.stage([{type:"thinking",thinking:"private"},{type:"text",text:"已经复现导出问题，接着验证编码。"}]);
  const stage=f.ledger.claimMainEvent()!;
  expect(stage).toMatchObject({kind:"finding",evidence:[{text:"已经复现导出问题，接着验证编码。"}]});
  f.ledger.settleMainEvent(stage.id,{outcome:"noted"});
  f.addReply("验证结束，导出正常。");
  f.user("不相关的新要求");
  f.addReply("不相关的新结果");
  f.settle();
  f.release(false);
  expect(f.ledger.details(f.id)[0]).toMatchObject({state:"result",result:"验证结束，导出正常。"});
});

it("returns just the selected owned run and excludes tool data, private thinking and handed-in background",()=>{
  const marker=(data:string)=>({type:"custom",customType:"mintbot-run",data});
  const message=(role:string,content:unknown)=>({type:"message",message:{role,content}});
  const entries=[marker("earlier"),message("user","other"),marker("chosen"),marker("chosen"),message("user","prompt with internal material"),
    message("toolResult","secret"),message("assistant",[{type:"thinking",thinking:"private"},{type:"text",text:"answer"}]),
    marker("later"),message("assistant","unrelated")] as SessionEntry[];
  expect(ownedConversation(entries,"chosen","visible question")).toEqual([{role:"user",text:"visible question"},{role:"assistant",text:"answer"}]);
  expect(ownedConversation(entries,"missing","legacy")).toEqual([]);
});

it("accepts only the winning scope change and settles the exact request version without reading a later ordinary turn",async()=>{
  const f=fixture();f.ledger.append(f.id,1,"dialog","new scope","scope",false,undefined,1);
  expect(()=>f.ledger.append(f.id,1,"main","racing change","scope",false,undefined,1)).toThrow("范围");
  expect(f.session.sendCustomMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({content:expect.stringContaining("new scope")}),{deliverAs:"steer"});
  const message=f.session.sendCustomMessage.mock.calls.map(([message])=>message);
  expect(await f.session.agent.transformContext(message)).toEqual(message);
  await f.session.agent.onPayload({messages:message},{}); await f.session.agent.onResponse({status:200},{});
  f.addReply("confirmed");f.settle();f.release(false);
  expect(f.ledger.details(f.id)[0]).toMatchObject({state:"result",result:"confirmed",inbox:[{status:"included"}]});
  f.addReply("later ordinary turn");
  expect(projectOutcome(f.entries as SessionEntry[],f.id)).toMatchObject({basis:2,outcome:{result:"confirmed"}});
  expect(trackedConversation(f.entries as SessionEntry[],f.id,"original",false)).toEqual([{role:"assistant",text:"confirmed"}]);
  expect(trackedConversation(f.entries as SessionEntry[],randomUUID(),"another turn",false)).toEqual([]);
  expect(f.controls.size).toBe(0);
  expect(await f.session.agent.transformContext([])).toEqual([]);
  adoptPendingReports(f.ledger);expect(f.ledger.notices().map(n=>n.text)).toEqual(["confirmed"]);
});

it("keeps a late old answer out of current delivery and refuses a prompt replacement",()=>{
  const a=fixture();a.ledger.append(a.id,1,"scope","unconsumed","scope",false,undefined,1);
  a.addReply("old reply");a.settle();a.release(false);
  expect(a.ledger.details(a.id)[0]).toMatchObject({state:"attention",inbox:[{status:"unused"}]});
  a.ledger.publishPending();expect(a.ledger.notices().some(n=>n.text==="old reply")).toBe(false);
  const b=fixture();b.control.owns.mockReturnValue(false);b.control.live.mockReturnValue(false);
  b.addReply("another person's answer");b.settle();b.release(false);
  expect(b.ledger.details(b.id)[0]).toMatchObject({state:"interrupted"});
  expect(projectOutcome(b.entries as SessionEntry[],b.id)).toBeUndefined();
  expect(trackedConversation(b.entries as SessionEntry[],b.id,"original",false)).toEqual([]);
  expect(b.control.stop).not.toHaveBeenCalled();
});

it("closes the original run before Pi consumes another person's queued input within the same SDK prompt", async () => {
  const f=fixture();
  f.user("original task");f.addReply("original result");
  f.user("another person's question");
  expect(f.controls.has(f.id)).toBe(false);
  expect(await f.session.agent.transformContext([])).toEqual([]);
  f.addReply("another person's answer");f.settle();f.release(false);
  expect(f.ledger.details(f.id)[0]).toMatchObject({state:"result",result:"original result"});
  expect(trackedConversation(f.entries as SessionEntry[],f.id,"original task",false).map(m=>m.text)).toEqual(["original task","original result"]);
  const early=fixture();
  early.user("unfinished task");early.user("ordinary steering before the result");
  early.addReply("answer to the new user input");early.settle();early.release(false);
  expect(early.ledger.details(early.id)[0]).toMatchObject({state:"interrupted"});
  expect(early.ledger.notices().some(notice=>notice.text.includes("answer to the new user input"))).toBe(false);
});
