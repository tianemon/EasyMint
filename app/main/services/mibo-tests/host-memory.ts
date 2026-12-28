import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { MiBoChannelManager } from "../mibo-channels/manager";
import type { InteractionSnapshot } from "../../../shared/mibo-persona";
import type { ChannelOptions } from "../mibo-channels/types";
import { MintBotInputs } from "../mintbot-inputs";
import { botSessionFile } from "../mintbot-generation";
import type { MintBotRoleSnapshot, MintBotView } from "../../../shared/mintbot";
import { MemoryService } from "../memory/service";
import type { MemoryBackend } from "../memory/background";
import { ScheduledTasks } from "../schedule/service";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerMemory({ fixtureGeneration, fixture, fixtureIpc, gate, wireRequest, openTopicFixture }: HostFixture) {
  it("delivers a private change cue once and isolates a charged preview from the Pi journal, growth and tools",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-preview-cue-"));
    try{
      const owner=randomUUID(),peer=randomUUID();
      const {newCharacter}=await import("../../../shared/mibo-character");
      const {ipc,faux,base}=await openTopicFixture(home,undefined,undefined,undefined,owner,peer);
      const read=async()=>await ipc("persona-settings") as import("../../../shared/mibo-persona").InteractionSnapshot;
      const initial=await read();
      const settings={...initial.settings,privateName:"private-input-only",characters:{
        maid:{...newCharacter(),mode:"detailed",enabled:true,notes:{nature:"黄昏草稿"},growthNotes:"不要带出札记"},
        teacher:{...newCharacter(),mode:"detailed",enabled:true,notes:{nature:"另一个形象的私有稿"}},
      }};
      const trial={avatar:"maid",text:"试聊题目",settings};
      await expect(fixtureIpc(peer)("preview-persona",trial)).rejects.toThrow("管理设备");
      const packets:string[]=[];
      const history:string[]=[];
      const capture=(reply:string,lookup=false)=>(context:Parameters<FauxResponseFactory>[0])=>{
        packets.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
        history.push(JSON.stringify(context.messages));
        return lookup?fauxAssistantMessage(fauxToolCall("mibo_todo",{action:"list"},{id:"check-cue"}),{stopReason:"toolUse"}):fauxAssistantMessage(reply);
      };
      faux.setResponses([capture("试聊回应"),capture("第一轮回答"),capture("",true),capture("第二轮回答"),capture("第三轮回答")]);
      await expect(ipc("preview-persona",trial)).resolves.toBe("试聊回应");
      expect(packets[0]).toContain("黄昏草稿");
      expect(packets[0]).not.toMatch(/private-input-only|不要带出札记|另一个形象的私有稿|mibo_interaction/u);
      expect(await read()).toEqual(initial);
      await ipc("save-persona-settings",{action:"save",revision:initial.revision,settings:{...settings,characters:{maid:settings.characters.maid}}});
      const send=async(id:string,reply:string)=>{
        await expect(fixtureIpc(id)("send",{text:"说说今天的心情"})).resolves.toBe("accepted");
        await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe(reply));
      };
      await send(peer,"第一轮回答");
      await send(owner,"第二轮回答");
      await send(owner,"第三轮回答");
      const cue="用户调整了你的相处方式";
      expect(packets[1]).not.toContain(cue);
      expect(packets[2]!.split(cue)).toHaveLength(2);
      expect(packets[3]).toBe(packets[2]);
      expect(packets[4]).not.toContain(cue);
      expect(history.join("").split("试聊题目")).toHaveLength(2);
      expect(history.slice(1).join("")).not.toMatch(/试聊题目|试聊回应/u);
      expect(history.slice(0,2).join("")).not.toContain("private-input-only");
      for(const packet of history.slice(2))expect(packet.split("private-input-only")).toHaveLength(2);
      const journal=readFileSync(botSessionFile(base,fixtureGeneration),"utf8");
      expect(journal.split(cue)).toHaveLength(2);
      expect(journal).not.toMatch(/试聊题目|试聊回应|private-input-only/u);
      expect(JSON.stringify(await ipc("view"))).not.toContain(cue);
    }finally{
      await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("keeps all MiBo memory out of the main prompt until explicitly read",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-reference-"));
    let close:MemoryService|undefined;
    try{
      const {ipc,faux,memory}=await openTopicFixture(home,undefined,async()=>fauxAssistantMessage("无补充"));
      close=memory;
      const save=(current:string)=>memory!.saveDocument("# MEMORY\n\n## 常驻约定\n- "+current+
        "\n## 设计\n- 月球书店常用琥珀色。\n- 音乐会使用深蓝配色。",memory!.readDocument("bot").hash,"bot");
      save("工作先给结论再展开");
      const received:Parameters<FauxResponseFactory>[0]["messages"][]=[];
      const send=async(text:string,reply:string)=>{
        faux.setResponses([context=>{received.push(structuredClone(context.messages));return fauxAssistantMessage(reply);}]);
        await ipc("send",{text});
        await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe(reply));
      };
      await send("月球书店的招牌","第一轮");
      await send("音乐会的海报","第二轮");
      for(const packet of received)expect(JSON.stringify(packet)).not.toMatch(/工作先给结论再展开|琥珀色|深蓝配色/u);
      expect(getCurrentSystemMessage(received[1]!)?.sections?.mibo_reference).toBeUndefined();
      expect(memory!.readDocument("bot").content).toContain("## 常驻约定");
    }finally{
      await fixture.pause?.(true);fixture.pause=undefined;await close?.close();fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("refines only the requested field, with no inherited conversation or user credentials and no side effects",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-refine-"));
    try{
      const owner=randomUUID(),peer=randomUUID();
      const {ipc,faux,base}=await openTopicFixture(home,undefined,undefined,undefined,owner,peer);
      const role=await ipc("role-settings") as MintBotRoleSnapshot;
      await ipc("save-role-settings",{revision:role.revision,role:{rules:"私人规则测试"}});
      const before=await ipc("persona-settings");
      const request={mode:"refine",field:"description",locale:"zh-CN",limit:180,text:"文静的技术迷",traits:["techie","shy"]};
      await expect(fixtureIpc(peer)("preview-persona",request)).rejects.toThrow("管理设备");
      await expect(ipc("preview-persona",{...request,field:"rules"})).rejects.toThrow();
      await expect(ipc("preview-persona",{...request,settings:before})).rejects.toThrow();
      expect(faux.state.callCount).toBe(0);
      const seen:string[]=[];
      faux.setResponses([context=>{
        seen.push(JSON.stringify(context.messages));
        return fauxAssistantMessage("安静慢热，聊到技术会兴奋地分享精巧的小发现。");
      }]);
      await expect(ipc("preview-persona",request)).resolves.toContain("安静慢热");
      expect(seen[0]).toContain("文静的技术迷");
      expect(seen[0]).toContain("文静害羞");
      expect(seen[0]).toContain("科技狂");
      expect(seen[0]).toContain("180");
      expect(seen[0]).not.toMatch(/私人规则测试|不出现在润色里的原文|mibo_interaction|write_memory|mibo_perform/u);
      expect(await ipc("persona-settings")).toEqual(before);
      expect((await ipc("role-settings") as MintBotRoleSnapshot).rules).toBe("私人规则测试");
      const file=botSessionFile(base,fixtureGeneration);
      if(existsSync(file))expect(readFileSync(file,"utf8")).not.toContain("文静的技术迷");
    }finally{
      await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("reads current notes on every explicit lookup and keeps prior tool evidence intact across follow-ups", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-experience-"));
    let memory:MemoryService|undefined;
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(new Date(2026,11,12,3,10).getTime());
    try {
      const lesson="当时把画稿存回原件，用户只能重画。以后在副本上处理并核对旧文件。";
      const moment="给书店的海报一起起名叫月亮信箱。";
      const maintenance=vi.fn<MemoryBackend["runtime"]["completeSimple"]>();
      const {ipc,faux,memory:service}=await openTopicFixture(home,undefined,maintenance,undefined,randomUUID());
      memory=service!;
      const send=async(text:string,reply:string)=>{
        expect(await ipc("send",{text})).toBe("accepted");
        await vi.waitFor(async()=>{
          const view=await ipc("view") as MintBotView;
          expect(view.busy).toBe(false);
          expect(view.messages.at(-1)?.text).toBe(reply);
        });
      };
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("write_memory",{mode:"replace_all",revision:memory!.readDocument("bot").hash,content:lesson+" （插画导出 线稿打包）"},{id:"explicit_lesson"}),{stopReason:"toolUse"}),
        fauxAssistantMessage("对不起，当时覆盖了初稿。"),
        ()=>fauxAssistantMessage(fauxToolCall("write_memory",{mode:"replace",revision:memory!.readDocument("bot").hash,before:lesson,after:moment+"\n\n"+lesson},{id:"explicit_moment"}),{stopReason:"toolUse"}),
        fauxAssistantMessage("名字定下来了。"),
      ]);
      await send("你把我的画覆盖了，我只能再画一遍！","对不起，当时覆盖了初稿。");
      await send("月亮信箱这个名字我真喜欢。","名字定下来了。");
      vi.setSystemTime(new Date(2026,11,12,4,10).getTime());
      await memory.pump();
      expect(maintenance).not.toHaveBeenCalled();
      expect(memory.readDocument("bot").content).toContain(lesson);
      const beforeSearch:string[]=[];
      const lookup=async(text:string,query:string,reply:string)=>{
        const packets:string[]=[];
        faux.setResponses([
          context=>{
            packets.push(JSON.stringify(context.messages));
            return fauxAssistantMessage(fauxToolCall("memory",{keyword:query},{id:randomUUID()}),{stopReason:"toolUse"});
          },
          context=>{
            packets.push(JSON.stringify(context.messages.at(-1)));
            return fauxAssistantMessage(reply);
          },
        ]);
        await send(text,reply);
        beforeSearch.push(packets[0]!);
        return packets[1]!;
      };
      const first=await lookup("帮我准备插画导出。","插画导出","我会先保留原件。");
      expect(first).toContain(lesson);
      expect(first).not.toContain(moment);
      const second=await lookup("换个说法，把这些线稿打包。","线稿打包","我会照样先留底。");
      expect(second).toContain(lesson);
      const followUp=await lookup("我想问的是上次让人高兴的那件事。","月亮信箱","是取名字那次。");
      expect(followUp).toContain(moment);
      expect(followUp).not.toContain(lesson);
      const doc=memory.readDocument("bot");
      memory.saveDocument(doc.content.split("\n").filter(line=>!line.includes(lesson)).join("\n"),doc.hash,"bot");
      const after=await lookup("再看看那次的插画。","插画导出","没查到那条记录。");
      expect(after).toContain('\\"matches\\":[]');
      expect(after).not.toContain(lesson);
      const beforeLookup=getCurrentSystemMessage(JSON.parse(beforeSearch[0]!))?.sections?.mibo_reference;
      expect(beforeLookup??"").not.toContain(lesson);
      expect(beforeLookup??"").not.toContain(moment);
      expect(beforeSearch[1]).toContain(lesson);
      expect(beforeSearch[1]).toContain("插画导出");
      expect(beforeSearch.at(-1)).toContain(moment);
      expect(beforeSearch.at(-1)).toContain(lesson);
      expect(beforeSearch.join("")).not.toContain("历史记忆工具回执已省略");
      expect(maintenance).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();await fixture.pause?.(true);fixture.pause=undefined;await memory?.close();
      fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("delivers the active profile and preserves actual tool evidence on both Pi provider paths",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-pi-sections-"));
    let close:MemoryService|undefined;
    try{
      const {newCharacter}=await import("../../../shared/mibo-character");
      const {ipc,faux,memory}=await openTopicFixture(home,undefined,async()=>fauxAssistantMessage("unused"),undefined,randomUUID());
      close=memory;
      memory!.saveDocument("# MEMORY\n\n## 需要记住的教训\n\n- 纸张尺寸核错了，核对原稿后先打样。",memory!.readDocument("bot").hash,"bot");
      const save=async(growthText:string)=>{
        const {settings,revision}=await ipc("persona-settings") as import("../../../shared/mibo-persona").InteractionSnapshot;
        await ipc("save-persona-settings",{action:"save",revision,settings:{...settings,characters:{
          maid:{...newCharacter(),mode:"detailed" as const,enabled:true,growing:true,notes:{nature:"观察小细节"},growthText},
        }}});
      };
      const packets:Parameters<FauxResponseFactory>[0][]=[];
      const respond=(answer:string,lookup=false)=>(context:Parameters<FauxResponseFactory>[0])=>{
        packets.push(structuredClone(context));
        return lookup?fauxAssistantMessage(fauxToolCall("memory",{keyword:"纸张"},{id:"call_lookup"}),{stopReason:"toolUse"}):fauxAssistantMessage(answer);
      };
      const send=async(text:string,reply:string)=>{
        expect(await ipc("send",{text})).toBe("accepted");
        await vi.waitFor(async()=>{
          const view=await ipc("view") as MintBotView;
          expect(view.busy).toBe(false);expect(view.messages.at(-1)?.text).toBe(reply);
        });
      };
      await save("谈到配色时我总会先问那张图想要什么感觉。");
      faux.setResponses([respond("一"),respond("",true),respond("二"),respond("三"),respond("四")]);
      await send("先聊一聊。","一");
      await send("上次打样出什么问题了？","二");
      await send("那第二步呢？","三");
      await save("谈到配色时我会先看那张图需要的感觉。");
      await send("换个感觉。","四");
      expect(packets).toHaveLength(5);
      const before=getCurrentSystemMessage(packets[3]!.messages)!,after=getCurrentSystemMessage(packets[4]!.messages)!;
      expect(before.sections?.preamble).toBe(after.sections?.preamble);
      expect(before.sections?.preamble).not.toContain("谈到配色时");
      expect(after.sections?.mibo_character).toBe(before.sections?.mibo_character);
      expect(after.sections?.mibo_growth).toContain("先看那张图需要的感觉");
      expect(after.sections?.mibo_growth).not.toContain("先问那张图");
      for(const native of [true,false]){
        // Check what matters to the conversation, not the SDK's message
        // order, serialization strategy or a provider's cache behavior.
        const [result,follow,amended]=await Promise.all(packets.slice(2).map(packet=>wireRequest(packet,native)));
        for(const payload of [result!,follow!,amended!]){
          const tools=payload.messages.filter(row=>row.role==="tool");
          expect(tools).toHaveLength(1);
          expect(JSON.stringify(tools)).toContain("纸张尺寸核错了");
          expect(JSON.stringify(payload.messages.filter(row=>row.role==="assistant"))).toContain("call_lookup");
        }
        expect(JSON.stringify(amended!.messages)).toContain("先看那张图需要的感觉");
        expect(JSON.stringify(follow!.messages)).toContain("那第二步呢");
      }
    }finally{
      await fixture.pause?.(true);fixture.pause=undefined;await close?.close();fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("keeps original growth notes readable in settings without attaching a foreground read or write tool",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-notebook-grant-"));
    try{
      const owner=randomUUID(),peer=randomUUID();
      const {ipc,faux,base}=await openTopicFixture(home,undefined,undefined,undefined,owner,peer);
      const {settings,revision}=await ipc("persona-settings") as import("../../../shared/mibo-persona").InteractionSnapshot;
      const notes="PRIVATE_NOTE_41";
      await ipc("save-persona-settings",{action:"save",revision,settings:{...settings,
        characters:{maid:{mode:"detailed",enabled:true,growing:true,notes:{},traits:[],growthNotes:notes}}}});
      const inputs:string[]=[];
      const respond=(text:string)=>(context:Parameters<FauxResponseFactory>[0])=>{
        inputs.push(JSON.stringify(context.messages));
        return fauxAssistantMessage(text);
      };
      const send=async(client:string,text:string,reply:string)=>{
        await fixtureIpc(client)("send",{text});
        await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe(reply));
      };
      faux.setResponses([respond("请在设置里查看。"),respond("可以。"),respond("没有打开札记。"),respond("换个话题。")]);
      await send(owner,"查看相处札记","请在设置里查看。");
      await send(owner,"那就接着上次聊","可以。");
      await send(peer,"看看现在的样子","没有打开札记。");
      await ipc("save-appearance",{style:"teacher"});
      await send(owner,"说点别的","换个话题。");
      expect(inputs.every(text=>!text.includes(notes)&&!text.includes('"mibo_interaction"'))).toBe(true);
      expect(readFileSync(path.join(base,"characters","maid","GROWTH.md"),"utf8")).toContain(notes);
    } finally {
      await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("lets a paired owner withdraw a pending proposal by ID without creating or rescheduling any watch",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-stop-discovery-")),owner=randomUUID(),peer=randomUUID();
    const before=new Date(2026,11,18,3).getTime();
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(before);
    try{
      const {ipc,faux,inputs}=await openTopicFixture(home,undefined,undefined,undefined,owner,peer,undefined,undefined,true,
        {"automatic-discovery":true,"follow-up":true,web:true});
      const note={title:"旧格式支持",condition:"官方支持旧格式",baseline:"目前尚未支持",decision:"需要选导出方式",scenario:"用户正在择定导出方式"};
      const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
      const send=async(text:string,reply:string)=>{
        await ipc("send",{text});
        await vi.waitFor(async()=>{
          const current=await ipc("view") as MintBotView;
          expect(current.busy).toBe(false);
          expect(current.messages.at(-1)?.text).toBe(reply);
        });
      };
      faux.setResponses([call("record_follow_up_signal",note),fauxAssistantMessage("还没有安排关注。")]);
      await send("能否支持旧格式会影响导出选择。","还没有安排关注。");
      expect(inputs.discovery.pending()).toBe(1);
      expect(inputs.followUps.list()).toEqual([]);
      let cancellationId:string|undefined;
      faux.setResponses([call("mintbot_follow_up",{action:"read",query:"旧格式支持"}),ctx=>{
        const result=ctx.messages.filter(row=>row.role==="toolResult").at(-1)!;
        expect(result.isError).toBe(false);
        const body=JSON.parse((result.content[0] as {text:string}).text);
        expect(body).toMatchObject([{id:expect.stringMatching(/^[a-f0-9]{64}$/),state:"pending_review"}]);
        const proposalId=String(body[0].id);
        cancellationId=proposalId;
        return call("mintbot_follow_up",{action:"close",id:proposalId});
      },ctx=>{
        const result=ctx.messages.filter(row=>row.role==="toolResult").at(-1)!;
        expect(JSON.parse((result.content[0] as {text:string}).text)).toMatchObject({id:cancellationId,closed:true});
        return fauxAssistantMessage("这项已停止。");
      }]);
      await send("旧格式不用再关注了。","这项已停止。");
      expect(inputs.discovery.pending()).toBe(0);
      const calls=faux.state.callCount;
      vi.setSystemTime(before+3_600_000);fixture.resume?.();
      await new Promise(resolve=>setTimeout(resolve,30));
      expect(faux.state.callCount).toBe(calls);
      expect(inputs.followUps.list()).toEqual([]);
    }finally{
      await fixture.pause?.(true);fixture.handlers.clear();fixture.resume=undefined;fixture.pause=undefined;
      vi.useRealTimers();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("does not start a second background model while an overdue personalization or discovery request is still in flight",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-background-contention-")),owner=randomUUID();
    const entered=gate(),release=gate();
    const before=new Date(2026,11,18,2,45).getTime();
    let memory:MemoryService|undefined;
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(before);
    try{
      const oldCollector=vi.fn(async()=>fauxAssistantMessage("不应触发旧整理。"));
      const f=await openTopicFixture(home,undefined,oldCollector,undefined,owner,undefined,undefined,undefined,true,
        {memory:true,"memory-maintenance":true,"automatic-discovery":true,"follow-up":true,web:true});
      const {ipc,faux,inputs}=f;memory=f.memory;
      const note={title:"公开兼容性",condition:"发布说明书面确认支持。",baseline:"当前待核对。",decision:"据此选择格式。",scenario:"用户比较两种格式。"};
      const queued="两个方向分别留了线索。";
      const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
      faux.setResponses([
        call("record_memory_candidate",{scene:"讨论检查流程",action:"改用固定样本",response:"用户确认长期使用",reason:"以后发版仍适用"}),
        call("record_follow_up_signal",note),fauxAssistantMessage(queued),
      ]);
      await ipc("send",{text:"后续固定用样本验收，也在等兼容公告来选格式。"});
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe(queued));
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false));
      const seen:string[]=[];
      const respond: FauxResponseFactory=async ctx=>{
        const message=ctx.messages.filter(row=>row.role==="user").at(-1)!;
        const payload=JSON.parse(typeof message.content==="string"?message.content:(message.content[0] as {text:string}).text);
        const recall=Array.isArray(payload.evidence);
        seen.push(recall?"memory":"discovery");
        if(seen.length===1){entered.release();await release.ready;}
        if(recall){
          return fauxAssistantMessage(JSON.stringify({changes:[{action:"add",candidate:payload.evidence[0].id,text:"发版回归固定使用样本验收。"}]}));
        }
        const {scenario:_scenario,...question}=note;
        return fauxAssistantMessage(JSON.stringify({decisions:[{id:payload.candidates[0].id,action:"adopt",
          question:{...question,sources:[],firstCheckInHours:1}}]}));
      };
      faux.setResponses([respond,respond]);
      await fixture.pause?.(false);
      vi.setSystemTime(before+75*60_000);fixture.resume?.();
      await Promise.race([entered.ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error("未启动待处理批次")),3000))]);
      await new Promise(resolve=>setTimeout(resolve,30));
      expect(seen).toHaveLength(1);
      release.release();
      await vi.waitFor(()=>expect(inputs.followUps.list()).toHaveLength(1));
      await vi.waitFor(()=>expect(memory!.readDocument("bot").content).toContain("发版回归固定使用样本验收。"));
      expect([...seen].sort()).toEqual(["discovery","memory"]);
      expect(oldCollector).not.toHaveBeenCalled();
    }finally{
      release.release();await fixture.pause?.(true);await memory?.close();fixture.handlers.clear();fixture.resume=undefined;fixture.pause=undefined;
      vi.useRealTimers();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  },10_000);

  it("physically removes disabled tools on the very next ordinary and voice Pi requests",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-disabled-catalog-")),owner=randomUUID();
    const features={memory:true,"memory-maintenance":true,"automatic-discovery":true,"follow-up":true,schedule:true,web:true};
    const oldCollector=vi.fn(async()=>fauxAssistantMessage("旧整理不能被调用。"));
    const schedules=new ScheduledTasks({file:path.join(home,"schedules.sqlite"),notify(){},changed(){},
      workspace(){throw new Error("catalog test never executes a task");},
      execute(){throw new Error("catalog test never executes a task");}});
    let memory:MemoryService|undefined;
    try{
      const f=await openTopicFixture(home,schedules,oldCollector,undefined,owner,undefined,undefined,undefined,true,features);
      const {ipc,faux}=f;memory=f.memory;
      const manual=["memory","write_memory"],schedule=["create_scheduled_task","read_scheduled_tasks","update_scheduled_task","mark_important_update"];
      const all=[...manual,...schedule,"record_memory_candidate","record_growth_signal","record_follow_up_signal","mintbot_follow_up","note_follow_up"];
      const setGrowth=async(growing:boolean)=>{
        const {settings,revision}=await ipc("persona-settings") as InteractionSnapshot;
        await ipc("save-persona-settings",{action:"save",revision,settings:{...settings,characters:{
          maid:{enabled:false,mode:"simple",traits:[],notes:{},growing},
        }}});
      };
      await setGrowth(true);
      const respond=(label:string,expected:string[]):FauxResponseFactory=>ctx=>{
        const tools=getCurrentTools(ctx.messages).map(tool=>tool.name).filter(name=>all.includes(name)).sort();
        expect(tools).toEqual([...expected].sort());
        return fauxAssistantMessage(label);
      };
      const send=async(label:string,expected:string[])=>{
        faux.setResponses([respond(label,expected)]);
        await ipc("send",{text:"核对工具目录 "+label});
        await vi.waitFor(async()=>{
          const view=await ipc("view") as MintBotView;
          expect(view.busy).toBe(false);expect(view.messages.at(-1)?.text).toBe(label);
        });
      };
      await send("全部开启",all);
      features["memory-maintenance"]=false;features["automatic-discovery"]=false;
      await send("仅关闭两个自动收集",all.filter(name=>!["record_memory_candidate","record_follow_up_signal"].includes(name)));
      features.memory=false;features["follow-up"]=false;features.schedule=false;await setGrowth(false);
      await send("全部关闭",[]);
      const id=randomUUID(),requestId=randomUUID(),generation=fixtureGeneration;
      await ipc("voice-alpha-history",{kind:"store",record:{generation,id,completed:false,fragments:[]}});
      await ipc("voice-alpha-mode",{generation,id,event:"started"});
      faux.setResponses([respond("通话也没有关闭的工具",[])]);
      const text="通话中核对已经关闭的工具。",fragment={id:"voice-current",role:"user",text,start:5,end:40};
      expect(await ipc("send",{text,requestId,voiceHandoff:{callId:id,fragments:[fragment],refs:[fragment.id]},boundary:{generation,sequence:0}})).toBe("accepted");
      await expect(ipc("voice-alpha-reply",{generation,requestId,waitMs:4000})).resolves.toMatchObject({text:"通话也没有关闭的工具",relay:true});
      expect(oldCollector).not.toHaveBeenCalled();
    }finally{
      await fixture.pause?.(true);await memory?.close();schedules.close();fixture.handlers.clear();fixture.resume=undefined;fixture.pause=undefined;
      vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("retains queued private candidates across ordinary editor saves and withdraws them on explicit forget",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-memory-forget-fence-")),owner=randomUUID();
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date(2026,11,18,2,30).getTime());
    let memory:MemoryService|undefined;
    try{
      const f=await openTopicFixture(home,undefined,async()=>{throw new Error("No background calls before 03:00");},
        undefined,owner,undefined,undefined,undefined,false,{memory:true,"memory-maintenance":true});
      const {ipc,faux,base}=f;
      memory=f.memory!;
      const {candidateFile}=await import("../mibo-candidates");
      const pending=()=>JSON.parse(readFileSync(path.join(base,candidateFile("memory")),"utf8")).pending;
      const send=async(text:string,reply:string)=>{
        expect(await ipc("send",{text})).toBe("accepted");
        await vi.waitFor(async()=>expect(await ipc("view")).toMatchObject({busy:false,messages:expect.arrayContaining([expect.objectContaining({text:reply})])}));
      };
      const fixed={action:"核对范围",response:"用户明确确认",reason:"会用于以后的工作"};
      memory.saveDocument("一条要保留的原文。\n\n另一条临时要删除的原文。",memory.readDocument("bot").hash,"bot");
      faux.setResponses([fauxAssistantMessage([
        fauxToolCall("record_memory_candidate",{...fixed,scene:"甲场景"},{id:"candidate-a"}),
        fauxToolCall("record_memory_candidate",{...fixed,scene:"乙场景"},{id:"candidate-b"}),
      ],{stopReason:"toolUse"}),fauxAssistantMessage("记录好候选了。")]);
      await send("确认两种工作做法能够长期复用。","记录好候选了。");
      expect(pending()).toHaveLength(2);
      const doc=memory.readDocument("bot");
      memory.saveDocument(doc.content.replace("要保留","需要保留"),doc.hash,"bot");
      expect(pending()).toHaveLength(2);
      expect(()=>memory!.saveDocument("别用过期版本",doc.hash,"bot")).toThrow("已更新");
      expect(pending()).toHaveLength(2);
      faux.setResponses([fauxAssistantMessage(fauxToolCall("write_memory",{
        mode:"replace",revision:memory.readDocument("bot").hash,before:"另一条临时要删除的原文。",after:"",
      },{id:"explicit-forget"}),{stopReason:"toolUse"}),ctx=>{
        expect(ctx.messages.at(-1)).toMatchObject({role:"toolResult",isError:false,toolCallId:"explicit-forget"});
        return fauxAssistantMessage("已忘掉这一条。");
      }]);
      await send("忘掉另一条临时原文。","已忘掉这一条。");
      expect(pending()).toHaveLength(0);
      expect(memory.readDocument("bot").content).toBe("一条需要保留的原文。\n\n");
    }finally{
      await fixture.pause?.(true);fixture.pause=undefined;await memory?.close();fixture.handlers.clear();
      vi.useRealTimers();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("preserves long user messages and assistant replies through the private chat and Pi journal",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-long-body-"));
    try{
      const {ipc,faux}=await openTopicFixture(home);
      const text="开头"+"材料".repeat(13000)+"中间要求🌙"+"资料".repeat(3000)+"最后一行";
      const reply="答复"+"完整".repeat(14000)+"末尾结论";
      let received=false;
      faux.setResponses([ctx=>{
        received=JSON.stringify(ctx.messages).includes(text);
        return fauxAssistantMessage(reply);
      }]);
      expect(await ipc("send",{text})).toBe("accepted");
      await vi.waitFor(async()=>{
        const view=await ipc("view") as MintBotView;
        expect(view.busy).toBe(false);
        expect(view.messages.some(m=>m.role==="user"&&m.text===text)).toBe(true);
        expect(view.messages.at(-1)?.text===reply).toBe(true);
      },{timeout:5000});
      expect(received).toBe(true);
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("keeps authorized name and watch positions across host reconstruction and appends only fresh watch evidence",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-slot-wire-"));
    const directory=path.join(home,"mintbot"),file=botSessionFile(directory,fixtureGeneration);
    mkdirSync(directory);vi.stubEnv("EASYMINT_HOME",home);vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
    const signal=new AbortController().signal;
    try{
      const {botSessionFactory}=await import("../mintbot-session");
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"mibo-slot-wire",models:[{id:"fixture",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
      fixture.models=runtime;fixture.model=faux.getModel();
      const host={base:home,generation:fixtureGeneration,active:()=>true,cycle:()=>0};
      const create=()=>botSessionFactory(host,{getSettings:()=>({})} as Parameters<typeof botSessionFactory>[1],directory,file,
        ()=>({name:"MiBo",style:"maid"}),()=>true).openAgent;
      const {mintBotProfileStore}=await import('../mintbot-profile');
      const profile=mintBotProfileStore(directory).interaction;
      const settings=profile.get();
      profile.save({action:"save",revision:settings.revision,settings:{...settings.settings,privateName:"NAME_FIXTURE"}});
      const watches=new MintBotInputs(directory,fixtureGeneration).followUps;
      const topic=randomUUID(),url="https://example.test/fixture";
      const item=watches.add({title:"版本",condition:"更新",sources:[url]},{requestId:"input",operation:"test"},topic);
      const check=(at:number,summary:string)=>watches.finishCheck(watches.claimCheck(at)!,{kind:"unchanged",summary,evidence:[{url,excerpt:summary}]},at);
      check(item.nextAt!,"NOTE_OLD");
      let open=create(),previous:unknown[]=[];
      for(let i=0;i<5;i++){
        if(i===1)open=create();
        if(i===2)check(watches.nextCheckAt()!,"NOTE_NEW");
        if(i===4)watches.manage(item.id,undefined,"delete");
        const saved=mintBotProfileStore(directory).interaction;
        const followUpContext=watches.relatedContext(topic,Infinity);
        let packet:Parameters<FauxResponseFactory>[0]|undefined;
        faux.setResponses([ctx=>{packet=ctx;return fauxAssistantMessage("reply_"+i);}]);
        const session=await open({systemPrompt:"stable",file,customTools:[],foregroundPolicy:{signal,voiceRows:[],followUpContext,
          privateAddress:()=>saved.privateAddress(),addressRevision:saved.addressRevision()}});
        try{await session.prompt("question_"+i);}finally{session.dispose();}
        const {messages}=await wireRequest(packet!);
        const body=JSON.stringify(messages);
        expect(body.match(/NAME_FIXTURE/g)).toHaveLength(1);
        expect(body.match(/NOTE_OLD/g)??[]).toHaveLength(i===4?0:1);
        expect(body.match(/NOTE_NEW/g)??[]).toHaveLength(i>=2&&i<4?1:0);
        if(i<4)expect(messages.slice(0,previous.length)).toEqual(previous);
        previous=messages;
      }
      expect(readFileSync(file,"utf8")).not.toMatch(/NAME_FIXTURE|NOTE_OLD|NOTE_NEW/);
    }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("syncs independent MiBo image settings to the next private provider request in an existing journal",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-image-wire-"));
    const owner=randomUUID(),instanceId=randomUUID();
    let online!:ChannelOptions;
    const channels=new MiBoChannelManager(home,instanceId,[{
      id:"qq",name:"QQ",description:"",fields:[],
      async start(options){
        online=options;options.status("connected");
        await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
      }
    }],async()=>null,async()=>({}),()=>{},()=>fixture.wakeConnections?.());
    try{
      vi.stubEnv("EASYMINT_HOME",home);
      const {Store}=await import("../store");
      const {miBoImageSettings}=await import("../mibo-image-settings");
      const store=new Store(home);
      const config=miBoImageSettings(store,false);
      const {ipc,faux}=await openTopicFixture(home,undefined,undefined,undefined,owner,randomUUID(),channels,undefined,false,{},config.current);
      const seen:Parameters<FauxResponseFactory>[0][]=[];
      const send=async(text:string)=>{
        faux.setResponses([ctx=>{seen.push(ctx);return fauxAssistantMessage("done "+text);}]);
        await ipc("send",{text});
        await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toContain("done "+text),{timeout:4000});
      };
      await send("before");
      await config.save({source:"own",enabled:true},()=>true);
      const endpoint={id:"em-image-test",model:"gpt-image-2.6-sunburst",protocol:"openai",name:"test",apiKey:"fixture-only",baseUrl:"https://fixture.invalid/v1"};
      await config.save({base:(await config.read()).nativeAi,changes:{customImages:[endpoint],imageModel:{provider:endpoint.id,model:endpoint.model}}},()=>true);
      expect((await config.read()).enabled).toBe(true);
      expect(config.current()).toBeDefined();
      const discover=async()=>{
        const before=seen.length;
        faux.setResponses([ctx=>{
          seen.push(ctx);
          return fauxAssistantMessage(fauxToolCall("tool_search",{query:"generate_image list_image_models",limit:2},{id:randomUUID()}),{stopReason:"toolUse"});
        },ctx=>{seen.push(ctx);return fauxAssistantMessage("已查可用图片工具")}]);
        await ipc("send",{text:"帮我画一张图"});
        await vi.waitFor(()=>expect(seen.length).toBe(before+2),{timeout:5000});
        await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).busy).toBe(false),{timeout:5000});
      };
      await discover();
      await send("能做一张壁纸吗");
      await config.save({source:"own",enabled:false},()=>true);
      await send("after");
      await config.save({source:"own",enabled:true},()=>true);
      await discover();
      channels.save({instanceId,id:"qq",revision:0,enabled:true,ownerSenderId:"alice",values:{}},{clientId:owner,canManage:()=>true});
      channels.start();
      const reply=vi.fn(async()=>{});
      faux.setResponses([ctx=>{
        seen.push(ctx);
        return fauxAssistantMessage(fauxToolCall("mibo_channel_reply",{action:"reply",text:"已收到"}),{stopReason:"toolUse"});
      }]);
      await online.receive({direct:true,externalId:"dm",peerId:"users:alice",senderId:"alice",text:"私聊",route:"fixture",reply});
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledOnce());
      await send("回到桌面");
      for(const mid of [true,false]){
        const requests=await Promise.all(seen.map(ctx=>wireRequest(ctx,mid)));
        for(const name of ["generate_image","list_image_models"]){
          expect(requests.map(r=>JSON.stringify(r.tools).includes('"'+name+'"'))).toEqual([false,false,true,true,false,false,true,true,true]);
        }
      }
    }finally{await channels.close();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },20000);
}
