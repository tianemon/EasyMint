import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { MintBotHandoff, type MintBotMainDisposition } from "./mintbot-handoff";
import { MintBotInputs } from "./mintbot-inputs";
import { MintBotTimeline } from "./mintbot-timeline";
import { deliveredContext, localReadScope, selectReport } from "./mintbot-delivery-context";
import { beginMintBotEvent, endMintBotEvent, mintBotFollowUpEnd, mintBotFollowUpStart, mintBotScheduleEnd, mintBotScheduleStart, mintBotTaskEventMessage, prepareMintBotEventHistory,
  projectMintBotEventMessages, readMintBotEventDisposition, recordMintBotEventDisposition } from "./mintbot-event-journal";

const generation = randomUUID();
let dir: string, file: string, ledger: MintBotHandoff, inputs: MintBotInputs;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "mibo-event-log-"));
  file = path.join(dir, "journal.jsonl");
  ledger = new MintBotHandoff(path.join(dir, "tasks.json"), () => {});
  inputs = new MintBotInputs(dir, generation);
});
afterEach(() => rmSync(dir, {recursive: true, force: true}));

function claim() {
  const id = randomUUID();
  ledger.record({ id, runId: id, agentId: id, requestId: randomUUID(), kind: "research", revision: 1,
    title: "核对 CSV", instruction: "验证来源", state: "running", researchScope: "public" });
  ledger.report(id, 1, "terminal", "final", "PRIVATE_WORKER_EVIDENCE");
  ledger.transition({runId:id, state:"result", result:"PRIVATE_WORKER_EVIDENCE"},1);
  return ledger.claimMainEvent()!;
}

function seedOriginal(manager: SessionManager) {
  const owner = randomUUID(), text = "核对昨天的项目";
  inputs.accept({id:owner, text, files:[]});
  inputs.claimNext();
  inputs.finish(owner, "done");
  manager.appendCustomEntry("mintbot-input", owner);
  manager.appendMessage({role:"user",content:text,timestamp:Date.now()});
  manager.appendMessage(fauxAssistantMessage("原任务已接单"));
  manager.appendCustomEntry("mintbot-input-end",owner);
  return owner;
}

it("records the true user source as optional bounded evidence; recovery accepts the last valid host choice on the same branch and turn", () => {
  const event = claim(), manager = SessionManager.inMemory(dir);
  const original = "请在相同的项目核对。".repeat(300);
  const input = mintBotTaskEventMessage(event, {ref:generation + ":input/original",text:original});
  const payload = JSON.parse(input.content.slice(input.content.indexOf("\n")+1));
  expect(payload.userRequest).toMatchObject({ref:generation + ":input/original", truncated:true});
  expect(original.startsWith(payload.userRequest.text)).toBe(true);
  expect(Buffer.byteLength(payload.userRequest.text)).toBeLessThanOrEqual(2400);
  expect(mintBotTaskEventMessage(event).content).not.toContain("userRequest");

  beginMintBotEvent(manager,event.id);
  manager.appendCustomMessageEntry(input.customType,input.content,input.display,input.details);
  const observation = {tool:"project_session_read", action:"list_sessions",projectId:"B",baselineCallId:"first",criteria:"query=CSV",evidence:true,baseline:{total:27,returned:10,nextOffset:10}};
  recordMintBotEventDisposition(manager,event.id,{outcome:"continued"});
  const latest:MintBotMainDisposition = {outcome:"delivered",text:"确认 27 条",projects:["B",null],observation};
  recordMintBotEventDisposition(manager,event.id,latest);
  const fork = manager.getLeafId()!;
  endMintBotEvent(manager,event.id);
  recordMintBotEventDisposition(manager,event.id,{outcome:"partial",text:"不属于这个事件"});
  expect(readMintBotEventDisposition(manager.getBranch(),event.id)).toEqual(latest);
  expect(readMintBotEventDisposition(manager.getBranch(),randomUUID())).toBeUndefined();
  manager.branch(fork);
  manager.appendCustomEntry("mintbot-input","next-user");
  recordMintBotEventDisposition(manager,event.id,{outcome:"noted"});
  expect(readMintBotEventDisposition(manager.getBranch(),event.id)).toEqual(latest);
});

