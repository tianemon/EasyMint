import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxThinking, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { MintBotHandoff } from "../mintbot-handoff";
import { MintBotInputs } from "../mintbot-inputs";
import { botSessionFile, botTaskFile } from "../mintbot-generation";
import { MintBotTimeline } from "../mintbot-timeline";
import { beginMintBotEvent, mintBotTaskEventMessage, readMintBotEventDisposition, recordMintBotEventDisposition } from "../mintbot-event-journal";
import type { MintBotView } from "../../../shared/mintbot";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerReports({ fixtureGeneration, fixture, fixtureIpc, gate, wireToolPrefix }: HostFixture) {
  it.each([false, true])("finishes a promised device recheck in the original MiBo journal (separate revisions: %s)", async revised => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-main-event-"));
    vi.stubEnv("EASYMINT_HOME",home);
    vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
    const {registerMintBot}=await import("../__fixtures__/mintbot-test-host");
    const project={id:"project-b",name:"B",path:home,exists:true};
    const store={getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0];
    const ids={user:randomUUID(),task:randomUUID()};
    const tasks = revised ? [ids.task, randomUUID()] : [ids.task];
    const otherStarted=gate(),releaseOther=gate();
    let reads=0;
    try {
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"mibo-device-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);
      await runtime.refresh({allowNetwork:false});
      fixture.models=runtime;fixture.model=faux.getModel();
      const directory=path.join(home,"mintbot");mkdirSync(directory,{recursive:true});
      registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],{list:()=>[project],get:()=>project} as unknown as Parameters<typeof registerMintBot>[2],
        {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload",{projectHistory:{read:async()=>({
          projectId:project.id,projectName:project.name,sessions:[],total:++reads===1?27:28,nextOffset:null,
        })}});
      const ipc = fixtureIpc();
      await ipc("open",undefined);
      const ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
      const work = tasks.map((id,index) => ({id,runId:id,agentId:id,revision:1,kind:"research" as const,
        state:"running" as const,requestId:randomUUID(),title:"样本 " + (index + 1),instruction:"检查本地样本",
        researchScope:"project" as const,projectId:project.id}));
      for (const task of work) ledger.record(task);
      const tool=(name:string,args:Parameters<typeof fauxToolCall>[1],id:string)=>fauxAssistantMessage(fauxToolCall(name,args,{id}),{stopReason:"toolUse"});
      const query={action:"list_sessions",project:project.id};
      const retryBoundRead: FauxResponseFactory = context => {
        expect(context.messages.at(-1)).toMatchObject({role:"toolResult",isError:true});
        return tool("project_session_read",query,"after-worker-bound");
      };
      let chatPrefix: string;
      faux.setResponses([
        async context => {
          chatPrefix = await wireToolPrefix(context);
          return tool("project_session_read",query,"baseline");
        },
        tool("wait_for_task_reports",{taskIds:tasks,when:"results",instruction:"文件结束后，再查 B 的会话列表并比较。",
          evidenceRequired:"reports",recheckRef:"baseline"},"wait"),
        fauxAssistantMessage("我会在文件检查结束后再核对列表。"),
        async()=>{otherStarted.release();await releaseOther.ready;return fauxAssistantMessage("B 的另一条答复。");},
        async context=>{
          expect(await wireToolPrefix(context)).toBe(chatPrefix);
          const names = getCurrentTools(context.messages).map(t=>t.name);
          expect(names).toContain("project_session_read");
          expect(names).toContain("send_to_project_session");
          expect(JSON.stringify(context.messages)).toContain("B 的另一条答复。");
          const eventBody=context.messages.flatMap(message=>message.role === "user" && Array.isArray(message.content) ? message.content : [])
            .find(block=>block.type === "text" && block.text.includes("任务系统交回的待办"));
          expect(eventBody).toMatchObject({type:"text",text:expect.stringContaining('"total":27')});
          expect(eventBody).toMatchObject({type:"text",text:expect.stringContaining('"projectId":"project-b"')});
          expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).not.toContain("taskProjects");
          expect(JSON.stringify(context.messages)).toContain("检查结束后再看 B 的列表。");
          expect(getCurrentTools(context.messages).find(tool=>tool.name==="finish_task_report")?.parameters).not.toHaveProperty("properties.text");
          return tool("finish_task_report",{outcome:"delivered"},"premature");
        },
        context=>{
          const last=context.messages.at(-1);
          expect(last).toMatchObject({role:"toolResult",isError:true});
          return tool("project_session_read",revised ? {...query,project:"project-unrelated"} : query,"after-worker");
        },
        ...(revised ? [retryBoundRead] : []),
        context=>{
          expect(JSON.stringify(context.messages.at(-1)?.content)).toContain("28");
          return tool("finish_task_report",{outcome:"delivered"},"deliver");
        },
        fauxAssistantMessage("文件已读回。B 的会话列表从 27 条变成 28 条。"),
      ]);
      await ipc("send",{text:"检查结束后再看 B 的列表。",requestId:ids.user});
      await vi.waitFor(async()=>{
        const view=await ipc("view") as MintBotView;
        expect({lines:view.messages.map(m=>m.issue ?? m.text),reads:reads,calls:faux.state.callCount}).toMatchObject({
          lines:expect.arrayContaining(["我会在文件检查结束后再核对列表。"]),reads:1,calls:3,
        });
      },{timeout:3500});
      await ipc("send",{text:"先聊 B 的另一个问题。"});
      await vi.waitFor(()=>expect(faux.state.callCount).toBe(4));
      await otherStarted.ready;
      for (const task of work) {
        const run = revised ? {...task,runId:randomUUID(),requestId:randomUUID(),revision:2} : task;
        if (revised) ledger.record(run);
        ledger.report(run.runId,1,"terminal","final","仅供主会话的执行端报告");
        ledger.transition({runId:run.runId,state:"result",result:"仅供主会话的执行端报告"},1);
      }
      await ipc("refresh-tasks");
      expect(ledger.notices()).toEqual([]);
      expect(reads).toBe(1);
      releaseOther.release();
      await vi.waitFor(()=>expect(ledger.notices().map(n=>n.text)).toEqual(["文件已读回。B 的会话列表从 27 条变成 28 条。"]),{timeout:5000});
      const view=await ipc("view") as MintBotView;
      expect(view.messages.filter(m=>m.text.includes("28 条"))).toHaveLength(1);
      expect(view.messages.map(m=>m.text)).not.toContain("仅供主会话的执行端报告");
      expect(view.messages.filter(m=>m.role==="user")).toHaveLength(2);
      const entries=SessionManager.open(botSessionFile(directory, fixtureGeneration),directory).getBranch();
      expect(entries.some(e=>e.type==="custom_message" && e.customType==="mintbot-task-event")).toBe(true);
      expect(reads).toBe(2);
      expect(entries.some(e=>e.type==="message" && e.message.role==="assistant" && JSON.stringify(e.message.content).includes("28 条"))).toBe(true);
      expect(faux.state.callCount).toBe(revised ? 9 : 8);
    }finally{
      releaseOther.release();
      await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  },12000);

  it.each([true,false])("reopens a claimed MiBo review using its saved disposition, without replaying a draft (%s)",async committed=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-recover-review-"));
    vi.stubEnv("EASYMINT_HOME",home);
    vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
    const directory=path.join(home,"mintbot"),file=botSessionFile(directory, fixtureGeneration);
    mkdirSync(directory,{recursive:true});
    const ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
    const taskId=randomUUID();
    ledger.record({id:taskId,runId:taskId,revision:1,kind:"research",state:"running",title:"资料核对",instruction:"找来源"});
    ledger.transition({runId:taskId,state:"result",result:"执行端的正文"},1);
    const claim=ledger.claimMainEvent();
    expect(claim?.taskId).toBe(taskId);
    try {
      const manager=SessionManager.create(directory,directory);
      manager.setSessionFile(file);
      manager.appendMessage({role:"user",content:"先前的普通输入",timestamp:Date.now()});
      manager.appendMessage(fauxAssistantMessage("先前的普通答复"));
      expect(existsSync(file)).toBe(true);
      beginMintBotEvent(manager,claim!.id);
      const draft=mintBotTaskEventMessage(claim!);
      manager.appendCustomMessageEntry(draft.customType,draft.content,draft.display,draft.details);
      manager.appendMessage(fauxAssistantMessage("这句话只是未公开的草稿"));
      if (committed) recordMintBotEventDisposition(manager,claim!.id,{outcome:"delivered",text:"由主会话核实并交付",projects:[]});

      const {registerMintBot}=await import("../__fixtures__/mintbot-test-host");
      const store={getSettings:()=>({})} as unknown as Parameters<typeof registerMintBot>[0];
      fixture.model=undefined;
      registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
        {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
      const ipc = fixtureIpc();
      await ipc("open",undefined);
      await vi.waitFor(()=>expect(ledger.details(taskId)[0]?.mainReview?.outcome).toBe(committed?"delivered":"interrupted"));
      await vi.waitFor(()=>expect(ledger.notices().map(item=>item.text)).toEqual(committed?["由主会话核实并交付"]:[]));
      const view=await ipc("view") as MintBotView;
      expect(view.messages.map(item=>item.text)).not.toContain("这句话只是未公开的草稿");
      expect(view.messages.filter(item=>item.text==="由主会话核实并交付")).toHaveLength(committed?1:0);
      expect(ledger.unfinishedMainEvents()).toEqual([]);
      expect(ledger.claimMainEvent()).toBeUndefined();
    }finally{
      await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("excludes transient memories and unselected reports from real Pi task requests and idle summaries", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-context-audit-"));
    vi.stubEnv("EASYMINT_HOME",home);
    vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
    const directory=path.join(home,"mintbot");
    mkdirSync(directory);
    const file=botSessionFile(directory, fixtureGeneration);
    const signal=new AbortController().signal;
    const {botSessionFactory}=await import("../mintbot-session");
    const store={getSettings:()=>({})} as Parameters<typeof botSessionFactory>[1];
    const pastMemory="PAST_MEMORY_PRIVATE_PROBE", previousMemory="PREVIOUS_TURN_MEMORY_PROBE";
    const oldReport="UNSELECTED_LEGACY_REPORT_PROBE", legacyNotice="RAW_FIRST_RELEASE_NOTICE_PROBE";
    const eventMarker="CURRENT_TASK_EVENT_PROBE";
    const observed:string[]=[];
    try {
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"mibo-context-audit",models:[{id:"local",contextWindow:32000,maxTokens:800}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);
      await runtime.refresh({allowNetwork:false});
      fixture.models=runtime;
      fixture.model=faux.getModel();
      const manager=SessionManager.create(directory,directory);
      manager.setSessionFile(file);
      for(let i=0;i<65;i++){
        const requestId=randomUUID();
        manager.appendCustomEntry("mintbot-input",requestId);
        manager.appendMessage({role:"user",content:"fixture request "+i+" "+"baseline ".repeat(25),timestamp:Date.now()});
        if(i===2) {
          manager.appendCustomMessageEntry("easymint_memory",pastMemory,false);
          manager.appendCustomMessageEntry("mintbot-notice",legacyNotice,false,"old-notice-id");
          manager.appendCustomMessageEntry("mintbot-reports",
            "此前已向用户发布的任务结果（历史资料，操作授权以本轮用户原话为准）。截断或省略的部分可用 read_bot_history 回查。\n"+
            JSON.stringify({items:[{sequence:1,text:oldReport}]}),false,{generation:fixtureGeneration,first:1,through:1,privateProjects:["other"]});
        }
        if(i===64) manager.appendCustomMessageEntry("easymint_memory",previousMemory,false);
        manager.appendMessage(fauxAssistantMessage("fixture answer "+i+" "+"completed ".repeat(26)));
        manager.appendCustomEntry("mintbot-input-end",requestId);
      }
      const {voiceHistory}=await import("../mintbot-voice-history");
      const rawVoice=voiceHistory(directory,fixtureGeneration);
      const coveredVoice="VOICE_PRE_CUT_RAW_FIXTURE", retainedVoice="VOICE_RECENT_RAW_FIXTURE";
      const oldArchiveTime=Date.now()-30_000;
      const fixtureClock=vi.spyOn(Date,"now").mockReturnValue(oldArchiveTime);
      try {
        rawVoice.append({generation:fixtureGeneration,id:randomUUID(),completed:true,complete:true,
          mediaStarted:oldArchiveTime-1000,fragments:[{id:"old",role:"user",start:0,end:100,text:coveredVoice}]});
      } finally {fixtureClock.mockRestore();}
      rawVoice.append({generation:fixtureGeneration,id:randomUUID(),completed:true,complete:true,
        mediaStarted:oldArchiveTime-500,fragments:[{id:"recent",role:"assistant",start:0,end:100,text:retainedVoice}]});
      faux.setResponses([
        context=>{observed.push(JSON.stringify(context.messages));return fauxAssistantMessage("task evaluation draft");},
        context=>{
          const text=JSON.stringify(context.messages);
          observed.push(text);
          return fauxAssistantMessage([pastMemory,oldReport].filter(marker=>text.includes(marker)).join(" ") || "已整理本轮对话");
        },
        context=>{observed.push(JSON.stringify(context.messages));return fauxAssistantMessage("ordinary reply");},
      ]);
      const id=randomUUID();
      const {openAgent:open,openCompaction}=botSessionFactory({base:home,generation:fixtureGeneration,active:()=>true,cycle:()=>0},store,directory,file,
        ()=>({name:"MiBo",style:"maid"}),()=>true);
      const task=await open({systemPrompt:"Local context fixture",file,customTools:[],
        foregroundPolicy:{signal,cutoff:1,eventId:id}});
      try{
        beginMintBotEvent(task.sessionManager,id);
        await task.sendCustomMessage({customType:"mintbot-task-event",content:eventMarker,display:false,details:{eventId:id}},{triggerTurn:true});
      }finally{task.dispose();}
      expect(observed[0]).toContain(eventMarker);
      expect(observed[0]).not.toContain(previousMemory);
      expect(observed[0]).not.toContain(legacyNotice);

      const original = readFileSync(file, "utf8");
      const draft = (await openCompaction(signal))!;
      try {
        const result = await draft.session.compact();
        expect(readFileSync(file, "utf8")).toBe(original);
        draft.commit(result);
        const journal = SessionManager.open(file, directory);
        expect(journal.getBranch().at(-1)).toMatchObject({ type: "compaction", summary: result.summary });
        expect(journal.getBranch().at(-1)).toMatchObject({details:{miboVoiceCoverage:[expect.stringMatching(/:old$/u)]}});
        expect(journal.getEntry(result.firstKeptEntryId)).toBeDefined();
        const committed = readFileSync(file, "utf8");
        draft.commit(result);
        expect(readFileSync(file, "utf8")).toBe(committed);
      } finally { draft.session.dispose(); }
      expect(observed[1]).toContain("fixture request");
      expect(observed[1]).not.toContain(pastMemory);
      expect(observed[1]).not.toContain(oldReport);
      expect(observed[1]).not.toContain(legacyNotice);
      expect(observed[1]).not.toContain(eventMarker);

      expect(observed[1]).toContain(coveredVoice);
      expect(observed[1]).not.toContain(retainedVoice);
      const normal=await open({systemPrompt:"Local ordinary fixture",file,customTools:[],foregroundPolicy:{signal,cutoff:1,voiceRows:rawVoice.modelRows(Infinity,()=>false)}});
      try{await normal.prompt("A separate new question");}finally{normal.dispose();}
      expect(observed[2]).not.toContain(coveredVoice);
      expect(observed[2]).toContain(retainedVoice);
      expect(rawVoice.rows(Infinity).map(row=>row.text)).toEqual([coveredVoice,retainedVoice]);
      for (const conflict of ["prefix-edit","new-compaction","generation-reset","fork"]) {
        const stale=(await openCompaction(signal))!;
        try {
          const live=SessionManager.open(file,directory);
          const user=live.getBranch().find(e=>e.type==="message" && e.message.role==="user")!;
          if (conflict==="prefix-edit") live.appendContextEdit(user.id,null);
          if (conflict==="new-compaction") live.appendCompaction("native checkpoint",user.id,14000);
          if (conflict==="generation-reset") {
            renameSync(file,file+".old");
            writeFileSync(file,readFileSync(file+".old"));
          }
          if (conflict==="fork") {
            live.branch(user.id);
            live.appendCustomEntry("fixture-branch",true);
          }
          const before=readFileSync(file,"utf8");
          stale.commit({summary:"must not commit",firstKeptEntryId:user.id,tokensBefore:18000});
          expect(readFileSync(file,"utf8")).toBe(before);
        } finally {stale.session.dispose();}
      }
      expect(observed[2]).not.toContain(pastMemory);
      expect(observed[2]).not.toContain(oldReport);
      expect(observed[2]).not.toContain(previousMemory);
      expect(faux.state.callCount).toBe(3);
    }finally{
      vi.unstubAllEnvs();
      rmSync(home,{recursive:true,force:true});
    }
  });

  it("replacing the directory cannot satisfy a promised device recheck, while a new user can still read projects", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-replaced-project-"));
    vi.stubEnv("EASYMINT_HOME",home);
    vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
    try {
      const [{registerMintBot},{bindProjectDirectory},{localMintBotProjectReader}]=await Promise.all([
        import("../__fixtures__/mintbot-test-host"),import("../project-directory"),import("../mintbot-history-mcp"),
      ]);
      const project={id:"project-b",name:"B",path:path.join(home,"B"),exists:true};
      const unrelated={...project,id:"project-c",name:"C",path:path.join(home,"C")};
      mkdirSync(project.path);mkdirSync(unrelated.path);
      const workspace={...bindProjectDirectory(project.path),permissionMode:"standard" as const};
      const projects={list:()=>[project,unrelated],get:(id:string)=>[project,unrelated].find(row=>row.id===id)} as unknown as Parameters<typeof registerMintBot>[2];
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"mibo-recheck-identity-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
      fixture.models=runtime;fixture.model=faux.getModel();
      const store={getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0];
      const directory=path.join(home,"mintbot");mkdirSync(directory);
      registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],projects,{} as Parameters<typeof registerMintBot>[3],
        "http://localhost:5173","/preload",{projectHistory:localMintBotProjectReader(projects,home)});
      const ipc = fixtureIpc();
      await ipc("open",undefined);
      const ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
      const task=randomUUID();
      ledger.record({id:task,runId:task,agentId:task,revision:1,kind:"research",state:"running",requestId:randomUUID(),
        title:"检查 B 样本",instruction:"检查 B 样本",researchScope:"project",projectId:project.id,workspace});
      const tool=(name:string,args:Parameters<typeof fauxToolCall>[1],id:string)=>fauxAssistantMessage(fauxToolCall(name,args,{id}),{stopReason:"toolUse"});
      const query={action:"list_sessions",project:project.id};
      const partial="文件工作已完成。B 工作区已替换，原列表复查待确认。";
      faux.setResponses([
        tool("project_session_read",query,"original"),
        tool("wait_for_task_reports",{taskIds:[task],when:"results",instruction:"结束后核对原 B 的会话清单。",recheckRef:"original"},"wait"),
        fauxAssistantMessage("收到，结束后对照原工作区。"),
        tool("project_session_read",query,"replacement"),
        tool("finish_task_report",{outcome:"delivered"},"false-completion"),
        context=>{
          expect(context.messages.at(-1)).toMatchObject({role:"toolResult",isError:true});
          return tool("finish_task_report",{outcome:"partial"},"partial");
        },
        fauxAssistantMessage(partial),
        tool("project_session_read",{action:"list_sessions",project:unrelated.id},"user-read-c"),
        context=>{
          const reply=context.messages.at(-1);
          expect(reply).toMatchObject({role:"toolResult",isError:false});
          expect(JSON.stringify(reply?.content)).toContain(unrelated.id);
          return fauxAssistantMessage("已单独查看 C 的项目会话。");
        },
      ]);
      await ipc("send",{text:"等 B 的样本回来后，再看原 B 的会话列表。"});
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.some(row=>row.text==="收到，结束后对照原工作区。")).toBe(true),{timeout:3500});
      renameSync(project.path,project.path+"-original");
      mkdirSync(project.path);
      expect(bindProjectDirectory(project.path).directoryId).not.toBe(workspace.directoryId);
      ledger.transition({runId:task,state:"result",result:"文件工作已完成。"},1);
      await ipc("refresh-tasks");
      await vi.waitFor(()=>expect(ledger.notices().map(n=>n.text)).toEqual([partial]),{timeout:4000});
      expect(ledger.all().find(run=>run.kind==="parent")?.state).toBe("attention");
      await ipc("send",{text:"另一个问题，帮我看 C 的项目会话。"});
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.some(row=>row.text==="已单独查看 C 的项目会话。")).toBe(true),{timeout:3500});
    } finally {
      await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  },15000);

  it("shows actual assistant text during work and keeps the final reply in Pi history", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-create-conversation-"));
    vi.stubEnv("EASYMINT_HOME",home);
    vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
    const project={id:"project-b",name:"B",path:home,exists:true};
    const sessionId=randomUUID();
    const opening="我先在 B 开一个会话查天气。";
    const progress="会话已经建好，我再核对提交状态。";
    const hidden="这是工具之间的处理过程。";
    const reply="我在 B 创建了「天气查询」，已经提交查天气的要求。";
    const release=gate();
    const releaseReply=gate();
    const create=vi.fn(async()=>{
      await release.ready;
      return {projectId:project.id,sessionId,title:"天气查询"};
    });
    const send=vi.fn(async()=>({projectId:project.id,sessionId,title:"天气查询",taskId:randomUUID(),execution:1,state:"recorded" as const}));
    try {
      const {registerMintBot}=await import("../__fixtures__/mintbot-test-host");
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"mibo-create-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
      fixture.models=runtime;fixture.model=faux.getModel();
      registerMintBot({getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0],
        {} as Parameters<typeof registerMintBot>[1],{list:()=>[project],get:()=>project} as unknown as Parameters<typeof registerMintBot>[2],
        {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload",{
          projectHistory:{read:vi.fn()},projectSessions:{create,send},
        });
      const ipc = fixtureIpc();
      await ipc("open",undefined);
      const liveViews:MintBotView[]=[];
      fixture.onChange=()=>{void Promise.resolve(ipc("view") as Promise<MintBotView>).then(view=>liveViews.push(view));};
      faux.setResponses([
        context=>{
          const tools=getCurrentTools(context.messages);
          expect(tools.some(tool=>tool.name==="create_project_session")).toBe(true);
          expect(JSON.stringify(tools)).not.toMatch(/replyOnAccept|presentFinal/u);
          return fauxAssistantMessage([{type:"text",text:opening},fauxToolCall("create_project_session",{
            projectId:project.id,title:"天气查询",instruction:"查天气",userAuthorization:"在 B 创建开发会话查天气。",
          },{id:"create"})],{stopReason:"toolUse"});
        },
        context=>{
          expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"create",isError:false});
          expect(JSON.stringify(context.messages.at(-1)?.content)).toContain(sessionId);
          return fauxAssistantMessage([fauxThinking(hidden),{type:"text",text:progress},
            fauxToolCall("react_to_message",{emoji:"✅"},{id:"reaction-after-create"})],{stopReason:"toolUse"});
        },
        async context=>{
          expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"reaction-after-create",isError:true});
          await releaseReply.ready;
          return fauxAssistantMessage(reply);
        },
        context=>{
          expect(context.messages.filter(message=>message.role==="assistant" && JSON.stringify(message.content).includes(reply))).toHaveLength(1);
          return fauxAssistantMessage("刚才创建的会话叫「天气查询」。");
        },
      ]);
      await ipc("send",{text:"在 B 创建开发会话查天气。"});
      await vi.waitFor(()=>expect(create).toHaveBeenCalledOnce());
      await vi.waitFor(()=>expect(liveViews.some(view=>view.busy && view.messages.filter(row=>row.role==="assistant").map(row=>row.text).join("\n")===opening)).toBe(true));
      expect(send).not.toHaveBeenCalled();
      release.release();
      await vi.waitFor(()=>expect(liveViews.some(view=>view.busy && view.messages.filter(row=>row.role==="assistant").map(row=>row.text).join("\n")===opening+"\n"+progress)).toBe(true));
      releaseReply.release();
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.filter(row=>row.role==="assistant").map(row=>row.text)).toEqual([opening,progress,reply]));
      expect(create).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledOnce();
      await ipc("send",{text:"刚才的会话叫什么？"});
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toContain("刚才创建"));
      const journal = botSessionFile(path.join(home,"mintbot"),fixtureGeneration);
      const manager = SessionManager.open(journal);
      expect(manager.getCwd()).toBe(path.join(home,"mintbot"));
      const entries=manager.getBranch();
      expect(entries.find(e=>e.type==="message" && e.message.role==="assistant" && JSON.stringify(e.message.content).includes(reply))).toBeTruthy();
      expect(entries.some(e=>e.type==="custom_message" && e.customType==="mintbot-ack")).toBe(false);
      const directory=path.dirname(journal);
      const reopened=new MintBotTimeline(journal,directory,fixtureGeneration,new MintBotInputs(directory, fixtureGeneration),new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{}));
      expect((await reopened.page()).messages.filter(row=>row.role==="assistant").map(row=>row.text)).toEqual([opening,progress,reply,"刚才创建的会话叫「天气查询」。"]);
    } finally {
      fixture.onChange=undefined;
      release.release();
      releaseReply.release();
      await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("publishes a normal task reply after the current user turn and links a later foreground delivery", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-normal-delivery-"));
    vi.stubEnv("EASYMINT_HOME",home);
    vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
    const directory=path.join(home,"mintbot");
    const entered=gate(), release=gate();
    try {
      const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
      const faux=fauxProvider({provider:"mibo-delivery-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
      runtime.registerNativeProvider(faux.provider);
      await runtime.refresh({allowNetwork:false});
      fixture.models=runtime;
      fixture.model=faux.getModel();
      mkdirSync(directory,{recursive:true});
      const {registerMintBot}=await import("../__fixtures__/mintbot-test-host");
      const store={getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0];
      registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
        {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
      const ipc = fixtureIpc();
      await ipc("open",undefined);
      const ledger=new MintBotHandoff(botTaskFile(directory, fixtureGeneration),()=>{});
      const worker=(id:string,title:string)=>ledger.record({id,runId:id,revision:1,state:"running",kind:"research",title,instruction:title});
      const current=randomUUID(), pending=randomUUID();
      worker(current,"第一项核对");
      faux.setResponses([
        async()=>{ entered.release();await release.ready;return fauxAssistantMessage("先回答你刚才的另一个问题。"); },
        context=>{
          expect(JSON.stringify(context.messages)).toContain("先回答你刚才的另一个问题。");
          expect(JSON.stringify(context.messages)).toContain("执行端原始结论");
          expect(getCurrentTools(context.messages).some(tool=>tool.name==="react_to_message")).toBe(true);
          return fauxAssistantMessage("第一项查完了，样本可以读回。");
        },
      ]);
      await ipc("send",{text:"先聊另一件事。"});
      await entered.ready;
      ledger.transition({runId:current,state:"result",result:"执行端原始结论"},1);
      expect(ledger.notices()).toEqual([]);
      expect(ledger.deliveryReceipts([current],Infinity).get(current)).toMatchObject({state:"pending"});
      release.release();
      await vi.waitFor(()=>expect(ledger.notices().map(notice=>notice.text)).toEqual(["第一项查完了，样本可以读回。"]),{timeout:5000});
      expect(ledger.deliveryReceipts([current],Infinity).get(current)).toMatchObject({state:"published",noticeId:expect.any(String)});
      expect((await ipc("view") as MintBotView).messages.filter(message=>message.text==="第一项查完了，样本可以读回。")).toHaveLength(1);
      const receipts=new MintBotInputs(directory,fixtureGeneration);
      const deliveredNotice=ledger.notices()[0]!;
      const {MiBoFileStore}=await import("../mibo-file-store");
      const blobRoot=path.join(directory,"delivered-files");
      const actualFile=await new MiBoFileStore(blobRoot).receive({id:randomUUID(),owner:deliveredNotice.mainEventId!,name:"synthetic-fixture.txt"},
        (async function*(){yield Buffer.from("demo");})());
      receipts.registerFile(actualFile);
      const fileMeta={id:actualFile.id,path:actualFile.name,size:actualFile.size};
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{taskId:current},{id:"read-task-proof"}),{stopReason:"toolUse"}),
        context=>{
          const output=context.messages.at(-1);
          if(output?.role!=="toolResult")throw new Error("Expected task evidence");
          const body=output.content.find(block=>block.type==="text");
          expect(body && JSON.parse(body.text)).toMatchObject({files:[],publishedFiles:[fileMeta],notices:[{noticeId:deliveredNotice.id,files:[fileMeta]}]});
          return fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{noticeId:deliveredNotice.id},{id:"read-notice-proof"}),{stopReason:"toolUse"});
        },
        context=>{
          const output=context.messages.at(-1);
          if(output?.role!=="toolResult")throw new Error("Expected notice evidence");
          const body=output.content.find(block=>block.type==="text");
          expect(body && JSON.parse(body.text)).toMatchObject({files:[fileMeta]});
          return fauxAssistantMessage("那份文件已经在原回报里。这条只说明交付状态。");
        },
      ]);
      await ipc("send",{text:"只核对先前是否收到文件，不用再发。"});
      await vi.waitFor(async()=>{
        const rows=(await ipc("view") as MintBotView).messages;
        expect(rows.find(row=>row.noticeId===deliveredNotice.id)?.files).toEqual([fileMeta]);
        expect(rows.at(-1)?.text).toBe("那份文件已经在原回报里。这条只说明交付状态。");
        expect(rows.at(-1)?.files).toBeUndefined();
      },{timeout:5000});
      const branch = SessionManager.open(botSessionFile(directory, fixtureGeneration), directory).getBranch();
      const wakeReceipt = branch.find(entry => entry.type === "custom_message" && entry.customType === "mintbot-task-event");
      expect(wakeReceipt).toBeDefined();
      expect(JSON.stringify(wakeReceipt)).not.toContain("执行端原始结论");
      const decision = branch.find(entry => entry.type === "custom" && entry.customType === "mintbot-event-disposition");
      expect(decision).toMatchObject({ data: { replyId: expect.any(String) } });
      expect(JSON.stringify(decision)).not.toContain("第一项查完了，样本可以读回。");
      expect(readMintBotEventDisposition(branch, ledger.notices()[0]!.mainEventId!)).toMatchObject({
        outcome: "delivered", text: "第一项查完了，样本可以读回。",
      });

      // Reading the old receipt above did not attach anything. An explicit send, even
      // repeated by the model, attaches the original artifact once to the new reply.
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("send_file",{fileId:actualFile.id},{id:"resend-one"}),{stopReason:"toolUse"}),
        fauxAssistantMessage(fauxToolCall("send_file",{fileId:actualFile.id},{id:"resend-again"}),{stopReason:"toolUse"}),
        context=>{
          const result=context.messages.at(-1);
          if(result?.role!=="toolResult" || result.isError) throw new Error("expected a successful resend");
          return fauxAssistantMessage("这条附上同一个文件。");
        },
      ]);
      await ipc("send",{text:"还是放这条上吧。"});
      await vi.waitFor(async()=>{
        const rows=(await ipc("view") as MintBotView).messages;
        expect(rows.at(-1)).toMatchObject({role:"assistant",text:"这条附上同一个文件。",files:[fileMeta]});
        expect(rows.find(row=>row.noticeId===deliveredNotice.id)?.files).toEqual([fileMeta]);
      },{timeout:5000});
      expect(readdirSync(blobRoot)).toEqual([actualFile.id]);

      worker(pending,"第二项核对");
      ledger.transition({runId:pending,state:"result",result:"另一份已取得的终稿"},1);
      const interrupted=ledger.claimMainEvent()!;
      expect(interrupted.taskId).toBe(pending);
      ledger.interruptMainEvent(interrupted.id,"旧回合缺少处置");
      const another=randomUUID();
      worker(another,"第三项核对");
      ledger.transition({runId:another,state:"result",result:"第三份已取得的终稿"},1);
      const interruptedAnother=ledger.claimMainEvent()!;
      expect(interruptedAnother.taskId).toBe(another);
      ledger.interruptMainEvent(interruptedAnother.id,"旧回合缺少处置");
      const omitted=randomUUID();
      worker(omitted,"第四项核对");
      ledger.transition({runId:omitted,state:"result",result:"第四项正文不会被实际发出"},1);
      const interruptedOmitted=ledger.claimMainEvent()!;
      expect(interruptedOmitted.taskId).toBe(omitted);
      ledger.interruptMainEvent(interruptedOmitted.id,"旧回合缺少处置");
      const completeReply="第二项结果已核对，可以照此继续。\n\n另一份已取得的终稿\n\n第三份已取得的终稿";
      faux.setResponses([
        fauxAssistantMessage([
          fauxToolCall("read_mintbot_tasks",{taskId:pending,deliverInReply:true},{id:"read-result"}),
          fauxToolCall("read_mintbot_tasks",{taskId:another,deliverInReply:true},{id:"read-another"}),
          fauxToolCall("read_mintbot_tasks",{taskId:omitted,deliverInReply:true},{id:"read-but-omit"}),
        ],{stopReason:"toolUse"}),
        context=>{
          const outputs=context.messages.filter(item=>item.role==="toolResult"&&["read-result","read-another"].includes(item.toolCallId));
          const bodies=outputs.map(output=>output.role==="toolResult"?output.content.find(block=>block.type==="text"):undefined);
          expect(bodies.map(body=>body&&JSON.parse(body.text))).toMatchObject([
            {delivery:{state:"interrupted"},result:"另一份已取得的终稿"},
            {delivery:{state:"interrupted"},result:"第三份已取得的终稿"},
          ]);
          return fauxAssistantMessage(completeReply);
        },
      ]);
      await ipc("send",{text:"把第二和第三项的结果告诉我。"});
      await vi.waitFor(()=>{
        const receipts=ledger.deliveryReceipts([pending,another],Infinity);
        const replyEntryId=receipts.get(pending)?.replyEntryId;
        expect(replyEntryId).toEqual(expect.any(String));
        expect(receipts.get(another)).toMatchObject({state:"published",replyEntryId});
      },{timeout:5000});
      expect(ledger.hasUnpublishedFinal(pending)).toBe(false);
      expect(ledger.hasUnpublishedFinal(another)).toBe(false);
      expect(ledger.hasUnpublishedFinal(omitted)).toBe(true);
      expect(ledger.deliveryReceipts([omitted],Infinity).get(omitted)?.replyEntryId).toBeUndefined();
      expect(ledger.withdrawUndelivered(omitted)).toBe(true);
      expect(ledger.publishPending()).toBe(0);
      expect(ledger.notices()).toHaveLength(1);
      expect((await ipc("view") as MintBotView).messages.filter(message=>message.text===completeReply)).toHaveLength(1);

      const receipt=ledger.deliveryReceipts([pending],Infinity).get(pending)!;
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{taskId:pending},{id:"check-delivery"}),{stopReason:"toolUse"}),
        context=>{
          const output=context.messages.at(-1);
          if(output?.role!=="toolResult") throw new Error("Expected a delivery status");
          const body=output.content.find(block=>block.type==="text");
          expect(body && JSON.parse(body.text)).toMatchObject({
            delivery:{state:"published",replyRef:fixtureGeneration + ":pi/"+receipt.replyEntryId},pendingFinal:false,
          });
          return fauxAssistantMessage("第二项刚才已经发给你了。");
        },
      ]);
      await ipc("send",{text:"第二项已经发了吗？"});
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text)
        .toBe("第二项刚才已经发给你了。"),{timeout:5000});
      expect(ledger.notices()).toHaveLength(1);

      const noReply=randomUUID();
      worker(noReply,"第三项核对");
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("finish_task_report",{outcome:"delivered"},{id:"only-status"}),{stopReason:"toolUse"}),
        fauxAssistantMessage([]),
      ]);
      ledger.transition({runId:noReply,state:"result",result:"尚无 MiBo 答复的执行端正文"},1);
      await ipc("refresh-tasks");
      await vi.waitFor(()=>expect(ledger.deliveryReceipts([noReply],Infinity).get(noReply)).toMatchObject({state:"interrupted"}));
      expect(ledger.hasUnpublishedFinal(noReply)).toBe(true);
      expect(ledger.notices()).toHaveLength(1);
      expect((await ipc("view") as MintBotView).messages.some(row=>row.text.includes("执行端正文"))).toBe(false);

      const failed=randomUUID();
      worker(failed,"第四项核对");
      const failureReply="第四项没有完成，原始资料无法访问。";
      faux.setResponses([context=>{
        expect(JSON.stringify(context.messages)).toContain("原始资料无法访问");
        return fauxAssistantMessage(failureReply);
      }]);
      ledger.transition({runId:failed,state:"failed",error:"原始资料无法访问"},1);
      await ipc("refresh-tasks");
      await vi.waitFor(async()=>{
        expect(ledger.details(failed)[0]).toMatchObject({state:"failed",mainReview:{outcome:"partial",text:failureReply}});
        expect((await ipc("view") as MintBotView).messages.filter(message=>message.text===failureReply)).toHaveLength(1);
      });

      const incomplete=randomUUID();
      worker(incomplete,"第五项核对");
      const workerReport="已核对目录。".repeat(350)+"仍缺实际运行回执。";
      const partialReply="第五项已核对目录，实际运行还待补验。";
      faux.setResponses([context=>{
        expect(JSON.stringify(context.messages)).toContain("仍缺实际运行回执。");
        return fauxAssistantMessage(partialReply);
      }]);
      ledger.report(incomplete,1,"terminal","incomplete",workerReport);
      ledger.transition({runId:incomplete,state:"result",result:workerReport},1);
      await ipc("refresh-tasks");
      await vi.waitFor(async()=>{
        expect(ledger.details(incomplete)[0]).toMatchObject({state:"attention",mainReview:{outcome:"partial",text:partialReply}});
        expect(ledger.deliveryReceipts([incomplete],Infinity).get(incomplete)).toMatchObject({state:"published"});
        expect((await ipc("view") as MintBotView).messages.filter(message=>message.text===partialReply)).toHaveLength(1);
      });
    } finally {
      release.release();
      await fixture.pause?.(true); fixture.pause=undefined;fixture.handlers.clear();
      vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  },15000);
}
