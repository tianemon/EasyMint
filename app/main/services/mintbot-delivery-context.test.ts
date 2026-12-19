import { DatabaseSync } from "node:sqlite";
import {existsSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {createAgentSession,DefaultResourceLoader,defineTool,ModelRuntime,SessionManager,SettingsManager} from "@earendil-works/pi-coding-agent";
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from "@earendil-works/pi-ai/providers/faux";
import {seedLegacyPublication} from "./__fixtures__/mintbot-published-history";
import {MintBotInputs} from "./mintbot-inputs";
import {MintBotHandoff,type MintBotNotice} from "./mintbot-handoff";
import {attachmentPrompt} from "./mintbot-attachments";
import {deliveredContext, selectReport,limitDeliveryProjection,localReadScope,taskReadScope} from "./mintbot-delivery-context";
import {indexDeliveryEvidence} from "./mintbot-evidence";
import type {AgentSession} from "./pi-sdk";
import type {MintBotTaskRun} from "../../shared/mintbot";

const generation = randomUUID();
const prefix="此前已向用户发布的任务结果（历史资料，操作授权以本轮用户原话为准）。截断或省略的部分可用 read_bot_history 回查。\n";

async function localSession(root:string,manager:SessionManager,calls:string[],read?:()=>ReturnType<typeof taskReadScope>) {
  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(root,"auth"),allowModelNetwork:false});
  const faux=fauxProvider({provider:"fixture",models:[{id:"boundary"}],tokensPerSecond:0});
  runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
  faux.setResponses([...(read?[fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{},{id:"fixture-read"}),{stopReason:"toolUse"})]:[]),
    ctx=>{calls.push(JSON.stringify(ctx.messages));return fauxAssistantMessage("答复");}]);
  const settings=SettingsManager.inMemory({compaction:{enabled:false}});
  const loader=new DefaultResourceLoader({cwd:root,agentDir:root,settingsManager:settings,
    noExtensions:true,noSkills:true,noContextFiles:true,noPromptTemplates:true,noThemes:true,disabledBuiltinExtensions:["mcp"]});
  await loader.reload();
  const readTool=read ? defineTool({name:"read_mintbot_tasks",label:"读取报告",description:"本地夹具",parameters:{type:"object",properties:{}},
    async execute(){return {content:[{type:"text" as const,text:"PRIVATE_TOOL_BODY"}],details:{mintbotTaskRead:read()}};}}) : undefined;
  return (await createAgentSession({cwd:root,agentDir:root,sessionManager:manager,settingsManager:settings,
    resourceLoader:loader,modelRuntime:runtime,model:runtime.getModel("fixture","boundary"),tools:readTool?[readTool.name]:[],
    customTools:readTool?[readTool]:[]})).session;
}

