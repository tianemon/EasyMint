import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { ToolDefinition } from "../pi-sdk";
import { adoptPendingReports } from "../__fixtures__/mintbot-main-event";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerSessions({ fixture, call, sendMessage, taskFile, botInputs, readTaskRows, createTestJournal, startHost }: ServiceFixture) {
  it("creates an empty ordinary session in a closed registered project and sends exact text there on demand",async()=>{
    const target=path.join(fixture.directory,"closed-b");
    mkdirSync(target);fixture.extraProjects.push({id:"project-b",name:"B",path:target,exists:true});
    let sessionId="",duplicate="",wrongRejected=false;
    const delegated="  原话：请读上一轮材料。  ";
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
      session:{messages:[],prompt:async (text:string)=>{
        const create=customTools.find(t=>t.name==="create_project_session")!;
        const send=customTools.find(t=>t.name==="send_to_project_session")!;
        const invoke=async(tool:ToolDefinition,id:string,args:object)=>{
          const result=await tool.execute(id,args,undefined,undefined,{} as never);
          return JSON.parse((result.content[0] as {text:string}).text);
        };
        if(text==="在 B 开一条普通会话") {
          const args={projectId:"project-b",title:"验收记录",userAuthorization:"在 B 开一条普通会话"};
          sessionId=(await invoke(create,"create",args)).sessionId;
          duplicate=(await invoke(create,"create",args)).sessionId;
        }else if(text==="代我转过去") {
          try{await invoke(send,"bad",{projectId:"project-a",sessionId,instruction:delegated});}
          catch{wrongRejected=true;}
          const args={projectId:"project-b",sessionId,instruction:delegated};
          await invoke(send,"send",args);
          await invoke(send,"send",args);
        }
      }},
    }));
    await call("send",{text:"在 B 开一条普通会话"});
    await vi.waitFor(()=>expect(duplicate).toBeTruthy());
    expect(duplicate).toBe(sessionId);
    expect(await SessionManager.list(target)).toEqual([]);
    const { findProjectSessionDraft } = await import("../project-session-drafts");
    expect(findProjectSessionDraft(sessionId,target,fixture.directory)).toMatchObject({id:sessionId,title:"验收记录"});
    expect(sendMessage).not.toHaveBeenCalled();
    await call("send",{text:"代我转过去"});
    await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledOnce());
    expect(wrongRejected).toBe(true);
    expect(sendMessage.mock.calls[0]?.slice(0,3)).toEqual([target,delegated,sessionId]);
    const tasks = readTaskRows();
    expect(tasks).toMatchObject([{kind:"session",trackedSession:true,sessionId,projectId:"project-b"}]);
  });

  it("uses the same ordinary-session port for a selected device without passing a desktop window or filesystem path",async()=>{
    const projectId="target-device-project", sessionId=randomUUID();
    const create=vi.fn(async(input:{title:string})=>({projectId,sessionId,title:input.title}));
    const send=vi.fn(async(input:{operationId:string})=>({projectId,sessionId,taskId:input.operationId,execution:1,state:"recorded" as const,title:"校验"}));
    await new Promise<void>(resolve=>setImmediate(resolve));
    await startHost({projectHistory:{read:vi.fn()},projectSessions:{create,send}});
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async()=>{
      const tool=customTools.find(t=>t.name==="create_project_session")!;
      await tool.execute("dispatch",{projectId,title:"校验",instruction:"读回样本",userAuthorization:"请在选定设备的新会话读回样本"},undefined,undefined,{} as never);
    }}}));
    const requestId=randomUUID();
    await call("send",{text:"请在选定设备的新会话读回样本",requestId});
    await vi.waitFor(async()=>{if(!send.mock.calls.length){const view=await call("view") as {messages:{issue?:string}[]};const issue=view.messages.find(m=>m.issue)?.issue;if(issue)throw new Error(issue);}expect(send).toHaveBeenCalledOnce();});
    expect(create.mock.calls[0]?.[0]).toEqual({projectId,title:"校验",requestId,operationId:expect.any(String)});
    expect(send.mock.calls[0]?.[0]).toEqual({projectId,sessionId,instruction:"读回样本",title:"校验",requestId,
      operationId:expect.any(String),finalOnly:false});
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each(["steer","followUp"] as const)("dispatches the model-selected %s independently of reporting",async mode=>{
    const projectId="target-device-project", sessionId=randomUUID();
    const send=vi.fn(async(input:{operationId:string})=>({projectId,sessionId,taskId:input.operationId,execution:1,state:"submitted" as const,title:"校验"}));
    await new Promise<void>(resolve=>setImmediate(resolve));
    await startHost({projectHistory:{read:vi.fn()},projectSessions:{create:vi.fn(),send}});
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async()=>{
      const tool=customTools.find(t=>t.name==="send_to_project_session")!;
      await tool.execute("send",{projectId,sessionId,mode,instruction:"  保留原稿  ",delivery:"quiet"},undefined,undefined,{} as never);
    }}}));
    await call("send",{text:mode==="steer"?"现在告诉它保留原稿":"做完这步再提醒它保留原稿"});
    await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());
    const sent=send.mock.calls[0][0] as {mode?:string};
    expect(sent.mode??"followUp").toBe(mode);
    expect(sent).toMatchObject({projectId,sessionId,instruction:"  保留原稿  ",muted:true});
  });

  it("serializes messages to one ordinary session and cancels a queued submission without stopping its current work", async () => {
    let release!:()=>void;
    const wait=new Promise<void>(resolve=>{release=resolve;});
    sendMessage.mockImplementationOnce(async()=>{await wait;return{sessionId:"old-tab",chatId:"one"};});
    const tasks = () => readTaskRows();
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({
      session:{messages:[],prompt:async(text:string)=>{
        const send=customTools.find(t=>t.name==="send_to_project_session")!;
        await send.execute("send",{sessionId:"old-tab",instruction:text},undefined,undefined,{} as never);
      }},
    }));
    await call("send",{text:"先发第一条"});await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledOnce());
    await call("send",{text:"再发第二条"});await vi.waitFor(()=>expect(tasks()[1]?.state).toBe("queued"));
    await call("stop-task",{taskId:tasks()[1].id,runId:tasks()[1].runId});
    release();await vi.waitFor(()=>expect(tasks()[1]?.state).toBe("stopped"));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    await call("send",{text:"接着发第三条"});await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(sendMessage.mock.calls[1]?.[2]).toBe("old-tab");
  });

  it("creates a new ordinary session and can deliver its first instruction without reusing prior work",async()=>{
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({
      session:{messages:[],prompt:async()=>{
        const create=customTools.find(t=>t.name==="create_project_session")!;
        await create.execute("fresh",{title:"新项目会话",instruction:"核对样本。",userAuthorization:"新开一条普通会话核对样本"},undefined,undefined,{} as never);
      }},
    }));
    await call("send",{text:"新开一条普通会话核对样本"});await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledOnce());
    const { listProjectSessionDrafts } = await import("../project-session-drafts");
    const created=listProjectSessionDrafts(path.join(fixture.directory,"project-a"),fixture.directory).find(item=>item.title==="新项目会话")!;
    expect(created.id).not.toBe("old-tab");expect(sendMessage.mock.calls[0]?.[2]).toBe(created.id);
  });

  it("accepts a direct paraphrase for an authorized project session without requiring a create keyword", async () => {
    let created = "";
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => ({
      session:{messages:[],prompt:async()=>{
        const create = customTools.find(tool=>tool.name==="create_project_session")!;
        const result=await create.execute("ordinary",{title:"单独核对导出",userAuthorization:"这个问题另起一页，留在项目的对话列表里。"},undefined,undefined,{} as never);
        created=JSON.parse((result.content[0] as {text:string}).text).sessionId;
      }},
    }));
    await call("send",{text:"这个问题另起一页，留在项目的对话列表里。"});
    await vi.waitFor(() => expect(created).toBeTruthy());
    expect(created).not.toBe("old-tab");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("keeps task panel reads pure and returns minimal views rather than host execution records", async () => {
    const id = randomUUID();
    const stored = JSON.stringify([{ id, runId: id, revision: 1, kind: "research", state: "running",
      title: "Example", instruction: "specific instruction", agentId: randomUUID(), requestId: "private-request" }]);
    writeFileSync(taskFile(), stored);
    const list = await call("tasks") as Record<string, unknown>[];
    const details = await call("task-runs", id) as Record<string, unknown>[];
    expect(readFileSync(taskFile(), "utf8")).toBe(stored);
    for (const row of [...list, ...details]) {
      expect(row).not.toHaveProperty("agentId");
      expect(row).not.toHaveProperty("requestId");
    }
    expect(details[0].state).toBe("running");
    await call("refresh-tasks");
    expect(await call("task-runs", id)).toMatchObject([{ state: "interrupted" }]);
  });

  it("recovers the host terminal receipt if the process exited before Pi appended the final JSONL entry", async () => {
    const id = randomUUID();
    writeFileSync(taskFile(), JSON.stringify([{ id, kind: "research", state: "running", title: "T", instruction: "A",
      intakeClosed: true, events: [{ key: "terminal", kind: "final", version: 1, text: "Host-saved result" }] }]));
    await call("refresh-tasks");
    expect(await call("task-runs", id)).toMatchObject([{ state: "result", result: "Host-saved result" }]);
    expect(fixture.create).not.toHaveBeenCalled();
  });

  it("accepts concurrent input and snapshots attachments before the active response finishes", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const actual: string[] = [];
    fixture.create.mockImplementation(async () => ({
      session: { messages: [], prompt: async (input: string) => {
        actual.push(input);
        if (input === "first") await gate;
      } },
    }));
    await expect(call("send", { text: "first" })).resolves.toBe("accepted");
    await vi.waitFor(() => expect(actual).toEqual(["first"]));
    const file = path.join(fixture.directory, "note.md");
    writeFileSync(file, "original bytes");
    fixture.pick.mockResolvedValue({ canceled: false, filePaths: [file] });
    await expect(call("pick-attachments", "image")).rejects.toThrow("图片文件");
    expect(fixture.pick.mock.lastCall?.[1].filters[0].extensions).toContain("png");
    expect(fixture.pick.mock.lastCall?.[1].filters[0].extensions).not.toContain("md");
    const [attachment] = await call("pick-attachments", "file") as { id: string }[];
    expect(fixture.pick.mock.lastCall?.[1].filters[0].extensions).toContain("md");
    expect(fixture.pick.mock.lastCall?.[1].filters[0].extensions).not.toContain("png");
    const second = { text: "second", requestId: randomUUID(), attachmentIds: [attachment.id] };
    await expect(call("send", second)).resolves.toBe("accepted");
    await expect(call("send", second)).resolves.toBe("accepted");
    await expect(call("send", { text: "third" })).resolves.toBe("accepted");
    writeFileSync(file, "new bytes");
    expect(actual).toEqual(["first"]);
    expect(await call("view")).toMatchObject({ busy: true, draftAttachments: [], messages: [
      { text: "first" }, { text: "second", attachments: "note.md" }, { text: "third" },
    ] });
    release();
    await vi.waitFor(() => expect(actual).toHaveLength(3));
    expect(actual[1]).toContain("original bytes");
    expect(actual[1]).not.toContain("new bytes");
    expect(actual[2]).toBe("third");
  });

  it("tracks only visible incoming replies across restarts and acknowledges only the focused snapshot", async () => {
    const {MintBotHandoff} = await import("../mintbot-handoff");
    const inputs = botInputs();
    const ledger = new MintBotHandoff(taskFile(), () => {});
    expect(await call("unread")).toBe(0);

    function finishTask(text: string, muted = false) {
      const id = randomUUID();
      ledger.record({id,runId:id,kind:"research",revision:1,title:text,instruction:"查资料",state:"running",muted});
      ledger.transition({runId:id,result:text,state:"result"},1);
      adoptPendingReports(ledger);
    }
    const journal = createTestJournal();
    journal.appendMessage({ role: "user", content: "提问", timestamp: Date.now() });
    journal.appendMessage(fauxAssistantMessage("已展示的答复"));
    finishTask("第一份回报");
    finishTask("静音结果",true);
    expect(await call("unread")).toBe(2);
    const visible = await call("view",1) as {generation:string;replyCount:number;messages:{text:string}[]};
    expect(visible.replyCount).toBe(2);
    expect(visible.messages).toHaveLength(1);

    fixture.focused = false;
    await expect(call("mark-read",{generation:visible.generation,replyCount:visible.replyCount})).resolves.toBe(false);
    fixture.focused = true;
    finishTask("在查看之后才到达的回报");
    await expect(call("mark-read",{generation:visible.generation,replyCount:3})).resolves.toBe(false);
    await expect(call("mark-read",{generation:"retired",replyCount:visible.replyCount})).resolves.toBe(false);
    await expect(call("mark-read",{generation:visible.generation,replyCount:visible.replyCount})).resolves.toBe(true);
    expect(await call("unread")).toBe(1);
    expect(inputs.repliesRead()).toBe(2);
    await startHost();
    expect(await call("unread")).toBe(1);
  });

  it("recovers unstarted input and reconciles completed and interrupted requests without replay", async () => {
    // Let the empty host finish its initial scan before staging a stopped process.
    await new Promise<void>(resolve => setImmediate(resolve));
    const inputs = botInputs();
    const [completed, interrupted, queued] = [randomUUID(), randomUUID(), randomUUID()];
    for (const [id, text] of [[completed, "finished"], [interrupted, "unknown"]]) {
      inputs.accept({ id, text, files: [] });
      expect(inputs.claimNext()?.id).toBe(id);
    }
    inputs.accept({ id: queued, text: "unstarted", files: [{
      id: randomUUID(), fingerprint: "snapshot", name: "data.txt", text: "original file",
    }] });
    const journal = createTestJournal();
    journal.appendCustomEntry("mintbot-input", completed);
    journal.appendMessage({ role: "user", content: "finished", timestamp: Date.now() });
    journal.appendCustomEntry("mintbot-input-end", completed);
    fixture.open.mockReturnValue({ getBranch: () => journal.getBranch() });
    const prompts: string[] = [];
    fixture.create.mockImplementation(async () => ({ session: {
      messages: [], prompt: async (text: string) => { prompts.push(text); },
    } }));
    await startHost();
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toContain("unstarted");
    expect(prompts[0]).toContain("original file");
    expect(await call("view")).toMatchObject({ messages: [
      { text: "finished", issue: undefined }, { text: "unknown", issue: expect.stringContaining("中断") }, { text: "unstarted" },
    ] });
    await expect(call("send", { text: "unknown", requestId: interrupted })).resolves.toBe("accepted");
    expect(prompts).toHaveLength(1);
  });

  it("recalls a delivered passage outside the recent-notice window by task and pages its full text", async () => {
    const { MintBotHandoff } = await import("../mintbot-handoff");
    const handoff = new MintBotHandoff(taskFile(), () => {});
    const fullText = "原始值 10.75，限制条件保留。".repeat(1100);
    const ids = Array.from({ length: 7 }, () => randomUUID());
    for (const [index, id] of ids.entries()) {
      handoff.record({ id, runId: id, agentId: id, kind: "research", state: "running", revision: 1, title: "调查", instruction: "核对" });
      handoff.transition({ runId: id, state: "result", result: index === 0 ? fullText : String(index) }, 1);
    }
    adoptPendingReports(handoff);
    const early = handoff.notices()[0];
    expect(handoff.notices({ limit: 5 }).some(notice => notice.id === early.id)).toBe(false);
    let recovered: string | undefined;
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
      session: { messages: [], prompt: async () => {
        const tool = customTools.find(t => t.name === "read_mintbot_tasks")!;
        const read = async (args: object) => {
          const result = await tool.execute("lookup", args, undefined, undefined, {} as never);
          const block = result.content[0];
          if (block.type !== "text") throw new Error("expected a text tool result");
          return JSON.parse(block.text);
        };
        const record = await read({ taskId: ids[0] });
        const first = await read({ noticeId: record.notices[0].noticeId });
        const rest = await read({ noticeId: record.notices[0].noticeId, resultOffset: 14000 });
        expect(rest.result).toBe(fullText.slice(14000));
        recovered = first.result;
      } },
    }));
    await call("send", { text: "之前第一份调查的限制是什么？" });
    await vi.waitFor(() => expect(recovered).toBe(fullText));
  });

  it("returns a dispatch receipt without taking over the user's reply", async () => {
    const old = randomUUID();
    writeFileSync(taskFile(), JSON.stringify([{ id: old, agentId: old, runId: old, revision: 1, kind: "research",
      researchScope: "public", state: "result", title: "周末骑车", instruction: "核对风况", result: "风力很小" }]));
    const delivered = vi.fn();
    const receipts: boolean[] = [];
    fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
      const dispatch = customTools.find(t => t.name === "dispatch_agent");
      const messages: unknown[] = [];
      return { session: { messages, sendCustomMessage: delivered, prompt: async () => {
        if (dispatch) {
          const args = { title: "家庭共享", instruction: "查家庭共享支持哪些设备", contextScope: "public" };
          messages.push({ role: "assistant", content: [{ type: "toolCall", id: "route", name: dispatch.name, arguments: args }] });
          const receipt = await dispatch.execute("route", args, undefined, undefined, {} as never);
          receipts.push(!!receipt.terminate);
          messages.push({ role: "toolResult", toolCallId: "route", isError: false, content: receipt.content });
          messages.push(fauxAssistantMessage("我看看家庭共享对设备有什么要求。"));
        } else messages.push({ role: "assistant", stopReason: "stop", content: "支持两台设备。" });
      } } };
    });
    const id = randomUUID();
    await call("send", { requestId: id, text: "使用“家庭共享”有哪些条件？" });
    await vi.waitFor(() => expect(receipts).toEqual([false]));
    expect(delivered.mock.calls.filter(([message]) => message.customType === "mintbot-ack")).toEqual([]);
    expect(readTaskRows()).toHaveLength(2);
  });
}
