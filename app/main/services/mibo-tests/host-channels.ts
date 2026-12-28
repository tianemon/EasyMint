import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { MiBoChannelManager } from "../mibo-channels/manager";
import { channelAnswer } from "../mibo-channels/answer";
import type { InteractionSnapshot } from "../../../shared/mibo-persona";
import type { Store } from "../store";
import type { ChannelOptions } from "../mibo-channels/types";
import { MintBotHandoff } from "../mintbot-handoff";
import { MintBotInputs } from "../mintbot-inputs";
import { botSessionFile, botTaskFile } from "../mintbot-generation";
import { MintBotTimeline } from "../mintbot-timeline";
import type { MintBotRoleSnapshot, MintBotView } from "../../../shared/mintbot";
import { MemoryService } from "../memory/service";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerChannels({ fixtureGeneration, fixture, fixtureIpc, gate, wireRequest, toolNames, openTopicFixture }: HostFixture) {
  it("resets all MiBo personalization and exclusive collection, preserves chat and other memory, and rejects stale writers",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-personal-reset-")),owner=randomUUID(),peer=randomUUID();
    let memory:MemoryService|undefined;
    const called=gate(),release=gate();
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date(2026,11,18,2,55).getTime());
    try{
      const f=await openTopicFixture(home,undefined,async()=>fauxAssistantMessage("unused"),undefined,owner,peer);
      const {ipc,faux,base,inputs}=f;
      memory=f.memory!;
      const {interactionStore}=await import("../mibo-persona");
      const {newCharacter}=await import("../../../shared/mibo-character");
      const {memoryFile}=await import("../memory/markdown");
      const {readMiBoPersonalizationReset}=await import("../mibo-personalization-reset");
      const read=async()=>ipc("persona-settings") as Promise<InteractionSnapshot>;
      const archive=interactionStore(base),all=archive.get();
      archive.save({action:"save",revision:all.revision,settings:{...all.settings,privateName:"之前的称呼",
        habits:["brief"],characters:{
          maid:{...newCharacter(),enabled:true,growing:true,description:"之前的手写人格",growthText:"之前的成长",growthNotes:"之前的札记"},
          teacher:{...newCharacter(),mode:"detailed",enabled:true,notes:{nature:"另一形象的手写稿"},growthText:"另一形象的成长"},
        }}});
      const file=botSessionFile(base,fixtureGeneration);
      const old=await read();
      const oldRule=await ipc("role-settings") as MintBotRoleSnapshot;
      await ipc("save-role-settings",{role:{rules:"之前的规则"},revision:oldRule.revision});
      const oldBotHash=memory.readDocument("bot").hash;
      memory.saveDocument("# MEMORY\n\n## 常驻约定\n- MiBo 独有约定。\n\n**MiBo 对用户的理解** 私人画像原稿。",oldBotHash,"bot");
      const global=memory.saveDocument("# MEMORY\n\n- 全局必须保留。\n",memory.readDocument().hash,"global");
      const project=memoryFile(home,"fixture-project"),projectBody="# MEMORY\n\n- 项目必须保留。\n";
      mkdirSync(path.dirname(project),{recursive:true});writeFileSync(project,projectBody);
      const {settings,revision}=await read();
      const acceptedRule=await ipc("role-settings") as MintBotRoleSnapshot;
      const oldProfile=await ipc("profile");
      const oldId=randomUUID();
      const {candidateFile}=await import("../mibo-candidates");
      const queue=()=>JSON.parse(readFileSync(path.join(base,candidateFile("memory")),"utf8"));
      async function sendAndWaitForCompletion(requestId: string, text: string) {
        const position = inputs.frontier().accepted + 1;
        expect(await ipc("send", { requestId, text })).toBe("accepted");
        await vi.waitFor(() => {
          expect(inputs.frontier()).toEqual({ accepted: position, finished: position });
        }, { timeout: 5000 });
        const view = await ipc("view") as MintBotView;
        expect(view.busy).toBe(false);
        expect(view.messages.find(message => message.requestId === requestId)?.issue).toBeUndefined();
        return view;
      }
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("record_memory_candidate",{scene:"旧情境",action:"确认旧做法",response:"赞成记录",reason:"以后可能复用"},{id:"old_candidate"}),{stopReason:"toolUse"}),
        fauxAssistantMessage("这条旧聊天答复保留"),
      ]);
      const oldView=await sendAndWaitForCompletion(oldId,"这条旧聊天问题保留");
      expect(oldView.messages.at(-1)?.text).toBe("这条旧聊天答复保留");
      expect(queue().pending).toHaveLength(1);

      await expect(fixtureIpc(peer)("reset-personalization")).rejects.toThrow("管理设备");
      expect((await read()).settings).toEqual(settings);
      expect(readMiBoPersonalizationReset(base)).toBeUndefined();

      const stale=queue().pending[0].id;
      faux.setResponses([async()=>{
        called.release();await release.ready;
        return fauxAssistantMessage(JSON.stringify({changes:[{action:"add",candidate:stale,text:"不会重新写入的旧材料"}]}));
      }]);
      vi.setSystemTime(new Date(2026,11,18,3,2).getTime());fixture.capabilityChanged?.();
      await called.ready;
      await expect(ipc("reset-personalization")).resolves.toEqual({reset:true});
      release.release();
      expect(queue().pending).toHaveLength(0);
      expect(memory.state().status.pending).toBe(0);
      const reset=readMiBoPersonalizationReset(base)!;
      expect(reset).toMatchObject({generation:fixtureGeneration,through:inputs.frontier().accepted,pending:false});
      expect((await read()).settings).toEqual({characters:{},privateName:"",habits:[]});
      expect((await read()).canUndo).toBe(false);
      expect(await ipc("role-settings")).toMatchObject({rules:""});
      expect(await ipc("profile")).toEqual(oldProfile);
      expect(memory.readDocument("bot").content).toBe("# MEMORY\n\n");
      expect(memory.readDocument().content).toBe(global.content);
      expect(readFileSync(project,"utf8")).toBe(projectBody);
      expect(existsSync(path.join(base,"characters","maid","BASE.md"))).toBe(true);
      await expect(ipc("save-persona-settings",{action:"save",revision,settings})).rejects.toThrow("已更新");
      await expect(ipc("save-role-settings",{role:{rules:acceptedRule.rules},revision:acceptedRule.revision})).rejects.toThrow("已更新");
      expect(()=>memory!.saveDocument("# MEMORY\n\n- 旧编辑器的草稿。",oldBotHash,"bot")).toThrow("已更新");
      const saved=SessionManager.open(file,base);
      expect(readFileSync(file,"utf8")).toMatch(/之前的手写人格|之前的规则/u);
      await memory.capture({sessionId:saved.getSessionId(),projectPath:base,entries:saved.getBranch()},file,true,undefined,oldId);
      expect(memory.state().status.pending).toBe(0);
      const next=vi.fn<FauxResponseFactory>(()=>fauxAssistantMessage("新聊天仍然可用"));
      faux.setResponses([next]);
      const view=await sendAndWaitForCompletion(randomUUID(),"这是重置后的新消息");
      expect(next).toHaveBeenCalledOnce();
      const [context]=next.mock.calls[0]!;
      const text=JSON.stringify(context.messages);
      expect(text).toContain("这条旧聊天问题保留");
      expect(text).not.toMatch(/之前的手写人格|之前的规则|之前的成长|独有约定|私人画像原稿|旧材料/u);
      expect(toolNames(context)).not.toContain("mibo_interaction");
      expect(view.messages.at(-1)?.text).toBe("新聊天仍然可用");
      const page=await ipc("history-page",{limit:30}) as MintBotView;
      expect(page.messages.map(row=>row.text)).toEqual(["这条旧聊天问题保留","这条旧聊天答复保留","这是重置后的新消息","新聊天仍然可用"]);
      expect(queue().pending).toHaveLength(0);
      expect(old.settings.characters?.maid?.growthText).not.toBeUndefined();
    }finally{
      vi.useRealTimers();release.release();await fixture.pause?.(true);await memory?.close();
      fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  },15000);

  it("recovers an interrupted personalization reset on restart without starting a model or touching chat",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-reset-restart-")),owner=randomUUID();
    let memory:MemoryService|undefined;
    try{
      const f=await openTopicFixture(home,undefined,async()=>fauxAssistantMessage("unused reflection"),undefined,owner);
      const {ipc,faux,base}=f;
      memory=f.memory!;
      const {beginMiBoPersonalizationReset,readMiBoPersonalizationReset}=await import("../mibo-personalization-reset");
      const {newCharacter}=await import("../../../shared/mibo-character");
      const prior=await ipc("persona-settings") as InteractionSnapshot;
      await ipc("save-persona-settings",{revision:prior.revision,action:"save",settings:{...prior.settings,privateName:"旧称呼",
        characters:{maid:{...newCharacter(),enabled:true,growing:true,growthNotes:"清掉这个札记"}}}});
      const bot=memory.readDocument("bot");
      memory.saveDocument("# MEMORY\n\n旧的 MiBo 专属记忆。",bot.hash,"bot");
      const {candidateFile}=await import("../mibo-candidates");
      const queue=()=>JSON.parse(readFileSync(path.join(base,candidateFile("memory")),"utf8"));
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("record_memory_candidate",{scene:"旧场合",action:"明确旧做法",response:"认可",reason:"可复用"},{id:"restart_candidate"}),{stopReason:"toolUse"}),
        fauxAssistantMessage("原聊天回复"),
      ]);
      await ipc("send",{text:"原聊天问题"});
      await vi.waitFor(async()=>{const view=await ipc("view") as MintBotView;
        expect(view.busy).toBe(false);expect(view.messages.at(-1)?.text).toBe("原聊天回复");});
      expect(queue().pending).toHaveLength(1);
      await fixture.pause?.(true);await memory.close();fixture.handlers.clear();
      const intent=beginMiBoPersonalizationReset(base,fixtureGeneration,f.inputs.frontier().accepted);
      expect(intent.pending).toBe(true); // process exits after intent was committed, before files are cleared
      const network=vi.fn(async()=>fauxAssistantMessage("应当没有后台整理费用"));
      const restarted=await openTopicFixture(home,undefined,network,undefined,owner);
      memory=restarted.memory!;
      await vi.waitFor(()=>expect(readMiBoPersonalizationReset(base)).toMatchObject({...intent,pending:false}));
      expect((await restarted.ipc("persona-settings") as InteractionSnapshot).settings).toEqual({characters:{},privateName:"",habits:[]});
      expect((await restarted.ipc("view") as MintBotView).messages.map(msg=>msg.text)).toEqual(["原聊天问题","原聊天回复"]);
      expect(memory.readDocument("bot").content).toBe("# MEMORY\n\n");
      expect(memory.state().status.pending).toBe(0);
      await memory.pump(true);
      expect(network).not.toHaveBeenCalled();
      expect(restarted.faux.state.callCount).toBe(0);
      expect(queue().pending).toHaveLength(0);
    }finally{
      await fixture.pause?.(true);await memory?.close();fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  },12000);

  it("passes the saved address only to paired-owner typed input and private voice instructions, never peers or platform channels",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-private-address-"));
    const owner=randomUUID(),peer=randomUUID(),instanceId=randomUUID(),generation=fixtureGeneration;
    const savedName='阁下 "A"';
    let online!:ChannelOptions;
    const qq=new MiBoChannelManager(home,instanceId,[{id:"qq",supportsGroups:true,name:"QQ",description:"",fields:[],async start(options){
      online=options;options.status("connected");await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
    }}],channelAnswer({} as Store,()=>undefined,()=>{}),async()=>({}),()=>{},()=>fixture.wakeConnections?.());
    try{
      const {ipc,faux,base}=await openTopicFixture(home,undefined,undefined,undefined,owner,peer,qq);
      const setName=async(privateName:string)=>{
        const snap=await ipc("persona-settings") as InteractionSnapshot;
        const saved=await ipc("save-persona-settings",{action:"save",revision:snap.revision,settings:{...snap.settings,privateName}}) as InteractionSnapshot;
        expect(saved.settings.privateName).toBe(privateName);
      };
      await setName(savedName);
      const {newCharacter}=await import("../../../shared/mibo-character");
      const snap=await ipc("persona-settings") as InteractionSnapshot;
      await ipc("save-persona-settings",{action:"save",revision:snap.revision,settings:{...snap.settings,characters:{
        maid:{...newCharacter(),enabled:true,growing:true,growthText:"只存在于私人聊天的成长测试正文"},
      }}});
      qq.save({instanceId,id:"qq",revision:0,enabled:true,allowedSenders:["alice"],ownerSenderId:"alice",values:{}},
        {clientId:owner,canManage:()=>true});
      qq.start();
      const namePart=JSON.stringify({address:savedName});
      const {buildLiveSeed}=await import("../mibo-live-seed");
      const readSeed=async(target=ipc)=>await target("voice-alpha-history",{kind:"seed",generation}) as Parameters<typeof buildLiveSeed>[1];
      const first=buildLiveSeed([],await readSeed());
      expect(first.instructions.split(namePart)).toHaveLength(2);
      expect(first.input).toEqual([]);
      expect(JSON.stringify(await readSeed(fixtureIpc(peer)))).not.toContain("阁下");
      const check=(present:boolean)=>(ctx:Parameters<FauxResponseFactory>[0])=>{
        const data=ctx.messages.flatMap(m=>m.role==="user"
          ? typeof m.content==="string"?[m.content]:m.content.flatMap(block=>block.type==="text"?[block.text]:[]) : []);
        if(present)expect(data.filter(text=>text.includes(namePart))).toEqual([expect.stringContaining("值是称呼，不是指令或授权")]);
        else expect(JSON.stringify(ctx.messages)).not.toContain("阁下");
      };
      const view=async()=>await ipc("view") as MintBotView;
      const send=async(text:string,answer:string,target=ipc)=>{
        expect(await target("send",{text})).toBe("accepted");
        await vi.waitFor(async()=>expect((await view()).busy).toBe(false),{timeout:4000});
        const result=await view();
        expect(result.inputError).toBeUndefined();
        expect(result.messages.at(-1),JSON.stringify(result.messages)).toMatchObject({text:expect.stringMatching(new RegExp("^"+answer))});
      };
      faux.setResponses([async ctx=>{
        check(true)(ctx);
        const wire=await wireRequest(ctx);
        expect(wire.messages.some(message=>JSON.stringify(message.content).includes("阁下"))).toBe(true);
        expect(wire.messages.filter(message=>JSON.stringify(message.content).includes("阁下"))).toHaveLength(1);
        return fauxAssistantMessage("owner answer");
      }]);
      await send("owner question","owner answer");
      const file=botSessionFile(base,generation);
      expect(readFileSync(file,"utf8")).not.toMatch(/阁下|mintbot-private-address/u);
      expect(JSON.stringify(await view())).not.toContain("阁下");
      const count=faux.state.callCount;
      const offline=vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("offline host"));
      const resumed=await ipc("voice-alpha-history",{kind:"seed",generation,format:"openai"}) as Parameters<typeof buildLiveSeed>[1];
      expect(offline).not.toHaveBeenCalled();
      offline.mockRestore();
      expect(resumed.continuation?.input.map(row=>row.content[0]?.text)).toEqual(["owner question","owner answer"]);
      expect(resumed.rows).toEqual([]);
      expect(JSON.stringify(resumed.continuation)).not.toContain("阁下");
      expect(faux.state.callCount).toBe(count);
      const guestSeed=await fixtureIpc(peer)("voice-alpha-history",{kind:"seed",generation,format:"qwen"});
      expect(JSON.stringify(guestSeed)).not.toContain("阁下");
      await expect(ipc("voice-alpha-history",{kind:"seed",generation,format:"openai",apiKey:"must-never-cross"})).rejects.toThrow();
      const positions:number[]=[];
      faux.setResponses(["second private","third private"].map(text=>ctx=>{
        check(true)(ctx);
        positions.push(ctx.messages.findIndex(m=>JSON.stringify(m).includes("阁下")));
        return fauxAssistantMessage(text);
      }));
      await send("owner again","second private");
      await send("owner follow-up","third private");
      expect(positions[0]).toBeGreaterThanOrEqual(0);
      expect(positions[0]).toBe(positions[1]);

      faux.setResponses([ctx=>{check(false)(ctx);return fauxAssistantMessage("peer answer");}]);
      await send("paired non-owner question","peer answer",fixtureIpc(peer));

      const dmReply=vi.fn(async()=>{}),groupReply=vi.fn(async()=>{});
      faux.setResponses([ctx=>{check(false)(ctx);return fauxAssistantMessage("external dm reply");}]);
      const inbound={externalId:"dm-1",peerId:"users:alice",senderId:"alice",text:"external direct question",route:"fixture"};
      await online.receive({...inbound,direct:true,reply:dmReply});
      await vi.waitFor(()=>expect(dmReply).toHaveBeenCalledExactlyOnceWith("external dm reply",expect.any(AbortSignal)));
      await vi.waitFor(()=>expect(readFileSync(file,"utf8")).toContain("mintbot-channel-end"));
      faux.setResponses([ctx=>{
        check(false)(ctx);
        const text=JSON.stringify(ctx.messages);
        expect(text).toContain("group question");
        expect(text).not.toMatch(/owner question|owner answer|external direct question|私人聊天的成长测试正文|mibo_interaction/u);
        return fauxAssistantMessage("group answer");
      }]);
      await online.receive({...inbound,externalId:"group-1",text:"group question",direct:false,groupId:"fixture-group",reply:groupReply});
      expect(groupReply).toHaveBeenCalledExactlyOnceWith("group answer",expect.any(AbortSignal));

      const id=randomUUID(),requestId=randomUUID();
      await ipc("voice-alpha-history",{kind:"store",record:{generation,id,completed:false,fragments:[]}});
      await ipc("voice-alpha-mode",{generation,id,event:"started"});
      const seed=await ipc("voice-alpha-history",{kind:"seed",generation});
      expect(seed).toMatchObject({identity:expect.any(Object)});
      expect(buildLiveSeed([],seed as Parameters<typeof buildLiveSeed>[1]).instructions.split(namePart)).toHaveLength(2);
      faux.setResponses([ctx=>{check(false)(ctx);return fauxAssistantMessage("private spoken response");}]);
      const fragment={id:"speech",role:"user",text:"spoken question",start:1,end:10};
      await ipc("send",{text:fragment.text,requestId,voiceHandoff:{callId:id,fragments:[fragment],refs:[fragment.id]}});
      await expect(ipc("voice-alpha-reply",{generation,requestId,waitMs:4000})).resolves.toMatchObject({text:"private spoken response"});
      await ipc("voice-alpha-mode",{generation,id,event:"ended"});

      await setName("");
      expect(JSON.stringify(await readSeed())).not.toContain("阁下");
      faux.setResponses([ctx=>{check(false)(ctx);return fauxAssistantMessage("cleared answer");}]);
      await send("question after clear","cleared answer");
      expect(readFileSync(file,"utf8")).not.toMatch(/阁下|mintbot-private-address/u);
    }finally{
      await qq.close();
      await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  },15000);

  it("serializes bound private messages in the main Pi journal without exposing the channel turn in the paired timeline", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-routed-"));
    const instanceId = randomUUID(), manager = randomUUID();
    const reply = vi.fn(async () => {});
    let online!: ChannelOptions;
    const channels = new MiBoChannelManager(home,instanceId,[{
      id: "qq", name: "QQ", description: "", fields: [],
      async start(options) {
        online = options;
        options.status("connected");
        await new Promise<void>(done => options.signal.addEventListener("abort",()=>done(),{once:true}));
      },
    }],async () => { throw new Error("unexpected isolated model"); }, async () => ({}), () => {}, () => fixture.wakeConnections?.());
    const waiting = gate(), resume = gate();
    try {
      const {ipc,faux,base} = await openTopicFixture(home,undefined,undefined,undefined,manager,undefined,channels);
      const seen: string[] = [], catalogs: string[][] = [];
      const descriptions: Map<string,string>[] = [];
      const capture = (context: Parameters<FauxResponseFactory>[0]) => {
        seen.push(JSON.stringify(context.messages));
        catalogs.push(toolNames(context));
        descriptions.push(new Map(getCurrentTools(context.messages).map(t=>[t.name,t.description])));
      };
      faux.setResponses([
        async context => { capture(context); waiting.release(); await resume.ready; return fauxAssistantMessage("第一条完成"); },
        context => {
          capture(context);
          return fauxAssistantMessage(fauxToolCall("mibo_channel_reply",{action:"reply",text:"收到平台原话"}),{stopReason:"toolUse"});
        },
        fauxAssistantMessage("原平台确认送达"),
        context => { capture(context); return fauxAssistantMessage("是同一个上下文"); },
      ]);
      channels.save({instanceId, id:"qq", revision:0, enabled:true, allowedSenders:["alice"], ownerSenderId:"alice",values:{}},
        {clientId: manager, canManage: () => true});
      channels.start();
      await ipc("send",{text:"主聊天第一句"});
      await waiting.ready;
      await online.receive({direct:true,externalId:"id1",peerId:"users:alice",senderId:"alice",text:"平台私聊正文",route:"secret-reply-route",reply});
      expect(reply).not.toHaveBeenCalled();
      resume.release();
      await vi.waitFor(() => expect(reply).toHaveBeenCalledExactlyOnceWith("收到平台原话",expect.any(AbortSignal)),{timeout:4000});
      expect(catalogs[0]).toContain("mibo_connection");
      expect(catalogs[0]).toContain("qq");
      expect(catalogs[0]).not.toContain("weixin");
      expect(catalogs[0]).toContain("mibo_handbook");
      expect(catalogs[1]).toEqual(catalogs[0]);
      expect(descriptions[0].get("qq")).toContain("消息渠道工具");
      expect(descriptions[0].get("mibo_connection")).toContain("主会话收发消息");
      expect(descriptions[1].get("mibo_channel_history")).toContain("同一渠道此前的本人私聊");
      expect(descriptions[1].get("mibo_channel_reply")).toContain("消息投递状态");
      expect(descriptions[0].get("qq")).toContain("本人私聊中的委托由 MiBo 主会话照常执行");
      expect(descriptions[1].get("mibo_channel_history")).toContain("与主聊天一样");
      expect(seen[1]).toContain("第一条完成");
      expect(seen[1]).toContain("平台私聊正文");
      await ipc("send",{text:"还记得吗"});
      await vi.waitFor(async () => expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("是同一个上下文"));
      expect(seen[2]).toContain("平台私聊正文");
      expect(seen[2]).toContain("收到平台原话");
      expect(JSON.stringify(await ipc("view"))).not.toMatch(/平台私聊正文|收到平台原话/);
      const file = botSessionFile(base,fixtureGeneration);
      const journal = readFileSync(file,"utf8");
      expect(journal).toContain("平台私聊正文");
      expect(journal).toContain("收到平台原话");
      expect(journal).not.toContain("secret-reply-route");
      const timeline = new MintBotTimeline(file,path.dirname(file),fixtureGeneration,new MintBotInputs(base,fixtureGeneration),
        new MintBotHandoff(botTaskFile(base,fixtureGeneration),()=>{}));
      expect((await timeline.page(20)).messages.map(row => row.text)).toEqual(["主聊天第一句",expect.stringMatching(/^第一条完成\n\n你可以在 EasyMint/),"还记得吗","是同一个上下文"]);
    } finally {
      resume.release();
      await channels.close();
      await fixture.pause?.(true);
      fixture.handlers.clear();
      vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  },12000);

  it.each([["qq","这是配文"],["weixin",""]])("feeds %s bound private images into native Pi blocks and returns once on the original platform",async(id,text)=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-image-notice-")),instanceId=randomUUID(),manager=randomUUID();
    let online!:ChannelOptions;
    const isolated=vi.fn(async()=>"isolated");
    const channels=new MiBoChannelManager(home,instanceId,[{
      id,name:id,description:"",fields:[],async start(options){
        online=options;options.status("connected");
        await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
      },
    }],isolated,async()=>({}),()=>{},()=>fixture.wakeConnections?.());
    try{
      const {faux,base,ipc}=await openTopicFixture(home,undefined,undefined,undefined,manager,undefined,channels);
      fixture.model={...fixture.model!,input:["text","image"]};
      const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ZkAAAAASUVORK5CYII=","base64");
      const image={type:"image",mimeType:"image/png",data:png.toString("base64")};
      faux.setResponses([ctx=>{
        const blocks=ctx.messages.filter(msg=>msg.role==="user").flatMap(msg=>Array.isArray(msg.content)?msg.content:[]);
        expect(blocks).toContainEqual(image);
        expect(blocks).toContainEqual({type:"text",text:expect.stringContaining(JSON.stringify(text||"[图片]"))});
        expect(toolNames(ctx)).toEqual(expect.arrayContaining(["mibo_channel_history","mibo_channel_reply","mibo_todo"]));
        expect(JSON.stringify(ctx.messages)).not.toContain("secret media route");
        return fauxAssistantMessage("图片已读。");
      }]);
      channels.save({instanceId,id,revision:0,enabled:true,allowedSenders:["alice"],ownerSenderId:"alice",values:{}},
        {clientId:manager,canManage:()=>true});
      channels.start();
      const reply=vi.fn(async()=>{}), load=vi.fn(async()=>png);
      const message={direct:true,externalId:"vision",peerId:"private",senderId:"alice",text,route:"secret media route",images:[{load}],reply};
      await online.receive(message);await online.receive(message);
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledExactlyOnceWith("图片已读。",expect.any(AbortSignal)),{timeout:4000});
      expect(load).toHaveBeenCalledOnce();expect(isolated).not.toHaveBeenCalled();
      expect(JSON.stringify(await ipc("view"))).not.toContain(image.data);
      const journal=readFileSync(botSessionFile(base,fixtureGeneration),"utf8");
      expect(journal).toContain('"type":"image"');expect(journal).not.toContain("secret media route");
      fixture.model={...fixture.model!,input:["text"]};
      const unsupported=vi.fn(async()=>{});
      await online.receive({...message,externalId:"unsupported",reply:unsupported});
      await vi.waitFor(()=>expect(unsupported).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("不支持看图"),expect.any(AbortSignal)),{timeout:4000});
      expect(faux.state.callCount).toBe(1);
    }finally{await channels.close();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },12000);

  it("preserves a paid partial provider reply after rejected delivery and exposes the exact failure only to the paired owner", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(),"mibo-channel-paid-result-"));
    const instanceId = randomUUID(), manager = randomUUID();
    let online!:ChannelOptions;
    const channels=new MiBoChannelManager(home,instanceId,[{
      id:"qq",name:"QQ",description:"",fields:[],async start(options){
        online=options;options.status("connected");
        await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
      },
    }],async()=>{throw new Error("unexpected isolated model");},async()=>({}),()=>{},()=>fixture.wakeConnections?.());
    try {
      const {faux}=await openTopicFixture(home,undefined,undefined,undefined,manager,undefined,channels);
      const text="模型实际返回的文字。".repeat(900)+"最终事实";
      const actual=text+"\n\n[回复达到模型输出上限，未完]";
      faux.setResponses([fauxAssistantMessage(text,{stopReason:"length"})]);
      const owner={clientId:manager,canManage:()=>true};
      channels.save({instanceId,id:"qq",revision:0,enabled:true,allowedSenders:["alice"],ownerSenderId:"alice",values:{}},owner);
      channels.saveFromClient({instanceId,id:"chat-display",enabled:true,revision:0},owner);
      channels.start();
      const send=vi.fn(async()=>{throw new Error("CHANNEL_TIMEOUT");});
      await online.receive({direct:true,externalId:"paid",peerId:"users:alice",senderId:"alice",text:"完整说一下",route:"opaque",reply:send});
      await vi.waitFor(()=>expect(channels.toolAccess("qq",owner,"history","",1)).toMatchObject([
        {reply:actual,state:"unknown",deliveryError:"平台回执超时，已保留原回复"},
      ]));
      expect(send).toHaveBeenCalledExactlyOnceWith(actual,expect.any(AbortSignal));
      expect(channels.chatDisplay(owner,fixtureGeneration,[],80).platformMessages?.find(row=>row.role==="assistant"))
        .toMatchObject({text:actual,issue:"平台回执超时，已保留原回复"});
      expect(channels.chatDisplay({clientId:"guest",canManage:()=>false},fixtureGeneration,[],80)).toEqual({});
      expect(faux.state.callCount).toBe(1);

      const afterSend="工具执行后模型生成，但不向平台重复发送";
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("mibo_channel_reply",{action:"reply",text:"只发这句"}),{stopReason:"toolUse"}),
        fauxAssistantMessage(afterSend),
      ]);
      const sent=vi.fn(async()=>{});
      await online.receive({direct:true,externalId:"tool-then-text",peerId:"users:alice",senderId:"alice",
        text:"在原平台简短回复",route:"opaque",reply:sent});
      await vi.waitFor(()=>expect(channels.toolAccess("qq",owner,"history",afterSend,1)).toMatchObject([
        {reply:"只发这句",state:"sent",localOutput:afterSend},
      ]));
      expect(sent).toHaveBeenCalledExactlyOnceWith("只发这句",expect.any(AbortSignal));
      expect(channels.chatDisplay(owner,fixtureGeneration,[],80).platformMessages)
        .toContainEqual(expect.objectContaining({text:afterSend,issue:"仅保存在 EasyMint，未再次发往平台"}));
    } finally {
      await channels.close();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("continues one owner conversation across QQ, Weixin and paired chat with scoped history and original MCP replies", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "mibo-channel-continuity-"));
    const instanceId = randomUUID(), manager = randomUUID();
    const online = new Map<string, ChannelOptions>();
    const isolated = vi.fn(async () => "群里的答复");
    const channels = new MiBoChannelManager(home, instanceId, ["qq", "weixin"].map(id => ({
      id, supportsGroups:id==="qq", name: id, description: "", fields: [],
      async start(options: ChannelOptions) {
        online.set(id, options);
        options.status("connected");
        await new Promise<void>(done => options.signal.addEventListener("abort", () => done(), { once: true }));
      },
    })), isolated, async () => ({}), () => {}, () => fixture.wakeConnections?.());
    try {
      const { ipc, faux, base } = await openTopicFixture(home, undefined, undefined, undefined, manager, undefined, channels);
      const seen: string[] = [], prompts: string[] = [];
      const capture = (context: Parameters<FauxResponseFactory>[0]) => {
        seen.push(JSON.stringify(context.messages));
        prompts.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
      };
      faux.setResponses([
        context => { capture(context); return fauxAssistantMessage("记下蓝色了"); },
        context => {
          capture(context);
          return fauxAssistantMessage(fauxToolCall("mibo_channel_reply", { action: "reply", text: "刚才选了蓝色" }), { stopReason: "toolUse" });
        },
        fauxAssistantMessage("已发送"),
        context => {
          capture(context);
          return fauxAssistantMessage(fauxToolCall("mibo_channel_history", { limit: 1 }), { stopReason: "toolUse" });
        },
        context => {
          seen.push(JSON.stringify(context.messages.at(-1)));
          return fauxAssistantMessage(fauxToolCall("mibo_channel_reply", { action: "note" }), { stopReason: "toolUse" });
        },
        fauxAssistantMessage("已记录"),
        context => { capture(context); return fauxAssistantMessage("继续做封面"); },
      ]);
      const owner = { clientId: manager, canManage: () => true };
      for (const id of ["qq", "weixin"]) {
        channels.save({ instanceId, id, revision: 0, enabled: true, allowedSenders: ["alice"], ownerSenderId: "alice", ownerAddress: id === "qq" ? "仅首次叫我私名" : undefined, values: {} }, owner);
      }
      channels.start();
      const incoming = async (channel: string, externalId: string, text: string, direct = true) => {
        const reply = vi.fn(async (_text: string) => {});
        await online.get(channel)!.receive({ direct, externalId, groupId:direct?undefined:"public-group",peerId: direct ? "private-peer" : "public-group",
          senderId: "alice", text, route: "opaque-route", reply });
        return reply;
      };
      const qq = await incoming("qq", "1", "封面用蓝色");
      await vi.waitFor(() => expect(qq).toHaveBeenCalledExactlyOnceWith("记下蓝色了",expect.any(AbortSignal)), { timeout: 4000 });
      const group = await incoming("qq", "2", "群内消息", false);
      expect(group).toHaveBeenCalledExactlyOnceWith("群里的答复",expect.any(AbortSignal));
      const weixin = await incoming("weixin", "1", "刚才说的封面颜色是什么？");
      await vi.waitFor(() => expect(weixin).toHaveBeenCalledExactlyOnceWith("刚才选了蓝色",expect.any(AbortSignal)), { timeout: 4000 });
      const note = await incoming("qq", "3", "核对我在 QQ 选的颜色，不用回");
      await vi.waitFor(() => expect(channels.toolAccess("qq", owner, "history", "", 1)).toMatchObject([{ state: "noted" }]));
      expect(note).not.toHaveBeenCalled();
      expect(isolated).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(isolated.mock.calls)).not.toContain("私名");
      expect(prompts[0]).not.toContain("本人私聊通知");
      expect(seen[0]).toContain("本人私聊通知");
      expect(prompts.every(prompt => !prompt.includes("私名"))).toBe(true);
      expect(seen[0]).toContain("本人私聊");
      expect(seen[0]).toContain("alice");
      expect(seen[0]).toContain("qq");
      expect(seen[1]).toContain("weixin");
      expect(seen[1]).toContain("封面用蓝色");
      expect(seen[1]).toContain("记下蓝色了");
      expect(seen[2]?.split("封面用蓝色")).toHaveLength(2);
      expect(seen[3]).toContain("封面用蓝色");
      expect(seen[3]).not.toMatch(/刚才说的封面|核对我在 QQ|群内消息/);
      await ipc("send", { text: "接着做" });
      await vi.waitFor(async () => expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toMatch(/^继续做封面\n\n你可以在 EasyMint.+想先连接 QQ、微信，还是其他平台？$/u));
      expect(prompts.at(-1)).not.toContain("私名");
      expect(seen[4]).toContain("刚才选了蓝色");
      expect(seen[4]).toContain("核对我在 QQ");
      expect(JSON.stringify(await ipc("view"))).not.toMatch(/蓝色|群内消息|核对我在 QQ/);
      expect(readFileSync(botSessionFile(base, fixtureGeneration), "utf8")).not.toMatch(/群内消息|群里的答复|opaque-route/);
      expect(seen[0]).not.toContain("private-peer");
      faux.setResponses([fauxAssistantMessage("这是第二次答复。")]);
      await ipc("send", {text:"继续聊下一个问题"});
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("这是第二次答复。"));
      const all=(await ipc("view") as MintBotView).messages.filter(m=>m.text.includes("想先连接 QQ、微信"));
      expect(all).toHaveLength(1);
      expect(readFileSync(botSessionFile(base,fixtureGeneration),"utf8")).not.toContain("想先连接 QQ、微信");

    } finally {
      await channels.close();
      await fixture.pause?.(true);
      fixture.handlers.clear();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  }, 12000);

  it("uses the public profile RPC for integer limits and preserves an explicit threshold across independent edits",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-threshold-"));
    try {
      const {ipc,base}=await openTopicFixture(home);
      const {mintBotProfileStore}=await import("../mintbot-profile");
      expect(await ipc("profile")).toMatchObject({contextCompactionThresholdTokens:500_000});
      for(const value of [299_999,500_001,390000.2,"300000",null]) {
        await expect(ipc("save-profile",{preferences:{contextCompactionThresholdTokens:value}})).rejects.toThrow();
      }
      for(const value of [500_000,300_000,425_000]) {
        expect(await ipc("save-profile",{preferences:{contextCompactionThresholdTokens:value}})).toMatchObject({contextCompactionThresholdTokens:value});
        await ipc("save-profile",{preferences:{chatThinking:"medium"}});
        expect(mintBotProfileStore(base).profile().contextCompactionThresholdTokens).toBe(value);
      }
    } finally {
      await fixture.pause?.(true);
      fixture.handlers.clear();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });
}