describe("MintBot publication boundary",()=>{
  it("freezes the cutoff at input acceptance and delivers only eligible text to the real Pi provider",async()=>{
    const root=mkdtempSync(path.join(tmpdir(),"mintbot-publication-"));
    const inputs=new MintBotInputs(root, generation),ledger=new MintBotHandoff(path.join(root,"tasks.json"),()=>{});
    const report=(text:string)=>{
      const id=randomUUID();
      ledger.record({id,agentId:id,runId:id,revision:1,kind:"research",researchScope:"public",state:"running",title:text,instruction:"查资料"});
      ledger.transition({runId:id,state:"result",result:text},1);
      seedLegacyPublication(path.join(root,"tasks.json"),id,text);
    };
    try {
      report("FIRST_EVIDENCE");
      const request=randomUUID();
      inputs.accept({id:request,text:"第二点？",files:[],cutoff:ledger.notices().at(-1)!.sequence});
      report("LATER_EVIDENCE");
      const input=new MintBotInputs(root, generation).claimNext()!;
      expect(input.cutoff).toBe(1);
      const calls:string[]=[];
      const session=await localSession(root,SessionManager.inMemory(),calls);
      try {
        const signal=new AbortController().signal;
        await deliveredContext(session,ledger,inputs,generation,input.cutoff!,input.cutoff!,signal);
        await deliveredContext(session,ledger,inputs,generation,input.cutoff!,input.cutoff!,signal);
        expect(calls).toHaveLength(0);
        await session.prompt(input.text);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain("FIRST_EVIDENCE");
        expect(calls[0]).not.toContain("LATER_EVIDENCE");
        expect(calls[0].indexOf("FIRST_EVIDENCE")).toBeLessThan(calls[0].indexOf(input.text));
        expect(ledger.notices()).toHaveLength(2);
        await deliveredContext(session,ledger,inputs,generation,2,2,signal);
        expect(calls).toHaveLength(1);
        expect(selectReport(ledger,2).sequence).toBeNull();
        expect(selectReport(ledger,2,ledger.notices().find(n=>n.sequence===1)?.id).sequence).toBe(1);
        const notices = new Map(ledger.notices().map(notice => [notice.id, notice]));
        const noBinding = selectReport(ledger, 2).sequence;
        const unbound = limitDeliveryProjection(session.sessionManager.buildSessionProjection().messages,generation,2,noBinding,notices);
        expect(JSON.stringify(unbound)).not.toContain("mintbot-reports");
        expect(JSON.stringify(unbound)).not.toMatch(/FIRST_EVIDENCE|LATER_EVIDENCE/u);
        expect(selectReport(ledger,1,ledger.notices().find(n=>n.sequence===2)?.id).sequence).toBeNull();
        const latest = limitDeliveryProjection(session.sessionManager.buildSessionProjection().messages,generation,2,2,notices);
        expect(JSON.stringify(latest)).toContain("LATER_EVIDENCE");
        expect(JSON.stringify(latest)).not.toContain("FIRST_EVIDENCE");
        expect(ledger.notices().map(notice=>notice.text)).toEqual(["FIRST_EVIDENCE","LATER_EVIDENCE"]);
        const branch=session.sessionManager.getBranch();
        expect(branch.filter(e=>e.type==="custom_message"&&e.customType==="mintbot-reports")).toHaveLength(2);
        const stale=limitDeliveryProjection(session.sessionManager.buildSessionProjection().messages,generation,1,1,notices);
        expect(JSON.stringify(stale)).not.toContain("LATER_EVIDENCE");
      } finally {await session.dispose();}
    } finally {rmSync(root,{recursive:true,force:true});}
  });

  it("binds individual and combined reports to the published runs after replacement, reopen and clipping",async()=>{
    const root=mkdtempSync(path.join(tmpdir(),"mintbot-delivery-origin-"));
    const ledgerFile=path.join(root,"tasks.json"),sessionFile=path.join(root,"bot.jsonl");
    const ledger=new MintBotHandoff(ledgerFile,()=>{}),inputs=new MintBotInputs(root, generation);
    const signal=new AbortController().signal;
    function publish(title:string,result:string,researchScope:"public"|"project",projectId?:string) {
      const id=randomUUID();
      const row:MintBotTaskRun={id,runId:id,agentId:id,revision:1,kind:"research",title,instruction:title,state:"running",researchScope,projectId};
      ledger.record(row);ledger.transition({...row,state:"result",result},1);
      seedLegacyPublication(ledgerFile,id,result);
      return row;
    }
    try {
      const a=publish("PUBLIC_ORIGINAL_TITLE","PUBLIC_ORIGINAL_BODY","public");
      const b=publish("PRIVATE_ORIGINAL_TITLE","PRIVATE_ORIGINAL_BODY","project","original-project");
      const wait=ledger.waitFor([a.id,b.id],"results","汇总两份",undefined,"group-request",true);
      seedLegacyPublication(ledgerFile,wait.id,"COMBINED_ORIGINAL_BODY");
      ledger.record({...a,runId:randomUUID(),agentId:randomUUID(),revision:2,title:"LATEST_PRIVATE_TITLE",researchScope:"project",projectId:"unrelated-replacement"});
      ledger.record({...b,runId:randomUUID(),agentId:randomUUID(),revision:2,title:"LATEST_PUBLIC_TITLE",researchScope:"public",projectId:undefined});
      const manager=SessionManager.create(root,root);
      manager.setSessionFile(sessionFile);
      const calls:string[]=[];
      const session=await localSession(root,manager,calls);
      try {
        expect([...await deliveredContext(session,ledger,inputs,generation,3,3,signal)]).toEqual(["original-project"]);
        await session.prompt("核对历史来源");
        expect(calls[0]).toContain("COMBINED_ORIGINAL_BODY");
        expect(calls[0]).toContain("PUBLIC_ORIGINAL_TITLE");
        expect(calls[0]).not.toMatch(/LATEST_(?:PRIVATE|PUBLIC)_TITLE/u);
      } finally {await session.dispose();}
      expect(existsSync(sessionFile)).toBe(true);
      const reopened=await localSession(root,SessionManager.open(sessionFile,root),[]);
      const restored=new MintBotHandoff(ledgerFile,()=>{});
      try {
        expect([...await deliveredContext(reopened,restored,inputs,generation,1,1,signal)]).toEqual([]);
        expect([...await deliveredContext(reopened,restored,inputs,generation,3,3,signal)]).toEqual(["original-project"]);
        const notices = new Map(restored.notices().map(notice => [notice.id, notice]));
        const projection=limitDeliveryProjection(reopened.sessionManager.buildSessionProjection().messages,generation,1,1,notices);
        const batch=projection.find(message=>message.role==="custom"&&message.customType==="mintbot-reports");
        expect(batch).toMatchObject({details:{itemScopes:[{sequence:1,projects:[]}],privateProjects:[]}});
        expect(JSON.stringify(batch)).not.toMatch(/PRIVATE_ORIGINAL_BODY|COMBINED_ORIGINAL_BODY/u);
        restored.record({...a,id:randomUUID(),runId:randomUUID(),researchScope:"project",projectId:"same-journal-project"});
        expect([...await deliveredContext(reopened,restored,inputs,generation,1,1,signal)]).toEqual(["same-journal-project"]);
        expect(reopened.sessionManager.getBranch().filter(entry=>entry.type==="custom_message"&&entry.customType==="mintbot-reports")).toHaveLength(2);
      } finally {await reopened.dispose();}
    } finally {rmSync(root,{recursive:true,force:true});}
  });

  it("classifies a legacy batch from its actual source and conservatively handles missing provenance",async()=>{
    const old:MintBotTaskRun={id:"task",runId:"old",agentId:"old-agent",kind:"research",revision:1,title:"旧任务",instruction:"核对",state:"result",researchScope:"project",projectId:"original"};
    const latest:MintBotTaskRun={...old,runId:"recent",agentId:"recent-agent",revision:2,researchScope:"public",projectId:undefined};
    const inherited:MintBotTaskRun={...latest,id:"fork",runId:"fork",agentId:"fork",parentRunId:old.runId};
    const legacy:MintBotTaskRun={...latest,id:"legacy",runId:"legacy",agentId:undefined};
    const evidence=indexDeliveryEvidence([old,latest,inherited,legacy]);
    const olderRef={id:old.id,runId:old.runId,version:1};
    expect(evidence.projects([olderRef])).toEqual(["original"]);
    expect(evidence.projects([{id:inherited.id,runId:inherited.runId,version:1}])).toEqual(["original"]);
    expect(evidence.projects([{...olderRef,id:"conflicting"}])).toEqual([null]);
    expect(evidence.projects([{...olderRef,version:9}])).toEqual([null]);
    expect(evidence.projects([{...olderRef,runId:"missing"}])).toEqual([null]);
    expect(evidence.projects([{id:legacy.id,runId:legacy.runId,version:1}])).toEqual([null]);
    expect(evidence.projects([])).toEqual([null]);
    const originalNotice:MintBotNotice={sequence:1,timestamp:10,id:"legacy-direct",refs:[old.id],sources:[olderRef],text:"旧版私人资料"};
    const branchEntry={type:"custom_message",customType:"mintbot-reports",details:{generation:generation,first:1,through:2,privateProjects:[]},
      content:prefix+JSON.stringify({items:[{sequence:1,noticeId:originalNotice.id,sources:[olderRef],text:"旧版私人资料"},{sequence:2,text:"未知来源"}]})};
    const ledger={all:()=>[old,latest],notices:()=>[originalNotice]} as unknown as MintBotHandoff;
    const session={sessionManager:{getBranch:()=>[branchEntry]}} as unknown as AgentSession;
    const signal=new AbortController().signal;
    expect([...await deliveredContext(session,ledger,{} as MintBotInputs,generation,1,1,signal)]).toEqual(["original"]);
    expect([...await deliveredContext(session,ledger,{} as MintBotInputs,generation,2,2,signal)]).toEqual([]);
  });

  it("recovers from the ledger when a cached report has the same sequence but a different notice", async () => {
    const notice: MintBotNotice = { id:"actual-a", sequence:1, timestamp:10, refs:[], sources:[], text:"RIGHT_REPORT" };
    const branch = [{
      type:"custom_message", id:"cached", customType:"mintbot-reports",
      details:{generation:generation,first:1,through:1,privateProjects:[]},
      content:prefix+JSON.stringify({items:[{sequence:1,noticeId:"old-b",text:"WRONG_REPORT"}]}),
    }];
    const sent = vi.fn();
    const ledger = { all:() => [], notices:() => [notice] } as unknown as MintBotHandoff;
    const session = {sessionManager:{getBranch:() => branch},sendCustomMessage:sent} as unknown as AgentSession;
    await deliveredContext(session,ledger,{} as MintBotInputs,generation,1,1,new AbortController().signal);
    expect(sent).toHaveBeenCalledOnce();
    expect(JSON.stringify(sent.mock.calls[0]?.[0])).toContain("RIGHT_REPORT");
    const cached = { ...branch[0], role:"custom", timestamp:10, display:false } as const;
    expect(limitDeliveryProjection([cached],generation,1,1,new Map([[notice.id,notice]]))).toEqual([]);
  });

  it("treats a legacy synthesis as untracked even if its published leaf tasks were public",async()=>{
    const row:MintBotTaskRun={id:"task",runId:"run",agentId:"agent",kind:"research",researchScope:"public",revision:1,title:"公开资料",instruction:"核对",state:"result"};
    const source={id:row.id,runId:row.runId,version:1};
    const notice:MintBotNotice={sequence:1,timestamp:10,id:"legacy-synthesis",refs:[row.id],sources:[source],text:"旧汇总",unscopedSynthesis:true};
    expect(taskReadScope(generation,[row],undefined,notice).projects).toEqual([null]);
    const branchEntry={type:"custom_message",customType:"mintbot-reports",details:{generation:generation,first:1,through:1,privateProjects:[]},
      content:prefix+JSON.stringify({items:[{sequence:1,noticeId:notice.id,sources:[source],text:notice.text}]})};
    const ledger={all:()=>[row],notices:()=>[notice]} as unknown as MintBotHandoff;
    const session={sessionManager:{getBranch:()=>[branchEntry]}} as unknown as AgentSession;
    expect([...await deliveredContext(session,ledger,{} as MintBotInputs,generation,1,1,new AbortController().signal)]).toEqual([null]);
  });

  it("persists actual Pi tool result provenance and recovers the original journal after reopen and compaction",async()=>{
    const root=mkdtempSync(path.join(tmpdir(),"mintbot-notice-read-")),file=path.join(root,"bot.jsonl");
    const inputs=new MintBotInputs(root, generation),ledger=new MintBotHandoff(path.join(root,"tasks.json"),()=>{});
    const id=randomUUID(),replacement=randomUUID(),signal=new AbortController().signal;
    const row:MintBotTaskRun={id,runId:id,agentId:id,kind:"research",researchScope:"project",projectId:"read-project",revision:1,title:"原报告",instruction:"检查",state:"running"};
    ledger.record(row);ledger.transition({...row,state:"result",result:"原报告资料"},1);
    seedLegacyPublication(path.join(root,"tasks.json"),id,"原报告资料");
    const notice=ledger.notices()[0]!;
    ledger.record({...row,runId:replacement,agentId:replacement,revision:2,state:"stopped",researchScope:"public",projectId:undefined});
    try {
      const manager=SessionManager.create(root,root);manager.setSessionFile(file);
      const original=await localSession(root,manager,[],()=>taskReadScope(generation,ledger.all(),undefined,notice));
      try {
        await original.prompt("回查原报告");
        const read=original.sessionManager.getBranch().find(entry=>entry.type==="message"&&entry.message.role==="toolResult");
        expect(read).toMatchObject({message:{toolName:"read_mintbot_tasks",details:{mintbotTaskRead:{refs:[{id,runId:id,version:1}],projects:["read-project"]}}}});
        expect([...await deliveredContext(original,ledger,inputs,generation,0,null,signal)]).toEqual(["read-project"]);
        const anchor=manager.appendMessage({role:"user",content:"近期的后续提问",timestamp:Date.now()});
        manager.appendCompaction("包含前面工具资料的模拟摘要",anchor,100);
      } finally {await original.dispose();}
      const reopened=await localSession(root,SessionManager.open(file,root),[]);
      try {
        expect(JSON.stringify(reopened.sessionManager.buildSessionProjection().messages)).not.toContain("PRIVATE_TOOL_BODY");
        expect([...await deliveredContext(reopened,ledger,inputs,generation,0,null,signal)]).toEqual(["read-project"]);
        reopened.sessionManager.appendMessage({role:"toolResult",toolName:"read_mintbot_tasks",toolCallId:"legacy-tool",isError:false,
          content:[{type:"text",text:"旧版工具没有来源凭据"}],details:{},timestamp:Date.now()});
        expect([...await deliveredContext(reopened,ledger,inputs,generation,0,null,signal)]).toEqual(["read-project",null]);
      } finally {await reopened.dispose();}
    } finally {rmSync(root,{recursive:true,force:true});}
  });

  it("ignores verified empty local reads and fails closed for old, mismatched or malformed receipts",async()=>{
    const manager=SessionManager.inMemory();
    const session={sessionManager:manager} as AgentSession;
    const ledger={all:()=>[],notices:()=>[]} as unknown as MintBotHandoff;
    const signal=new AbortController().signal;
    type ToolResult = Extract<Parameters<typeof manager.appendMessage>[0],{role:"toolResult"}>;
    const read=(toolName:string,details:ToolResult["details"])=>manager.appendMessage({role:"toolResult",toolName,toolCallId:randomUUID(),
      isError:false,content:[{type:"text",text:"测试查询结果"}],details,timestamp:Date.now()});
    const sources=()=>deliveredContext(session,ledger,{} as MintBotInputs,"active",0,null,signal);
    read("read_bot_history",{mintbotTaskRead:localReadScope("active",undefined,false)});
    read("project_session_read",{mintbotTaskRead:localReadScope("active",undefined,false)});
    read("memory",{mintbotTaskRead:localReadScope("active",undefined,false)});
    expect([...await sources()]).toEqual([]);
    read("project_session_read",{mintbotTaskRead:localReadScope("active","allowed-project")});
    expect([...await sources()]).toEqual(["allowed-project"]);
    for(const [name,details] of [
      ["read_bot_history",{}],
      ["local_environment",{mintbotTaskRead:localReadScope("retired",undefined,false)}],
      ["project_session_read",{mintbotTaskRead:{...localReadScope("active","allowed-project"),projects:[]}}],
    ] as const){
      const previous=manager.getLeafId()!;
      read(name,details);
      expect([...await sources()]).toEqual(["allowed-project",null]);
      manager.branch(previous);
    }
    const branch=manager.getLeafId()!;
    manager.appendMessage({role:"system",content:"",sections:{mibo_reference:"当前私有参考"},timestamp:Date.now()});
    expect([...await sources()]).toEqual(["allowed-project",null]);
    manager.branch(branch);
    manager.appendCustomMessageEntry("easymint_memory","既有私有记忆",false);
    expect([...await sources()]).toEqual(["allowed-project",null]);
    manager.branch(branch);
    const attached=attachmentPrompt("请读附件",[{id:"fixture",fingerprint:"fixture",name:"测试附件.md",text:"附件正文"}]);
    manager.appendMessage({role:"user",content:attached.text,timestamp:Date.now()});
    expect([...await sources()]).toEqual(["allowed-project",null]);
  });

  it("keeps local read metadata in the journal and out of the model projection",()=>{
    const manager=SessionManager.inMemory();
    const details={mintbotTaskRead:localReadScope(generation,"HOST_ONLY_PROJECT"),memoryDelivery:{items:[],tokens:0}};
    manager.appendMessage({role:"toolResult",toolName:"project_session_read",toolCallId:"read",isError:false,
      content:[{type:"text",text:"可见的查询正文"}],details,timestamp:Date.now()});
    manager.appendCustomMessageEntry("easymint_memory","可见的历史记忆",false,details);
    const projection=manager.buildSessionProjection().messages;
    const visible=JSON.stringify(limitDeliveryProjection(projection,generation,0,null,new Map()));
    expect(visible).not.toContain("HOST_ONLY_PROJECT");
    expect(visible).toContain("可见的查询正文");
    expect(visible).toContain("可见的历史记忆");
    expect(visible).toContain("memoryDelivery");
    expect(JSON.stringify(projection)).toContain("HOST_ONLY_PROJECT");
  });

  it.each([false,true])("drops contradictory batches and repairs their gap around a valid later batch (reversed=%s)",async reversed=>{
    const row:MintBotTaskRun={id:"task",runId:"run",agentId:"agent",kind:"research",researchScope:"public",revision:1,title:"公开资料",instruction:"核对",state:"result"};
    const sources=[{id:row.id,runId:row.runId,version:1}];
    const notices:MintBotNotice[]=[
      {sequence:1,id:"first",text:"FIRST_FROM_LEDGER",timestamp:10,refs:[row.id],sources},
      {sequence:2,id:"second",text:"SECOND_VALID",timestamp:20,refs:[row.id],sources},
    ];
    const entry=(id:string,sequence:number,bodySequence:number,text:string)=>({id,type:"custom_message",customType:"mintbot-reports",
      details:{generation:generation,first:sequence,through:sequence,privateProjects:[]},
      content:prefix+JSON.stringify({items:[{sequence:bodySequence,noticeId:id,sources,text}]})});
    const bad=entry("first",1,2,"OUT_OF_RANGE_BODY"),valid=entry("second",2,2,"SECOND_VALID");
    const badMessage={...bad,role:"custom",display:false,timestamp:100} as const;
    expect(limitDeliveryProjection([badMessage],generation,1,1,new Map())).toEqual([]);
    expect(limitDeliveryProjection([badMessage],generation,2,2,new Map())).toEqual([]);
    const branch:unknown[]=reversed?[valid,bad]:[bad,valid],written:string[]=[];
    const session={sessionManager:{getBranch:()=>branch},async sendCustomMessage(message:{content:string;details:unknown}) {
      written.push(message.content);branch.push({id:"repair",type:"custom_message",customType:"mintbot-reports",...message});
    }} as unknown as AgentSession;
    const ledger={all:()=>[row],notices:()=>notices} as unknown as MintBotHandoff;
    const signal=new AbortController().signal;
    await deliveredContext(session,ledger,{} as MintBotInputs,generation,2,1,signal);
    expect(written).toHaveLength(1);
    expect(written[0]).toContain("FIRST_FROM_LEDGER");
    expect(written[0]).not.toMatch(/SECOND_VALID|OUT_OF_RANGE_BODY/u);
    await deliveredContext(session,ledger,{} as MintBotInputs,generation,2,1,signal);
    expect(written).toHaveLength(1);
  });

  it("rejects an already compacted body that escaped its declared cutoff and fails closed on unbounded content",async()=>{
    const bad={id:"old-batch",type:"custom_message",customType:"mintbot-reports",details:{generation:generation,first:1,through:1,privateProjects:[]},
      content:prefix+JSON.stringify({items:[{sequence:2,text:"原摘要可能包含此结果"}]})};
    const compacted={id:"summary",type:"compaction",firstKeptEntryId:bad.id,summary:"旧版摘要"};
    const branch=[bad,compacted];
    const session={sessionManager:{getBranch:()=>branch}} as unknown as AgentSession;
    const ledger={all:()=>[],notices:()=>[]} as unknown as MintBotHandoff;
    const signal=new AbortController().signal;
    await expect(deliveredContext(session,ledger,{} as MintBotInputs,generation,1,1,signal)).rejects.toThrow("摘要范围");
    expect([...await deliveredContext(session,ledger,{} as MintBotInputs,generation,2,2,signal)]).toEqual([null]);
    bad.content="无法验证序号的旧正文";
    await expect(deliveredContext(session,ledger,{} as MintBotInputs,generation,2,2,signal)).rejects.toThrow("摘要范围");
  });

  it("keeps cleared request IDs for deduplication and withholds their text from the next generation",()=>{
    const root=mkdtempSync(path.join(tmpdir(),"mintbot-generation-"));
    try {
      const old=new MintBotInputs(root, generation),id=randomUUID();
      old.accept({id,text:"OLD_WORDING",files:[]});old.clearHistory();
      const next=new MintBotInputs(root,randomUUID());
      expect(next.has(id)).toBe(true);
      expect(next.current(id)).toBe(false);
      expect(next.getHistoryInput(id,{at:Number.MAX_SAFE_INTEGER,throughRow:Number.MAX_SAFE_INTEGER})).toBeUndefined();
      expect(next.claimNext()).toBeUndefined();
      const db=new DatabaseSync(path.join(root,"inputs.sqlite"),{readOnly:true});
      try {
        expect(db.prepare("SELECT text,source,files,names,issue,state FROM inputs WHERE id=?").get(id))
          .toMatchObject({text:"",source:null,files:null,names:null,issue:null,state:"cleared"});
      } finally {db.close();}
    } finally {rmSync(root,{recursive:true,force:true});}
  });
});
