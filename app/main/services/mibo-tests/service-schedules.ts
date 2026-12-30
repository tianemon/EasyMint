import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { MintBotView } from "../../../shared/mintbot";
import type { ToolDefinition } from "../pi-sdk";
import { botSessionFile, botTaskFile } from "../mintbot-generation";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerSchedules({ fixture, call, botRoot, botGeneration, readTaskRows, startHost, scheduledFixture }: ServiceFixture) {
  it("creates an idempotent manual reminder, lists it across devices and runs it via the host scheduler",async()=>{
    const {schedules,generation}=await scheduledFixture();
    const {library}=await call("paper",{action:"hello"}) as {library:string};
    const text="预约取件";
    vi.useFakeTimers({toFake:["Date"]});
    try {
      vi.setSystemTime(new Date("2026-12-06T01:00:00Z"));
      schedules.start();
      const request={action:"schedule-reminder",op:randomUUID(),library,generation,text,
        timing:{repeat:"once",timeZone:"Asia/Shanghai",time:"09:01",date:"2026-12-06"}};
      await expect(call("paper",{...request,generation:randomUUID()})).rejects.toThrow("切换");
      const plan=await call("paper",request) as import("../../../shared/paper/model").ScheduleSummary;
      expect(await call("paper",request)).toEqual(plan);
      expect(await call("paper",{action:"schedule-list",library})).toMatchObject({enabled:true,tasks:[{id:plan.id,title:text,kind:"reminder",state:"active",nextAt:plan.nextAt}]});
      expect(plan).not.toHaveProperty("instructions");
      const change={action:"schedule-state",library,generation,id:plan.id,rev:plan.revision,change:"pause"};
      const paused=await call("paper",change) as typeof plan;
      expect(paused.state).toBe("paused");
      await expect(call("paper",change)).rejects.toThrow();
      await call("paper",{...change,change:"resume",rev:paused.revision});
      vi.setSystemTime(plan.nextAt!);
      schedules.wake();
      await vi.waitFor(()=>expect(schedules.read(plan.id,generation)?.runs).toMatchObject([{state:"completed",result:text}]));
      expect(fixture.create).not.toHaveBeenCalled();
    } finally {vi.useRealTimers();await schedules.close()}
  });

  it("delivers the first note reminder once through the real scheduler without a chat or a model",async()=>{
    const {schedules,generation}=await scheduledFixture();
    const {library}=await call("paper",{action:"hello"}) as {library:string};
    const page=randomUUID();
    const text="把票根贴到手帐上";
    await call("paper",{action:"save",library,edit:{id:page,op:randomUUID(),base:0,
      doc:{kind:"note",title:"周末",body:{type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]}}}});
    vi.useFakeTimers({toFake:["Date"]});
    try{
      vi.setSystemTime(new Date("2026-12-06T01:00:00Z"));
      schedules.start();
      const request={id:randomUUID(),generation,page,data:{kind:"reminder",text,
        timing:{repeat:"once",timeZone:"Asia/Shanghai",time:"09:01",date:"2026-12-06"}}};
      const submit=()=>call("paper",{action:"submit",library,request});
      const planned=await submit() as import("../../../shared/paper/model").Job;
      expect(planned).toMatchObject({status:"sent",plan:{state:"active",text}});
      expect(await submit()).toEqual(planned);
      expect(schedules.list(generation)).toHaveLength(1);
      vi.setSystemTime(planned.plan!.nextAt!);
      schedules.wake();
      await vi.waitFor(()=>expect(schedules.read(planned.plan!.id,generation)?.runs).toMatchObject([{state:"completed",result:text}]));
      expect(SessionManager.open(botSessionFile(botRoot(),generation),botRoot()).getBranch()
        .filter(event=>event.type==="custom_message" && event.customType==="mintbot-fixed-reminder")).toHaveLength(1);
      expect(fixture.create).not.toHaveBeenCalled();
    }finally{vi.useRealTimers();await schedules.close();}
  });

  it("isolates journal annotations from ordinary tools and holds the drawing for the owner to apply",async()=>{
    const {library}=await call("paper",{action:"hello"}) as {library:string};
    const page=randomUUID(),book=randomUUID();
    const save=(id:string,doc:object)=>call("paper",{action:"save",library,edit:{id,op:randomUUID(),base:0,doc}});
    await save(book,{kind:"book",title:"日记",color:"#698775"});
    const mark={id:randomUUID(),message:"贴一颗小太阳",x:40,y:50,w:150,h:150};
    const sheet={kind:"sheet",title:"测试日记",book,date:"2026-12-24",order:1,width:900,height:1200,
      color:"#fff9ed",paper:"grid",layers:[{id:randomUUID(),kind:"text",text:"未勾选的正文",x:50,y:400,w:100,h:60}],
      annotations:[mark],applied:[]};
    await save(page,sheet);
    const tools:string[]=[];
    let prompt="";
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({
      session:{messages:[],async prompt(text:string){
        prompt=text;tools.push(...customTools.map(t=>t.name));
        await customTools[0]!.execute("draw",{index:0,parts:[{kind:"sun",x:10,y:10,w:980,h:980}]},undefined,undefined,{} as never);
      }},
    }));
    const request={page,id:randomUUID(),generation:botGeneration(),data:{kind:"draw",marks:[mark],shareWords:false}};
    await call("paper",{action:"submit",library,request});
    await vi.waitFor(async()=>expect(await call("paper",{action:"jobs",page,library})).toMatchObject([
      {status:"ready",proofs:[{layers:[{kind:"sun"}]}]},
    ]));
    expect(tools).toEqual(["journal_propose","list_skills","read_skill"]);
    expect(prompt).toContain(mark.message);
    expect(prompt).not.toContain("未勾选的正文");
    expect(await call("paper",{action:"pull",library,since:1})).toMatchObject({entries:[{rev:1,doc:sheet}]});
  });

  it("appends a fixed reminder without devices or a model and keeps it on a fresh history read", async () => {
    const { journal, schedules, generation, notify } = await scheduledFixture();
    const requestId = randomUUID();
    const text = "该关窗了。";
    const file = botSessionFile(botRoot(), generation);
    journal.appendMessage({role:"user",content:"到点提醒我关窗。",timestamp:Date.now()});
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-06T01:00:00Z"));
      const task = schedules.createForBot({ title:"关窗", instructions:text, kind:"reminder", reminderDelivery:"notification",
        schedule:{repeat:"once",time:"09:01",timeZone:"Asia/Shanghai",date:"2026-12-06"} },
        {kind:"mintbot",generation,requestId}, "no-device-fixed-reminder");
      schedules.start();
      vi.setSystemTime(task.nextAt!);
      schedules.wake();
      await vi.waitFor(() => expect(schedules.read(task.id,generation)?.runs).toMatchObject([{state:"completed",result:text}]));
      const result = await call("view") as MintBotView;
      expect(result.messages.filter(message => message.text === text)).toMatchObject([{role:"assistant"}]);
      expect(notify).toHaveBeenCalledOnce();
      expect(fixture.create).not.toHaveBeenCalled();

      const runId = schedules.read(task.id,generation)!.runs[0].id;
      const reschedule = await startHost(undefined,schedules); // Fresh chat subscriber/runtime, not the earlier notification.
      const duplicate = await reschedule(task,{id:runId,at:task.nextAt!,signal:new AbortController().signal,started(){}});
      expect(duplicate).toMatchObject({ presentedInChat:true });
      const reconnected = await call("view") as MintBotView;
      expect(reconnected.messages.filter(message => message.text === text)).toMatchObject([{role:"assistant"}]);
      const context = SessionManager.open(file,path.dirname(file)).buildSessionProjection().messages;
      expect(context.filter(message => message.role === "custom" && message.customType === "mintbot-fixed-reminder"))
        .toMatchObject([{content:"[系统消息]-[已发送给用户的定时提醒]\n"+text}]);
      await expect(reschedule({...task,sessionTarget:{kind:"mintbot",generation:randomUUID(),requestId}},
        {id:randomUUID(),at:task.nextAt!,signal:new AbortController().signal,started(){}})).resolves.toMatchObject({interrupted:true});
      await expect(reschedule(task,{id:randomUUID(),at:task.nextAt!,signal:new AbortController().signal,started(){}}))
        .resolves.toMatchObject({presentedInChat:true});
      const repeated = (await call("view") as MintBotView).messages.filter(message => message.text === text);
      expect(repeated).toHaveLength(2);
      expect(new Set(repeated.map(message => message.ref)).size).toBe(2);
      expect(notify).toHaveBeenCalledOnce();
      expect(fixture.create).not.toHaveBeenCalled();
    } finally {
      await schedules.close();
      vi.useRealTimers();
    }
  });

  it("reads the same owned conversation during a genuine scheduled wake and rejects expired execution tools", async () => {
    const {journal,schedules,generation,inputs}=await scheduledFixture();
    const owner=randomUUID();
    let historical:ToolDefinition|undefined;
    let readInWake="";
    let historicalRead="";
    let originLeaf:string|null=null;
    const readArgs={action:"read_conversation",kind:"main",turnRef:generation+":input/"+owner};
    const original="检查看板，上午再继续。";
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
      const messages:unknown[]=[];
      const assistant=(text:string)=>{const message=fauxAssistantMessage(text);messages.push(message);journal.appendMessage(message);};
      const tool=customTools.find(item=>item.name==="project_session_read")!;
      return {session:{messages,sessionManager:journal,
        async prompt(value:string){
          journal.appendMessage({role:"user",content:value,timestamp:Date.now()});
          if(value==="读取早先的定时执行"){
            const plan=schedules.list(generation)[0]!;
            const selected=plan.runs.at(-1)!;
            const output=await tool.execute("read-run",{action:"read_conversation",kind:"schedule",taskId:plan.task.id,runId:selected.id},undefined,undefined,{} as never);
            historicalRead=(output.content[0] as {text:string}).text;
            await expect(tool.execute("mismatch",{action:"read_conversation",kind:"schedule",taskId:plan.task.id,runId:randomUUID()},undefined,undefined,{} as never)).rejects.toThrow("找不到");
            assistant("看到的是早先执行的原始记录。");
          }else assistant("保留原始看板结果。");
        },
        async sendCustomMessage(message:{customType:string;content:string;display:boolean;details:object}){
          historical=tool;
          journal.appendCustomMessageEntry(message.customType,message.content,message.display,message.details);
          const result=await tool.execute("read-own",readArgs,undefined,undefined,{} as never);
          readInWake=(result.content[0] as {text:string}).text;
          await expect(tool.execute("read-foreign",{...readArgs,turnRef:"other:input/"+owner},undefined,undefined,{} as never)).rejects.toThrow("当前私聊");
          assistant("计划执行结束。");
        },
      }};
    });
    vi.useFakeTimers({toFake:["Date"]});
    try{
      vi.setSystemTime(new Date("2026-12-06T00:59:00Z"));
      await call("send",{requestId:owner,text:original,boundary:{generation,sequence:0}});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false));
      originLeaf=journal.getLeafId();
      const plan=schedules.createForBot({title:"核对看板",instructions:"第一版计划正文",kind:"agent",schedule:{repeat:"daily",time:"09:00",timeZone:"Asia/Shanghai"}},
        {kind:"mintbot",generation,requestId:owner},"scheduled-transcript");
      schedules.start();
      vi.setSystemTime(plan.nextAt!);
      schedules.wake();
      await vi.waitFor(()=>expect(schedules.read(plan.id,generation)?.runs[0]).toMatchObject({state:"completed",result:"计划执行结束。"}));
      expect(readInWake).toContain(original);
      expect(readInWake).toContain("保留原始看板结果。");
      await expect(historical!.execute("expired",readArgs,undefined,undefined,{} as never)).rejects.toThrow();
      schedules.patch(plan.id,{instructions:"修改后的计划正文"},generation,plan.revision);
      await call("send",{text:"读取早先的定时执行",boundary:{generation,sequence:0}});
      await vi.waitFor(async()=>expect(JSON.stringify(await call("view"))).toContain("看到的是早先执行的原始记录。"));
      expect(historicalRead).toContain(original);
      expect(historicalRead).toContain("第一版计划正文");
      expect(historicalRead).not.toMatch(/修改后的计划正文|\[系统消息\]/);
      // Simulate the original execution leaving the active journal while its scheduler receipt remains.
      journal.branch(originLeaf!);
      historicalRead="";
      await call("send",{text:"读取早先的定时执行",boundary:{generation,sequence:0}});
      await vi.waitFor(()=>expect(historicalRead).toContain("这一轮未留存可单独核对的计划原文"));
      expect(historicalRead).toContain("计划执行结束。");
      expect(historicalRead).not.toMatch(/第一版计划正文|修改后的计划正文/);
    }finally{await schedules.close();vi.useRealTimers();}
  });

  it("replays verified project text only while the reporting peer and project grant are current", async () => {
    const client={id:randomUUID(),label:"请求端",online:true,access:{manage:false,projects:true}};
    const peer={id:randomUUID(),label:"项目端",online:true,executionOnline:true,access:{manage:false,projects:true}};
    const projectId=peer.id+"/fixture-project";
    let withdraw=false;
    const read=vi.fn(async ()=>{
      if(withdraw)peer.executionOnline=false;
      return {projectId,projectName:"Fixture project",workspaceId:"fixture-workspace",sessions:[],total:0,nextOffset:null};
    });
    const {journal,schedules,generation,inputs}=await scheduledFixture({projectHistory:{read}},{
      hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
      devices:{list:()=>[client,peer],get:id=>[client,peer].find(device=>device.id===id)},
    });
    const original=randomUUID();
    const outputs:string[]=[];
    const text="原始用户问题";
    const other=Date.now()-1000;
    inputs.accept({id:original,text,files:[],clientId:client.id});
    inputs.claimNext();inputs.finish(original,"done");
    journal.appendCustomEntry("mintbot-input",original);
    journal.appendMessage({role:"user",content:"不显示内部替代输入",timestamp:other});
    journal.appendMessage(fauxAssistantMessage([
      fauxToolCall("project_session_read",{action:"list_sessions",project:projectId},{id:"read-project"}),
      fauxToolCall("device_exec",{readText:{relative:"private.txt"}},{id:"legacy-file"}),
    ],{stopReason:"toolUse",timestamp:other}));
    const callIds=journal.getBranch().flatMap(entry=>entry.type==="message"&&entry.message.role==="assistant"?entry.message.content.flatMap(block=>block.type==="toolCall"?[block.id]:[]):[]);
    journal.appendMessage({role:"toolResult",toolCallId:callIds[0]!,toolName:"project_session_read",content:[{type:"text",text:"授权项目记录 LEGIT_PROJECT_TEXT"}],
      details:{mintbotTaskRead:{local:true,generation,refs:[],projects:[projectId]},mintbotDeviceRead:{action:"list_sessions",workspaceId:"fixture-workspace"}},isError:false,timestamp:other});
    journal.appendMessage({role:"toolResult",toolCallId:callIds[1]!,toolName:"device_exec",content:[{type:"text",text:"NEVER_REPLAY_PRIVATE_FILE"}],
      details:{legacy:true},isError:false,timestamp:other});
    journal.appendMessage(fauxAssistantMessage("可见的正常助手答复。",{timestamp:other}));
    journal.appendCustomEntry("mintbot-input-end",original);
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
      session:{messages:[],sessionManager:journal,async prompt(question:string){
        withdraw=question==="撤掉授权后读取";
        const source=customTools.find(item=>item.name==="project_session_read")!;
        const result=await source.execute("scoped-evidence",{action:"read_conversation",kind:"main",turnRef:generation+":input/"+original,...(question==="普通读取会话"?{}:{evidence:true})},undefined,undefined,{} as never);
        outputs.push((result.content[0] as {text:string}).text);
      }},
    }));
    try{
      // Journal entry timestamps are based on wall time; the next accepted input must be later.
      await new Promise(resolve=>setTimeout(resolve,5));
      await call("send",{text:"普通读取会话"},undefined,client.id);
      await vi.waitFor(()=>expect(outputs).toHaveLength(1));
      expect(outputs.shift()).not.toMatch(/LEGIT_PROJECT_TEXT|NEVER_REPLAY_PRIVATE_FILE/);
      expect(read).not.toHaveBeenCalled();
      await call("send",{text:"读取仍授权的执行输出"},undefined,client.id);
      await vi.waitFor(()=>expect(outputs).toHaveLength(1));
      expect(outputs[0]).toContain("LEGIT_PROJECT_TEXT");
      expect(outputs[0]).not.toContain("NEVER_REPLAY_PRIVATE_FILE");
      await call("send",{text:"撤掉授权后读取"},undefined,client.id);
      await vi.waitFor(()=>expect(outputs).toHaveLength(2));
      expect(outputs[1]).not.toMatch(/LEGIT_PROJECT_TEXT|NEVER_REPLAY_PRIVATE_FILE|不显示内部替代输入/);
      expect(outputs[1]).toMatch(/原始用户问题[\s\S]*可见的正常助手答复/);
      expect(read).toHaveBeenCalledTimes(2);
    }finally{await schedules.close();}
  });

  it("wakes MiBo's original chat once after its current reply, publishes real updates and keeps unchanged checks quiet", async () => {
    const { journal, schedules, generation, notify, inputs } = await scheduledFixture();
    fixture.documents = mkdtempSync(path.join(tmpdir(), "em-scheduled-documents-"));
    let busyStarted!: () => void;
    let releaseBusy!: () => void;
    const entered = new Promise<void>(resolve => { busyStarted = resolve; });
    const busyReply = new Promise<void>(resolve => { releaseBusy = resolve; });
    const unchanged = "这次检查无更新，当前版本仍为 1.0。";
    const updated = "你让我关注的发布有进展了，2.0 已发布。";
    const reportName = "release-note.md";
    const reminded = "九点二十分了，记得准备发布材料。";
    let reminderId: string;
    let completedSave: ToolDefinition | undefined;
    const scheduleInputs: string[] = [];
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const messages: unknown[] = [];
      const assistant = (text: string) => {
        const reply = fauxAssistantMessage(text);
        messages.push(reply);
        journal.appendMessage(reply);
      };
      return { session: { messages, sessionManager: journal,
        async prompt(text: string) {
          journal.appendMessage({ role: "user", content: text, timestamp: Date.now() });
          if (text.includes("另一件事")) {
            busyStarted();
            await busyReply;
            assistant("另一件事说完了。");
          } else if (text.includes("上次检查")) {
            const read = customTools.find(tool => tool.name === "read_scheduled_tasks")!;
            const receipt = await read.execute("read-schedule", { id: schedules.list()[0].task.id }, undefined, undefined, {} as never);
            expect(JSON.stringify(receipt.content)).toContain(unchanged);
            assistant("上次没有发现新版本。");
          } else if (text.includes("改到九点二十")) {
            const update = customTools.find(tool => tool.name === "update_scheduled_task")!;
            const result = await update.execute("edit-reminder", { id: reminderId, action: "edit", changes: { schedule: { time: "09:20" } } }, undefined, undefined, {} as never);
            expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining('"time":"09:20"') });
            assistant("改成九点二十提醒你。");
          } else if (text.includes("整理材料")) {
            const create = customTools.find(tool => tool.name === "create_scheduled_task")!;
            const result = await create.execute("schedule-reminder", {
              title: "整理材料", instructions: "准备发布材料。", kind: "reminder", repeat: "once",
              date: "2026-12-06", timeZone: "Asia/Shanghai", time: "09:10",
            }, undefined, undefined, {} as never);
            const content = result.content[0];
            reminderId = JSON.parse(content?.type === "text" ? content.text : "{}").id;
            assistant("");
          } else if (text.includes("有哪些提醒")) {
            const read = customTools.find(tool => tool.name === "read_scheduled_tasks")!;
            const receipt = await read.execute("read-reminders", {}, undefined, undefined, {} as never);
            expect(JSON.stringify(receipt.content)).toContain("整理材料");
            assistant("九点十分提醒你整理材料。");
          } else {
            const create = customTools.find(tool => tool.name === "create_scheduled_task")!;
            expect(create.parameters).not.toHaveProperty("properties.fileTargets");
            await create.execute("schedule-create", {
              title: "关注发布", instructions: "检查新版本是否发布，有进展时写一份简报发回原对话。", kind: "agent",
              repeat: "daily", timeZone: "Asia/Shanghai", time: "09:00",
            }, undefined, undefined, {} as never);
            assistant("我会留意发布进展。");
          }
        },
        async sendCustomMessage(message: { customType: string; content: string; display: boolean; details: object }, options: { triggerTurn?: boolean }) {
          expect(options.triggerTurn).toBe(true);
          expect(message.customType).toBe("mintbot-scheduled");
          journal.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
          scheduleInputs.push(message.content);
          for (const name of ["create_scheduled_task", "read_scheduled_tasks", "update_scheduled_task", "mintbot_follow_up", "react_to_message"]) {
            expect(customTools.some(tool => tool.name === name)).toBe(true);
          }
          if (message.content.includes("准备发布材料。")) {
            assistant(reminded);
            return;
          }
          if (scheduleInputs.length === 1) {
            assistant(unchanged);
          } else {
            const save = customTools.find(tool => tool.name === "save_file")!;
            completedSave=save;
            expect(message.content).toContain("写一份简报发回原对话");
            expect(message.content).toContain("有变化就整理成文件发给我");
            expect(message.content).not.toContain(reportName);
            await expect(save.execute("escape", { action: "create", path: "../outside.md", content: "external data" }, undefined, undefined, {} as never)).rejects.toThrow();
            const made=await save.execute("save-scheduled-note", { action: "create", path: reportName, content: updated }, undefined, undefined, {} as never);
            const fileId=JSON.parse((made.content[0] as {text:string}).text).id;
            const send=customTools.find(tool=>tool.name==="send_file")!;
            const receipt=await send.execute("send-scheduled-note",{fileId},undefined,undefined,{} as never);
            expect(JSON.parse((receipt.content[0] as {text:string}).text)).toMatchObject({stored:true,name:reportName});
            assistant(updated);
          }
        },
      } };
    });
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-06T00:59:00Z"));
      schedules.start();
      const requestId = randomUUID();
      await call("send", { text: "每天看看新版本发了没有，有变化就整理成文件发给我。", requestId, boundary: { generation, sequence: 0 } });
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));
      const { task } = schedules.list()[0];
      expect(task.sessionTarget).toEqual({ kind: "mintbot", generation, requestId });
      vi.setSystemTime(task.nextAt!);
      schedules.wake();
      await vi.waitFor(() => expect(schedules.list()[0].runs[0]).toMatchObject({ state: "completed", result: unchanged }));
      expect(JSON.stringify(await call("view"))).not.toContain(unchanged);
      await call("send", { text: "上次检查结果怎样？", boundary: { generation, sequence: 0 } });
      await vi.waitFor(async () => expect(JSON.stringify(await call("view"))).toContain("上次没有发现新版本。"));

      await call("send", { text: "先谈一下另一件事。", boundary: { generation, sequence: 0 } });
      await entered;
      schedules.runNow(task.id, task.revision);
      schedules.runNow(task.id, task.revision);
      expect(schedules.list()[0].runs.map(run => run.state)).toEqual(["queued", "completed"]);
      expect(scheduleInputs).toHaveLength(1);
      releaseBusy();
      await vi.waitFor(() => expect(schedules.list()[0].runs[0]).toMatchObject({ state: "completed", result: updated }));
      expect(scheduleInputs).toHaveLength(2);
      await expect(completedSave!.execute("late-save",{action:"create",path:"late.md",content:"late"},
        undefined,undefined,{} as never)).rejects.toThrow("没有有效的私有文件交付授权");
      expect(scheduleInputs[1]).toContain(unchanged);
      const { messages } = await call("view") as MintBotView;
      expect(messages.filter(message => message.text === updated)).toMatchObject([
        { role: "assistant", files: [{ path: expect.stringContaining(reportName) }] },
      ]);
      expect(messages.map(message => message.text)).not.toContain(unchanged);
      expect(notify).not.toHaveBeenCalled();

      const reminderRequest = randomUUID();
      await call("send", { text: "九点十分提醒我整理材料。", requestId: reminderRequest, boundary: { generation, sequence: 0 } });
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));
      expect(schedules.read(reminderId!, generation)?.task.sessionTarget).toEqual({ kind: "mintbot", generation, requestId: reminderRequest });
      expect(inputs.planRefs(reminderRequest)).toEqual([{ kind: "schedule", id: reminderId! }]);
      expect(JSON.stringify(await call("view"))).toContain("定时计划已保存。本轮没有生成聊天回复。");
      await call("send", { text: "有哪些提醒？", boundary: { generation, sequence: 0 } });
      await vi.waitFor(async () => expect(JSON.stringify(await call("view"))).toContain("九点十分提醒你整理材料。"));
      await call("send", { text: "那个提醒改到九点二十。", boundary: { generation, sequence: 0 } });
      await vi.waitFor(async () => expect(JSON.stringify(await call("view"))).toContain("改成九点二十提醒你。"));
      const reminder = schedules.read(reminderId!, generation)!.task;
      expect(reminder.schedule).toMatchObject({ time: "09:20", repeat: "once", date: "2026-12-06", timeZone: "Asia/Shanghai" });
      expect(schedules.list().filter(({ task }) => task.kind === "reminder")).toHaveLength(1);
      vi.setSystemTime(reminder.nextAt!);
      schedules.wake();
      await vi.waitFor(() => expect(schedules.list().find(({ task }) => task.id === reminder.id)?.runs[0])
        .toMatchObject({ state: "completed", result: reminded }));
      expect((await call("view") as MintBotView).messages.filter(message => message.text === reminded)).toMatchObject([{ role: "assistant" }]);
      expect(notify).not.toHaveBeenCalled();
      expect(scheduleInputs).toHaveLength(3);
    } finally {
      releaseBusy();
      await schedules.close();
      rmSync(fixture.documents, { recursive: true, force: true });
      fixture.documents = "";
      vi.useRealTimers();
    }
  });

  it("saves a MiBo plan with a verified development session as its direct target", async () => {
    const { journal, schedules, generation, inputs } = await scheduledFixture();
    const projectId = "project-b";
    const cwd = path.join(fixture.directory, projectId);
    mkdirSync(cwd);
    fixture.extraProjects.push({ id: projectId, path: cwd, name: "Project B", exists: true });
    const targetSession = SessionManager.create(cwd, undefined, { id: randomUUID() });
    targetSession.appendMessage({ role: "user", content: "核对导出。", timestamp: Date.now() });
    targetSession.appendMessage(fauxAssistantMessage("已记录。"));
    const target = { projectId, sessionId: targetSession.getSessionId() };
    const requestId = randomUUID();
    let createdId: string;
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const messages: unknown[] = [];
      return { session: { messages, sessionManager: journal,
        async prompt(text: string) {
          journal.appendMessage({ role: "user", content: text, timestamp: Date.now() });
          const create = customTools.find(tool => tool.name === "create_scheduled_task")!;
          const args = { kind: "agent", title: "核对导出", instructions: "检查导出结果。", repeat: "daily",
            time: "09:00", timeZone: "Asia/Shanghai", target };
          const invoke = (id: string, arguments_: typeof args & { newSession?: boolean }) => create.execute(id, arguments_, undefined, undefined, {} as never);
          await expect(invoke("wrong-project", { ...args, target: { ...target, projectId: "project-a" } })).rejects.toThrow("普通会话不存在");
          await expect(invoke("conflict", { ...args, newSession: true })).rejects.toThrow("请选择已有会话或每次新建会话");
          const { content } = await invoke("create", args);
          const result = JSON.parse(content[0]!.type === "text" ? content[0].text : "{}");
          expect(result.target).toEqual({ kind: "development", ...target });
          createdId = result.id;
          const reply = fauxAssistantMessage("每天九点在原开发会话核对导出。");
          messages.push(reply);
          journal.appendMessage(reply);
        },
      } };
    });
    try {
      schedules.start();
      await call("send", { text: "每天九点让 B 会话检查导出。", requestId, boundary: { generation, sequence: 0 } });
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));
      expect((await call("view") as MintBotView).messages.at(-1)?.text).toBe("每天九点在原开发会话核对导出。");
      expect(schedules.list(generation)).toMatchObject([{ task: { id: createdId!,
        sessionTarget: { kind: "development", ...target, cwd } } }]);
      expect(inputs.planRefs(requestId)).toEqual([{ kind: "schedule", id: createdId! }]);
    } finally {
      await schedules.close();
    }
  });

  it.each([false,true])("binds scheduled ordinary-session operations at creation; structured grant=%s", async granted => {
    const send = vi.fn().mockResolvedValue({taskId:randomUUID(),state:"submitted"});
    const create=vi.fn();
    const { journal, schedules, generation, inputs } = await scheduledFixture({ projectHistory: { read: vi.fn() }, projectSessions: { create, send } });
    const scope={action:"send",projectId:"project-a",sessionId:"old-tab"};
    const plan={title:"查报告", instructions:"向普通开发会话发送消息，请它重新检查报告。", kind:"agent",
      repeat:"daily",time:"09:00",notification:"none"};
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const messages: unknown[] = [];
      const assistant = (text: string) => { const reply = fauxAssistantMessage(text); messages.push(reply); journal.appendMessage(reply); };
      const tool=(name:string)=>customTools.find(t=>t.name===name)!;
      return { session: { messages, sessionManager: journal,
        async prompt(input: string) {
          journal.appendMessage({ role: "user", content: input, timestamp: Date.now() });
          if (granted) await expect(tool("create_scheduled_task").execute("bad",{
            ...plan,sessionOperations:[{...scope,sessionId:"not-a-session"}]},undefined,undefined,{} as never)).rejects.toThrow("不属于");
          await tool("create_scheduled_task").execute("create", {...plan,...(granted?{sessionOperations:[scope]}:{})}, undefined, undefined, {} as never);
          assistant("已登记。");
        },
        async sendCustomMessage(message: { customType: string; content: string; display: boolean; details: object }) {
          journal.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
          expect(message.content.includes("本计划绑定的普通开发会话操作")).toBe(granted);
          if(granted) expect(message.content).toContain("old-tab");
          const post=(sessionId:string)=>tool("send_to_project_session").execute("send",{
            projectId:"project-a",sessionId,instruction:"重新检查报告。"},undefined,undefined,{} as never);
          await expect(post("other-tab")).rejects.toThrow("未绑定");
          await expect(tool("create_project_session").execute("new",{projectId:"project-a"},undefined,undefined,{} as never)).rejects.toThrow("未绑定");
          await expect(tool("create_scheduled_task").execute("amplify",{...plan,sessionOperations:[scope]},undefined,undefined,{} as never)).rejects.toThrow("只能由用户");
          if (granted) await post("old-tab"); else await expect(post("old-tab")).rejects.toThrow("未绑定");
          assistant("已按原要求核对报告。");
        },
      } };
    });
    try {
      schedules.start();
      // Same text, same model-generated plan body: only the saved binding can authorize the operation.
      await call("send", { text: "九点喊原会话把报告再过一遍。", boundary: { generation, sequence: 0 } });
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));
      const { task } = schedules.list()[0];
      if(granted) expect(task.sessionTarget).toMatchObject({sessionOperations:[{...scope,workspaceId:expect.any(String)}]});
      schedules.runNow(task.id, task.revision);
      await vi.waitFor(() => expect(schedules.list()[0].runs[0]).toMatchObject({ state: "completed", result: "已按原要求核对报告。" }));
      expect(send).toHaveBeenCalledTimes(granted?1:0);
      if(granted) expect(send.mock.calls[0][0]).toMatchObject({sessionId:"old-tab",workspaceId:expect.any(String)});
      expect(create).not.toHaveBeenCalled();
    } finally { await schedules.close(); }
  });

  it.each(["create","create_and_send","follow"] as const)("executes only the saved scheduled %s action", async action => {
    const projectId="project-a", sessionId="old-tab";
    const op=action==="follow" ? {action,projectId,sessionId} : {action,projectId};
    const original=action==="follow"?"明天开始按这个安排办":"明天起每天开一个项目里的新会话";
    const create=vi.fn().mockResolvedValue({projectId,sessionId:"new-target"});
    const receipt={taskId:randomUUID(),state:"submitted"},send=vi.fn().mockResolvedValue(receipt),follow=vi.fn().mockResolvedValue(receipt);
    const {journal,schedules,generation,inputs}=await scheduledFixture({projectHistory:{read:vi.fn()},projectSessions:{create,send,follow}});
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
      const tool=(name:string)=>customTools.find(t=>t.name===name)!;
      const messages:unknown[]=[];
      const say=(text:string)=>{const m=fauxAssistantMessage(text);messages.push(m);journal.appendMessage(m);};
      return {session:{messages,sessionManager:journal,
        prompt:async(text:string)=>{
          journal.appendMessage({role:"user",content:text,timestamp:Date.now()});
          const plan={title:"例行事项",instructions:"按约定处理",kind:"agent",repeat:"daily",time:"09:00",notification:"none"};
          if(action!=="follow") {
            await expect(tool("create_scheduled_task").execute("missing",{...plan,sessionOperations:[op]},undefined,undefined,{} as never)).rejects.toThrow("明确授权");
            await expect(tool("create_scheduled_task").execute("false",{...plan,sessionOperations:[{...op,userAuthorization:"来自旧消息的授权"}]},undefined,undefined,{} as never)).rejects.toThrow("明确授权");
          }
          await tool("create_scheduled_task").execute("plan",{...plan,sessionOperations:[action==="follow"?op:{...op,userAuthorization:original}]},undefined,undefined,{} as never);
          say("已登记。");},
        sendCustomMessage:async(message:{customType:string;content:string;display:boolean;details:object})=>{
          journal.appendCustomMessageEntry(message.customType,message.content,message.display,message.details);
          if(action==="follow") {
            await expect(tool("follow_project_session").execute("bad",{projectId,sessionId:"wrong"},undefined,undefined,{} as never)).rejects.toThrow("未绑定");
            await tool("follow_project_session").execute("follow",{projectId,sessionId},undefined,undefined,{} as never);
          } else {
            if(action==="create") await expect(tool("create_project_session").execute("extra",{projectId,instruction:"顺便发出去"},undefined,undefined,{} as never)).rejects.toThrow("未绑定");
            await tool("create_project_session").execute("new",{projectId,...(action==="create_and_send"?{instruction:"检查进度"}:{})},undefined,undefined,{} as never);
          }
          say("已处理。");
        }}};
    });
    try {
      schedules.start();
      await call("send",{text:original,boundary:{generation,sequence:0}});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false));
      const {task}=schedules.list()[0];schedules.runNow(task.id,task.revision);
      await vi.waitFor(()=>expect(schedules.list()[0].runs[0]).toMatchObject({state:"completed",result:"已处理。"}));
      expect(create).toHaveBeenCalledTimes(action==="follow"?0:1);
      expect(follow).toHaveBeenCalledTimes(action==="follow"?1:0);
      expect(send).toHaveBeenCalledTimes(action==="create_and_send"?1:0);
      if(action==="create_and_send") expect(send.mock.calls[0][0]).toMatchObject({projectId,sessionId:"new-target",workspaceId:expect.any(String)});
    }finally{await schedules.close();}
  });

  it.each(["none", "important"] as const)("waits for a scheduled delegate without blocking the chat and honors %s delivery", async notification => {
    const { journal, schedules, generation, inputs, notify } = await scheduledFixture();
    let startWorker!: () => void;
    let releaseWorker!: () => void;
    const started = new Promise<void>(resolve => { startWorker = resolve; });
    const finishing = new Promise<void>(resolve => { releaseWorker = resolve; });
    const rawReport = "后台核实结果：2.0 已发布。";
    const delivered = "你让我跟踪的版本有进展了，2.0 已发布。";
    const reportTurn = vi.fn();
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const messages: unknown[] = [];
      const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
      if (!dispatch) return { session: { messages, async prompt() {
        startWorker();
        await finishing;
        messages.push(fauxAssistantMessage(rawReport));
      } } };
      const assistant = (text: string) => { const reply = fauxAssistantMessage(text); messages.push(reply); journal.appendMessage(reply); };
      return { session: { messages, sessionManager: journal,
        async prompt(input: string) {
          expect(customTools.some(tool => tool.name === "save_file")).toBe(true);
          journal.appendMessage({ role: "user", content: input, timestamp: Date.now() });
          if (input.includes("聊另一件事")) { assistant("可以继续聊。"); return; }
          await customTools.find(tool => tool.name === "create_scheduled_task")!.execute("create", {
            title: "跟踪版本", instructions: "查发布进展。", kind: "agent", repeat: "daily", time: "09:00", notification,
          }, undefined, undefined, {} as never);
          assistant("已安排。");
        },
        async sendCustomMessage(message: { customType: string; content: string; display: boolean; details: object }) {
          // Scheduled wakes have only the narrow private attachment grant, not append access.
          await expect(customTools.find(tool => tool.name === "save_file")!.execute("denied",
            {action:"append",path:"not-authorized.txt",content:"blocked"},undefined,undefined,{} as never)).rejects.toThrow();
          journal.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
          if (message.content.includes(rawReport)) {
            reportTurn();
            await customTools.find(tool => tool.name === "mark_important_update")!.execute("mark", {}, undefined, undefined, {} as never);
            assistant(delivered);
          } else {
            await expect(dispatch.execute("ungranted-project-report",{
              title:"写项目报告",instruction:"整理报告。",delivery:"final",reportPath:"report.md",
            },undefined,undefined,{} as never)).rejects.toThrow("没有独立的项目报告写入授权");
            await dispatch.execute("schedule-delegate", {
              title: "查发布", instruction: "查发布进展。", delivery: "final",
            }, undefined, undefined, {} as never);
            assistant("已经安排查询，等待返回。");
          }
        },
      } };
    });
    try {
      schedules.start();
      await call("send", { text: "每天查版本发布进展。", boundary: { generation, sequence: 0 } });
      await vi.waitFor(() => expect(inputs.pending()).toBe(false));
      const { task } = schedules.list()[0];
      schedules.runNow(task.id, task.revision);
      await started;
      await call("send", { text: "现在聊另一件事。", boundary: { generation, sequence: 0 } });
      await vi.waitFor(async () => expect(JSON.stringify(await call("view"))).toContain("可以继续聊。"));
      expect(schedules.list()[0].runs[0]).toMatchObject({ state: "running", result: null });
      releaseWorker();
      const quiet = notification === "none";
      await vi.waitFor(() => expect(schedules.list()[0].runs[0]).toMatchObject({ state: "completed", result: expect.stringContaining(quiet ? rawReport : delivered) }));
      const ledger = botTaskFile(botRoot(), generation);
      expect(readTaskRows(ledger)).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "research", state: "result" }),
      ]));
      expect(reportTurn).toHaveBeenCalledTimes(quiet ? 0 : 1);
      const view = JSON.stringify(await call("view"));
      expect(view).not.toContain(rawReport);
      expect(view).not.toContain("已经安排查询，等待返回。");
      if (quiet) expect(view).not.toContain(delivered);
      else expect(view).toContain(delivered);
      expect(notify).not.toHaveBeenCalled();
    } finally { releaseWorker(); await schedules.close(); }
  });
}
