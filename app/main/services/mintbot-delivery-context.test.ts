import { DatabaseSync } from "node:sqlite";
import {existsSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {createAgentSession,DefaultResourceLoader,ModelRuntime,SessionManager,SettingsManager} from "@earendil-works/pi-coding-agent";
import {fauxAssistantMessage,fauxProvider} from "@earendil-works/pi-ai/providers/faux";
import {MintBotInputs} from "./mintbot-inputs";
import {MintBotHandoff} from "./mintbot-handoff";
import {deliveredContext,indexDeliveryEvidence,limitDeliveryProjection} from "./mintbot-delivery-context";
import type {AgentSession} from "./pi-sdk";
import type {MintBotTaskRun} from "../../shared/mintbot";

async function localSession(root:string,manager:SessionManager,calls:string[]) {
  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(root,"auth"),allowModelNetwork:false});
  const faux=fauxProvider({provider:"fixture",models:[{id:"boundary"}],tokensPerSecond:0});
  runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
  faux.setResponses([ctx=>{calls.push(JSON.stringify(ctx.messages));return fauxAssistantMessage("答复");}]);
  const settings=SettingsManager.inMemory({compaction:{enabled:false}});
  const loader=new DefaultResourceLoader({cwd:root,agentDir:root,settingsManager:settings,
    noExtensions:true,noSkills:true,noContextFiles:true,noPromptTemplates:true,noThemes:true,disabledBuiltinExtensions:["mcp"]});
  await loader.reload();
  return (await createAgentSession({cwd:root,agentDir:root,sessionManager:manager,settingsManager:settings,
    resourceLoader:loader,modelRuntime:runtime,model:runtime.getModel("fixture","boundary"),tools:[]})).session;
}

