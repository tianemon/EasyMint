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
  const release=attachProjectTurn(task,ledger,controls,()=>{},alreadyRunning?"follow":"start")(session as unknown as AgentSession,control);
  return {id,ledger,entries,controls,control,session,release,settle:(aborted=false)=>listener!({type:"agent_settled",aborted}),
    stage:(content:unknown)=>listener!({type:"message_end",message:{role:"assistant",stopReason:"toolUse",content}}),
    user:(text:string)=>{
      const message={role:"user" as const,content:text};
      listener!({type:"message_start",message});
      entries.push({type:"message",id:randomUUID(),message});
      return message;
    },
    addReply:(text:string)=>entries.push({type:"message",id:randomUUID(),message:{role:"assistant",content:[{type:"text",text}],stopReason:"stop"}})};
}

it("collects a followed turn's visible intermediate text and settles before a later user turn", () => {
  const f = fixture(true);
  f.stage([{type:"thinking",thinking:"private"},{type:"text",text:"已经复现导出问题，接着验证编码。"}]);
  const stage=f.ledger.claimMainEvent()!;
  expect(stage).toMatchObject({kind:"finding",evidence:[{text:"已经复现导出问题，接着验证编码。"}]});
  f.ledger.settleMainEvent(stage.id,{outcome:"noted"});
  f.addReply("验证结束，导出正常。");
  expect(f.user("不相关的新要求")).not.toHaveProperty("details.source");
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
  expect(f.user("original task")).toMatchObject({details:{source:"mintbot"}});
  f.addReply("original result");
  expect(f.user("another person's question")).not.toHaveProperty("details.source");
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

it.each(["preflight","running"])("keeps project forwards and consecutive steers separate during %s and replay", async phase => {
  const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } =
    await import("@earendil-works/pi-coding-agent");
  const { fauxAssistantMessage, fauxProvider } = await import("@earendil-works/pi-ai/providers/faux");
  const { projectSourceExtension } = await import("./mibo-project-source");
  const dir = mkdtempSync(path.join(tmpdir(), "project-source-")); dirs.push(dir);
  const manager = SessionManager.create(dir,dir);
  const runtime = await ModelRuntime.create({modelsPath:null,authPath:path.join(dir,"auth"),allowModelNetwork:false});
  const faux = fauxProvider({provider:"project-source",models:[{id:"offline"}],tokensPerSecond:0});
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({allowNetwork:false});
  const calls:string[]=[];
  faux.setResponses([1,2,3,4,5].map(()=>ctx=>{
    if (calls.length===0 || (phase==="running" && calls.length===1)) guide();
    calls.push(JSON.stringify(ctx.messages));
    return fauxAssistantMessage("ok");
  }));
  const settings=SettingsManager.inMemory({compaction:{enabled:false}});
  const loader=new DefaultResourceLoader({cwd:dir,agentDir:dir,settingsManager:settings,noExtensions:true,noSkills:true,
    noContextFiles:true,noPromptTemplates:true,noThemes:true,disabledBuiltinExtensions:["mcp"],
    extensionFactories:[{name:"project-source",factory:projectSourceExtension}]});
  await loader.reload();
  const start=async (sessionManager:typeof manager)=>{
    const {session}=await createAgentSession({cwd:dir,agentDir:dir,modelRuntime:runtime,model:faux.getModel(),
      resourceLoader:loader,sessionManager,settingsManager:settings,tools:[]});
    await session.bindExtensions({mode:"rpc"});
    return session;
  };
  const session=await start(manager);
  const id=randomUUID(),task:MintBotTaskRun={id,runId:id,kind:"session",trackedSession:true,revision:1,
    projectId:"p",sessionId:session.sessionId,title:"source",instruction:"核对导出",state:"recorded"};
  const ledger=new MintBotHandoff(path.join(dir,"tasks.json"),()=>{});ledger.record(task);
  const {onPayload,onResponse}=session.agent;
  const release=attachProjectTurn(task,ledger,new Map(),()=>{})(session,{owns:()=>true,live:()=>true,stop:async()=>({})});
  const {bridgeSessionEvents}=await import("./event-bridge");
  const events:unknown[]=[];
  session.subscribe(event=>bridgeSessionEvents(event,{onEvent:e=>{if(e.type==="user_message")events.push(e);}}));
  const steerId=randomUUID();
  const steer={...task,id:steerId,runId:steerId,instruction:"先核对手机端"};
  const secondId=randomUUID();
  const second={...task,id:secondId,runId:secondId,instruction:"只查浅色界面"};
  const detach:Array<(aborted:boolean)=>void>=[];
  const guide=()=>{
    const next=detach.length?second:steer;
    ledger.record(next);
    detach.push(attachProjectTurn(next,ledger,new Map(),()=>{},"steer")(session,{owns:()=>true,live:()=>true,stop:async()=>({})}));
  };
  if(phase==="preflight")guide();
  try {
    await session.prompt(task.instruction);
    release(false);
    for(const releaseSteer of detach)releaseSteer(false);
    expect(session.agent.onPayload).toBe(onPayload);
    expect(session.agent.onResponse).toBe(onResponse);
    expect(events).toEqual([task,steer,second].map(item=>expect.objectContaining({text:item.instruction,details:{source:"mintbot",messageId:item.id}})));
    expect(projectOutcome(manager.getBranch(),secondId)?.outcome.state).toBe("result");
    expect(projectOutcome(manager.getBranch(),id)?.outcome.state).toBe("result");
    expect(projectOutcome(manager.getBranch(),steerId)?.outcome.state).toBe("result");
    expect(trackedConversation(manager.getBranch(),steerId,steer.instruction,false).map(m=>m.text)).toEqual([steer.instruction,"ok",second.instruction,"ok"]);
    await session.prompt(task.instruction);
    expect(events).toHaveLength(3);
  } finally { session.dispose(); }
  const saved=SessionManager.open(manager.getSessionFile()!,dir,dir);
  const users=saved.getBranch().flatMap(e=>e.type==="message"&&e.message.role==="user"?[e.message]:[]);
  expect(users).toHaveLength(2);
  expect(users[0]).toMatchObject({details:{source:"mintbot",messageId:id},content:[{type:"text",text:"核对导出"}]});
  expect(users[1]).not.toHaveProperty("details.source");
  const reopened=await start(saved);
  try {await reopened.prompt("继续");} finally {reopened.dispose();}
  const early=phase==="preflight";
  expect(calls).toHaveLength(early?4:5);
  if (!early) expect(calls[0]).not.toContain(steer.instruction);
  for(const [index,call] of calls.entries()){
    expect(call.match(/消息来源：MiBo 转发/g)).toHaveLength(Math.min(index+(early?2:1),3));
    if(index>(early?0:1))expect(call).toContain(second.instruction);
    if(early||index>0)expect(call).toContain(steer.instruction);
    expect(call).not.toContain(steerId);
    expect(call).not.toContain(id);
  }
});