it("gives MiBo the complete terminal text when starting a result reply", () => {
  const event = claim();
  const text = "核对报告正文。".repeat(800) + "终稿末尾的验证证据。";
  const message = mintBotTaskEventMessage({...event,kind:"final",evidence:[{title:"验证",text}]});
  const payload = JSON.parse(message.content.slice(message.content.indexOf("\n")+1));
  expect(payload.evidence).toEqual([{title:"验证",text,truncated:false}]);
});

it.each([
  [mintBotScheduleStart, mintBotScheduleEnd],
  [mintBotFollowUpStart, mintBotFollowUpEnd],
] as const)("preserves Pi system entries while hiding background evidence from %s", (start, end) => {
  const manager = SessionManager.inMemory(dir);
  seedOriginal(manager);
  const runId = randomUUID();
  manager.appendCustomEntry(start, runId);
  const system = manager.appendMessage({ role: "system", content: "", sections: { task: "后台核查" }, timestamp: Date.now() });
  manager.appendCustomMessageEntry("fixture-evidence", "INTERNAL_CHECK_EVIDENCE", false);
  const replyId = manager.appendMessage(fauxAssistantMessage("已发布的核查结果"));
  manager.appendCustomEntry(end, { runId, replyId });

  prepareMintBotEventHistory(manager, generation, [], 0);
  const projection = manager.buildSessionProjection();
  expect(projection.entries.find(entry => entry.sourceEntry.id === system)?.messages).toMatchObject([{ role: "system" }]);
  expect(JSON.stringify(projection.messages)).toContain("已发布的核查结果");
  expect(JSON.stringify(projection.messages)).not.toContain("INTERNAL_CHECK_EVIDENCE");
});

