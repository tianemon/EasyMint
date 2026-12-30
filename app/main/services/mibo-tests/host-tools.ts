import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { MiBoChannelManager } from "../mibo-channels/manager";
import type { ChannelOptions } from "../mibo-channels/types";
import { MintBotHandoff } from "../mintbot-handoff";
import { MintBotInputs } from "../mintbot-inputs";
import { ScheduledTasks, type RunScheduledChat } from "../schedule/service";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerTools({ fixtureGeneration, fixture, gate, wireRequest, wireToolPrefix, toolNames, openTopicFixture, installFixturePackages }: HostFixture) {
  it("creates and contacts a general MiBo conversation, reads history, and schedules the returned ID",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-agent-rounds-")),owner=randomUUID();
   const {DialogueStore}=await import("../mibo-agents/store");
   let executor:RunScheduledChat;
   const schedules=new ScheduledTasks({file:path.join(home,"scheduler.sqlite"),owner:"mibo",notify(){},changed(){},workspace(){throw Error("no project")},execute(task,run){return executor(task,run)}});
   try{
    const features={dispatch:true,schedule:true,notes:true,journal:true};
    const {ipc,faux,inputs,base,runScheduled}=await openTopicFixture(home,schedules,undefined,undefined,owner,undefined,undefined,undefined,true,features);
    executor=runScheduled;
    const db=new DialogueStore(base,fixtureGeneration);
    const ask=async(text:string)=>{
      await ipc("send",{requestId:randomUUID(),text});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:4000});
    };
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    const observed:string[]=[];
    let child="";
    faux.setResponses([ctx=>{
      observed.push(...toolNames(ctx));return call("create_agent",{name:"窗边"});
    },ctx=>{
      const last=ctx.messages.at(-1);
      if(last?.role==="toolResult"&&last.content[0]?.type==="text")child=JSON.parse(last.content[0].text).sessionId;
      return fauxAssistantMessage("已建立空会话");
    }]);
    await ask("建一个新会话，先不用做事");
    expect(observed).toEqual(expect.arrayContaining(["create_agent","send_message","read_journal","tool_search"]));
    expect(observed).not.toContain("journal_propose");
    expect(child).toBeTruthy();expect(db.peer(child)?.name).toBe("窗边");
    expect(existsSync(db.journal(child))).toBe(false);
    const peerTools:string[]=[];
    const respond:FauxResponseFactory=ctx=>{
      const names=toolNames(ctx);
      const last=ctx.messages.at(-1);
      if(last?.role==="toolResult")return fauxAssistantMessage("消息已交给目标");
      peerTools.push(...names);
      return fauxAssistantMessage("第一份独立成果");
    };
    faux.setResponses([()=>call("send_message",{to:child,text:"请帮我检查版面",delivery:"prompt"}),respond,respond]);
    await ask("让窗边检查版面");
    await vi.waitFor(()=>expect(db.messages(child)[0]?.result).toBe("第一份独立成果"),{timeout:4000});
    expect(peerTools).toEqual(expect.arrayContaining(["send_message","create_agent","mibo_notes","mibo_todo","tool_search","create_scheduled_task"]));
    expect(peerTools).not.toContain("journal_propose");
    expect(db.messages(child)).toHaveLength(1);
    expect(existsSync(db.journal(child))).toBe(true);
    faux.setResponses([()=>call("create_scheduled_task",{title:"晚间检查",instructions:"请再看一次",kind:"agent",repeat:"daily",time:"22:00",timeZone:"Asia/Shanghai",target:{sessionId:child}}),()=>fauxAssistantMessage("收到")]);
    await ask("让窗边每天晚上十点继续看");
    const plan=schedules.list(fixtureGeneration)[0]?.task;
    expect(plan?.sessionTarget).toMatchObject({kind:"mintbot",agentSessionId:child});
    let saved=false;
    faux.setResponses([ctx=>{saved=JSON.stringify(ctx.messages).includes("第一份独立成果");return fauxAssistantMessage("持续跟进结果");}]);
    const done=await runScheduled(plan!,{id:randomUUID(),signal:new AbortController().signal,at:Date.now(),started:vi.fn()});
    expect(done.text).toBe("持续跟进结果");expect(saved).toBe(true);
    expect(db.messages(child)).toHaveLength(2);
    expect(db.messages(child)[1].source).toBe("schedule");
    for(const delivery of ["context","nextTurn"]){
      faux.setResponses([()=>call("send_message",{to:child,text:"静默-"+delivery,delivery}),fauxAssistantMessage("已保存")]);
      await ask("先给窗边留个备注，暂时不用启动");
    }
    expect(db.pending(child)).toHaveLength(2);
    const busy=gate(),release=gate();
    const arrivals:string[]=[];
    const hold:FauxResponseFactory=async ctx=>{
      if(ctx.messages.at(-1)?.role==="toolResult")return fauxAssistantMessage("已传达");
      arrivals.push(JSON.stringify(ctx.messages));
      busy.release();await release.ready;
      return fauxAssistantMessage("正在核对");
    };
    try{
      faux.setResponses([()=>call("send_message",{to:child,text:"接着看"}),hold,hold]);
      await ask("现在继续");
      await busy.ready;
      expect(arrivals[0]).toContain("静默-context");
      expect(arrivals[0]).toContain("静默-nextTurn");
      faux.setResponses([()=>call("send_message",{to:child,text:"改用蓝色"}),fauxAssistantMessage("改口已传达"),
        ctx=>{arrivals.push(JSON.stringify(ctx.messages));return call("send_message",{to:fixtureGeneration,text:"已换成蓝色",delivery:"nextTurn"})},
        fauxAssistantMessage("已办好")]);
      await ask("等一下，改成蓝色");
    }finally{release.release()}
    await vi.waitFor(()=>expect(db.messages(child).at(-1)?.text).toBe("已换成蓝色"),{timeout:4000});
    expect(arrivals[1]).toContain("改用蓝色");
    const changes=db.messages(child).filter(m=>["接着看","改用蓝色"].includes(m.text));
    expect(changes[1]).toMatchObject({runId:changes[0].messageId,delivery:"steer"});
    expect(db.pending(fixtureGeneration)).toHaveLength(1);
    let received="";
    faux.setResponses([ctx=>{received=JSON.stringify(ctx.messages);return fauxAssistantMessage("蓝色版好了")}]);
    await ask("进展怎么样？");
    expect(received).toContain("已换成蓝色");
    expect(db.pending(fixtureGeneration)).toHaveLength(0);
   }finally{
    await fixture.pause?.(true);await schedules.close();fixture.handlers.clear();vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
   }
  },15000);

  it("registers a data-only tool and uses it in the same MiBo turn, then disables it",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-registered-"));
   try{
    const {ipc,faux,inputs}=await openTopicFixture(home);
    const ask=async(text:string)=>{
      await ipc("send",{requestId:randomUUID(),text});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:5000});
    };
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    const name="local_fn_unique_lines";
    const seen:boolean[]=[],results:string[]=[];
    const observe=(ctx:Parameters<FauxResponseFactory>[0])=>{
      seen.push(toolNames(ctx).includes(name));
      const last=ctx.messages.filter(m=>m.role==="toolResult").at(-1);
      if(last?.role==="toolResult"&&last.content[0]?.type==="text")results.push(last.content[0].text);
    };
    faux.setResponses([ctx=>{
     observe(ctx);return call("register_tool",{definition:{name,description:"去重统计行数",steps:[{op:"lines"},{op:"unique"},{op:"count"}],tests:[{text:"a\na",expected:1}]}});
    },ctx=>{observe(ctx);return call(name,{text:"蓝\n红\n蓝"})},ctx=>{observe(ctx);return fauxAssistantMessage("两行")}]);
    await ask("做个统计不重复行数的小工具，顺便试一下");
    expect(results).toEqual([expect.stringContaining('"visible":true'),"2"]);
    expect(seen).toEqual([false,true,true]);
    faux.setResponses([ctx=>{observe(ctx);return call("manage_tool",{name,revision:1,enabled:false})},ctx=>{observe(ctx);return fauxAssistantMessage("已停用")}]);
    await ask("先关掉刚做的工具");
    faux.setResponses([ctx=>{observe(ctx);return fauxAssistantMessage("好")}]);
    await ask("看看还在吗");
    expect(seen.slice(3)).toEqual([true,false,false]);
   }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },20000);

  it("keeps followUp in the active run, queues a separate prompt and wakes MiBo only on explicit mail",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-peer-order-")),owner=randomUUID();
   const {DialogueStore}=await import("../mibo-agents/store");
   const busy=gate(),release=gate();
   try{
    const {ipc,faux,inputs,base}=await openTopicFixture(home,undefined,undefined,undefined,owner,undefined,undefined,undefined,true,{dispatch:true});
    const db=new DialogueStore(base,fixtureGeneration);
    const child=db.create("fixture",{sessionId:fixtureGeneration,requestId:randomUUID(),clientId:owner,settings:{}},"旅途",{}).sessionId;
    const send=(text:string,delivery:string,to=child)=>fauxAssistantMessage(fauxToolCall("send_message",{to,text,delivery},{id:randomUUID()}),{stopReason:"toolUse"});
    const ask=async(text:string)=>{
      await ipc("send",{requestId:randomUUID(),text});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:4000});
    };
    const hold:FauxResponseFactory=async ctx=>{
      if(ctx.messages.at(-1)?.role==="toolResult")return fauxAssistantMessage("开始了");
      busy.release();await release.ready;
      return fauxAssistantMessage("第一版好了");
    };
    let userPrefix="",agentPrefix="";
    faux.setResponses([async ctx=>{userPrefix=await wireToolPrefix(ctx);return send("检查插图","prompt")},hold,hold]);
    await ask("请旅途看看插图");
    await busy.ready;
    const seen:string[]=[];
    const final:FauxResponseFactory=async ctx=>{
     if(JSON.stringify(ctx.messages.at(-1)).includes("检查通过"))agentPrefix=await wireToolPrefix(ctx);
     seen.push(JSON.stringify(ctx.messages.at(-1)));
     return fauxAssistantMessage("收到");
    };
    faux.setResponses([()=>send("再核对页码","followUp"),()=>send("另起一轮确认","prompt"),fauxAssistantMessage("已经交代"),
     final,ctx=>{seen.push(JSON.stringify(ctx.messages.at(-1)));return send("检查通过","steer",fixtureGeneration)},final,final]);
    await ask("它忙完再检查页码，然后单独跑一次确认");
    release.release();
    await vi.waitFor(()=>expect(db.messages(child).map(m=>m.state)).toEqual(Array(4).fill("completed")),{timeout:4500});
    const [first,follow,extra,reply]=db.messages(child);
    expect(follow.runId).toBe(first.runId);
    expect(extra.runId).toBe(extra.messageId);
    expect(reply.to).toBe(fixtureGeneration);
    expect(agentPrefix).toBe(userPrefix);
    expect(seen[0]).toContain("再核对页码");
    expect(seen[1]).toContain("另起一轮确认");
    expect(seen.some(s=>s.includes("检查通过"))).toBe(true);
    expect(reply.result).toBeUndefined();
   }finally{release.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },15000);

  it("uses identical ordered provider tools in App, Weixin and QQ and searches from owner DMs",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-channel-web-")),instanceId=randomUUID(),owner=randomUUID();
   const routes=new Map<string,ChannelOptions>();
   const channels=new MiBoChannelManager(home,instanceId,["qq","weixin"].map(id=>({
     id,name:id,description:"",fields:[],async start(options:ChannelOptions){
       routes.set(id,options);options.status("connected");
       await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
     }
   })),async()=>{throw Error("unexpected isolated model")},async()=>({}),()=>{},()=>fixture.wakeConnections?.());
   const features={web:true,dispatch:true,notes:true,journal:true,schedule:true,"follow-up":true,"automatic-discovery":true};
   const search=vi.fn(async (query:string)=>"模拟天气回执 "+query+" 多云");
   const prefixes:string[]=[],reports:string[]=[],catalogs:string[][]=[];
   const packets:Parameters<FauxResponseFactory>[0][]=[];
   const schedules=new ScheduledTasks({file:path.join(home,"schedule.sqlite"),owner:"mibo",notify(){},changed(){},workspace(){throw Error("unexpected project")},async execute(){throw Error("unexpected execution")}});
   try{
    fixture.searchPage=search;fixture.fetchPage=async()=> "天气来源";
    const {ipc,faux,inputs}=await openTopicFixture(home,schedules,undefined,undefined,owner,undefined,channels,undefined,true,features);
    for(const id of ["qq","weixin"])channels.save({instanceId,id,revision:0,enabled:true,allowedSenders:["alice"],ownerSenderId:"alice",values:{}},{clientId:owner,canManage:()=>true});
    channels.start();
    const observe=async(ctx:Parameters<FauxResponseFactory>[0])=>{
      packets.push(ctx);prefixes.push(await wireToolPrefix(ctx));catalogs.push(toolNames(ctx));
    };
    const ask=async()=>{
      faux.setResponses([async ctx=>{await observe(ctx);return fauxAssistantMessage("已收到")}]);
      await ipc("send",{requestId:randomUUID(),text:"查一下杭州天气"});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:4000});
    };
    await ask();
    for(const id of ["weixin","qq"]){
      const reply=vi.fn(async()=>{});
      faux.setResponses([async ctx=>{
        await observe(ctx);
        return fauxAssistantMessage(fauxToolCall("web_search",{query:"杭州天气"},{id:randomUUID()}),{stopReason:"toolUse"});
      },ctx=>{
        reports.push(JSON.stringify(ctx.messages.at(-1)));
        return fauxAssistantMessage("杭州多云");
      }]);
      await routes.get(id)!.receive({direct:true,externalId:randomUUID(),peerId:"private",senderId:"alice",text:id==="qq"?"那杭州今天呢？":"查一下杭州天气",route:"private-route",reply});
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledExactlyOnceWith("杭州多云",expect.any(AbortSignal)),{timeout:5000});
    }
    await ask();
    expect(search).toHaveBeenCalledTimes(2);
    expect(reports).toEqual(Array(2).fill(expect.stringContaining("模拟天气回执")));
    expect(catalogs[0]).toEqual(expect.arrayContaining(["web_search","web_fetch","mibo_notes","create_agent","create_scheduled_task","mibo_channel_reply"]));
    for(const next of catalogs.slice(1))expect(next).toEqual(catalogs[0]);
    expect(prefixes).toHaveLength(4);
    expect(new Set(prefixes).size).toBe(1);
    for(const native of [true,false]){
      const wires=await Promise.all(packets.map(ctx=>wireRequest(ctx,native)));
      // Platform and text travel together. Returning to the app reasserts the device before the user text.
      for(const [index,channel] of [[1,"weixin"],[2,"qq"]] as const){
        const parts=wires[index]!.messages.at(-1)!.content;
        const content=typeof parts==="string"?parts:(parts as {text:string}[])[0].text;
        expect(content.indexOf('"channel":"'+channel+'"')).toBeGreaterThanOrEqual(0);
        expect(content.indexOf('"text":')).toBeGreaterThan(content.indexOf('"channel":'));
      }
      expect(JSON.stringify(wires[3]!.messages.at(-2))).toContain(owner);
      expect(JSON.stringify(wires[3]!.messages.at(-1))).toContain("查一下杭州天气");
      for(let i=1;i<wires.length;i++){
        const a=wires[i-1].messages,b=wires[i].messages;
        expect(b.slice(0,a.length)).toEqual(a);
        expect(wires[i].tools).toEqual(wires[0].tools);
      }
    }
    // The transport changes, the ordered SDK declaration set does not.
    await installFixturePackages(ipc)
    await ask()
    const installed=prefixes.at(-1)
    expect(installed).toContain("ext_list_kit_unique")
    // The core plugin_project schema documents mibo.features. Installed packages
    // must not introduce extra UI placements or skill contents in the wire tools.
    expect(installed?.match(/mibo\.features/g)).toEqual(prefixes[0]!.match(/mibo\.features/g));
    expect(installed).not.toMatch(/mibo\.ui|厘米换算|skills\/lines\/SKILL.md/)
    for(const id of ["weixin","qq"]){
      const reply=vi.fn(async()=>{})
      const seen:string[]=[]
      faux.setResponses([async ctx=>{
        await observe(ctx)
        return fauxAssistantMessage(fauxToolCall("ext_list_kit_unique",{text:"杭州\n杭州"},{id:randomUUID()}),{stopReason:"toolUse"})
      },ctx=>{
        seen.push(JSON.stringify(ctx.messages.at(-1)))
        return fauxAssistantMessage("只剩杭州")
      }])
      await routes.get(id)!.receive({direct:true,externalId:randomUUID(),peerId:"private",senderId:"alice",text:"帮我去一下重，杭州、杭州",route:"private-route",reply})
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledOnce(),{timeout:4000})
      expect(prefixes.at(-1)).toBe(installed)
      expect(seen[0]).toContain("removed")
    }
    features.web=false;
    const reply=vi.fn(async()=>{});
    faux.setResponses([async ctx=>{await observe(ctx);return fauxAssistantMessage("联网已停用")}]);
    await routes.get("weixin")!.receive({direct:true,externalId:randomUUID(),peerId:"private",senderId:"alice",text:"再查一次",route:"private-route",reply});
    await vi.waitFor(()=>expect(reply).toHaveBeenCalledOnce(),{timeout:4000});
    expect(catalogs.at(-1)).not.toContain("web_search");
    expect(catalogs.at(-1)).not.toContain("web_fetch");
    // The same generation must regain every direct tool on the very next request.
    features.web=true;
    const current = await ipc("plugins",{instanceId}) as import("../../../shared/mibo-plugins").PluginSettings;
    const direct = current.groups.find(group=>group.id==="builtin")!.tools
      .filter(tool=>tool.effective==="direct" || tool.effective==="model-only").map(tool=>tool.name);
    await ask();
    expect(catalogs.at(-1)).toEqual(expect.arrayContaining(direct));
    expect(catalogs.at(-1)).toEqual(expect.arrayContaining(catalogs[0]!));
    expect(catalogs.at(-1)!.filter(name=>name==="web_search")).toHaveLength(1);
   }finally{
     fixture.searchPage=undefined;fixture.fetchPage=undefined;
     await channels.close();await fixture.pause?.(true);await schedules.close();fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
   }
  },25000);

  it("keeps a single MiBo tool catalog through fresh scheduled sessions and locks the original destination",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-schedule-journals-")),owner=randomUUID();
   const {DialogueStore}=await import("../mibo-agents/store");
   let execute:RunScheduledChat;
   const timer=new ScheduledTasks({file:path.join(home,"timers.sqlite"),owner:"mibo",workspace(){throw Error("no desktop workspace")},notify(){},changed(){},execute(t,r){return execute(t,r)}});
   const features={dispatch:true,schedule:true,notes:true,journal:true};
   try{
    const {ipc,faux,inputs,base,runScheduled}=await openTopicFixture(home,timer,undefined,undefined,owner,undefined,undefined,undefined,true,features);
    execute=runScheduled;timer.start();
    const db=new DialogueStore(base,fixtureGeneration);
    const prefixes:string[]=[];
    const ask=async(text:string)=>{
      await ipc("send",{text,requestId:randomUUID()});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:4000});
    };
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    faux.setResponses([async ctx=>{
      prefixes.push(await wireToolPrefix(ctx));
      return call("create_scheduled_task",{kind:"agent",title:"晨报",instructions:"查询公开资料",newSession:true,repeat:"interval",intervalMinutes:60});
    },fauxAssistantMessage("主聊天标记")]);
    await ask("每小时新开一个会话查一遍");
    const task=timer.list(fixtureGeneration)[0]?.task;
    expect(task).toMatchObject({newSession:true});expect(db.peers()).toHaveLength(0);
    const histories:string[]=[];
    const run=async(text:string)=>{
      faux.setResponses([async ctx=>{
        prefixes.push(await wireToolPrefix(ctx));
        histories.push(JSON.stringify(ctx.messages));return fauxAssistantMessage(text);
      }]);
      const {runId}=timer.runNow(task.id,undefined,fixtureGeneration);
      await vi.waitFor(()=>expect(timer.readRun(task.id,runId,fixtureGeneration)).toMatchObject({state:"completed",result:text}),{timeout:5000});
      return db.messages(fixtureGeneration).find(m=>m.occurrenceId===runId)!;
    };
    const a=await run("第一期独有结论"),b=await run("第二期独有结论\nsecret: false\npassword: string");
    expect(a.to).not.toBe(b.to);
    expect(db.peers()).toHaveLength(2);
    expect(histories.join(" ")).not.toMatch(/主聊天标记|第一期独有结论/);
    expect(a.scheduleId).toBe(task.id);
    expect(db.scheduleRuns(task.id,[a.occurrenceId!])).toEqual([{occurrenceId:a.occurrenceId,runId:a.runId,sessionId:a.to,messageId:a.messageId}]);
    const rejected:boolean[]=[];
    const invalidChanges:Parameters<typeof fauxToolCall>[1][]=[{target:{sessionId:a.to}},{newSession:false}];
    for(const changes of invalidChanges){
      faux.setResponses([()=>call("update_scheduled_task",{id:task.id,action:"edit",changes}),ctx=>{
        const last=ctx.messages.at(-1);rejected.push(last?.role==="toolResult"&&last.isError);
        return fauxAssistantMessage("保留原目标");
      }]);
      await ask("把旧计划改到现有会话");
    }
    expect(rejected).toEqual([true,true]);
    expect(timer.read(task.id,fixtureGeneration)?.task).toEqual(task);
    faux.setResponses([()=>call("update_scheduled_task",{id:task.id,action:"edit",changes:{title:"晚报"}}),fauxAssistantMessage("标题已调整")]);
    await ask("那就只改标题");
    expect(timer.read(task.id,fixtureGeneration)?.task).toMatchObject({title:"晚报",newSession:true,sessionTarget:task.sessionTarget});
    expect(new Set(prefixes).size).toBe(1);
    features.dispatch=false;fixture.capabilityChanged?.();
    const d=await run("只执行定时计划");
    expect([a.to,b.to]).not.toContain(d.to);
    expect(JSON.parse(prefixes.at(-1)!).some((t:{function:{name:string}})=>t.function.name==="create_agent")).toBe(false);
   }finally{
    await timer.close();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
   }
  },30000);

  it("tracks work from MiBo and a second conversation with one durable completion event",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-dialogue-task-")),owner=randomUUID();
   const {DialogueStore}=await import("../mibo-agents/store");
   try{
    const {ipc,base,faux,inputs,ledger}=await openTopicFixture(home,undefined,undefined,undefined,owner,undefined,undefined,undefined,true,{dispatch:true,notes:true});
    const db=new DialogueStore(base,fixtureGeneration);
    const peer=db.create("fixture",{sessionId:fixtureGeneration,requestId:randomUUID(),clientId:owner,settings:{}},"排版",{}).sessionId;
    const ask=async(text:string)=>{
     await ipc("send",{requestId:randomUUID(),text});
     await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:5000});
    };
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    let taskId="";
    faux.setResponses([()=>call("create_task",{title:"整理游记",goal:"核对照片和页码",refs:["/library/旅行.md"]}),ctx=>{
      const r=ctx.messages.at(-1);
      if(r?.role==="toolResult"&&r.content[0]?.type==="text")taskId=JSON.parse(r.content[0].text).taskId;
      return call("update_task",{taskId,action:"progress",text:"照片已核对"});
    },fauxAssistantMessage("已经检查照片")]);
    await ask("开始整理游记");
    expect(taskId).toBeTruthy();
    expect(ledger.details(taskId)[0]).toMatchObject({kind:"dialogue",state:"running",sessionId:fixtureGeneration});
    const toolsets:string[]=[];
    let received=0;
    const respond:FauxResponseFactory=async ctx=>{
      const last=ctx.messages.at(-1);
      if(last?.role==="toolResult")return fauxAssistantMessage("已记下");
      if(JSON.stringify(last).includes("核对剩下的页码")){
        toolsets.push(await wireToolPrefix(ctx));
        return call("update_task",{taskId,action:"complete",text:"页码都对得上",refs:["/library/复核.md"]});
      }
      received++;
      return call("finish_task_report",{outcome:"noted"});
    };
    faux.setResponses([async ctx=>{
      toolsets.push(await wireToolPrefix(ctx));
      return call("send_message",{to:peer,taskId,text:"请核对剩下的页码"});
    },...Array(6).fill(respond)]);
    await ask("剩下的交给排版会话，核对好就记下");
    await vi.waitFor(()=>expect(ledger.details(taskId)[0]?.mainReview?.outcome).toBe("noted"),{timeout:5000});
    expect(received).toBe(1);
    expect(toolsets).toHaveLength(2);expect(toolsets[0]===toolsets[1]).toBe(true);
    expect(ledger.notices()).toHaveLength(0);
    expect(ledger.details(taskId)[0]).toMatchObject({state:"result",sessionId:peer,result:"页码都对得上"});
    expect(db.messages(peer)).toHaveLength(1);
    const detail=await ipc("topic",{topicId:taskId}) as {topic:{progress:{text:string}[]}};
    expect(detail.topic.progress.map(p=>p.text)).toEqual(["核对照片和页码\n/library/旅行.md","照片已核对","页码都对得上\n/library/复核.md"]);
    let reread="";
    faux.setResponses([()=>call("read_mintbot_tasks",{taskId}),ctx=>{
      reread=JSON.stringify(ctx.messages.at(-1));
      return call("update_task",{taskId,action:"continue",text:"补充题记"});
    },()=>call("update_task",{taskId,action:"complete",text:"题记已添加"}),fauxAssistantMessage("好了")]);
    await ask("这次你自己继续");
    expect(reread).toContain("/library/复核.md");
    expect(ledger.details(taskId).map(t=>t.result)).toEqual(["题记已添加","页码都对得上"]);
    expect(ledger.claimMainEvent()).toBeUndefined();
    const previous=ledger.details(taskId)[1]!;
    const decisions=vi.spyOn(MintBotHandoff.prototype,"openDecisions");
    try {
      let historical: unknown;
      faux.setResponses([()=>call("read_mintbot_tasks",{taskId,runId:previous.runId}),ctx=>{
        const last=ctx.messages.at(-1);
        if(last?.role==="toolResult"&&last.content[0]?.type==="text")historical=JSON.parse(last.content[0].text);
        return fauxAssistantMessage("已核对上次执行");
      }]);
      await ask("上次核对页码那一轮的结论是什么？");
      expect(historical).toMatchObject({runId:previous.runId,result:"页码都对得上"});
      expect(decisions).toHaveBeenCalledWith(previous.runId);
    } finally { decisions.mockRestore(); }
   }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },20000);

  it("delivers a bound channel file through the shared MiBo tools without granting arbitrary path access",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-bound-attachment-")),owner=randomUUID(),instanceId=randomUUID();
   let online!:ChannelOptions;
   const channels=new MiBoChannelManager(home,instanceId,[{id:"weixin",name:"微信",description:"",fields:[],fileReplies:true,
    async start(o){online=o;o.status("connected");await new Promise<void>(done=>o.signal.addEventListener("abort",()=>done(),{once:true}))}
   }],async()=>{throw Error("unexpected group")},async()=>({}),()=>{},()=>fixture.wakeConnections?.());
   try{
    const {faux}=await openTopicFixture(home,undefined,undefined,undefined,owner,undefined,channels);
    channels.save({instanceId,id:"weixin",revision:0,enabled:true,ownerSenderId:"alice",allowedSenders:["alice"],values:{}},{clientId:owner,canManage:()=>true});
    channels.start();
    const bytes=Buffer.from("# 原稿\n"+"天气晴朗".repeat(1600)+"\n末尾");
    const reply=vi.fn(async(_t:string,_s?:AbortSignal,_f?:{name:string;bytes:Uint8Array})=>{});
    const load=vi.fn(async()=>bytes);
    const msg={direct:true,peerId:"owner",senderId:"alice",text:"帮我看下这个文件，再原样发回来",externalId:randomUUID(),route:"hidden",files:[{name:"行程.md",load}],reply};
    await online.receive({...msg,senderId:"stranger"});
    expect(load).not.toHaveBeenCalled();
    let received="",fileId="",denied=false;
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    faux.setResponses([ctx=>{
      const wire=JSON.stringify(ctx.messages.at(-1));
      fileId=wire.replaceAll(String.fromCharCode(92),"").match(/"fileId":"([a-f0-9-]+)"/u)?.[1]??"";
      return call("read_file",{path:path.join(home,"secret.txt")});
    },ctx=>{
      const last=ctx.messages.at(-1);denied=last?.role==="toolResult"&&last.isError;
      return call("read_file",{fileId});
    },ctx=>{
      const last=ctx.messages.at(-1);
      if(last?.role==="toolResult"&&last.content[0]?.type==="text")received=JSON.parse(last.content[0].text).text;
      return call("send_file",{fileId});
    },fauxAssistantMessage("文件已回传")]);
    await online.receive(msg);
    await online.receive(msg);
    await vi.waitFor(()=>expect(reply).toHaveBeenCalledOnce(),{timeout:5000});
    expect(load).toHaveBeenCalledOnce();
    expect(denied).toBe(true);
    expect(received).toBe(bytes.toString());
    expect(reply.mock.calls[0][2]?.name).toBe("行程.md");
    expect(Buffer.from(reply.mock.calls[0][2]!.bytes)).toEqual(bytes);
    expect(channels.ownerFile(fileId,randomUUID())).toBeUndefined();
    expect(channels.ownerFile(fileId,fixtureGeneration)?.name).toBe("行程.md");
    const auth={clientId:owner,canManage:()=>true};
    const bound=channels.read(auth).channels[0];
    channels.clearHistory({instanceId,id:"weixin",revision:bound.revision,confirmed:true},auth);
    expect(channels.ownerFile(fileId,fixtureGeneration)).toBeUndefined();
   }finally{await channels.close();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },15000);

  it("registers one host extension across private and scheduled callers and passes only resource locations",async()=>{
   const home=mkdtempSync(path.join(os.tmpdir(),"mibo-catalog-")),owner=randomUUID();
   const {DialogueStore}=await import("../mibo-agents/store");
   const {tool}=await import("../mibo-agents/tools");
   const {z}=await import("zod");
   const used:string[]=[],headers:string[]=[],stored:string[]=[];
   const module:import("../mibo-agents/catalog").MiBoModule={
     id:"fixture",capability:"fixture",
     tools:({actor},guard)=>[tool("fixture_title","本地验证","按传入标题生成签条。",z.strictObject({title:z.string()}),guard,a=>{
       used.push(actor.sessionId);return {label:a.title};
     })]
   };
   let exec:RunScheduledChat;
   const schedules=new ScheduledTasks({file:path.join(home,"test.sqlite"),owner:"mibo",workspace(){throw Error("no project")},notify(){},changed(){},execute(task,run){return exec(task,run)}});
   const caps={dispatch:true,schedule:true,fixture:true,notes:true,journal:true};
   const userTurn=async(ipc:ReturnType<HostFixture["fixtureIpc"]>,inputs:MintBotInputs,text:string,requestId:string=randomUUID())=>{
     await ipc("send",{text,requestId});
     await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:5000});
   };
   const note="春日旅记".repeat(1560)+"/最后一个字";
   try{
    const {ipc,base,inputs,faux,runScheduled}=await openTopicFixture(home,schedules,undefined,undefined,owner,undefined,undefined,undefined,true,caps,undefined,[module]);
    exec=runScheduled;
    await installFixturePackages(ipc)
    const db=new DialogueStore(base,fixtureGeneration),requestId=randomUUID();
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    function receipt(ctx:Parameters<FauxResponseFactory>[0]){
      const last=ctx.messages.filter(m=>m.role==="toolResult").at(-1);
      if(last?.content[0]?.type!=="text")throw Error("Missing tool result");
      if(last.isError)throw Error(last.content[0].text);
      return JSON.parse(last.content[0].text);
    }
    let file="",fileId="",child="",discovered="";
    faux.setResponses([async ctx=>{
      headers.push(await wireToolPrefix(ctx));
      return call("fixture_title",{title:"主会话"});
    },()=>call("save_file",{path:"春日/行程.md",destination:"host",action:"create",content:note}),
    ctx=>{const r=receipt(ctx);file=r.path;fileId=r.id;return call("get_agent",{includeModels:true})},
    ctx=>{const {models}=receipt(ctx);discovered=models[0].id;return call("create_agent",{name:"校对",summary:"核对出行清单",model:{provider:models[0].provider,id:discovered},thinking:"high"})},
    ctx=>{child=receipt(ctx).sessionId;return fauxAssistantMessage("建好了")}]);
    await userTurn(ipc,inputs,"把旅行计划存好，再开个校对会话",requestId);
    expect(file).toBeTruthy();expect(fileId).toBeTruthy();expect(child).toBeTruthy();
    expect(file.startsWith(home)||file.startsWith("/private"+home)).toBe(true);
    expect(db.peer(child)?.summary).toBe("核对出行清单");
    expect(discovered).toBe("local");expect(db.peer(child)?.settings.model?.id).toBe(discovered);
    let raw="",fromId="",fromPath="";
    const next:FauxResponseFactory=async ctx=>{
      const last=ctx.messages.at(-1);
      if(last?.role==="toolResult"){
        if(last.toolName==="send_message")return fauxAssistantMessage("已经发出");
        if(last.toolName==="fixture_title")return call("read_file",{fileId});
        if(last.toolName==="read_file"&&!fromId){fromId=receipt(ctx).text;return call("read_file",{path:file})}
        if(last.toolName==="read_file"){fromPath=receipt(ctx).text;return fauxAssistantMessage("核对完成")}
      }
      raw=JSON.stringify(ctx.messages);headers.push(await wireToolPrefix(ctx));return call("fixture_title",{title:"子会话"});
    };
    faux.setResponses([()=>call("send_message",{to:child,refs:[fileId,file]}),...Array(6).fill(next)]);
    await userTurn(ipc,inputs,"请它核对");
    await vi.waitFor(()=>expect(db.messages(child)[0]?.state).toBe("completed"),{timeout:5000});
    expect(raw).not.toContain("最后一个字");expect(raw).toContain(fileId);
    expect(fromId).toBe(note);expect(fromPath).toBe(note);
    const plan=schedules.createForBot({title:"日程",instructions:"核对日程",kind:"agent",newSession:true,schedule:{repeat:"interval",intervalMinutes:30,timeZone:"Asia/Shanghai"}},
      {kind:"mintbot",generation:fixtureGeneration,requestId},"daily");
    faux.setResponses([async ctx=>{headers.push(await wireToolPrefix(ctx));return call("fixture_title",{title:"定时会话"})},fauxAssistantMessage("已完成")]);
    const result=await runScheduled(plan,{id:randomUUID(),at:Date.now(),signal:new AbortController().signal,started:vi.fn()});
    expect(result.text).toBe("已完成");
    expect(used.slice(0,2)).toEqual([fixtureGeneration,child]);
    expect(new Set(used).size).toBe(3);
    expect(headers).toHaveLength(3);expect(new Set(headers).size).toBe(1);
    expect(headers[0]).toContain("ext_list_kit_count");
    faux.setResponses([()=>{caps.fixture=false;return call("fixture_title",{title:"已禁用"})},
     ctx=>{stored.push(JSON.stringify(ctx.messages.at(-1)));return fauxAssistantMessage("已关闭")}]);
    await userTurn(ipc,inputs,"现在呢");
    expect(used).toHaveLength(3);expect(stored[0]).toContain("已停用");
    let disabled=false;
    faux.setResponses([ctx=>{disabled=!toolNames(ctx).includes("fixture_title");return fauxAssistantMessage("新的会话状态")}]);
    await userTurn(ipc,inputs,"再看一遍");
    expect(disabled).toBe(true);
    caps.fixture=true;
    faux.setResponses([()=>call("set_extension",{id:"fixture",enabled:false}),fauxAssistantMessage("停用扩展")]);
    await userTurn(ipc,inputs,"把签条功能关掉");
    expect(db.moduleEnabled("fixture")).toBe(false);
    faux.setResponses([ctx=>{disabled=!toolNames(ctx).includes("fixture_title");return call("set_extension",{id:"fixture",enabled:true})},fauxAssistantMessage("已启用")]);
    await userTurn(ipc,inputs,"重新打开");
    expect(disabled).toBe(true);expect(db.moduleEnabled("fixture")).toBe(true);
   }finally{await schedules.close();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})}
  },25000);
}
