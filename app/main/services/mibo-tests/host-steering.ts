import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AgentSession, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import type { InteractionSnapshot } from "../../../shared/mibo-persona";
import { MintBotInputs } from "../mintbot-inputs";
import { botSessionFile } from "../mintbot-generation";
import type { MintBotView } from "../../../shared/mintbot";
import { MemoryService } from "../memory/service";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerSteering({ fixtureGeneration, fixture, fixtureIpc, gate, toolNames, openTopicFixture }: HostFixture) {
  it("projects accepted native steer separately from real FIFO, retaining SDK admission and true read timing",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-steer-")),started=gate(),release=gate(),nativeStarted=gate(),releaseNative=gate();
    const a=randomUUID(),b=randomUUID(),c=randomUUID(),first="读一下这个页面",next="不用写长，告诉我一句结论",reply="一句结论。";
    const fifoText="接着看看另一件事",fifoReply="下一件事单独处理。";
    try{
      const {ipc,faux,base,inputs}=await openTopicFixture(home);
      fixture.fetchPage=async()=>{started.release();await release.ready;return "已取到证据";};
      faux.setResponses([
        ctx=>{expect(toolNames(ctx)).toContain("web_fetch");
          return fauxAssistantMessage(fauxToolCall("web_fetch",{url:"https://example.com"},{id:"fixture-fetch"}),{stopReason:"toolUse"});},
        async ctx=>{
          expect(ctx.messages.at(-1)).toMatchObject({role:"user"});
          expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain(next);
          expect(ctx.messages.some(msg=>msg.role==="toolResult"&&msg.toolCallId==="fixture-fetch")).toBe(true);
          expect(JSON.stringify(ctx.messages)).not.toContain(fifoText);
          nativeStarted.release();await releaseNative.ready;
          // Tools of the same scope remain available after the steer.
          return fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{},{id:"still-available"}),{stopReason:"toolUse"});
        },
        ctx=>{
          expect(ctx.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"still-available",isError:false});
          expect(JSON.stringify(ctx.messages)).not.toContain(fifoText);
          return fauxAssistantMessage(reply);
        },
        ctx=>{
          expect(ctx.messages.at(-1)).toMatchObject({role:"user"});
          expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain(fifoText);
          return fauxAssistantMessage(fifoReply);
        },
      ]);
      expect(await ipc("send",{requestId:a,text:first})).toBe("accepted");
      await started.ready;
      expect(await ipc("send",{requestId:b,text:next})).toBe("accepted");
      expect(await ipc("send",{requestId:b,text:next})).toBe("accepted");
      expect(await ipc("send",{requestId:c,text:fifoText})).toBe("accepted");
      const bound=()=>({at:Date.now(),throughRow:inputs.lastHistoryPosition()});
      expect(inputs.getHistoryInput(b,bound())).toMatchObject({state:"queued"});
      for(const ready of [false,true]){
        if(ready){release.release();await nativeStarted.ready;}
        const view=await ipc("view") as MintBotView;
        expect(view.messages.find(message=>message.requestId===b)?.read).toBe(ready?true:undefined);
        expect(view.queuedRequestIds).toEqual([c]);
      }
      releaseNative.release();
      await vi.waitFor(async()=>{
        const view=await ipc("view") as MintBotView;
        expect(view.messages.filter(m=>m.text.startsWith(reply))).toMatchObject([{replyToRequestId:b}]);
        expect(view.messages.filter(m=>m.requestId===b)).toHaveLength(1);
        expect(view.messages.find(m=>m.text===fifoReply)?.replyToRequestId).toBe(c);
        expect(view.busy).toBe(false);
      },{timeout:5000});
      expect(faux.state.callCount).toBe(4);
      const journal=SessionManager.open(botSessionFile(base,fixtureGeneration),base).getBranch();
      expect(journal.filter(entry=>entry.type==="custom_message"&&entry.customType==="mintbot-steer-input"))
        .toMatchObject([{details:{requestId:b}}]);
      expect(journal.flatMap(entry=>entry.type==="custom"&&entry.customType==="mintbot-input"?[entry.data]:[])).toEqual([a,c]);
    }finally{release.release();releaseNative.release();fixture.fetchPage=undefined;await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },12000);

  it("lets the latest Pi-accepted steer explicitly authorize a new session without granting from the stale original",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-consent-steer-"));
    const started=gate(),release=gate();
    const project={id:"project-b",name:"B",path:home,exists:true};
    const old="允许新建旧会话，先读这页。", latest="改一下，我同意在 B 新建验收会话。";
    const create=vi.fn(async()=>({projectId:project.id,sessionId:randomUUID(),title:"验收会话"}));
    try {
      vi.stubEnv("EASYMINT_HOME",home);vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
      const {registerMintBot}=await import("../__fixtures__/mintbot-test-host");
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"mibo-consent-steer-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
      fixture.models=runtime;fixture.model=faux.getModel();
      fixture.fetchPage=async()=>{started.release();await release.ready;return "演示网页";};
      registerMintBot({getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0],
        {} as Parameters<typeof registerMintBot>[1],{list:()=>[project],get:()=>project} as unknown as Parameters<typeof registerMintBot>[2],
        {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload",{
          projectHistory:{read:vi.fn()},projectSessions:{create,send:vi.fn()},
        });
      const ipc=fixtureIpc();
      await ipc("open",undefined);
      const tool=(symbol:string,quote:string)=>fauxAssistantMessage(fauxToolCall("create_project_session",{
        projectId:project.id,title:"验收会话",userAuthorization:quote,
      },{id:symbol}),{stopReason:"toolUse"});
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("web_fetch",{url:"https://example.com"},{id:"old-read"}),{stopReason:"toolUse"}),
        ctx=>{
          expect(ctx.messages.at(-1)).toMatchObject({role:"user"});
          expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain(latest);
          return tool("old-consent",old);
        },
        ctx=>{
          expect(ctx.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"old-consent",isError:true});
          return tool("new-consent",latest);
        },
        ctx=>{
          expect(ctx.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"new-consent",isError:false});
          return fauxAssistantMessage("验收会话已建好。");
        },
      ]);
      await ipc("send",{text:old});
      await started.ready;
      await ipc("send",{text:latest});
      release.release();
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("验收会话已建好。"),{timeout:3500});
      expect(create).toHaveBeenCalledOnce();
    }finally{release.release();fixture.fetchPage=undefined;await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },12000);

  it("shows a steer rejected by the SDK in the real FIFO until it starts normally",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-steer-reject-")),started=gate(),release=gate();
    const a=randomUUID(),b=randomUUID(),next="SDK 未接纳的插话",reply="另起一轮处理。";
    const sendCustom=AgentSession.prototype.sendCustomMessage;
    const spy=vi.spyOn(AgentSession.prototype,"sendCustomMessage").mockImplementation(function(this:AgentSession,message,options){
      if(message.customType==="mintbot-steer-input")return Promise.reject(new Error("fixture steer unavailable"));
      return sendCustom.call(this,message,options);
    });
    try{
      const {ipc,faux,base}=await openTopicFixture(home);
      faux.setResponses([
        async()=>{started.release();await release.ready;return fauxAssistantMessage("原回合先结束。");},
        ctx=>{
          expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain(next);
          return fauxAssistantMessage(reply);
        },
      ]);
      await ipc("send",{requestId:a,text:"正在处理原消息"});
      await started.ready;
      await ipc("send",{requestId:b,text:next});
      const pending=await ipc("view") as MintBotView;
      expect(pending.queuedRequestIds).toEqual([b]);
      expect(pending.messages.find(message=>message.requestId===b)?.read).toBeUndefined();
      release.release();
      await vi.waitFor(async()=>{
        const view=await ipc("view") as MintBotView;
        expect(view.messages.find(m=>m.text===reply)?.replyToRequestId).toBe(b);
        expect(view.queuedRequestIds).toEqual([]);
        expect(view.busy).toBe(false);
      });
      expect(faux.state.callCount).toBe(2);
      const journal=SessionManager.open(botSessionFile(base,fixtureGeneration),base).getBranch();
      expect(journal.flatMap(entry=>entry.type==="custom"&&entry.customType==="mintbot-input"?[entry.data]:[])).toEqual([a,b]);
    }finally{release.release();await fixture.pause?.(true);spy.mockRestore();fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },12000);

  it("queues other paired clients instead of inserting them into a live foreground user turn",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-steer-scope-")),started=gate(),release=gate();
    const owner=randomUUID(),peer=randomUUID(),a=randomUUID(),b=randomUUID();
    try{
      const {ipc,faux,base}=await openTopicFixture(home,undefined,undefined,undefined,owner,peer);
      faux.setResponses([
        async ctx=>{
          expect(JSON.stringify(ctx.messages)).not.toContain("另一台设备的消息");
          started.release();await release.ready;
          return fauxAssistantMessage("先结束原回合。");
        },
        ctx=>{
          const modelContext=JSON.stringify(ctx.messages);
          expect(modelContext).toContain("先结束原回合。");
          expect(modelContext).toContain("另一台设备的消息");
          return fauxAssistantMessage("另一条回复。");
        },
      ]);
      await ipc("send",{requestId:a,text:"正在处理原请求"});
      await started.ready;
      await fixtureIpc(peer)("send",{requestId:b,text:"另一台设备的消息"});
      release.release();
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages).toEqual(expect.arrayContaining([
        expect.objectContaining({replyToRequestId:a,text:expect.stringContaining("先结束原回合。")}),
        expect.objectContaining({replyToRequestId:b,text:"另一条回复。"}),
      ])),{timeout:5000});
      const journal=SessionManager.open(botSessionFile(base,fixtureGeneration),base).getBranch();
      expect(journal.flatMap(entry=>entry.type==="custom"&&entry.customType==="mintbot-input"?[entry.data]:[])).toEqual([a,b]);
      expect(journal.some(entry=>entry.type==="custom_message"&&entry.customType==="mintbot-steer-input")).toBe(false);
      expect(faux.state.callCount).toBe(2);
    }finally{release.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },12000);

  it.each([false,true])("recovers a persisted steer receipt without losing or replaying the input: %s",async consumed=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-steer-restart-"));
    const base=path.join(home,"mintbot"),a=randomUUID(),b=randomUUID(),manual="重开后还要正常处理这条";
    try{
      mkdirSync(base,{recursive:true});
      const inputs=new MintBotInputs(base,fixtureGeneration);
      inputs.accept({id:a,text:"已经开始的工作",files:[]});
      expect(inputs.claimNext()?.id).toBe(a);
      inputs.accept({id:b,text:manual,files:[]});
      const file=botSessionFile(base,fixtureGeneration),sm=SessionManager.create(base,base);
      sm.setSessionFile(file);
      sm.appendCustomEntry("mintbot-input",a);
      sm.appendMessage({role:"user",content:"已经开始的工作",timestamp:Date.now()});
      if(consumed){
        sm.appendCustomMessageEntry("mintbot-steer-input",manual,false,{requestId:b});
        sm.appendMessage(fauxAssistantMessage("已经答复插话。"));
      }
      const profileOwner=randomUUID();
      const {ipc,faux}=await openTopicFixture(home,undefined,undefined,undefined,profileOwner);
      faux.setResponses([ctx=>{
        expect(consumed).toBe(false);
        expect(JSON.stringify(ctx.messages.at(-1)?.content)).toContain(manual);
        return fauxAssistantMessage("恢复后正常回复。");
      }]);
      await vi.waitFor(async()=>{
        const view=await ipc("view") as MintBotView;
        expect(view.messages.filter(m=>m.replyToRequestId===b)).toMatchObject([{text:consumed?"已经答复插话。":"恢复后正常回复。"}]);
        expect(view.busy).toBe(false);
      },{timeout:5000});
      expect(faux.state.callCount).toBe(consumed?0:1);
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },12000);

  it.each(["simple","detailed"] as const)("runs isolated daily memory and growth proposals in %s mode without passive turn capture",async(mode)=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-candidate-integration-")),owner=randomUUID(),peer=randomUUID();
    let memory:MemoryService|undefined;
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date(2026,11,18,2,55).getTime());
    try{
      const features={memory:true,"memory-maintenance":true};
      const oldCollector=vi.fn(async()=>fauxAssistantMessage("旧全文采集不应再调用"));
      const f=await openTopicFixture(home,undefined,oldCollector,undefined,owner,peer,undefined,undefined,false,features);
      const {ipc,faux,base}=f;
      memory=f.memory!;
      const {newCharacter}=await import("../../../shared/mibo-character");
      const {candidateFile}=await import("../mibo-candidates");
      const initial=await ipc("persona-settings") as InteractionSnapshot;
      await ipc("save-persona-settings",{action:"save",revision:initial.revision,settings:{...initial.settings,privateName:"只在有授权时称呼",
        characters:{maid:{...newCharacter(),mode,enabled:true,growing:true,description:"人格手写原文，保持坦率",
          ...(mode==="detailed"?{notes:{nature:"人格手写原文，保持坦率"}}:{}),growthText:"成长独有旧做法",growthNotes:"私有成长札记无需给模型"}}}});
      memory.saveDocument("# MEMORY\n\n- 事实记忆专独有旧项目约定\n",memory.readDocument("bot").hash,"bot");
      const memorySignal={scene:"在讨论回归验收",action:"建议用备用样本",response:"确认今后优先跑备用样本",reason:"稳定的项目验收习惯"};
      const growthSignal={scene:"用户纠正我的回答时",action:"直说具体错在哪里",response:"用户说这样更清楚，并立即继续讨论",reason:"可用于类似纠正情境"};
      const deliver=async(dialog:string,response:string,target=ipc)=>{
        await expect(target("send",{text:dialog})).resolves.toBe("accepted");
        await vi.waitFor(async()=>{
          const view=await ipc("view") as MintBotView;
          expect(view.messages.at(-1)?.text).toBe(response);expect(view.busy).toBe(false);
        },{timeout:3000});
      };
      faux.setResponses([ctx=>{
        expect(toolNames(ctx)).toContain("record_memory_candidate");
        expect(toolNames(ctx)).toContain("record_growth_signal");
        expect(toolNames(ctx)).toContain("write_memory");
        expect(toolNames(ctx)).not.toContain("mibo_interaction");
        return fauxAssistantMessage([
          fauxToolCall("record_memory_candidate",memorySignal,{id:"mibo-test-memory"}),
          fauxToolCall("record_growth_signal",growthSignal,{id:"mibo-test-growth"}),
        ],{stopReason:"toolUse"});
      },fauxAssistantMessage("先正常接着聊")]);
      await deliver("真实聊天中的一整句独特原话，不应该输入后台整理","先正常接着聊");
      const readLane=(lane:"memory"|"growth")=>JSON.parse(readFileSync(path.join(base,candidateFile(lane)),"utf8"));
      expect(readLane("memory").pending.map((row:{body:unknown})=>row.body)).toEqual([memorySignal]);
      expect(readLane("growth").pending.map((row:{body:unknown})=>row.body)).toEqual([growthSignal]);
      for(const lane of ["memory","growth"] as const)expect(JSON.stringify(readLane(lane))).not.toContain("一整句独特原话");
      faux.setResponses([ctx=>{
        expect(toolNames(ctx)).not.toContain("record_memory_candidate");
        expect(toolNames(ctx)).not.toContain("record_growth_signal");
        expect(JSON.stringify(ctx.messages)).not.toContain(memorySignal.reason);
        expect(JSON.stringify(ctx.messages)).not.toContain(growthSignal.reason);
        return fauxAssistantMessage("对端普通对话");
      }]);
      await deliver("对端也可以聊天","对端普通对话",fixtureIpc(peer));
      expect(memory.state().status.pending).toBe(0);
      expect(oldCollector).not.toHaveBeenCalled();

      const seen:string[]=[];
      function request(ctx:Parameters<FauxResponseFactory>[0]){
        const json=JSON.stringify(ctx);
        expect(json).not.toMatch(/一整句独特原话|只在有授权时称呼|私有成长札记/u);
        seen.push(json);
        const input=ctx.messages.filter(row=>row.role==="user").at(-1)!;
        const text=typeof input.content==="string"?input.content:input.content.filter(block=>block.type==="text").map(block=>block.text).join("");
        return JSON.parse(text);
      }
      faux.setResponses([ctx=>{
        expect(toolNames(ctx)).toEqual(["memory","read_bot_history","read_memory_candidate"]);
        const input=request(ctx);
        expect(JSON.stringify(input)).toContain("事实记忆专独有旧项目约定");
        expect(JSON.stringify(input)).not.toMatch(/成长独有旧做法|相处札记|人格手写原文/u);
        expect(input.evidence[0]).toMatchObject(memorySignal);
        return fauxAssistantMessage([
          fauxToolCall("read_bot_history",{candidateId:input.evidence[0].id},{id:"history-good"}),
          fauxToolCall("read_bot_history",{candidateId:"f".repeat(64)},{id:"history-outside"}),
          fauxToolCall("read_memory_candidate",{candidateId:input.evidence[0].id},{id:"candidate-check"}),
          fauxToolCall("memory",{keyword:"旧项目约定"},{id:"document-check"}),
        ],{stopReason:"toolUse"});
      },ctx=>{
        const input=JSON.parse(String(ctx.messages.find(row=>row.role==="user")?.content));
        const good=ctx.messages.find(row=>row.role==="toolResult"&&row.toolCallId==="history-good");
        const outside=ctx.messages.find(row=>row.role==="toolResult"&&row.toolCallId==="history-outside");
        expect(good).toMatchObject({isError:false});
        expect(JSON.stringify(good)).toContain("真实聊天中的一整句独特原话");
        expect(JSON.stringify(good)).toContain("先正常接着聊");
        expect(JSON.stringify(good)).not.toContain("对端也可以聊天");
        expect(outside).toMatchObject({isError:true});
        const candidate=ctx.messages.find(row=>row.role==="toolResult"&&row.toolCallId==="candidate-check");
        const document=ctx.messages.find(row=>row.role==="toolResult"&&row.toolCallId==="document-check");
        expect(candidate).toMatchObject({isError:false});
        expect(JSON.stringify(candidate)).toContain(memorySignal.reason);
        expect(document).toMatchObject({isError:false});
        expect(JSON.stringify(document)).toContain("事实记忆专独有旧项目约定");
        expect(JSON.stringify(document)).toContain(input.revision);
        return fauxAssistantMessage(JSON.stringify({changes:[{action:"add",candidate:input.evidence[0].id,text:"今后先跑备用样本验收。"}]}));
      },ctx=>{
        expect(toolNames(ctx)).toHaveLength(0);
        const input=request(ctx);
        expect(input.record).toBe("成长独有旧做法");
        expect(input.authored).toContain("人格手写原文");
        expect(JSON.stringify(input)).not.toMatch(/事实记忆专独有旧项目约定|备用样本/u);
        expect(input.evidence[0]).toMatchObject(growthSignal);
        return fauxAssistantMessage('{"character":"被纠正时先直说错在哪里，不急着解释。"}');
      }]);
      vi.setSystemTime(new Date(2026,11,18,3,1).getTime());fixture.capabilityChanged?.();
      await vi.waitFor(()=>{expect(readLane("memory").pending).toEqual([]);expect(readLane("growth").pending).toEqual([]);},{timeout:4000});
      expect(seen).toHaveLength(2);
      expect(memory.readDocument("bot").content).toContain("今后先跑备用样本验收");
      expect(memory.readDocument("bot").content).not.toContain("不急着解释");
      const saved=await ipc("persona-settings") as InteractionSnapshot;
      expect(saved.settings.privateName).toBe("只在有授权时称呼");
      expect(saved.settings.characters?.maid).toMatchObject({description:"人格手写原文，保持坦率",
        growthText:"被纠正时先直说错在哪里，不急着解释。",growthNotes:"私有成长札记无需给模型"});
      expect(oldCollector).not.toHaveBeenCalled();
      expect(readLane("memory").day).toBe("2026-12-18");
      expect(readLane("growth").day).toBe("2026-12-18");

      features.memory=false;fixture.capabilityChanged?.();
      faux.setResponses([ctx=>{
        expect(toolNames(ctx)).not.toContain("record_memory_candidate");
        expect(toolNames(ctx)).toContain("record_growth_signal");
        return fauxAssistantMessage("关闭记忆不影响成长");
      }]);
      await deliver("跟我聊一次吧","关闭记忆不影响成长");
      features.memory=true;
      await ipc("save-persona-settings",{action:"save",revision:saved.revision,settings:{...saved.settings,characters:{
        maid:{...saved.settings.characters!.maid!,growing:false},
      }}});
      faux.setResponses([ctx=>{
        expect(toolNames(ctx)).toContain("record_memory_candidate");
        expect(toolNames(ctx)).not.toContain("record_growth_signal");
        return fauxAssistantMessage("关闭成长不影响记忆");
      }]);
      await deliver("换件事聊","关闭成长不影响记忆");
    }finally{
      vi.useRealTimers();await fixture.pause?.(true);await memory?.close();fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  },18000);
}
