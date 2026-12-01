import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {createAgentSession,DefaultResourceLoader,ModelRuntime,SessionManager,SettingsManager} from "@earendil-works/pi-coding-agent";
import {fauxAssistantMessage,fauxProvider} from "@earendil-works/pi-ai/providers/faux";
import {MintBotInputs} from "./mintbot-inputs";
import {MintBotHandoff} from "./mintbot-handoff";
import {deliveredContext,limitDeliveryProjection} from "./mintbot-delivery-context";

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
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(root,"auth"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"fixture",models:[{id:"boundary"}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
      const calls:string[]=[];
      faux.setResponses([ctx=>{calls.push(JSON.stringify(ctx.messages));return fauxAssistantMessage("答复");}]);
      const settings=SettingsManager.inMemory({compaction:{enabled:false}});
      const loader=new DefaultResourceLoader({cwd:root,agentDir:root,settingsManager:settings,
        noExtensions:true,noSkills:true,noContextFiles:true,noPromptTemplates:true,noThemes:true,disabledBuiltinExtensions:["mcp"]});
      await loader.reload();
      const {session}=await createAgentSession({cwd:root,agentDir:root,sessionManager:SessionManager.inMemory(),settingsManager:settings,
        resourceLoader:loader,modelRuntime:runtime,model:runtime.getModel("fixture","boundary"),tools:[]});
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

  it("keeps cleared request IDs for deduplication and withholds their text from the next generation",()=>{
    const root=mkdtempSync(path.join(tmpdir(),"mintbot-generation-"));
    try {
      const old=new MintBotInputs(root),id=randomUUID();
      old.accept({id,text:"OLD_WORDING",files:[]});old.clearHistory();
      const next=new MintBotInputs(root,randomUUID());
      expect(next.has(id)).toBe(true);
      expect(next.current(id)).toBe(false);
      expect(next.history(100)).toEqual([]);
      expect(next.claimNext()).toBeUndefined();
      expect(JSON.stringify(old.history(100))).not.toContain("OLD_WORDING");
    } finally {rmSync(root,{recursive:true,force:true});}
  });
});
