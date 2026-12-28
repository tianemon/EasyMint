import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { MiBoChannelManager } from "../mibo-channels/manager";
import type { ChannelOptions } from "../mibo-channels/types";
import { MintBotInputs } from "../mintbot-inputs";
import { botSessionFile } from "../mintbot-generation";
import type { MintBotView } from "../../../shared/mintbot";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerCompaction({ fixtureGeneration, fixture, fixtureIpc, gate, openTopicFixture, fillForegroundBudget }: HostFixture) {
  it("commits the 15th checkpoint through the host and keeps all earlier replies accessible from history-page",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-host-volume-"));
    const base=path.join(home,"mintbot");
    mkdirSync(base);
    const file=botSessionFile(base,fixtureGeneration);
    const {MintBotVolumes}=await import("../mintbot-volumes");
    const {botDirectory}=await import("../mintbot-generation");
    const {mintBotProfileStore}=await import("../mintbot-profile");
    const old=Date.now()-172_800_000;
    vi.useFakeTimers({toFake:["Date"]});
    try {
      vi.setSystemTime(old);
      const source=SessionManager.create(base,base);
      source.setSessionFile(file);
      const inputs=new MintBotInputs(base,fixtureGeneration);
      let first="";
      for(let i=0;i<37;i++) {
        vi.setSystemTime(old+i*10);
        const id=randomUUID();
        inputs.accept({id,text:"question "+i,files:[]});
        inputs.claimNext();
        source.appendCustomEntry("mintbot-input",id);
        const user=source.appendMessage({role:"user",content:"question "+i,timestamp:Date.now()});
        vi.setSystemTime(old+i*10+1);
        source.appendMessage(fauxAssistantMessage("answer "+i));
        source.appendCustomEntry("mintbot-input-end",id);
        inputs.finish(id,"done");
        if (i===0) new MintBotVolumes(base,fixtureGeneration,()=>true,async()=>{}).adopt(source);
        if(i<14) source.appendCompaction("existing summary "+i,user,55_000);
        first ||=user;
      }
      const projectedLeaf=source.buildSessionProjection().entries.filter(e=>e.messages.length).at(-1)!.sourceEntry.id;
      source.appendCustomEntry("mintbot-budget",{model:"mibo-topic-fixture/local",window:64000,projectedLeaf,tokens:52_000});
      mintBotProfileStore(base).updateProfile({contextCompactionThresholdTokens:300_000});
      vi.setSystemTime(old+172_800_000);
      const {ipc,faux}=await openTopicFixture(home);
      const highLevel=vi.spyOn(AgentSession.prototype,"compact");
      try {
        faux.setResponses([fauxAssistantMessage("host checkpoint 15"),fauxAssistantMessage("after swap")]);
        await vi.waitFor(()=>expect(existsSync(path.join(botDirectory(base,fixtureGeneration),"previous.pi"))).toBe(true),{timeout:3500});
        expect(faux.state.callCount).toBe(1);
        expect(highLevel).not.toHaveBeenCalled();
        const active=SessionManager.open(file,base);
        expect(active.getBranch().filter(e=>e.type==="compaction")).toMatchObject([{summary:"host checkpoint 15"}]);
        expect(active.getEntry(first)).toBeUndefined();
        expect((await ipc("view"))).toMatchObject({busy:false});
        const page=await ipc("history-page",{limit:80}) as MintBotView;
        expect(page.messages.map(m=>m.text)).toEqual(Array.from({length:37},(_,i)=>["question "+i,"answer "+i]).flat());
        await ipc("send",{text:"continue after swap"});
        await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("after swap"));
        expect(faux.state.callCount).toBe(2);
      } finally {highLevel.mockRestore();}
    } finally {
      await fixture.pause?.(true);
      fixture.handlers.clear();vi.useRealTimers();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it.each([
    {window:1_000_000,configured:300_000,effective:300_000},
    {window:1_000_000,configured:500_000,effective:500_000},
    {window:64_000,configured:500_000,effective:51_200},
  ])("starts at the exact $effective token boundary (configured $configured) through send and the foreground usage sampler",async({window,configured,effective})=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-usage-boundary-"));
    let tokens=effective-1;
    const usage=vi.spyOn(AgentSession.prototype,"getContextUsage").mockImplementation(()=>({tokens,contextWindow:window,percent:100*tokens/window}));
    try {
      const {ipc,base,faux}=await openTopicFixture(home,undefined,undefined,undefined,randomUUID(),undefined,undefined,{window,enabled:true});
      const file=botSessionFile(base,fixtureGeneration);
      await ipc("save-profile",{preferences:{contextCompactionThresholdTokens:configured}});
      faux.setResponses(["one","two","three","checkpoint"].map(t=>fauxAssistantMessage(t)));
      for(const text of ["one","two","three"]) {
        if(text==="three") tokens=effective;
        await ipc("send",{text:"ask "+text});
        await vi.waitFor(async()=>{
          const view=await ipc("view") as MintBotView;
          expect(view.busy).toBe(false);
          expect(view.messages.at(-1)?.text).toBe(text);
        });
        const sample=SessionManager.open(file,base).getBranch().filter(e=>e.type==="custom"&&e.customType==="mintbot-budget").at(-1);
        expect(sample).toMatchObject({data:{tokens,window}});
        if(text==="two") expect(faux.state.callCount).toBe(2);
      }
      await vi.waitFor(()=>expect(SessionManager.open(file,base).getBranch().filter(e=>e.type==="compaction"))
        .toMatchObject([{summary:"checkpoint",tokensBefore:effective}]));
      expect(faux.state.callCount).toBe(4);
    } finally {
      await fixture.pause?.(true);usage.mockRestore();fixture.handlers.clear();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("sends past the early compaction threshold with actual faux-provider usage and then compacts",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-elastic-window-"));
    try{
      const f=await openTopicFixture(home,undefined,undefined,undefined,randomUUID(),undefined,undefined,{window:64_000,enabled:true});
      const {tokens,turns,branch,samples}=await fillForegroundBudget(f,50_450);
      const early=51_200, hard=64_000-800;
      expect(tokens).toBeLessThan(early);
      const text="Crossing material for the comparison: "+"case B synthetic line\n".repeat(800).trimEnd();
      expect(Math.ceil(text.length/4)).toBeLessThan(early);
      const {estimateTokens}=await import("@earendil-works/pi-coding-agent");
      const {projectionMeasure}=await import("../mintbot-compaction");
      const measure=await projectionMeasure(estimateTokens);
      let actual=0;
      const reply="The crossing request got an ordinary answer.",summary="Background checkpoint preserves the older facts.",requestId=randomUUID();
      f.faux.setResponses([ctx=>{actual=measure(ctx.messages);return fauxAssistantMessage(reply);},fauxAssistantMessage(summary)]);
      expect(await f.ipc("send",{text,requestId})).toBe("accepted");
      await vi.waitFor(async()=>{
        const view=await f.ipc("view") as MintBotView;
        expect(view.messages.filter(m=>m.replyToRequestId===requestId),view.messages.find(m=>m.requestId===requestId)?.issue)
          .toMatchObject([{text:reply}]);
        expect(branch().filter(entry=>entry.type==="compaction")).toMatchObject([{summary}]);
      }, { timeout: 5000 });
      expect(actual).toBeGreaterThan(early);
      expect(actual).toBeLessThan(hard);
      expect(samples().at(-1)?.tokens).toBeGreaterThan(early);
      expect(f.faux.state.callCount).toBe(turns+2);
    }finally{
      await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  },20_000);

  it("launches a summary with another turn queued and applies it before the next queued turn opens",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-queued-compaction-")),owner=randomUUID(),peer=randomUUID();
    const firstStarted=gate(),finishFirst=gate(),finishQueued=gate(),finishSummary=gate(),summaryReturned=gate(),blocked=gate(),finishBlocked=gate();
    const ids:string[]=Array.from({length:4},()=>randomUUID());
    const window=64_000,early=51_200;
    let tokens=early-1;
    const usage=vi.spyOn(AgentSession.prototype,"getContextUsage").mockImplementation(()=>({tokens,contextWindow:window,percent:100*tokens/window}));
    const texts=["This completed turn qualifies for compaction.",
      "Can I get the queued answer while history is being summarized?", "Keep this reply open while the summary finishes.",
      "Continue from the previous replies."];
    const replies=["The crossing request got an ordinary answer.", "The queued reply finished independently.",
      "The in-flight work finished.", "The checkpoint was visible on the next turn."];
    const summary="Background checkpoint preserves the older facts.";
    const pi=await import("../pi-sdk");
    const sdkSummary=await pi.getPiSummaryGenerator();
    const generator=vi.spyOn(pi,"getPiSummaryGenerator").mockResolvedValue(async(...args)=>{
      const result=await sdkSummary(...args);
      summaryReturned.release();
      return result;
    });
    try{
      const f=await openTopicFixture(home,undefined,undefined,undefined,owner,peer,undefined,{window,enabled:true});
      const peerIpc=fixtureIpc(peer);
      const branch=()=>SessionManager.open(botSessionFile(f.base,fixtureGeneration),f.base).getBranch();
      f.faux.setResponses([fauxAssistantMessage("Older answer retained in history.")]);
      expect(await f.ipc("send",{text:"Older question to summarize."})).toBe("accepted");
      await vi.waitFor(async()=>{
        const view=await f.ipc("view") as MintBotView;
        expect(view.busy).toBe(false);
        expect(view.messages.at(-1)?.text).toContain("Older answer retained in history.");
      });
      const sent:number[]=[];
      let summaryCalls=0,afterCheckpoint="";
      const respond:FauxResponseFactory=async ctx=>{
        const content=ctx.messages.at(-1)?.content;
        const text=typeof content==="string"?content:(content??[]).map(block=>block.type==="text"?block.text:"").join("");
        if(text.startsWith("<conversation>\n")){
          summaryCalls++;
          await finishSummary.ready;
          return fauxAssistantMessage(summary);
        }
        const index=texts.indexOf(text);
        if(index<0)throw new Error("Unexpected foreground fixture input");
        sent.push(index);
        if(index===0){
          firstStarted.release();
          await finishFirst.ready;
        }else if(index===1){
          await finishQueued.ready;
        }else if(index===2){
          blocked.release();
          await finishBlocked.ready;
        }else if(index===3){
          afterCheckpoint=JSON.stringify(ctx.messages);
        }
        return fauxAssistantMessage(replies[index]);
      };
      // The scheduler can dispatch foreground and summary in either order.
      f.faux.setResponses(Array.from({length:5},()=>respond));
      expect(await f.ipc("send",{requestId:ids[0],text:texts[0]})).toBe("accepted");
      await firstStarted.ready;
      expect(await peerIpc("send",{requestId:ids[1],text:texts[1]})).toBe("accepted");
      expect((await f.ipc("view") as MintBotView).queuedRequestIds).toEqual([ids[1]]);
      expect(summaryCalls).toBe(0);
      tokens=early;
      finishFirst.release();
      const replyVisible=async(index:number)=>expect((await f.ipc("view") as MintBotView).messages
        .filter(m=>m.replyToRequestId===ids[index])).toMatchObject([{text:replies[index]}]);
      await vi.waitFor(()=>{
        expect(summaryCalls).toBe(1);
        expect(sent).toEqual([0,1]);
      });
      finishQueued.release();
      await vi.waitFor(async()=>{await replyVisible(0);await replyVisible(1);});
      expect(branch().some(entry=>entry.type==="compaction")).toBe(false);

      expect(await f.ipc("send",{requestId:ids[2],text:texts[2]})).toBe("accepted");
      await blocked.ready;
      expect(await peerIpc("send",{requestId:ids[3],text:texts[3]})).toBe("accepted");
      expect((await f.ipc("view") as MintBotView).queuedRequestIds).toEqual([ids[3]]);
      finishSummary.release();
      await summaryReturned.ready;
      await new Promise<void>(resolve=>setImmediate(resolve));
      expect(branch().some(entry=>entry.type==="compaction")).toBe(false);
      expect(sent).toEqual([0,1,2]);
      finishBlocked.release();
      await vi.waitFor(async()=>{
        await replyVisible(2);
        await replyVisible(3);
        expect((await f.ipc("view") as MintBotView).busy).toBe(false);
      });
      expect(sent).toEqual([0,1,2,3]);
      expect(summaryCalls).toBe(1);
      expect(f.faux.state.callCount).toBe(6);
      expect(branch().filter(entry=>entry.type==="compaction")).toMatchObject([{summary}]);
      expect(branch().flatMap(entry=>entry.type==="custom"&&entry.customType==="mintbot-input"&&ids.includes(String(entry.data))?[entry.data]:[])).toEqual(ids);
      for(const text of [summary,...texts,...replies.slice(0,3)])expect(afterCheckpoint).toContain(JSON.stringify(text).slice(1,-1));
      expect(afterCheckpoint).not.toContain("Older answer retained in history.");
      const history=await f.ipc("history-page",{limit:50}) as MintBotView;
      expect(history.messages.some(m=>m.text.startsWith("Older answer retained in history."))).toBe(true);
    }finally{
      finishFirst.release();finishQueued.release();finishSummary.release();finishBlocked.release();
      await fixture.pause?.(true);generator.mockRestore();usage.mockRestore();fixture.handlers.clear();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  },18_000);

  it("lets Pi compact and retry on provider overflow with idle compaction disabled",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-hard-window-"));
    try{
      const f=await openTopicFixture(home,undefined,undefined,undefined,randomUUID(),undefined,undefined,{window:64_000,enabled:false});
      const {voiceHistory}=await import("../mintbot-voice-history");
      const voiceId=randomUUID();
      voiceHistory(f.base,fixtureGeneration).append({id:voiceId,generation:fixtureGeneration,completed:true,complete:true,
        mediaStarted:Date.now()-5000,fragments:[{id:"voice-before-overflow",role:"assistant",start:0,end:22,text:"VOICE_BEFORE_OVERFLOW"}]});
      await new Promise(resolve=>setTimeout(resolve,5));
      const {tokens,turns}=await fillForegroundBudget(f,61_000);
      expect(tokens).toBeLessThan(63_200);
      const requestId=randomUUID(),text="Another synthetic document:\n"+"context pressure example\n".repeat(800).trimEnd();
      const {estimateTokens}=await import("@earendil-works/pi-coding-agent");
      const {projectionMeasure}=await import("../mintbot-compaction");
      const projected=SessionManager.open(botSessionFile(f.base,fixtureGeneration),f.base).buildSessionProjection().messages;
      const measured=(await projectionMeasure(estimateTokens))(projected);
      expect(measured+estimateTokens({role:"user",content:text,timestamp:Date.now()})).toBeGreaterThan(64_000);
      const attempts:string[]=[],summaries:string[]=[];
      f.faux.setResponses([ctx=>{
        attempts.push(JSON.stringify(ctx.messages));
        return fauxAssistantMessage("",{stopReason:"error",errorMessage:"Your input exceeds the context window of this model"});
      },...Array.from({length:4},()=> (ctx:Parameters<FauxResponseFactory>[0])=>{
        const value=JSON.stringify(ctx.messages);
        if(value.includes("context summarization assistant")) {summaries.push(value);return fauxAssistantMessage("older exchanges summarized");}
        attempts.push(value);return fauxAssistantMessage("recovered reply");
      })]);
      expect(await f.ipc("send",{requestId,text})).toBe("accepted");
      await vi.waitFor(async()=>expect((await f.ipc("view") as MintBotView).busy).toBe(false),{timeout:6000});
      const view=await f.ipc("view") as MintBotView;
      expect(attempts.map(a=>a.includes("Another synthetic document"))).toEqual([true,true]);
      expect(attempts[1]).toContain("older exchanges summarized");
      expect(attempts[0]?.match(/VOICE_BEFORE_OVERFLOW/g)).toHaveLength(1);
      expect(summaries.join("").match(/VOICE_BEFORE_OVERFLOW/g)).toHaveLength(1);
      expect(attempts[1]).not.toContain("VOICE_BEFORE_OVERFLOW");
      expect(view.messages.filter(m=>m.replyToRequestId===requestId).map(m=>m.text)).toEqual(["recovered reply"]);
      expect(f.faux.state.callCount).toBeGreaterThanOrEqual(turns+3);
    }finally{
      await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  },20_000);

  it.each(["setting","capability","resume"])("rechecks a lowered threshold without another chat after late cancellation (%s)",async(reason)=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-cancel-race-"));
    const blocked=gate(),release=gate();
    const maintenance={window:1_000_000,enabled:true};
    const usage=vi.spyOn(AgentSession.prototype,"getContextUsage").mockReturnValue({tokens:400_000,contextWindow:maintenance.window,percent:40});
    let signal:AbortSignal|undefined;
    try {
      const {ipc,base,faux}=await openTopicFixture(home,undefined,undefined,undefined,randomUUID(),undefined,undefined,maintenance);
      const file=botSessionFile(base,fixtureGeneration);
      faux.setResponses([fauxAssistantMessage("one"),fauxAssistantMessage("two"), async(_c,options)=>{
        signal=options?.signal;blocked.release();await release.ready;return fauxAssistantMessage("discard cancelled");
      },fauxAssistantMessage("latest setting")]);
      for(const text of ["one","two"]) {
        await ipc("send",{text:"ask "+text});
        await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe(text));
      }
      expect(faux.state.callCount).toBe(2);
      await ipc("save-profile",{preferences:{contextCompactionThresholdTokens:380_000}});
      await blocked.ready;
      if(reason==="setting") await ipc("save-profile",{preferences:{contextCompactionThresholdTokens:300_000}});
      else if(reason==="capability") {
        maintenance.enabled=false;fixture.capabilityChanged!();
        maintenance.enabled=true;fixture.capabilityChanged!();
      } else {await fixture.pause!(false);fixture.resume!();}
      await new Promise<void>(r=>setImmediate(()=>setImmediate(r)));
      expect(signal?.aborted).toBe(true);
      expect(faux.state.callCount).toBe(3);
      release.release();
      await vi.waitFor(()=>expect(SessionManager.open(file,base).getBranch().filter(e=>e.type==="compaction"))
        .toMatchObject([{summary:"latest setting",tokensBefore:400_000}]));
      expect(faux.state.callCount).toBe(4);
    } finally {
      release.release();await fixture.pause?.(true);usage.mockRestore();fixture.handlers.clear();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("compacts a trusted private-only exchange at its zero-message ownership marker without surfacing it in desktop history",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-private-boundary-"));
    const instanceId=randomUUID(),manager=randomUUID();
    let online!:ChannelOptions;
    const channels=new MiBoChannelManager(home,instanceId,[{
      id:"qq",name:"QQ",description:"",fields:[],
      async start(options) {
        online=options;options.status("connected");
        await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
      },
    }],async()=>{throw new Error("unexpected isolated model");},async()=>({}),()=>{},()=>fixture.wakeConnections?.());
    const usage=vi.spyOn(AgentSession.prototype,"getContextUsage").mockReturnValue({tokens:500_000,contextWindow:1_000_000,percent:50});
    try {
      const {ipc,faux,base}=await openTopicFixture(home,undefined,undefined,undefined,manager,undefined,channels,{window:1_000_000,enabled:true});
      const file=botSessionFile(base,fixtureGeneration);
      faux.setResponses([fauxAssistantMessage("private first"),fauxAssistantMessage("private second"),fauxAssistantMessage("private summary")]);
      channels.save({instanceId,id:"qq",revision:0,enabled:true,allowedSenders:["alice"],ownerSenderId:"alice",values:{}},
        {clientId:manager,canManage:()=>true});
      channels.start();
      for(const text of ["first","second"]) {
        const reply=vi.fn(async()=>{});
        await online.receive({direct:true,externalId:text,peerId:"users:alice",senderId:"alice",text:"private "+text,route:"opaque",reply});
        await vi.waitFor(()=>expect(reply).toHaveBeenCalledExactlyOnceWith("private "+text,expect.any(AbortSignal)));
      }
      await vi.waitFor(()=>expect(SessionManager.open(file,base).getBranch().some(row=>row.type==="compaction")).toBe(true));
      expect(faux.state.callCount).toBe(3);
      const journal=SessionManager.open(file,base);
      const {messages,entries}=journal.buildSessionProjection();
      expect(messages.find(m=>m.role==="compactionSummary")).toMatchObject({role:"compactionSummary",summary:"private summary"});
      expect(JSON.stringify(messages)).toContain("private second");
      expect(entries[1]).toMatchObject({messages:[],sourceEntry:{type:"custom",customType:"mintbot-channel-start"}});
      expect(entries.some(e=>e.sourceEntry.type==="custom"&&e.sourceEntry.customType==="mintbot-channel-end")).toBe(true);
      expect((await ipc("history-page",{limit:10}) as MintBotView).messages).toEqual([]);
      expect((await ipc("view") as MintBotView).messages).toEqual([]);
    } finally {
      await channels.close();await fixture.pause?.(true);usage.mockRestore();fixture.handlers.clear();vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("rebuilds the active character across compression, amendments and opt-out without using the summary as settings",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-character-"));
    try {
      const {newCharacter}=await import("../../../shared/mibo-character");
      const {ipc,faux,base}=await openTopicFixture(home,undefined,undefined,undefined,randomUUID());
      const archive=(await import("../mibo-persona")).interactionStore(base);
      const legacy=archive.get();
      archive.save({revision:legacy.revision,action:"save",settings:{...legacy.settings,characters:{
        teacher:{...newCharacter(),mode:"detailed",enabled:true,notes:{speech:"课堂暗号"}},
      }}});
      const configure=async(enabled:boolean)=>{
        const {settings,revision}=await ipc("persona-settings") as import("../../../shared/mibo-persona").InteractionSnapshot;
        await ipc("save-persona-settings",{revision,action:"save",settings:{...settings,characters:{
          maid:{...newCharacter(),mode:"detailed",enabled,growing:enabled,
            notes:{speech:"晚风暗号",relation:"不要护短，平等交流。",nature:"细心听完再回答。"},traits:["fond","direct","joy"]},
        }}});
      };
      const packets:{system:string;tools:string;messages:string}[]=[];
      const send=async(text:string)=>{
        const reply="收到第"+(packets.length+1)+"轮";
        faux.setResponses([context=>{
          packets.push({system:getSystemMessageText(getCurrentSystemMessage(context.messages)!),
            tools:JSON.stringify(getCurrentTools(context.messages)),messages:JSON.stringify(context.messages)});
          return fauxAssistantMessage(reply);
        }]);
        await expect(ipc("send",{text})).resolves.toBe("accepted");
        await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe(reply));
      };
      await configure(true);
      await send("我想在月亮上开一家书店，陪我想想。");
      const file=botSessionFile(base,fixtureGeneration);
      const old=SessionManager.open(file,base);
      old.appendCompaction("上次说到月球书店。",old.getBranch().at(-1)!.id,1500);
      await send("咱俩聊聊在月球开书店的点子吧。");
      expect(packets[1]!.messages).toContain("上次说到月球书店");
      for(const packet of packets){
        expect(packet.system.split("晚风暗号")).toHaveLength(2);
        expect(packet.system).toContain("看重：\n补充参考：创造乐趣");
        expect(packet.system).toContain("性格：\n细心听完再回答。");
        expect(packet.system).toContain("待人：\n不要护短，平等交流。\n补充参考：偏爱宠溺");
        expect(packet.system).toContain("说话：\n晚风暗号\n补充参考：直率");
        expect(packet.system).toContain("同一分项以用户自己填写的文字为准。「补充参考」只补足没写明的部分。");
        expect(packet.system).not.toContain("课堂暗号");
        expect(packet.tools).toContain('"record_growth_signal"');
      }
      await configure(false);
      await send("改一下，这次我是认真问值不值得做。");
      expect(packets[2]!.system).toContain("亲近不盲从");
      expect(packets[2]!.system).not.toMatch(/晚风暗号|偏爱宠溺|课堂暗号/u);
      expect(packets[2]!.tools).not.toContain('"record_growth_signal"');
      // Native-delta providers retain the original setting as history. The
      // resolved profile changes without rewriting that request or its evidence.
      expect(packets[2]!.messages).toContain("晚风暗号");
      expect(packets[2]!.messages).toContain("mibo_character");
      await ipc("save-appearance",{style:"teacher"});
      await send("现在呢？");
      const snapshot=await ipc("persona-settings") as import("../../../shared/mibo-persona").InteractionSnapshot;
      expect(snapshot.personalitySource).toBe("maid");
      expect(packets[3]!.system).toContain(snapshot.bases.teacher);
      expect(packets[3]!.system).not.toContain("课堂暗号");
      expect(packets[3]!.system).not.toContain("晚风暗号");
    } finally {
      await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });
}
