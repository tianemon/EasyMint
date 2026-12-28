import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { getCurrentSystemMessage, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { MintBotView } from "../../../shared/mintbot";
import { MemoryService } from "../memory/service";
import type { MemoryBackend } from "../memory/background";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerInputs({ fixtureGeneration, fixture, fixtureIpc, wireToolPrefix, toolNames, openTopicFixture }: HostFixture) {
  it("uses the same Pi tools for note follow-ups and enforces live access before writes",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-note-turn-"));
    try{
      const features = { notes: true, journal: false };
      const {ipc,faux,inputs}=await openTopicFixture(home,undefined,undefined,undefined,randomUUID(),
        undefined,undefined,undefined,false,features);
      const {library}=await ipc("paper",{action:"hello"}) as {library:string};
      const id=randomUUID(),itemId=randomUUID();
      await ipc("paper",{action:"save",library,edit:{id,op:randomUUID(),base:0,doc:{kind:"note",title:"试吃",
        body:{type:"doc",content:[{type:"taskList",content:[{type:"taskItem",attrs:{id:itemId,checked:false},
          content:[{type:"paragraph",content:[{type:"text",text:"分橘子"}]}]}]}]}}}});
      const schemas:string[]=[],results:boolean[]=[];
      for(const [index,text] of ["把分橘子这件事勾掉","分橘子做完了，帮我记上","改一下，刚才那个还没做完","那就再勾上吧"].entries()){
        const requestId=randomUUID();
        const version=[1,2,3,4][index];
        faux.setResponses([
          async context=>{
            schemas.push(await wireToolPrefix(context));
            if(index===3) features.notes = false;
            return fauxAssistantMessage(fauxToolCall("mibo_notes",{action:"check",id,revision:version,itemId,checked:index!==2},
              {id:"set-"+index}),{stopReason:"toolUse"});
          },
          context=>{
            const last=context.messages.at(-1);
            results.push(last?.role==="toolResult"&&!last.isError);
            return fauxAssistantMessage("已核对回执");
          },
        ]);
        await ipc("send",{requestId,text});
        await vi.waitFor(()=>expect(inputs.pending()).toBe(false));
      }
      expect(results).toEqual([true,true,true,false]);
      expect(schemas[0]).toContain("mibo_notes");
      expect(new Set(schemas).size).toBe(1);
      features.notes = true;
      expect(await ipc("paper",{action:"pull",library,since:0})).toMatchObject({entries:[{rev:4,
        doc:{body:{content:[{content:[{attrs:{checked:false}}]}]}}}]});
      features.notes = false;
      let after = "";
      faux.setResponses([async context => {
        after = await wireToolPrefix(context);
        return fauxAssistantMessage("笔记已关闭");
      }]);
      await ipc("send",{requestId:randomUUID(),text:"翻翻上回的清单"});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false));
      expect(after).not.toBe("");
      expect(after).not.toContain("mibo_notes");
    }finally{
      await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("returns full bot Markdown in one Pi tool result after an actual MiBo IPC send", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-memory-full-"));
    let memory: MemoryService | undefined;
    try {
      const background = vi.fn<MemoryBackend["runtime"]["completeSimple"]>(async () => {throw new Error("Unexpected maintenance call");});
      const f = await openTopicFixture(home, undefined, background);
      memory = f.memory!;
      const body = "# MEMORY\n\n" + "- 这是专属记忆中的一个段落。\n".repeat(800) + "\n完整原文的末尾。\n";
      expect(body.length).toBeGreaterThan(10_000);
      memory.saveDocument(body,memory.readDocument("bot").hash,"bot");
      memory.saveDocument("# MEMORY\n\n全局不应拼接。\n",memory.readDocument("global").hash,"global");
      let results: unknown;
      f.faux.setResponses([ctx => {
        expect(toolNames(ctx)).toContain("memory");
        return fauxAssistantMessage(fauxToolCall("memory",{},{id:"one-full-read"}),{stopReason:"toolUse"});
      },ctx => {
        results = ctx.messages.flatMap(m => m.role === "toolResult" && m.toolName === "memory"
          ? [{error:m.isError,content:m.content}] : []);
        return fauxAssistantMessage("已获取完整原文");
      }]);
      expect(await f.ipc("send",{text:"查看专属记忆全文"})).toBe("accepted");
      await vi.waitFor(()=>expect((f.ipc("view") as Promise<MintBotView>).then(v=>v.messages.some(m=>m.text==="已获取完整原文"))).resolves.toBe(true));
      expect(results).toEqual([{error:false,content:[{type:"text",text:JSON.stringify({content:body,revision:memory.readDocument("bot").hash})},{type:"text",text:"资料引用 one-full-read"}]}]);
      expect(f.faux.state.callCount).toBe(2);
      expect(background).not.toHaveBeenCalled();
    } finally {
      await fixture.pause?.(true);
      fixture.handlers.clear();
      await memory?.close();
      vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("binds one inline voice handoff, wakes only its caller and previews the private result after hangup",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-inline-voice-")),owner=randomUUID(),id=randomUUID(),requestId=randomUUID();
    try{
      const {ipc:admin,faux,inputs}=await openTopicFixture(home,undefined,undefined,undefined,randomUUID(),owner);
      const ipc=fixtureIpc(owner),generation=fixtureGeneration;
      const record={generation,id,completed:false,fragments:[]};
      await ipc("voice-alpha-history",{kind:"store",record});
      const text="  帮我查一下这份文档。",answer="最新修订是第六版。";
      const fragment={id:"original",role:"user",text,start:5,end:40};
      const send={text,requestId,voiceHandoff:{callId:id,fragments:[fragment],refs:[fragment.id]},boundary:{generation,sequence:0}};
      expect(await ipc("view")).toMatchObject({supportsVoiceHandoff:true});
      await expect(ipc("send",send)).rejects.toThrow("原通话");
      await ipc("voice-alpha-mode",{generation,id,event:"started"});
      await expect(admin("send",send)).rejects.toThrow("原通话");
      await expect(ipc("send",{...send,text:"不是原文"})).rejects.toThrow("原文");
      expect(inputs.has(requestId)).toBe(false);
      faux.setResponses([ctx=>{
        expect(getSystemMessageText(getCurrentSystemMessage(ctx.messages)!)).toContain("我的最终答复私下回到本通话");
        return fauxAssistantMessage(answer);
      }]);
      expect(await ipc("send",send)).toBe("accepted");
      const waiting=ipc("voice-alpha-reply",{generation,requestId,waitMs:4000});
      expect(await ipc("send",send)).toBe("accepted");
      expect(await admin("voice-alpha-reply",{generation,requestId,waitMs:4000})).toBeUndefined();
      // Earlier archive flushes must not overwrite the handoff or duplicate this fragment.
      await ipc("voice-alpha-history",{kind:"store",record:{...record,handoffs:[],fragments:[fragment]}});
      await expect(Promise.race([waiting,new Promise(resolve=>setTimeout(resolve,2500,"slow"))])).resolves.toMatchObject({text:answer,relay:true});
      await ipc("voice-alpha-history",{kind:"store",record:{...record,completed:true,diagnostics:[
        {at:Date.now(),stage:"result-rejected",providerCode:"invalid_event",requestId}]}});
      await expect(ipc("send",{...send,requestId:randomUUID()})).rejects.toThrow("原通话");
      expect(await ipc("voice-alpha-history",{kind:"list"})).toMatchObject([{id,queryPreview:answer}]);
      expect(JSON.stringify(await admin("voice-alpha-history",{kind:"list"}))).not.toContain(answer);
      expect(await ipc("voice-alpha-history",{kind:"detail",id})).toMatchObject({fragments:[fragment],queryResults:[{requestId,text:answer}]});
      expect(inputs.callRelays(id,owner)).toHaveLength(1);
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("lets a paired remote voice client relay into Pi but isolates its archive, reply and call state",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-remote-voice-")),manager=randomUUID(),owner=randomUUID(),callId=randomUUID(),requestId=randomUUID();
    try{
      const {ipc:admin,faux}=await openTopicFixture(home,undefined,undefined,undefined,manager,owner);
      const ipc=fixtureIpc(owner),stranger=fixtureIpc(randomUUID());
      const existing=randomUUID(),generation=fixtureGeneration;
      const initial=(id:string)=>({generation,id,completed:false,fragments:[]});
      const store=(target:typeof ipc,record:object)=>target("voice-alpha-history",{kind:"store",record});
      await store(admin,initial(existing));
      await expect(store(ipc,{...initial(existing),completed:true})).rejects.toThrow("不拥有");
      await expect(store(stranger,initial(randomUUID()))).rejects.toThrow("配对");
      expect(await ipc("voice-alpha-history",{kind:"detail",id:existing})).toBeUndefined();
      await store(ipc,initial(callId));
      expect(await ipc("voice-alpha-mode",{generation,id:callId,event:"started"})).toBe(true);
      expect(await admin("voice-alpha-mode",{generation,id:callId,event:"ended"})).toBe(false);
      const text="帮我回顾刚才的安排。",result="周四复核。";
      await store(ipc,{...initial(callId),mediaStarted:Date.now()-1000,
        fragments:[{id:"talk",role:"user",text,start:2,end:10}],handoffs:[{requestId,fragments:["talk"],delivery:"voice"}]});
      faux.setResponses([context=>{
        expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).toContain("我的最终答复私下回到本通话");
        return fauxAssistantMessage(result);
      }]);
      expect(await ipc("send",{requestId,text})).toBe("accepted");
      await vi.waitFor(async()=>expect(await ipc("voice-alpha-reply",{generation,requestId})).toMatchObject({text:result,relay:true}));
      expect(await admin("voice-alpha-reply",{generation,requestId})).toBeUndefined();
      expect(await ipc("voice-alpha-history",{kind:"detail",id:callId})).toMatchObject({queryResults:[{requestId,text:result}]});
      await expect(admin("voice-mobile",{kind:"start"})).rejects.toThrow("直接连接");
      expect(await admin("voice-mobile",{kind:"status"})).toEqual({configured:false,clientDirectRequired:true});
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it.each(["帮我查一下 Windows 的 CPU 和内存。","那台电脑现在的资源占用呢？"])("keeps a spoken request attached to the reviewed device report: %s",async text=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-voice-report-")),owner=randomUUID(),id=randomUUID(),requestId=randomUUID();
    try{
      const peer=randomUUID(),{ipc,faux,ledger}=await openTopicFixture(home,undefined,undefined,undefined,owner,peer,undefined,undefined,true);
      const other=fixtureIpc(peer),generation=fixtureGeneration,runId=randomUUID();
      const read=()=>ipc("voice-alpha-reply",{generation,requestId});
      const detail=()=>ipc("voice-alpha-history",{kind:"detail",id});
      const record={generation,id,completed:false,fragments:[]};
      await ipc("voice-alpha-history",{kind:"store",record});
      await ipc("voice-alpha-mode",{generation,id,event:"started"});
      await ipc("voice-alpha-history",{kind:"store",record:{...record,mediaStarted:Date.now()-1000,
        fragments:[{id:"talk",role:"user",text,start:2,end:10}],handoffs:[{requestId,fragments:["talk"],delivery:"voice"}]}});
      faux.setResponses([()=>{
        ledger.record({id:runId,runId,revision:1,kind:"session",trackedSession:true,requestId,
          state:"running",title:"Windows",instruction:text});
        return fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{taskId:runId},{id:"lookup"}),{stopReason:"toolUse"});
      },()=>{
        return fauxAssistantMessage(fauxToolCall("wait_for_task_reports",{taskIds:[runId],when:"results",instruction:"汇报资源占用。"},{id:"wait"}),{stopReason:"toolUse"});
      },ctx=>{
        expect(ctx.messages.at(-1),JSON.stringify(ctx.messages.at(-1))).toMatchObject({role:"toolResult",isError:false});
        return fauxAssistantMessage("我已经交给 Windows 去查了。");
      }]);
      expect(await ipc("send",{requestId,text})).toBe("accepted");
      const pending={pending:true,text:"",hasFiles:false};
      await vi.waitFor(async()=>expect(await read()).toEqual(pending),{timeout:4000});
      expect(await detail()).toMatchObject({queryPending:true});
      expect(await detail()).not.toHaveProperty("queryResults");
      const raw="worker data: 21/48",final="CPU 占用 21%，内存占用 48%。";
      ledger.report(runId,1,"terminal","final",raw);
      ledger.transition({runId,state:"result",result:raw},1);
      const review=ledger.claimMainEvent()!;
      expect(review).toMatchObject({requestId,kind:"wait-results"});
      expect(await read()).toEqual(pending);
      ledger.settleMainEvent(review.id,{outcome:"delivered",text:final});
      expect(await read()).toEqual(pending);
      expect(ledger.publishPending()).toBe(1);
      expect(await read()).toEqual({published:true,text:final,hasFiles:false});
      expect(await other("voice-alpha-reply",{generation,requestId})).toBeUndefined();
      await ipc("voice-alpha-mode",{generation,id,event:"ended"});
      expect(await detail()).toMatchObject({queryResults:[{requestId,text:final}]});
      expect((await ipc("view") as MintBotView).messages.map(m=>m.text)).toEqual([final]);
      expect(faux.state.callCount).toBe(3);
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });
}
