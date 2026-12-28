import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { ToolDefinition } from "../pi-sdk";
import { botChildSessionFile, botConfiguration } from "../mintbot-generation";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerWorkers({ fixture, call, sendMessage, botRoot, taskFile, botInputs, readTaskRows }: ServiceFixture) {
  it("recovers an interrupted project operation without launching another worker", async () => {
    const id = randomUUID();
    writeFileSync(taskFile(), JSON.stringify([{ id, runId: id, revision: 1, kind: "work", state: "running", title: "导出",
      instruction: "运行导出", deliveries: [], events: [{ kind: "operation", key: "performed:write", version: 1, text: "已写入文件" }] }]));
    await call("refresh-tasks");
    await call("refresh-tasks");
    expect(await call("task-runs", id)).toMatchObject([{ state: "interrupted", reports: [{ text: "已写入文件" }] }]);
    expect(fixture.create).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("reconciles settled Builder replies against persisted validation exits before publication", async () => {
    const { MintBotHandoff } = await import("../mintbot-handoff");
    const ledger = new MintBotHandoff(taskFile(), () => {});
    const first = randomUUID(), second = randomUUID();
    for (const [id, exitCode] of [[first, 3], [second, 0]] as const) {
      ledger.record({
        id, runId: id, revision: 1, kind: "work", title: "本地验证", instruction: "运行测试",
        requiresCommand: true, state: "running",
      });
      ledger.report(id, 1, "command-exit:actual", "command_exit", "退出码 " + exitCode, undefined,
        { attemptId: "actual", startedOrder: 1, verificationId: "verification", exitCode });
      ledger.report(id, 1, "terminal", "final", "模型声称顺利通过");
    }
    await call("refresh-tasks");
    expect(await call("task-runs", first)).toMatchObject([{
      state: "attention", error: expect.stringContaining("退出码 3"), result: undefined,
    }]);
    expect(await call("task-runs", second)).toMatchObject([{ state: "result", result: "模型声称顺利通过" }]);
    expect(fixture.create).not.toHaveBeenCalled();
  });

  it("dispatches materials without a template and rejects unrelated legacy IDs", async () => {
    const attempts: string[] = [];
    const records = () => readTaskRows();
    fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
      const messages: unknown[] = [];
      return {session:{messages, getActiveToolNames:()=>customTools.map(t=>t.name), prompt: async (text: string) => {
        const dispatch=customTools.find(t=>t.name==="dispatch_agent");
        if (dispatch) {
          expect(customTools.map(t=>t.name)).not.toContain("create_agent_template");
          expect(dispatch.parameters).not.toHaveProperty("properties.role");
          try { await dispatch.execute("fixture",{title:"版本",instruction:"sources",...(text==="错路由"?{role:"builtin:web-research"}:text==="再查资料"?{role:"default-builder"}:{}),contextScope:"public"},undefined,undefined,{} as never); }
          catch(error){attempts.push(String(error));}
        }
        messages.push({role:"assistant",stopReason:"stop",content:"OK"});
      }}};
    });
    await call("send",{text:"查资料"});
    await vi.waitFor(()=>expect(records()[0].state).toBe("result"));
    expect(records()[0].preparedRole).toMatchObject({template:null,prompt:"",profile:"web-research"});
    const [detail]=await call("task-runs",records()[0].id) as Array<Record<string,unknown>>;
    expect(detail.executionRole).toMatchObject({profile:"web-research"});
    expect(detail).not.toHaveProperty("preparedRole");
    expect(detail.executionTools).toEqual(["web_search","save_report","list_skills","read_skill","report_to_parent"]);
    await call("send",{text:"错路由"});
    await vi.waitFor(()=>expect(attempts[0]).toContain("role"));
    await call("send",{text:"再查资料"});
    await vi.waitFor(()=>expect(attempts[1]).toContain("role"));
    expect(records()).toHaveLength(1);
  });

  it("rejects old role-bound runs at both continuation entries without rewriting their saved history", async () => {
    const { MintBotHandoff } = await import("../mintbot-handoff");
    const { prepareWorkScope } = await import("../agent-templates");
    const ledger = new MintBotHandoff(taskFile(), () => {}), id = randomUUID();
    ledger.record({id, runId: id, agentId: id, revision: 1, kind: "research", title: "旧调查", instruction: "旧请求",
      state: "running", researchScope:"public",
      preparedRole:{...prepareWorkScope("web-research"), template:{id:"builtin:web-research",revision:"old"}, prompt:"旧身份"}});
    ledger.transition({ runId: id, state: "result", result: "旧结果" }, 1);
    let rejected = "";
    let workers = 0;
    fixture.create.mockImplementation(async ({customTools}: {customTools:ToolDefinition[]}) => {
      const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
      if (!dispatch) workers++;
      const messages: unknown[] = [];
      return {session: {messages, async prompt() {
        if (dispatch) try {
          await dispatch.execute("follow-old", {title:"续查",instruction:"再查一个来源",reuseTaskId:id,contextScope:"public"}, undefined, undefined, {} as never);
        } catch (error) { rejected = String(error); }
        messages.push({role:"assistant",stopReason:"stop",content:"已核对"});
      }}};
    });
    const before = readTaskRows().find(row => row.runId === id);
    await expect(call("task-input",{taskId:id,runId:id,version:1,action:"continue",text:"继续旧任务",requestId:randomUUID()}))
      .rejects.toThrow("已停用的执行类型");
    await call("send",{text:"再查一个来源"});
    await vi.waitFor(() => expect(rejected).toContain("已停用的执行类型"));
    expect(workers).toBe(0);
    const rows = readTaskRows().filter(row => row.id === id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({runId:id, revision:1, state:"result", preparedRole:before.preparedRole, result:"旧结果"});
  });

  it("carries a runtime offline restriction into an explicit reuseTaskId follow-up", async () => {
    const { MintBotHandoff }=await import("../mintbot-handoff");
    const { prepareWorkScope }=await import("../agent-templates");
    const ledger=new MintBotHandoff(taskFile(),()=>{}), id=randomUUID();
    const role=prepareWorkScope("web-research");
    ledger.record({id,runId:id,agentId:id,revision:1,kind:"research",title:"release",instruction:"v1",state:"running",researchScope:"public",preparedRole:role});
    ledger.append(id,1,"amend","只用给定材料","scope",true,undefined,1);
    ledger.report(id,2,"terminal","final","first");ledger.transition({runId:id,state:"result",result:"first"},2);
    let childTools:string[]|undefined;
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
      const dispatch=customTools.find(t=>t.name==="dispatch_agent");
      const messages:unknown[]=[];
      return {session:{messages,setActiveToolsByName:vi.fn(),prompt:async()=>{
        if(dispatch)await dispatch.execute("follow",{title:"release",instruction:"再核对已有材料",reuseTaskId:id,contextScope:"public"},undefined,undefined,{} as never);
        else childTools=customTools.map(t=>t.name);
        messages.push({role:"assistant",stopReason:"stop",content:"result"});
      }}};
    });
    await call("send",{text:"接着核对刚才的资料"});await vi.waitFor(()=>expect(childTools).toEqual(["save_report","list_skills","read_skill","report_to_parent"]));
    const next=ledger.all().find(row=>row.id!==id)!;
    expect(next.agentId).toBe(id);expect(ledger.scope(next.runId).web).toBe(false);
  });

  it("registers a naturally phrased comparison after both dispatches and delivers it to the original chat", async () => {
    const accepted: unknown[] = [];
    const delivered = vi.fn();
    const combined = "两份资料都有记录，第二份明确包含 ARM。";
    fixture.review.mockImplementation(event=>({outcome:"delivered",text:event.kind==="wait-results" ? combined : event.evidence[0]?.text}));
    fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
      const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
      const wait = customTools.find(tool => tool.name === "wait_for_task_reports");
      const messages: unknown[] = [];
      return {session:{messages, sendCustomMessage:delivered, prompt:async (input: string) => {
        if (!dispatch) {
          messages.push({role:"assistant",stopReason:"stop",content:input.startsWith("{") ? combined : input + "已核对。"});
          return;
        }
        const taskIds: string[] = [];
        const execute = async (tool: ToolDefinition, args: Record<string, unknown>) => {
          const id = randomUUID();
          messages.push({role:"assistant",content:[{type:"toolCall",id,name:tool.name,arguments:args}]});
          const receipt = await tool.execute(id,args,undefined,undefined,{} as never);
          messages.push({role:"toolResult",toolCallId:id,isError:false,content:receipt.content});
          accepted.push(receipt.terminate ?? false);
          return JSON.parse((receipt.content[0] as {text:string}).text);
        };
        for (const title of ["甲资料", "乙资料"]) {
          const receipt = await execute(dispatch, {title,instruction:title,delivery:"final"});
          taskIds.push(receipt.id);
        }
        await execute(wait!, {taskIds, when:"results", instruction:"对比两份资料的结论", delivery:"final"});
        messages.push(fauxAssistantMessage([]));
      }}};
    });
    await call("send", {text:"分别查甲资料和乙资料。两份都完成了就放一起说，给我一个结论。"});
    await vi.waitFor(async () => {
      const view = await call("view") as {messages: {text: string}[]};
      expect(view.messages.map(message => message.text)).toContain(combined);
    });
    expect(accepted).toEqual([false, false, false]);
    expect(delivered.mock.calls.filter(([message]) => message.customType === "mintbot-ack")).toEqual([]);
  });

  it("reads a worker without waking it and only asks the selected worker when the main model chooses to",async()=>{
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const {prepareWorkScope}=await import("../agent-templates");
    const generation=botConfiguration(botRoot())!.generation;
    const ledger=new MintBotHandoff(taskFile(),()=>{});
    const ownerId=randomUUID();
    const inputs=botInputs();
    inputs.accept({id:ownerId,text:"核对两个现有任务",files:[]});
    inputs.claimNext();inputs.finish(ownerId,"done");
    const target=randomUUID(), other=randomUUID();
    const makeJournal=(id:string)=>{
      const file=botChildSessionFile(botRoot(),generation,"research",id);
      mkdirSync(path.dirname(file),{recursive:true});
      const manager=SessionManager.create(botRoot(),path.dirname(file));
      manager.setSessionFile(file);
      manager.appendCustomEntry("mintbot-run",id);
      manager.appendMessage({role:"user",content:"核对执行结果",timestamp:Date.now()});
      manager.appendMessage(fauxAssistantMessage(id===target?"已有结论，但没有报错原文。":"另一个任务的不相关记录"));
      ledger.record({id,runId:id,agentId:id,requestId:ownerId,revision:1,kind:"research",state:"running",title:"执行记录",
        instruction:"核对执行结果",researchScope:"public",preparedRole:prepareWorkScope("web-research"),finalOnly:true});
      ledger.transition({runId:id,state:"result",result:"已有结论"},1);
      return manager;
    };
    const worker=makeJournal(target);makeJournal(other);
    const question="请只根据这次记录，说实际失败的是哪一步、报错原文是什么。";
    const evidence="第二步读取输入失败：E_READ。";
    const merged="核对后确认第二步读取输入失败。";
    const workerPrompts:string[]=[];
    const readBodies:string[]=[];
    let reviewSawEvidence=false;
    fixture.review.mockImplementation(event=>{
      if(event.kind==="wait-results"){
        reviewSawEvidence=event.evidence.some(item=>item.text.includes(evidence));
        return {outcome:"delivered",text:merged};
      }
      return {outcome:"noted"};
    });
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>{
      const update=customTools.find(tool=>tool.name==="update_task");
      const messages:unknown[]=[];
      const finish=(text:string)=>messages.push(fauxAssistantMessage(text));
      if(!update)return {session:{messages,sessionManager:worker,prompt:async(input:string)=>{
        workerPrompts.push(input);
        finish(evidence);
      }}};
      return {session:{messages,prompt:async(input:string)=>{
        const read=customTools.find(tool=>tool.name==="project_session_read")!;
        const page=await read.execute("view-existing",{action:"read_conversation",kind:"worker",taskId:target,runId:target},undefined,undefined,{} as never);
        readBodies.push((page.content[0] as {text:string}).text);
        if(input==="只看看已有的会话"){
          finish("已读原文。");
          return;
        }
        const receipt=await update.execute("ask-existing",{taskId:target,action:"continue",text:question},undefined,undefined,{} as never);
        expect(JSON.parse((receipt.content[0] as {text:string}).text)).toMatchObject({version:2,status:"recorded"});
        const wait=customTools.find(tool=>tool.name==="wait_for_task_reports")!;
        await wait.execute("await-answer",{taskIds:[target],when:"results",instruction:"收到这一个问题的答复后整合原报错。",delivery:"final"},undefined,undefined,{} as never);
        finish("");
      }}};
    });
    await call("send",{text:"只看看已有的会话"});
    await vi.waitFor(()=>expect(readBodies).toHaveLength(1));
    expect(readBodies[0]).toContain("已有结论，但没有报错原文。");
    expect(readBodies[0]).not.toContain("不相关记录");
    expect(workerPrompts).toEqual([]);
    expect(ledger.details(target)).toHaveLength(1);
    await call("send",{text:"这次缺关键信息，请向原任务问一下。"});
    await vi.waitFor(async()=>expect(JSON.stringify(await call("view"))).toContain(merged));
    expect(workerPrompts).toHaveLength(1);
    expect(workerPrompts[0]).toContain(question);
    expect(ledger.all().filter(row=>row.id===target).map(row=>row.agentId)).toEqual([target,target]);
    expect(ledger.details(other)).toHaveLength(1);
    expect(reviewSawEvidence).toBe(true);
  });

  it("does not launch a queued legacy continuation that has no capability snapshot", async () => {
    const id=randomUUID(), first=randomUUID(), next=randomUUID();
    const row={id,agentId:id,kind:"research",title:"旧调查",instruction:"核对已交接的资料",projectId:"project-a",researchScope:"project"};
    writeFileSync(taskFile(),JSON.stringify([
      {...row,revision:1,runId:first,state:"result",result:"old"},
      {...row,revision:2,runId:next,state:"queued",pendingContinuation:true,noWeb:true,deliveries:[]},
    ]));
    await call("refresh-tasks");
    await vi.waitFor(()=>expect(readTaskRows().find((r: {runId:string})=>r.runId===next)).toMatchObject({
      state:"failed",error:expect.stringContaining("已停用的执行类型"),
    }));
    expect(fixture.create).not.toHaveBeenCalled();
    expect(readTaskRows().find((r: {runId:string})=>r.runId===first)).toMatchObject({state:"result",result:"old"});
  });

  it("assigns ordinary repairs to the resolved project without a preset identity", async () => {
    const target = path.join(fixture.directory, "export-project");
    mkdirSync(target);
    fixture.extraProjects.push({ id: "export", name: "导出项目", path: target, exists: true });
    const work = await import("../mintbot-project-work");
    const worker = vi.spyOn(work, "openProjectWorker").mockImplementation(async ({task, ledger}) => {
      const messages: unknown[] = [];
      const session = {
        messages, sessionManager: { appendCustomEntry: vi.fn() },
        prompt: async (_input: string, options: {preflightResult: (value: string) => void}) => {
          options.preflightResult("started");
          ledger.report(task.runId, 1, "performed:edit", "operation", "edit exporter.ts");
          messages.push({role:"assistant", stopReason:"stop", content:"导出已修好。"});
        },
      } as unknown as Awaited<ReturnType<typeof work.openProjectWorker>>["session"];
      return {session, mode: () => "standard", waitForShells: async () => {}, close: async () => {}};
    });
    try {
      fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
        const dispatch = customTools.find(tool => tool.name === "dispatch_agent")!;
        const messages: unknown[] = [];
        return {session:{messages,prompt:async () => {
          const args = {project:"export",title:"导出问题",instruction:"定位导出回归并做最小修正"};
          await expect(dispatch.execute("wrong-project", {...args,project:"unregistered-project"}, undefined, undefined, {} as never)).rejects.toThrow("登记项目");
          await dispatch.execute("repair", args, undefined, undefined, {} as never);
          messages.push({role:"assistant", stopReason:"stop", content:"我看看导出哪里出了问题。"});
        }}};
      });
      await call("send", {text:"在导出项目里把导出问题修好，不用跑导出项目的全套测试。"});
      await vi.waitFor(async () => {
        const view = await call("view") as {messages: {text: string}[]};
        expect(view.messages.map(message => message.text)).toContain("导出已修好。");
      });
      expect(worker).toHaveBeenCalledOnce();
      expect(worker.mock.calls[0][0].task).toMatchObject({projectId:"export",workspace:{cwd:realpathSync.native(target)}});
    } finally { worker.mockRestore(); }
  });

  it("delivers a local project report to the original Bot chat using the research role's actual file tools", async () => {
    const directory = mkdtempSync(path.join(tmpdir(),"em-bound-research-"));
    fixture.extraProjects.push({id:"bound-project",name:"蓝杉",path:directory,exists:true});
    writeFileSync(path.join(directory,"source.txt"),"only-in-the-bound-project");
    const text = "就按刚才讨论的做，弄好告诉我。";
    try {
      fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
        const tools = new Map(customTools.map(tool=>[tool.name,tool]));
        const messages:unknown[] = [];
        return {session:{messages,prompt:async () => {
          const dispatch=tools.get("dispatch_agent");
          if (dispatch) {
            const args={project:"bound-project",title:"核对资料",instruction:"核对文件并留档",reportPath:"report.md"};
            messages.push({role:"assistant",content:[{type:"toolCall",id:"job",name:dispatch.name,arguments:args}]});
            const result=await dispatch.execute("job",args,undefined,undefined,{} as never);
            messages.push({role:"toolResult",toolCallId:"job",isError:false,content:result.content});
            return;
          }
          expect(tools.has("bash")).toBe(false);
          expect(tools.has("write")).toBe(false);
          expect(tools.has("project_session_read")).toBe(true);
          const evidence=await tools.get("read_material")!.execute("read",{action:"read",path:"source.txt"},undefined,undefined,{} as never);
          const content = JSON.parse((evidence.content[0] as {text:string}).text).text;
          await tools.get("save_report")!.execute("save",{name:"report.md",content:"source.txt — "+content},undefined,undefined,{} as never);
          messages.push({role:"assistant",stopReason:"stop",content:"蓝杉资料已核对。"});
        }}};
      });
      await call("send",{text});
      await vi.waitFor(async () => {
        const view = await call("view") as {messages:{text:string;files?:{path:string}[]}[]};
        expect(view.messages.find(line=>line.text==="蓝杉资料已核对。")?.files).toMatchObject([{path:path.join(realpathSync.native(directory),"report.md")}]);
      });
      expect(readFileSync(path.join(directory,"report.md"),"utf8")).toBe("source.txt — only-in-the-bound-project");
      const [record] = readTaskRows();
      expect(record).toMatchObject({kind:"research",projectId:"bound-project",researchScope:"project",state:"result",requiresReport:true});
    } finally { rmSync(directory,{recursive:true,force:true}); }
  });

  it("keeps report requirements and notifications on their own research tasks", async () => {
    const user = "查 Alpha 接口，写一份报告，做完再告诉我。另查 Beta 版本，有变化就报。";
    fixture.create.mockImplementation(async ({customTools}: {customTools:ToolDefinition[]}) => {
      const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
      const messages:unknown[] = [];
      return {session:{sessionId:"fixture",messages,setActiveToolsByName:vi.fn(),prompt:async(input:string)=>{
        if (dispatch && input === user) {
          await dispatch.execute("alpha",{title:"Alpha",instruction:"查 Alpha 接口并保存成报告",
            requiresReport:true,delivery:"final"},undefined,undefined,{} as never);
          await dispatch.execute("beta",{title:"Beta",instruction:"查 Beta 版本，有变化就汇报"},undefined,undefined,{} as never);
          messages.push({role:"assistant",stopReason:"stop",content:"已安排两项调查。"});
        } else {
          messages.push({role:"assistant",stopReason:"stop",content:input.includes("Beta") ? "Beta 版本是 2.5.0。" : "Alpha 接口已核对。"});
        }
      }}};
    });
    await call("send",{text:user});
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const ledger=new MintBotHandoff(taskFile(),()=>{});
    await vi.waitFor(()=>{
      const tasks=ledger.all();
      expect(tasks.find(task=>task.title==="Alpha")).toMatchObject({
        requiresReport:true,finalOnly:true,state:"attention",error:"本轮尚未取得所需调查文档的保存回执。",
      });
      expect(tasks.find(task=>task.title==="Beta")).toMatchObject({finalOnly:false,state:"result",result:"Beta 版本是 2.5.0。"});
      expect(tasks.find(task=>task.title==="Beta")?.requiresReport).toBeUndefined();
    });
  });

  it("queries a registered project by ID even if the request also declines tests", async () => {
    const directory=mkdtempSync(path.join(tmpdir(),"mibo-environment-project-"));
    writeFileSync(path.join(directory,"package.json"),JSON.stringify({engines:{node:">=20"}}));
    fixture.extraProjects.push({id:"blue",name:"蓝杉",path:directory,exists:true});

    const environment=await import("../mintbot-environment");
    const createEnvironment=environment.createMintBotEnvironmentTool;
    const probe=vi.fn(async ()=>({tools:[],sampledAt:0,cached:false,limited:false}));
    const mock=vi.spyOn(environment,"createMintBotEnvironmentTool").mockImplementationOnce(options=>createEnvironment({...options,runtime:probe}));
    const observed=vi.fn();
    try {
      fixture.create.mockImplementation(async ({customTools}: {customTools:ToolDefinition[]}) => {
        const query=customTools.find(tool=>tool.name==="local_environment")!;
        const messages:unknown[]=[];
        return {session:{messages,prompt:async()=>{
          const result=await query.execute("environment",{action:"query",project:"blue"},undefined,undefined,{} as never);
          observed(JSON.parse((result.content[0] as {text:string}).text));
          messages.push({role:"assistant",stopReason:"stop",content:"蓝杉项目的 Node 版本声明是 >=20。"});
        }}};
      });
      await call("send",{text:"在蓝杉项目核对 Node 版本不用跑测试"});
      await vi.waitFor(()=>expect(observed).toHaveBeenCalledWith(expect.objectContaining({
        scope:"project_runtime_and_em_path",project:expect.objectContaining({id:"blue"}),
        declarations:[{tool:"node",constraint:">=20",source:"package.json#engines.node"}],
      })));
    } finally {
      mock.mockRestore();
      rmSync(directory,{recursive:true,force:true});
    }
  });

  it("arbitrates task-page and main-window scope changes and continues the same finished task only once", async()=>{
    const text="对照两份材料核对天气";
    let workerReady: (()=>void)|undefined, taskId="", fromMain:ToolDefinition|undefined;
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>{
      const dispatch=customTools.find(t=>t.name==="dispatch_agent");
      const messages:unknown[]=[];
      return {session:{messages,setActiveToolsByName:vi.fn(),prompt:async(input:string)=>{
        if(dispatch && input===text){
          const result=await dispatch.execute("dispatch",{title:"weather",instruction:"check sources"},undefined,undefined,{} as never);
          taskId=JSON.parse((result.content[0] as {text:string}).text).id;
          fromMain=customTools.find(t=>t.name==="update_task");
        } else if(!dispatch && input==="check sources")await new Promise<void>(resolve=>{workerReady=resolve;});
        messages.push({role:"assistant",stopReason:"stop",content:"worker result"});
      }}};
    });
    await call("send",{text});await vi.waitFor(()=>expect(workerReady).toBeTypeOf("function"));
    const first=(await call("tasks") as {id:string;runId:string}[])[0];expect(taskId).toBe(first.id);
    const input={taskId,runId:first.runId,version:1,text:"只用已有资料核对",action:"scope",requestId:randomUUID()};
    await expect(call("task-input",input)).resolves.toMatchObject({status:"pending",version:2});
    expect(await call("task-runs",taskId)).toMatchObject([{assignment:{sender:"mibo"},inbox:[{sender:"user",kind:"scope",status:"pending"}]}]);
    const {MintBotHandoff}=await import("../mintbot-handoff");
    expect(new MintBotHandoff(taskFile(),()=>{}).scope(first.runId).web).toBe(true);
    await expect(fromMain!.execute("other",{taskId,text:"other scope",action:"scope"},undefined,undefined,{} as never)).rejects.toThrow("范围");
    expect(await call("task-input",input)).toMatchObject({version:2}); // lost IPC reply
    workerReady!();
    await vi.waitFor(async()=>expect(await call("task-runs",taskId)).toMatchObject([{state:"result",revision:2},{state:"attention",revision:1}]));
    const [resumed] = await call("task-runs",taskId) as {runId:string}[];
    expect(await call("task-input",input)).toMatchObject({version:2,status:"unused"});
    const next={...input,runId:resumed.runId,version:1,text:"follow up",action:"continue",requestId:randomUUID()};
    const receipt=await call("task-input",next) as {version:number;runId:string};
    expect(receipt.version).toBe(3);expect(receipt.runId).not.toBe(resumed.runId);
    expect(await call("task-input",next)).toEqual(receipt);
    await vi.waitFor(async()=>expect(await call("task-runs",taskId)).toMatchObject([
      {id:taskId,runId:receipt.runId,state:"result",assignment:{sender:"user"}},
      {runId:resumed.runId,assignment:{sender:"host"}},
      {runId:first.runId},
    ]));
  });

  it.each(["chat","task page"] as const)("passes the user's follow-up through from the %s with the existing tools", async entry => {
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const {prepareWorkScope}=await import("../agent-templates");
    const ledger=new MintBotHandoff(taskFile(),()=>{});
    const taskId=randomUUID();
    const role=prepareWorkScope("web-research");
    ledger.record({id:taskId,runId:taskId,agentId:taskId,revision:1,kind:"research",state:"running",title:"资料核对",
      instruction:"核对第一份资料",researchScope:"public",preparedRole:role});
    ledger.transition({runId:taskId,state:"result",result:"旧版结果"},1);
    const user="把 ARM 那一项也补上。";
    let foreground: string[] | undefined, worker: string[] | undefined;
    let workerPrompt: string | undefined;
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
      const update=customTools.find(tool=>tool.name==="update_task");
      if(update)foreground=customTools.map(tool=>tool.name);
      else worker=customTools.map(tool=>tool.name);
      return {session:{messages:[{role:"assistant",content:"已核对",stopReason:"stop"}],setActiveToolsByName:vi.fn(),prompt:async(input:string)=>{
        if(update)await update.execute("continue",{taskId,action:"continue",text:user},undefined,undefined,{} as never);
        else workerPrompt=input;
      }}};
    });
    const requestId=randomUUID();
    if(entry==="chat")await call("send",{text:user,requestId});
    else {
      await call("task-input",{taskId,runId:taskId,version:1,action:"continue",text:user,requestId});
      const recovered=botInputs();
      expect(recovered.originalRequest(requestId)).toMatchObject({text:user,origin:"task"});
      expect(recovered.inputBoundary(requestId)).toBeUndefined();
    }
    await vi.waitFor(()=>expect(workerPrompt).toContain(user));
    if(entry==="chat")expect(foreground).toContain("web_search");
    expect(worker).toContain("web_search");
    const run = ledger.details(taskId)[0];
    expect(run.revision).toBe(2);
    expect(ledger.scope(run.runId).web).toBe(true);
  });

  it("does not record a continuation when the foreground reply stops during target validation", async () => {
    const { MintBotHandoff } = await import("../mintbot-handoff");
    const { bindProjectDirectory } = await import("../project-directory");
    const sessionService = await import("../session-service");
    const ledger = new MintBotHandoff(taskFile(), () => {});
    const project = path.join(fixture.directory, "continuation-project");
    mkdirSync(project);
    fixture.extraProjects = [{id:"continued-project",name:"Another project",path:project,exists:true}];
    const taskId = randomUUID(), requestId = randomUUID();
    ledger.record({id:taskId,runId:taskId,agentId:taskId,revision:1,kind:"work",state:"running",muted:true,title:"原任务",instruction:"核对版本",
      projectId:"continued-project",workspace:{...bindProjectDirectory(project),permissionSessionId:"target-session",permissionMode:"standard"}});
    ledger.report(taskId,1,"performed:write","operation","原步骤写入回执");
    ledger.transition({runId:taskId,state:"result",result:"原回执"},1);

    let checking = false, returned = false;
    let releaseLookup!: () => void;
    const lookup = new Promise<void>(resolve => { releaseLookup = resolve; });
    const info = vi.spyOn(sessionService, "getSessionInfo").mockImplementationOnce(async sessionId => {
      expect(sessionId).toBe("target-session");
      checking = true;
      await lookup;
      return {} as NonNullable<Awaited<ReturnType<typeof sessionService.getSessionInfo>>>;
    });
    const user = "继续原来的任务";
    fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
      const manage = customTools.find(tool => tool.name === "update_task");
      const messages: unknown[] = [];
      return {session:{messages, abort:async () => {}, prompt:async () => {
        if (manage) {
          try {
            await manage.execute("continue",{action:"continue",taskId,text:user},undefined,undefined,{} as never);
          } finally { returned = true; }
        }
        messages.push({role:"assistant",stopReason:"stop",content:"完成。"});
      }}};
    });
    try {
      await call("send", {text:user,requestId});
      await vi.waitFor(() => expect(checking).toBe(true));
      await call("stop-reply", requestId);
      releaseLookup();
      await vi.waitFor(() => expect(returned).toBe(true));
      await vi.waitFor(async () => expect((await call("view") as {busy:boolean}).busy).toBe(false));
      expect(ledger.details(taskId)).toMatchObject([{revision:1,state:"result",result:"原回执"}]);
      expect(fixture.create).toHaveBeenCalledOnce();
    } finally {
      releaseLookup();
      info.mockRestore();
    }
  });
}