it("hides event work and unfinished drafts from the chat and Pi replay; one committed answer, its evidence and direct files survive reopening",async()=>{
  const event=claim(),manager=SessionManager.create(dir,dir);
  manager.setSessionFile(file);
  seedOriginal(manager);
  beginMintBotEvent(manager,event.id);
  const envelope=mintBotTaskEventMessage(event);
  manager.appendCustomMessageEntry(envelope.customType,envelope.content,envelope.display,envelope.details);
  manager.appendMessage(fauxAssistantMessage(fauxToolCall("project_session_read",{}, {id:"receipt"}),{stopReason:"toolUse"}));
  manager.appendMessage({role:"toolResult",toolCallId:"receipt",toolName:"project_session_read",content:[{type:"text",text:"PRIVATE_TOOL_BODY"}],
    details:{mintbotTaskRead:localReadScope(generation,"B")},isError:false,timestamp:Date.now()});
  manager.appendMessage(fauxAssistantMessage("UNPUBLISHED_DRAFT"));
  const decision = {outcome:"delivered" as const,text:"PUBLIC_RESULT_FROM_MIBO",projects:["B"]};
  recordMintBotEventDisposition(manager,event.id,decision);
  endMintBotEvent(manager,event.id);
  const timeline=new MintBotTimeline(file,dir,generation,inputs,ledger);
  expect((await timeline.page()).messages.map(x=>x.text)).toEqual(["核对昨天的项目","原任务已接单"]);
  expect(ledger.settleMainEvent(event.id,decision)).toBe(true);
  expect(ledger.publishPending()).toBe(1);
  const [notice]=ledger.notices();
  expect(notice!.mainEventId).toBe(event.id);
  const direct=inputs.saveFile(event.id,1,"/fixture/report.md","create","data",()=>({identity:"fixture"}),()=>false);
  const page=await timeline.page();
  expect(page.messages.map(x=>x.text)).toEqual(["核对昨天的项目","原任务已接单",decision.text]);
  expect(page.messages.at(-1)).toMatchObject({noticeId:notice!.id,files:[{id:direct.id}]});
  expect(await timeline.replyCount()).toBe(2);

  const unhandled=claim(),stale=SessionManager.open(file,dir);
  beginMintBotEvent(stale,unhandled.id);
  const second=mintBotTaskEventMessage(unhandled);
  stale.appendCustomMessageEntry(second.customType,second.content,false,second.details);
  stale.appendMessage(fauxAssistantMessage("CRASHED_UNPUBLISHED"));
  expect(readMintBotEventDisposition(stale.getBranch(),unhandled.id)).toBeUndefined();

  const reopened=SessionManager.open(file,dir),published=new Map(ledger.notices().map(n=>[n.id,n]));
  prepareMintBotEventHistory(reopened,generation,ledger.notices(),1);
  const entriesAfterCleanup=reopened.getBranch().length;
  prepareMintBotEventHistory(reopened,generation,ledger.notices(),1);
  expect(reopened.getBranch()).toHaveLength(entriesAfterCleanup);
  expect(JSON.stringify(reopened.getBranch())).toContain("UNPUBLISHED_DRAFT");
  const projection=reopened.buildSessionProjection().messages;
  expect(projection.filter(m=>m.role==="custom" && m.customType==="mintbot-published-reply")).toHaveLength(1);
  expect(projectMintBotEventMessages(projection,generation,1,published).filter(m=>m.role==="custom" && m.customType==="mintbot-published-reply")).toHaveLength(0);
  expect(JSON.stringify(projection)).not.toMatch(/UNPUBLISHED_DRAFT|PRIVATE_WORKER_EVIDENCE|PRIVATE_TOOL_BODY|CRASHED_UNPUBLISHED/);
  expect(selectReport(ledger,ledger.all(),1,"中午好").sequence).toBeNull();
  expect(JSON.stringify(projectMintBotEventMessages(projection,generation,1,published))).not.toContain(decision.text);
  expect(JSON.stringify(projectMintBotEventMessages(projection,generation,0,published,undefined,1))).not.toContain(decision.text);
  expect(JSON.stringify(projectMintBotEventMessages(projection,"cleared",1,published,undefined,1))).not.toContain(decision.text);

  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(dir,"auth"),allowModelNetwork:false});
  const faux=fauxProvider({provider:"event-fixture",models:[{id:"local"}],tokensPerSecond:0});
  runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
  const calls:string[]=[];
  faux.setResponses([ctx=>{calls.push(JSON.stringify(ctx.messages));return fauxAssistantMessage("MODEL_REPLY");}]);
  const settings=SettingsManager.inMemory({compaction:{enabled:false}});
  const loader=new DefaultResourceLoader({cwd:dir,agentDir:dir,settingsManager:settings,noExtensions:true,noSkills:true,noContextFiles:true,
    noPromptTemplates:true,noThemes:true,disabledBuiltinExtensions:["mcp"], extensionFactories:[{name:"published-view",
      factory(pi){pi.on("context",e=>({messages:projectMintBotEventMessages(e.messages,generation,1,published,undefined,1)}));}}]});
  await loader.reload();
  const {session}=await createAgentSession({cwd:dir,agentDir:dir,modelRuntime:runtime,model:faux.getModel(),resourceLoader:loader,
    sessionManager:reopened,settingsManager:settings,tools:[]});
  try{
    await session.bindExtensions({mode:"rpc"});
    const scopes=await deliveredContext(session,ledger,inputs,generation,1,1,new AbortController().signal);
    expect([...scopes]).toContain("B");
    await session.prompt("请解释这份结果");
    expect(calls[0]!.split(decision.text)).toHaveLength(2);
    expect(calls[0]).not.toMatch(/UNPUBLISHED_DRAFT|PRIVATE_WORKER_EVIDENCE|PRIVATE_TOOL_BODY|CRASHED_UNPUBLISHED/);
    const keep=reopened.appendMessage({role:"user",content:"保留近期原文",timestamp:Date.now()});
    reopened.appendCompaction("较早对话已整理",keep,100);
    await expect(deliveredContext(session,ledger,inputs,generation,0,null,new AbortController().signal)).rejects.toThrow("摘要范围");
    expect([...(await deliveredContext(session,ledger,inputs,generation,1,1,new AbortController().signal))]).toContain("B");
    const refs=reopened.buildSessionProjection().messages;
    const selected=JSON.stringify(projectMintBotEventMessages(refs,generation,1,published,undefined,1));
    expect(selected.split(decision.text)).toHaveLength(2);
    expect(selected).not.toMatch(/UNPUBLISHED_DRAFT|PRIVATE_TOOL_BODY/);
  }finally{session.dispose();}
});
