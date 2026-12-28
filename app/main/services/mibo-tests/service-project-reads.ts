import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { ToolDefinition } from "../pi-sdk";
import { adoptPendingReports } from "../__fixtures__/mintbot-main-event";
import { botSessionFile } from "../mintbot-generation";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerProjectReads({ fixture, call, botRoot, botGeneration, taskFile, botInputs }: ServiceFixture) {
  it("reads the selected task interval only and falls back to receipts for legacy unmarked tasks",async()=>{
    const id=randomUUID(), agentId=randomUUID();
    writeFileSync(taskFile(),JSON.stringify([{id,runId:id,agentId,revision:1,title:"own",instruction:"public input",kind:"research",state:"result",result:"answer"}]));
    writeFileSync(path.join(path.dirname(taskFile()),"research-"+agentId+".jsonl"),"fixture");
    const marker=(data:string)=>({type:"custom",customType:"mintbot-run",data});
    const msg=(role:string,content:string)=>({type:"message",message:{role,content}});
    fixture.open.mockReturnValue({getBranch:()=>[msg("assistant","earlier"),marker(id),msg("user","internal instruction"),
      msg("assistant","answer"),marker(randomUUID()),msg("assistant","another task")]});
    expect(await call("task-conversation",{taskId:id,runId:id})).toEqual([{role:"user",text:"public input"},{role:"assistant",text:"answer"}]);
    fixture.open.mockReturnValue({getBranch:()=>[msg("assistant","ambiguous history")]});
    expect(await call("task-conversation",{taskId:id,runId:id})).toEqual([]);
    expect(await call("task-conversation",{taskId:randomUUID(),runId:id})).toEqual([]);
    expect((await call("tasks") as {executedModel?:unknown;executedThinking?:string}[])[0]?.executedModel).toBeUndefined();
    expect((await call("tasks") as {executedThinking?:string}[])[0]?.executedThinking).toBeUndefined();
    expect(await call("task-runs",id)).toMatchObject([{result:"answer"}]);
  });

  it("carries the original project scope when read_mintbot_tasks retrieves a superseded notice",async()=>{
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const ledger=new MintBotHandoff(taskFile(),()=>{}),id=randomUUID();
    const original={id,runId:id,agentId:id,revision:1,kind:"research" as const,title:"旧项目资料",instruction:"核对资料",state:"running" as const,
      researchScope:"project" as const,projectId:"original-project"};
    ledger.record(original);ledger.transition({...original,state:"result",result:"ORIGINAL_PROJECT_EVIDENCE"},1);
    expect(adoptPendingReports(ledger)).toBe(1);
    const notice=ledger.notices()[0]!;
    const replacement=randomUUID();
    ledger.record({...original,runId:replacement,agentId:replacement,revision:2,state:"stopped",researchScope:"public",projectId:undefined});
    let observed:string|undefined;
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>{
      const dispatch=customTools.find(tool=>tool.name==="dispatch_agent");
      const read=customTools.find(tool=>tool.name==="read_mintbot_tasks");
      const messages:unknown[]=[];
      return {session:{messages,prompt:async()=>{
        if(read && dispatch){
          const receipt=await read.execute("read-origin",{noticeId:notice.id},undefined,undefined,{} as never);
          expect(receipt.details).toMatchObject({mintbotTaskRead:{generation:botGeneration(),refs:[{id,runId:id,version:1}],projects:["original-project"]}});
          observed=JSON.parse((receipt.content[0] as {text:string}).text).result;
          await dispatch.execute("follow",{title:"核对新来源",instruction:"按原报告核对一个新来源",
            contextScope:"public",materialRefs:["read-origin"]},undefined,undefined,{} as never);
        }
        messages.push({role:"assistant",content:"工作已完成",stopReason:"stop"});
      }}};
    });
    // A newer visible notice is selected by default. The explicit read must retain the older source.
    const other=randomUUID();
    ledger.record({...original,id:other,runId:other,agentId:other,projectId:undefined,researchScope:"public",title:"新来源"});
    ledger.transition({runId:other,state:"result",result:"NEWER_PUBLIC_REPORT"},1);
    adoptPendingReports(ledger);
    await call("send",{text:"请读这份旧结论并核对另一个来源",boundary:{generation:botGeneration(),sequence:2}});
    await vi.waitFor(()=>expect(ledger.all().filter(row=>row.id!==id && row.id!==other)).toMatchObject([{state:"result",researchScope:"project",projectId:"original-project"}]));
    expect(observed).toBe("ORIGINAL_PROJECT_EVIDENCE");
  });

  it("reuses a research journal after multiple reads when only its own evidence is handed off", async () => {
    const {prepareWorkScope}=await import("../agent-templates");
    const { MintBotHandoff } = await import("../mintbot-handoff");
    const ledger = new MintBotHandoff(taskFile(), () => {});
    const a = randomUUID(), b = randomUUID();
    for (const [id, projectId, result] of [[a, "project-a", "SOURCE_FROM_A"], [b, "project-b", "SOURCE_FROM_B"]]) {
      ledger.record({ id, runId:id, agentId:id, kind:"research", preparedRole:prepareWorkScope("web-research"), revision:1, state:"running",
        researchScope:"project", projectId, instruction:"核对项目", title:projectId });
      ledger.transition({ runId:id, state:"result", result }, 1);
    }
    expect(adoptPendingReports(ledger)).toBe(2);
    const [first, second] = ledger.notices();
    let workerInput: string | undefined;
    const rejected: string[] = [];
    fixture.create.mockImplementation(async ({customTools}: {customTools:ToolDefinition[]}) => {
      const read = customTools.find(tool => tool.name === "read_mintbot_tasks");
      const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
      const messages: unknown[] = [];
      return {session:{messages,prompt:async (input:string)=>{
        if (read && dispatch) {
          const args = { title:"补核来源", instruction:"核对第一份结果的新证据",
            reuseTaskId:a, contextScope:"project" };
          for (const [ref, notice] of [["read-a", first], ["read-b", second]] as const) {
            const result = await read.execute(ref, {noticeId:notice.id}, undefined, undefined, {} as never);
            expect(result.content[1]).toMatchObject({type:"text", text:"资料引用 " + ref});
          }
          for (const materialRefs of [["invented-ref"], ["read-a", "read-b"]]) {
            try { await dispatch.execute("rejected", {...args,materialRefs},undefined,undefined,{} as never); }
            catch (error) { rejected.push(String(error)); }
          }
          const refs=Array.from({length:9},(_,i)=>"verified-read-"+i);
          for (const ref of refs) await read.execute(ref,{noticeId:first.id},undefined,undefined,{} as never);
          await dispatch.execute("reuse", {...args,materialRefs:refs},undefined,undefined,{} as never);
        } else workerInput = input;
        messages.push({role:"assistant", content:"已经核对。", stopReason:"stop"});
      }}};
    });
    await call("send", {text:"看一下两份已有报告。第一项用它自己的资料再核对一次。"});
    await vi.waitFor(() => expect(workerInput).toContain("SOURCE_FROM_A"));
    expect(workerInput).not.toContain("SOURCE_FROM_B");
    expect(rejected).toEqual([expect.stringContaining("不在本轮读取结果"), expect.stringContaining("不属于本次可用范围")]);
    await vi.waitFor(() => expect(ledger.all().find(row => row.id !== a && row.agentId === a)).toMatchObject({state:"result",projectId:"project-a"}));
  });

  it("retains a project read across real journal rounds and still permits a user-worded public question and same-project reuse",async()=>{
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const ledger=new MintBotHandoff(taskFile(),()=>{}),dir=botRoot();
    const sessionFile=botSessionFile(dir,botGeneration());
    let journal=SessionManager.create(dir,dir);
    journal.setSessionFile(sessionFile);
    const privateText="PRIVATE_PREVIOUS_PROJECT_EVIDENCE";
    const readText="请读当前项目最近的会话";
    const derivedText="请核对刚才的证据";
    const publicText="请调查公开的蒸汽机历史";
    const publicFollowUp="继续核对公开的蒸汽机历史";
    const resumeText="继续核对原来的资料";
    const observed:unknown[]=[];
    let previousTask:string|undefined,publicTask:string|undefined,reusedPublicTask:string|undefined,resumedTask:string|undefined;
    fixture.history.mockResolvedValue([{type:"user",message:{content:privateText}}]);
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>{
      const dispatch=customTools.find(tool=>tool.name==="dispatch_agent");
      const read=customTools.find(tool=>tool.name==="project_session_read");
      const messages:unknown[]=[];
      return {session:{messages,...(dispatch?{sessionManager:journal}:{}),prompt:async(input:string)=>{
        if(dispatch){
          const timestamp=Date.now();
          journal.appendMessage({role:"user",content:input,timestamp});
          if(input===readText){
            const receipt=await read!.execute("read-local",{action:"read_recent"},undefined,undefined,{} as never);
            observed.push(receipt.details);
            expect(JSON.stringify(receipt.content)).toContain(privateText);
            type ToolResult = Extract<Parameters<typeof journal.appendMessage>[0],{role:"toolResult"}>;
            journal.appendMessage({role:"toolResult",toolName:"project_session_read",toolCallId:"read-local",isError:false,content:receipt.content,
              details:receipt.details as ToolResult["details"],timestamp});
          }else{
            const resumeProject=input===resumeText,publicQuestion=input===publicText||input===publicFollowUp;
            const reuseTaskId=resumeProject?previousTask:input===publicFollowUp?publicTask:undefined;
            const result=await dispatch.execute("dispatch",{contextScope:publicQuestion?"public":"project",
              title:publicQuestion?"蒸汽机历史":resumeProject?"原来的资料":"后续核对",instruction:publicQuestion||resumeProject?input:`核对 ${privateText}`,
              ...(reuseTaskId?{reuseTaskId}:{})},undefined,undefined,{} as never);
            const id=JSON.parse((result.content[0] as {text:string}).text).id;
            if(resumeProject)resumedTask=id;else if(input===publicFollowUp)reusedPublicTask=id;else if(publicQuestion)publicTask=id;else previousTask=id;
          }
          journal.appendMessage(fauxAssistantMessage("收到"));
        }
        messages.push({role:"assistant",content:"已完成",stopReason:"stop"});
      }}};
    });
    const send=async(text:string)=>{
      await call("send",{text,boundary:{generation:botGeneration(),sequence:0}});
      await vi.waitFor(()=>expect(botInputs().pending()).toBe(false));
    };
    await send(readText);
    expect(journal.getBranch().some(entry=>entry.type==="message"&&entry.message.role==="toolResult")).toBe(true);
    const anchor=journal.appendMessage({role:"user",content:"保留最近一问",timestamp:Date.now()});
    journal.appendCompaction("压缩摘要保留了原会话证据",anchor,100);
    journal=SessionManager.open(sessionFile,dir);
    expect(JSON.stringify(journal.buildSessionProjection().messages)).not.toContain(privateText);
    await send(derivedText);
    await vi.waitFor(()=>expect(ledger.all().find(row=>row.id===previousTask)).toMatchObject({researchScope:"project",projectId:"project-a",state:"result"}));
    expect(observed).toMatchObject([{mintbotTaskRead:{generation:botGeneration(),local:true,projects:["project-a"]}}]);
    await send(publicText);
    await vi.waitFor(()=>expect(ledger.all().find(row=>row.id===publicTask)).toMatchObject({researchScope:"public",state:"result"}));
    await send(publicFollowUp);
    await vi.waitFor(()=>expect(ledger.all().find(row=>row.id===reusedPublicTask)).toMatchObject({researchScope:"public",agentId:publicTask,state:"result"}));
    journal.appendMessage({role:"toolResult",toolName:"local_environment",toolCallId:"legacy-local",isError:false,
      content:[{type:"text",text:"旧版机器回执"}],details:{},timestamp:Date.now()});
    await send(resumeText);
    await vi.waitFor(()=>expect(ledger.all().find(row=>row.id===resumedTask)).toMatchObject({researchScope:"project",agentId:previousTask,state:"result"}));
  });

  it("uses the admitted notice reference on retry and rejects a report published beyond the input cutoff", async () => {
    const { MintBotHandoff } = await import("../mintbot-handoff");
    const ledger = new MintBotHandoff(taskFile(),()=>{});
    for (const title of ["CSV","PDF"]) {
      const id=randomUUID();
      ledger.record({id,runId:id,revision:1,kind:"research",state:"running",title,instruction:title});
      ledger.transition({runId:id,state:"result",result:title},1);
      adoptPendingReports(ledger);
    }
    const [csv,pdf] = ledger.notices();
    await expect(call("send",{text:"第二点？",boundary:{generation:botGeneration(),sequence:1,replyToNotice:pdf.id}})).rejects.toThrow("引用");
    const requestId=randomUUID();
    fixture.create.mockImplementation(async()=>({session:{messages:[],prompt:async()=>{}}}));
    const input={text:"第二点？",requestId,boundary:{generation:botGeneration(),sequence:2,replyToNotice:csv.id}};
    expect(await call("send",input)).toBe("accepted");
    expect(await call("send",input)).toBe("accepted");
    expect((await call("view") as {messages:{text:string;noticeId?:string}[]}).messages.filter(row=>row.text==="CSV"))
      .toMatchObject([{noticeId:csv.id}]);
  });

  it("reports a missing model reply without repeating the successful session creation", async () => {
    const requestId=randomUUID();
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
      const create=customTools.find(tool=>tool.name==="create_project_session")!;
      const messages:unknown[]=[];
      return {session:{messages,prompt:async()=>{
        await create.execute("new",{title:"新开发会话",userAuthorization:"开一条开发会话。"},undefined,undefined,{} as never);
        messages.push(fauxAssistantMessage([]));
      }}};
    });
    await call("send",{text:"开一条开发会话。",requestId});
    await vi.waitFor(async()=>expect(await call("view")).toMatchObject({messages:[{
      role:"user",issue:expect.stringContaining("未生成聊天答复"),
    }]}));
    expect(await call("send",{text:"开一条开发会话。",requestId})).toBe("accepted");
    const { listProjectSessionDrafts } = await import("../project-session-drafts");
    expect(listProjectSessionDrafts(path.join(fixture.directory,"project-a"),fixture.directory).filter(item=>item.title==="新开发会话")).toHaveLength(1);
  });
}