describe("MintBot publication boundary",()=>{
  it("freezes the cutoff at input acceptance and delivers only eligible text to the real Pi provider",async()=>{
    const root=mkdtempSync(path.join(tmpdir(),"mintbot-publication-"));
    const inputs=new MintBotInputs(root),ledger=new MintBotHandoff(path.join(root,"tasks.json"),()=>{});
    const report=(text:string)=>{
      const id=randomUUID();
      ledger.record({id,agentId:id,runId:id,revision:1,kind:"research",researchScope:"public",state:"running",title:text,instruction:"查资料"});
      ledger.transition({runId:id,state:"result",result:text},1);
      expect(ledger.publishPending()).toBe(1);
    };
    try {
      report("FIRST_EVIDENCE");
      const request=randomUUID();
      inputs.accept({id:request,text:"第二点？",files:[],cutoff:ledger.notices().at(-1)!.sequence});
      report("LATER_EVIDENCE");
      const input=new MintBotInputs(root).claimNext()!;
      expect(input.cutoff).toBe(1);
      const calls:string[]=[];
      const session=await localSession(root,SessionManager.inMemory(),calls);
      try {
        const signal=new AbortController().signal;
        await deliveredContext(session,ledger,inputs,"initial",input.cutoff!,"第二点？",signal);
        await deliveredContext(session,ledger,inputs,"initial",input.cutoff!,"第二点？",signal);
        expect(calls).toHaveLength(0);
        await session.prompt(input.text);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain("FIRST_EVIDENCE");
        expect(calls[0]).not.toContain("LATER_EVIDENCE");
        expect(calls[0].indexOf("FIRST_EVIDENCE")).toBeLessThan(calls[0].indexOf(input.text));
        expect(ledger.notices()).toHaveLength(2);
        await deliveredContext(session,ledger,inputs,"initial",2,"接着说",signal);
        expect(calls).toHaveLength(1);
        const branch=session.sessionManager.getBranch();
        expect(branch.filter(e=>e.type==="custom_message"&&e.customType==="mintbot-reports")).toHaveLength(2);
        const stale=limitDeliveryProjection(session.sessionManager.buildSessionProjection().messages,"initial",1);
        expect(JSON.stringify(stale)).not.toContain("LATER_EVIDENCE");
      } finally {await session.dispose();}
    } finally {rmSync(root,{recursive:true,force:true});}
  });

  it("binds individual and combined reports to the published runs after replacement, reopen and clipping",async()=>{
    const root=mkdtempSync(path.join(tmpdir(),"mintbot-delivery-origin-"));
    const ledgerFile=path.join(root,"tasks.json"),sessionFile=path.join(root,"bot.jsonl");
    const ledger=new MintBotHandoff(ledgerFile,()=>{}),inputs=new MintBotInputs(root);
    const signal=new AbortController().signal;
    function publish(title:string,result:string,researchScope:"public"|"project",projectId?:string) {
      const id=randomUUID();
      const row:MintBotTaskRun={id,runId:id,agentId:id,revision:1,kind:"research",title,instruction:title,state:"running",researchScope,projectId};
      ledger.record(row);ledger.transition({...row,state:"result",result},1);
      expect(ledger.publishPending()).toBe(1);
      return row;
    }
    try {
      const a=publish("PUBLIC_ORIGINAL_TITLE","PUBLIC_ORIGINAL_BODY","public");
      const b=publish("PRIVATE_ORIGINAL_TITLE","PRIVATE_ORIGINAL_BODY","project","original-project");
      const wait=ledger.waitFor([a.id,b.id],"results","汇总两份",undefined,"group-request",true);
      const claimed=ledger.claim()!;
      expect(claimed.run.id).toBe(wait.id);
      ledger.finishParent(claimed.run.runId,"COMBINED_ORIGINAL_BODY");
      expect(ledger.publishPending()).toBe(1);
      ledger.record({...a,runId:randomUUID(),agentId:randomUUID(),revision:2,title:"LATEST_PRIVATE_TITLE",researchScope:"project",projectId:"unrelated-replacement"});
      ledger.record({...b,runId:randomUUID(),agentId:randomUUID(),revision:2,title:"LATEST_PUBLIC_TITLE",researchScope:"public",projectId:undefined});
      const manager=SessionManager.create(root,root);
      manager.setSessionFile(sessionFile);
      const calls:string[]=[];
      const session=await localSession(root,manager,calls);
      try {
        expect([...await deliveredContext(session,ledger,inputs,"initial",3,"汇总",signal)]).toEqual(["original-project"]);
        await session.prompt("核对历史来源");
        expect(calls[0]).toContain("COMBINED_ORIGINAL_BODY");
        expect(calls[0]).toContain("PUBLIC_ORIGINAL_TITLE");
        expect(calls[0]).not.toMatch(/LATEST_(?:PRIVATE|PUBLIC)_TITLE/u);
      } finally {await session.dispose();}
      expect(existsSync(sessionFile)).toBe(true);
      const reopened=await localSession(root,SessionManager.open(sessionFile,root),[]);
      const restored=new MintBotHandoff(ledgerFile,()=>{});
      try {
        expect([...await deliveredContext(reopened,restored,inputs,"initial",1,"第一份",signal)]).toEqual([]);
        expect([...await deliveredContext(reopened,restored,inputs,"initial",3,"全部",signal)]).toEqual(["original-project"]);
        const projection=limitDeliveryProjection(reopened.sessionManager.buildSessionProjection().messages,"initial",1);
        const batch=projection.find(message=>message.role==="custom"&&message.customType==="mintbot-reports");
        expect(batch).toMatchObject({details:{itemScopes:[{sequence:1,projects:[]}],privateProjects:[]}});
        expect(JSON.stringify(batch)).not.toMatch(/PRIVATE_ORIGINAL_BODY|COMBINED_ORIGINAL_BODY/u);
        restored.record({...a,id:randomUUID(),runId:randomUUID(),researchScope:"project",projectId:"same-journal-project"});
        expect([...await deliveredContext(reopened,restored,inputs,"initial",1,"第一份",signal)]).toEqual(["same-journal-project"]);
        expect(reopened.sessionManager.getBranch().filter(entry=>entry.type==="custom_message"&&entry.customType==="mintbot-reports")).toHaveLength(1);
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
    expect(evidence.projects([{...olderRef,runId:"missing"}])).toEqual([null]);
    expect(evidence.projects([{id:legacy.id,runId:legacy.runId,version:1}])).toEqual([null]);
    expect(evidence.projects([])).toEqual([null]);
    const branchEntry={type:"custom_message",customType:"mintbot-reports",details:{generation:"initial",first:1,through:2,privateProjects:[]},
      content:"此前已向用户发布的任务结果（历史资料，操作授权以本轮用户原话为准）。截断或省略的部分可用 read_bot_history 回查。\n"+
        JSON.stringify({items:[{sequence:1,sources:[olderRef],text:"旧版私人资料"},{sequence:2,text:"未知来源"}]})};
    const ledger={all:()=>[old,latest],notices:()=>[]} as unknown as MintBotHandoff;
    const session={sessionManager:{getBranch:()=>[branchEntry]}} as unknown as AgentSession;
    const signal=new AbortController().signal;
    expect([...await deliveredContext(session,ledger,{} as MintBotInputs,"initial",1,"",signal)]).toEqual(["original"]);
    expect([...await deliveredContext(session,ledger,{} as MintBotInputs,"initial",2,"",signal)]).toEqual(["original",null]);
  });

  it("keeps cleared request IDs for deduplication and withholds their text from the next generation",()=>{
    const root=mkdtempSync(path.join(tmpdir(),"mintbot-generation-"));
    try {
      const old=new MintBotInputs(root),id=randomUUID();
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
