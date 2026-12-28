import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AgentSession, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { seedLegacyPublication } from "../__fixtures__/mintbot-published-history";
import { MintBotHandoff } from "../mintbot-handoff";
import { MintBotInputs } from "../mintbot-inputs";
import { botSessionFile, botTaskFile } from "../mintbot-generation";
import { MintBotTimeline } from "../mintbot-timeline";
import { mintBotReactionType, readMintBotReaction } from "../mintbot-event-journal";
import type { MintBotRoleSnapshot, MintBotTopicSummary, MintBotTopicView, MintBotView } from "../../../shared/mintbot";
import { MintBotTopics } from "../mintbot-topics";
import { MemoryService } from "../memory/service";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerTopics({ fixtureGeneration, fixture, fixtureIpc, gate, openTopicFixture, topicCall }: HostFixture) {
  it("accepts 17 visible topic references and rejects an unrelated reference",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-many-topic-refs-"));
    try{
      const {ipc,faux,inputs}=await openTopicFixture(home);
      const ids=Array.from({length:17},()=>randomUUID());
      for(const id of ids){
        inputs.accept({id,text:"原始资料 "+id,files:[]});
        inputs.claimNext();
        inputs.finish(id,"done");
      }
      const refs=ids.map(id=>fixtureGeneration+":input/"+id);
      faux.setResponses([
        topicCall("outside",{action:"record",title:"越界",refs:[...refs,"unrelated:input/"+ids[0]]}),
        context=>{
          expect(context.messages.at(-1)).toMatchObject({role:"toolResult",isError:true});
          return topicCall("valid",{action:"record",title:"汇总",refs});
        },
        context=>{
          expect(context.messages.at(-1)).toMatchObject({role:"toolResult",isError:false});
          return fauxAssistantMessage("关联完成");
        },
      ]);
      await ipc("send",{text:"把之前的资料关联到同一个主题。"});
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("关联完成"));
      const topics=await ipc("topics") as MintBotTopicSummary[];
      expect(topics).toMatchObject([{title:"汇总"}]);
      expect(inputs.topics.references(topics[0]!.id)).toEqual(expect.arrayContaining(ids.map(ref=>({kind:"request",ref}))));
    }finally{
      await fixture.pause?.(true);
      fixture.handlers.clear();
      vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("links topic replies to the real main chat, deduplicates retries and recovers a read after compaction", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-topic-roundtrip-"));
    try {
      const {ipc,faux,base,inputs}=await openTopicFixture(home);
      const waitForReply=(text:string)=>vi.waitFor(async()=>{
        const view=await ipc("view") as MintBotView;
        expect(view.busy).toBe(false);
        expect(view.messages.at(-1)?.text).toBe(text);
      });
      const oldAnswer="我们采用蓝杉协议，因为离线设备只接受 8197 端口。";
      const first="我查到了原决定，离线设备只接受 8197 端口。";
      faux.setResponses([topicCall("new",{action:"record",title:"接口选型",state:"completed",summary:"已确定接口方案"}),fauxAssistantMessage(oldAnswer)]);
      await ipc("send",{text:"把接口选型这件事整理一下。"});
      await waitForReply(oldAnswer);
      const [topic]=await ipc("topics") as MintBotTopicSummary[];
      expect(topic).toMatchObject({title:"接口选型",state:"completed"});
      const another=randomUUID();
      inputs.topics.record(another,{id:"fixture",title:"另一件事"},[]);
      faux.setResponses([fauxAssistantMessage("这只是无关聊天。")]);
      await ipc("send",{text:"中午好。"});
      await waitForReply("这只是无关聊天。");
      const file=botSessionFile(base, fixtureGeneration);
      const old=SessionManager.open(file,base);
      old.appendCompaction("选型工作已经记录。",old.getBranch().at(-1)!.id,1200);
      const priorView=await ipc("topic",{topicId:topic.id,historyLimit:80}) as MintBotTopicView;
      expect(priorView.messages.map(row=>row.text)).toEqual(["把接口选型这件事整理一下。",oldAnswer]);

      faux.setResponses([
        context=>{
          const system=getCurrentSystemMessage(context.messages);
          expect(system && getSystemMessageText(system)).toContain(topic.id);
          expect(JSON.stringify(context.messages)).not.toContain("8197");
          return topicCall("titles",{action:"find"});
        },
        context=>{
          const directory=JSON.stringify(context.messages.at(-1)?.content);
          expect(directory).toContain("接口选型");
          expect(directory).toContain("另一件事");
          expect(directory).not.toContain("已确定接口方案");
          return topicCall("lookup",{action:"read",topicId:topic.id,query:"端口"});
        },
        context=>{
          expect(JSON.stringify(context.messages.at(-1)?.content)).toContain("8197");
          return fauxAssistantMessage(first);
        },
      ]);
      const requestId=randomUUID();
      const send=(id:string,topicId:string)=>ipc("send",{requestId:id,text:"继续",boundary:{generation:fixtureGeneration,sequence:0,topicId}});
      await expect(send(requestId,topic.id)).resolves.toBe("accepted");
      await expect(send(requestId,topic.id)).resolves.toBe("accepted");
      await expect(send(requestId,another)).rejects.toThrow("绑定另一个回复入口");
      await waitForReply(first);

      const writeFailure=vi.spyOn(MintBotTopics.prototype,"record").mockImplementationOnce(()=>{throw new Error("主题记录暂时写失败");});
      try {
        faux.setResponses([
          topicCall("record-again",{action:"record",topicId:topic.id}),
          context=>{
            expect(context.messages.at(-1)).toMatchObject({role:"toolResult",isError:true});
            return fauxAssistantMessage("这是你再问一次的回复。");
          },
        ]);
        await send(randomUUID(),topic.id);
        await waitForReply("这是你再问一次的回复。");
      } finally { writeFailure.mockRestore(); }
      faux.setResponses([fauxAssistantMessage("这是另一个主题的回复。")]);
      await send(randomUUID(),another);
      await waitForReply("这是另一个主题的回复。");

      const before=readFileSync(file,"utf8");
      const failure=vi.spyOn(MintBotTopics.prototype,"references").mockImplementationOnce(()=>{throw new Error("主题视图暂时读失败");});
      try { await expect(ipc("topic",{topicId:topic.id,historyLimit:80})).rejects.toThrow("主题视图暂时读失败"); }
      finally { failure.mockRestore(); }
      const main=await ipc("view") as MintBotView;
      expect(main.messages.filter(row=>row.text==="继续").map(row=>row.replyTopic?.id)).toEqual([topic.id,topic.id,another]);
      const result=await ipc("topic",{topicId:topic.id,historyLimit:80}) as MintBotTopicView;
      expect(result.topic).toMatchObject({state:"completed",updatedAt:topic.updatedAt});
      expect(result.messages.map(row=>row.text)).toEqual(["把接口选型这件事整理一下。",oldAnswer,"继续",first,"继续","这是你再问一次的回复。"]);
      expect((await ipc("topic",{topicId:another,historyLimit:80}) as MintBotTopicView).messages.map(row=>row.text))
        .toEqual(["继续","这是另一个主题的回复。"]);
      expect(readFileSync(file,"utf8")).toBe(before);
    } finally {
      await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("keeps obsolete report updates out of a topic after the requirement changes", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-topic-report-version-"));
    const release=gate();
    let claimed=false;
    try {
      const {ipc,faux,inputs,ledger}=await openTopicFixture(home);
      const topicId=randomUUID(), requestId=randomUUID(), taskId=randomUUID();
      inputs.topics.record(topicId,{id:fixtureGeneration,title:"核对导出格式",summary:"等待核对"},[{kind:"request",ref:requestId}]);
      inputs.accept({id:requestId,text:"帮我核对导出格式。",topicId,files:[]});
      inputs.claimNext();inputs.finish(requestId,"done");
      // Resolve the topic from the original request even without a separate task link.
      const run={id:taskId,runId:taskId,revision:1,kind:"research" as const,title:"导出格式",instruction:"核对两种格式",requestId,state:"running" as const};
      ledger.record(run);
      faux.setResponses([
        topicCall("old-progress",{action:"record",topicId,state:"completed",summary:"旧版核对已经完成"}),
        async ()=>{claimed=true;await release.ready;return fauxAssistantMessage("旧版核对答复。");},
      ]);
      ledger.transition({runId:taskId,state:"result",result:"旧版工作已结束"},1);
      await ipc("refresh-tasks");
      await vi.waitFor(()=>expect(claimed).toBe(true),{timeout:2500});
      expect((await ipc("topics") as MintBotTopicSummary[])[0]).toMatchObject({state:"running",summary:"等待核对"});
      const revised={...run,runId:randomUUID(),revision:2,instruction:"现在只核对 CSV"};
      ledger.record(revised);
      inputs.topics.record(topicId,{id:"revise",state:"running",summary:"已改为核对 CSV"},[]);
      release.release();
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).busy).toBe(false));
      expect((await ipc("topics") as MintBotTopicSummary[])[0]).toMatchObject({state:"running",summary:"已改为核对 CSV"});
      expect((await ipc("topic",{topicId,historyLimit:80}) as MintBotTopicView).messages.some(row=>row.text==="旧版核对答复。")).toBe(false);

      faux.setResponses([
        topicCall("new-progress",{action:"record",topicId,state:"completed",summary:"已核对 CSV"}),
        fauxAssistantMessage("CSV 的实际导出已经核对。"),
      ]);
      ledger.transition({runId:revised.runId,state:"result",result:"新版 CSV 验证结果"},1);
      await ipc("refresh-tasks");
      await vi.waitFor(async()=>{
        const detail=await ipc("topic",{topicId,historyLimit:80}) as MintBotTopicView;
        expect(detail.topic).toMatchObject({state:"completed",summary:"已核对 CSV"});
        expect(detail.messages.filter(row=>row.role==="assistant").map(row=>row.text)).toEqual(["CSV 的实际导出已经核对。"]);
      });
    } finally {
      release.release();await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("settles an explicit emoji action without a chat bubble and reopens it on the original message after compaction", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-reaction-"));
    vi.stubEnv("EASYMINT_HOME",home);
    vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
    try {
      const {registerMintBot}=await import("../__fixtures__/mintbot-test-host");
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"mibo-emoji-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);
      await runtime.refresh({allowNetwork:false});
      fixture.models=runtime;
      fixture.model=faux.getModel();
      registerMintBot({getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0],
        {} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
        {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
      const ipc = fixtureIpc();
      const text="给这条只回一个表情";
      const first=randomUUID(), second=randomUUID();
      let requests = 0;
      faux.setResponses([
        context=>{
          requests++;
          const reactionTool=getCurrentTools(context.messages).find(tool=>tool.name==="react_to_message");
          expect(JSON.stringify(reactionTool)).toContain("没有新信息要交代时，优先用一个表情");
          expect(JSON.stringify(reactionTool)).toContain("要步骤、要解释");
          expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).not.toContain("当一个表情就能接住这句话时");
          return fauxAssistantMessage(fauxToolCall("react_to_message",{emoji:"👩‍💻"},{id:"emoji"}),{stopReason:"toolUse"});
        },
        context=>{
          requests++;
          expect(JSON.stringify(context.messages)).not.toContain(mintBotReactionType);
          return fauxAssistantMessage("😄");
        },
      ]);
      await ipc("open",undefined);
      await ipc("send",{text,requestId:first});
      await vi.waitFor(async()=>{
        const view=await ipc("view") as MintBotView;
        expect(view.busy).toBe(false);
        expect(view.replyCount).toBe(0);
        expect(view.messages).toEqual([expect.objectContaining({ref:fixtureGeneration + ":input/"+first,reaction:"👩‍💻",role:"user"})]);
      });
      expect(requests).toBe(1);
      await ipc("send",{text,requestId:second});
      await vi.waitFor(async()=>{
        const view=await ipc("view") as MintBotView;
        expect(view.busy).toBe(false);
        expect(view.messages.map(row=>[row.role,row.reaction])).toEqual([["user","👩‍💻"],["user",undefined],["assistant",undefined]]);
        expect(view.messages.at(-1)?.text).toBe("😄");
      });
      expect(requests).toBe(2);
      const directory=path.join(home,"mintbot");
      const file=botSessionFile(directory, fixtureGeneration);
      const manager=SessionManager.open(file,directory);
      expect(manager.getBranch().flatMap(entry=>readMintBotReaction(entry) ?? [])).toEqual([{requestId:first,emoji:"👩‍💻"}]);
      const retained=manager.getBranch().filter(e=>e.type==="message" && e.message.role==="user").at(-1)!;
      manager.appendCompaction("早期对话摘要",retained.id,1000);
      const inputs=new MintBotInputs(directory, fixtureGeneration), ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
      const reopened=new MintBotTimeline(file,directory,fixtureGeneration,inputs,ledger);
      expect((await reopened.page()).messages).toMatchObject([{requestId:first,reaction:"👩‍💻"},{requestId:second},{text:"😄"}]);
      const cleared=new MintBotTimeline(file,directory,"next",new MintBotInputs(directory,"next"),ledger);
      expect((await cleared.page()).messages.every(message=>message.reaction===undefined)).toBe(true);
    } finally {
      await fixture.pause?.(true);
      fixture.handlers.clear();
      vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("uses saved role edits on the next turn of the same chat and exposes the direct private memory writer", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-role-host-"));
    vi.stubEnv("EASYMINT_HOME", home);
    vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home, "runtime"));
    const { registerMintBot } = await import("../__fixtures__/mintbot-test-host");
    const store = { getSettings: () => ({ memory: { enabled: true, background: false } }), getProjects: () => [],
      getDataDir: () => home } as unknown as Parameters<typeof registerMintBot>[0];
    const memory = new MemoryService(store, { busy: () => false, getBackend: async () => { throw new Error("Unexpected model request"); } });
    try {
      await memory.initialize();
      const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(home, "auth.json"), allowModelNetwork: false });
      const faux = fauxProvider({ provider: "mibo-role-fixture", models: [{ id: "local", contextWindow: 64000, maxTokens: 800 }], tokensPerSecond: 0 });
      runtime.registerNativeProvider(faux.provider);
      await runtime.refresh({ allowNetwork: false });
      fixture.models = runtime;
      fixture.model = faux.getModel();
      registerMintBot(store, {} as Parameters<typeof registerMintBot>[1], { list: () => [], get: () => undefined } as unknown as Parameters<typeof registerMintBot>[2],
        { memory } as Parameters<typeof registerMintBot>[3], "http://localhost:5173", "/preload");
      const ipc = fixtureIpc();
      const view = async () => await ipc("view", 10) as MintBotView;
      const save = async (personality: string, rules: string) => {
        const { revision } = await ipc("role-settings") as MintBotRoleSnapshot;
        await ipc("save-role-settings", { role: { rules }, revision });
        const state=await ipc("persona-settings") as import("../../../shared/mibo-persona").InteractionSnapshot;
        await ipc("save-persona-settings",{revision:state.revision,action:"save",settings:{...state.settings,
          characters:{maid:{mode:"simple",enabled:true,growing:false,description:personality,traits:[],notes:{}}}}});
      };
      const send = async (text: string, reply: string) => {
        const { generation, sequence } = await view();
        expect(await ipc("send", { text, boundary: { generation, sequence } })).toBe("accepted");
        await vi.waitFor(async () => expect((await view()).messages.some(message => message.text === reply)).toBe(true));
      };
      const prompts: string[] = [];
      const quote = "请记住：我喜欢图注带日期。";
      faux.setResponses([context => {
        prompts.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
        const tools = new Map(getCurrentTools(context.messages).map(tool => [tool.name, tool.description]));
        expect(tools.has("memory")).toBe(true);
        expect(tools.get("write_memory")).toContain("当轮读取原文和 revision 后直接编辑");
        expect(prompts[0]).toContain("没有固定触发词");
        expect(prompts[0]).toContain("不只登记候选");
        return fauxAssistantMessage(fauxToolCall("write_memory", {mode:"replace_all",revision:memory.readDocument("bot").hash,content:"# MEMORY\n\n图注带日期。\n"}, { id: "write-fixture" }), { stopReason: "toolUse" });
      }, () => fauxAssistantMessage("第一轮已写入"), context => {
        prompts.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
        expect(JSON.stringify(context.messages)).toContain("第一轮已写入");
        return fauxAssistantMessage("第二轮完成");
      }]);
      await ipc("open", undefined);
      await save("ROLE_FIRST", "RULE_FIRST");
      await send("临时调试目录不用记住。" + quote, "第一轮已写入");
      expect(memory.readDocument("bot").content).toContain("图注带日期。");
      expect(memory.readDocument("bot").content).not.toContain("临时调试目录");
      expect(memory.readDocument("global").content).not.toContain("图注带日期。");
      await save("ROLE_SECOND", "");
      await send("我们继续。", "第二轮完成");
      expect(prompts[0]).toContain("ROLE_FIRST");
      expect(prompts[0]).toContain("RULE_FIRST");
      expect(prompts[1]).toContain("ROLE_SECOND");
      expect(prompts[1]).not.toMatch(/ROLE_FIRST|RULE_FIRST/u);

      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("write_memory",{mode:"replace",revision:memory.readDocument("bot").hash,before:"图注带日期。",after:"图注带日期。\n\n图注用斜体。"},{id:"natural-memory"}),{stopReason:"toolUse"}),
        context=>{
          expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"natural-memory",isError:false});
          return fauxAssistantMessage("已更新图注偏好。");
        },
      ]);
      await send("今后图注也用斜体。", "已更新图注偏好。");
      expect(memory.readDocument("bot").content).toContain("图注用斜体");
    } finally {
      await fixture.pause?.(true);
      fixture.handlers.clear();
      await memory.close();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it.each([true,false])("accepts a new turn while a summary runs (explicit report reference: %s)", async explicit => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mintbot-compaction-host-"));
    vi.stubEnv("EASYMINT_HOME", home);
    vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home,"runtime"));
    const directory = path.join(home, "mintbot");
    mkdirSync(directory);
    const file = botSessionFile(directory, fixtureGeneration);
    const summaryStarted = gate(), lateSummary = gate(), finishReply = gate();
    const dispose = vi.spyOn(AgentSession.prototype, "dispose");
    const draftDisposed = () => dispose.mock.contexts.some(session => session instanceof AgentSession && !session.sessionManager.isPersisted());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const runtime = await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux = fauxProvider({provider:"mintbot-host-fixture",models:[{id:"local",contextWindow:16000,maxTokens:800}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);
      await runtime.refresh({allowNetwork:false});
      fixture.models = runtime;
      fixture.model = faux.getModel();
      const manager = SessionManager.create(directory,directory);
      manager.setSessionFile(file);
      for (let index = 0; index < 55; index++) {
        const requestId = randomUUID();
        manager.appendCustomEntry("mintbot-input",requestId);
        manager.appendMessage({role:"user",content:"fixture past question " + index,timestamp:Date.now()});
        manager.appendMessage(fauxAssistantMessage("fixture past answer " + index));
        manager.appendCustomEntry("mintbot-input-end",requestId);
      }
      const leaf = [...manager.buildSessionProjection().entries].reverse().find(entry => entry.messages.length > 0)?.sourceEntry.id;
      manager.appendCustomEntry("mintbot-budget",{model:fixture.model!.provider+"/"+fixture.model!.id,window:16000,projectedLeaf:leaf,tokens:14000});
      let summarySignal: AbortSignal | undefined, foregroundRequest = "";
      faux.setResponses([async (_context, options) => {
        summarySignal = options?.signal;
        summaryStarted.release();
        await lateSummary.ready;
        return fauxAssistantMessage("SUMMARY_OF_FROZEN_PREFIX");
      }, async context => {
        foregroundRequest = JSON.stringify(context.messages);
        await finishReply.ready;
        return fauxAssistantMessage("FOREGROUND_WHILE_SUMMARY_WAITS");
      }]);
      vi.useFakeTimers();
      const {registerMintBot} = await import("../__fixtures__/mintbot-test-host");
      const store = {getSettings:()=>({}),getProjects:()=>[]} as unknown as Parameters<typeof registerMintBot>[0];
      registerMintBot(store, {} as Parameters<typeof registerMintBot>[1], {list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
        {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
      const ipc = fixtureIpc();
      await ipc("open",undefined);
      const before = readFileSync(file, "utf8");
      await vi.advanceTimersByTimeAsync(1);
      await summaryStarted.ready;
      expect(readFileSync(file, "utf8")).toBe(before);
      const ledger = new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
      const report = (body:string) => {
        const id = randomUUID();
        ledger.record({id,runId:id,agentId:id,revision:1,kind:"research",researchScope:"public",state:"running",title:"测试报告",instruction:"查资料"});
        ledger.transition({runId:id,state:"result",result:body},1);
        seedLegacyPublication(botTaskFile(directory, fixtureGeneration),id,body);
      };
      report("FIRST_VISIBLE_REPORT");
      await ipc("refresh-tasks");
      await vi.waitFor(() => expect(ledger.notices().length).toBe(1));
      const visible = await ipc("view",5) as MintBotView;
      expect(visible.messages.filter(message=>message.text==="FIRST_VISIBLE_REPORT")).toHaveLength(1);
      const user = explicit ? "第一份报告请给我第二点" : "不要参考《测试报告》，给我别的报告。";
      expect(await ipc("send",{text:user,boundary:{generation:visible.generation,sequence:visible.sequence,...(explicit ? {replyToNotice:ledger.notices()[0]!.id} : {})}})).toBe("accepted");
      expect(summarySignal?.aborted).toBe(false);
      await vi.waitFor(() => expect(foregroundRequest).toContain(user));
      expect(faux.state.callCount).toBe(2);
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("闲时压缩取消后"));
      report("LATER_REPORT_AFTER_ACCEPTANCE");
      await ipc("refresh-tasks");
      const running = await ipc("view",5) as MintBotView;
      expect(running.messages.some(message => message.text === user)).toBe(true);
      expect(running.turnId).toBeDefined();
      lateSummary.release();
      await vi.advanceTimersByTimeAsync(10);
      expect(draftDisposed()).toBe(false);
      expect(SessionManager.open(file,directory).getBranch().some(e => e.type === "compaction")).toBe(false);
      finishReply.release();
      await vi.waitFor(async () => {
        const view = await ipc("view",5) as MintBotView;
        expect(view.busy).toBe(false);
        expect(view.messages.filter(message => message.text === "FOREGROUND_WHILE_SUMMARY_WAITS")).toHaveLength(1);
        expect(view.messages.filter(message=>message.text==="LATER_REPORT_AFTER_ACCEPTANCE")).toHaveLength(1);
      });
      if (explicit) {
        expect(foregroundRequest.match(/FIRST_VISIBLE_REPORT/gu)).toHaveLength(1);
        expect(foregroundRequest.indexOf("FIRST_VISIBLE_REPORT")).toBeLessThan(foregroundRequest.indexOf(user));
      } else {
        expect(foregroundRequest).not.toContain("FIRST_VISIBLE_REPORT");
      }
      expect(foregroundRequest).not.toMatch(/SUMMARY_OF_FROZEN_PREFIX|LATER_REPORT_AFTER_ACCEPTANCE/u);
      await vi.waitFor(() => expect(draftDisposed()).toBe(true));
      expect(faux.state.callCount).toBe(2);
      const reopened=SessionManager.open(file,directory);
      expect(reopened.getBranch().filter(e=>e.type==="compaction")).toHaveLength(1);
      const messages=JSON.stringify(reopened.buildSessionProjection().messages);
      expect(messages).toContain("SUMMARY_OF_FROZEN_PREFIX");
      expect(messages).toContain(user);
      expect(messages).toContain("FOREGROUND_WHILE_SUMMARY_WAITS");
      expect(messages.indexOf("SUMMARY_OF_FROZEN_PREFIX")).toBeLessThan(messages.indexOf(user));
    } finally {
      finishReply.release();
      lateSummary.release();
      await fixture.pause?.(true);
      dispose.mockRestore();
      warn.mockRestore();
      fixture.handlers.clear();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });
}
