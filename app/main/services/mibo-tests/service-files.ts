import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { MintBotView } from "../../../shared/mintbot";
import type { ToolDefinition } from "../pi-sdk";
import type { ServiceFixture } from "../mintbot-service.test";

export function registerFiles({ fixture, owner, call, sendMessage, botRoot, taskFile, botInputs, startHost }: ServiceFixture) {
  it("keeps pasted images in the Bot draft and supplies the original image to an image-only turn", async () => {
    const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pG0AAAAASUVORK5CYII=", "base64"));
    const upload = {name:"截图", type:"image/png", data:png.buffer};
    await expect(call("add-attachments",[upload],{id:1,owner})).rejects.toThrow("MintBot 窗口");
    await expect(call("add-attachments",[upload,{...upload,data:new ArrayBuffer(3)}])).rejects.toThrow("图片内容");
    expect(await call("view")).toMatchObject({draftAttachments:[]});
    const [file] = await call("add-attachments",[upload]) as {id:string;isImage:boolean}[];
    expect(file).toMatchObject({name:"截图",isImage:true});
    expect(await call("view")).toMatchObject({draftAttachments:[file]});
    expect(file).not.toHaveProperty("data");
    await expect(call("attachment-image",file!.id,{id:1,owner})).rejects.toThrow("MintBot 窗口");
    const encoded=Buffer.from(png).toString("base64");
    expect(await call("attachment-image",file!.id)).toBe("data:image/png;base64,"+encoded);
    await expect(call("add-attachments",Array(6).fill(upload))).rejects.toThrow("6 个附件");
    expect(await call("view")).toMatchObject({draftAttachments:[file]});
    expect(fixture.create).not.toHaveBeenCalled();
    const prompt=vi.fn(async()=>{});
    fixture.create.mockResolvedValue({session:{model:{input:["image"]},messages:[],prompt}});
    await expect(call("send",{text:"",attachmentIds:[file!.id]})).resolves.toBe("accepted");
    await vi.waitFor(()=>expect(prompt).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({
      images:[{type:"image",mimeType:"image/png",data:encoded}],
    })));
    expect(await call("attachment-image",file!.id)).toBeUndefined();
    expect(await call("view")).toMatchObject({draftAttachments:[]});
  });

  it("delivers a paste-only MiBo request as a file reference that its read tool can open", async () => {
    const pasted = await import("../pasted-text");
    const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
    const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
    const original = "请分析以下内容：" + "中文内容".repeat(1_500);
    let modelPrompt = "", readText = "";
    try {
      fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
        const read = customTools.find(tool => tool.name === "read_pasted_text_attachment")!;
        const messages: unknown[] = [];
        return {session:{messages,prompt:async (text:string) => {
          modelPrompt = text;
          const {pastedTextReferences} = await import("../mintbot-attachments");
          const id = pastedTextReferences(text)[0]!;
          const result = await read.execute("read", {id}, undefined, undefined, {} as never);
          readText = JSON.parse((result.content[0] as {text:string}).text).text;
          expect(result.content[1]).toMatchObject({type:"text",text:"资料引用 read"});
          messages.push(fauxAssistantMessage("已收到粘贴的请求。"));
        }}};
      });
      const [file] = await call("add-attachments", [{name:"pasted-text.txt",type:"text/plain",
        data:new TextEncoder().encode(original).buffer,pastedText:true}]) as {id:string;name:string}[];
      await expect(call("send", {text:"",attachmentIds:[file!.id]})).resolves.toBe("accepted");
      await vi.waitFor(() => expect(readText).toBe(original));
      expect(modelPrompt).not.toContain(original);
      expect(modelPrompt).toContain("read_pasted_text_attachment");
    } finally { store.mockRestore(); }
  });

  it("restores a pasted MiBo draft after the runtime is recreated and removes it on request", async () => {
    const pasted = await import("../pasted-text");
    const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
    const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
    try {
      const original = "待发送的内容".repeat(1_000);
      const [file] = await call("add-attachments", [{name:"pasted-text.txt",type:"text/plain",
        data:new TextEncoder().encode(original).buffer,pastedText:true}]) as {id:string;name:string}[];
      expect((await call("view") as MintBotView).draftAttachments).toMatchObject([{id:file!.id}]);
      await startHost();
      expect((await call("view") as MintBotView).draftAttachments).toMatchObject([{id:file!.id}]);
      await call("remove-attachment", file!.id);
      await startHost();
      expect((await call("view") as MintBotView).draftAttachments).toEqual([]);
      await expect(local.preview(file!.id)).rejects.toMatchObject({code:"ENOENT"});
    } finally { store.mockRestore(); }
  });

  it("keeps an authenticated paste when its window closes before the file is ready", async () => {
    const pasted = await import("../pasted-text");
    const attachments = await import("../mintbot-attachments");
    const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
    const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
    const realUpload = attachments.uploadedPastedAttachment;
    let finish!:()=>void;
    const gate = new Promise<void>(resolve=>{finish=resolve;});
    const upload = vi.spyOn(attachments, "uploadedPastedAttachment").mockImplementation(async (...args) => {
      await gate;
      return realUpload(...args);
    });
    try {
      const text = "等待保存的粘贴内容".repeat(600);
      const item = {name:"pasted-text.txt",type:"text/plain",data:new TextEncoder().encode(text).buffer,pastedText:true};
      const frame = {url:"http://localhost:5173/#/mintbot"};
      const sender = {id:2,mainFrame:frame};
      const pending = fixture.handlers.get("mintbot:add-attachments")!({sender,senderFrame:frame},[item]);
      await vi.waitFor(()=>expect(upload).toHaveBeenCalledOnce());
      await expect(call("add-attachments",Array(6).fill(item))).rejects.toThrow("6 个附件");
      sender.id = 999; // The original renderer is no longer the active Bot window.
      finish();
      const [file] = await pending as {id:string}[];
      await startHost();
      expect((await call("view") as MintBotView).draftAttachments).toMatchObject([{id:file!.id}]);
      expect(await local.preview(file!.id)).toBe(text);
    } finally { finish();upload.mockRestore();store.mockRestore(); }
  });

  it.each(["请按粘贴的要求执行。", "这里面说的，就这么办。"])("lets the model interpret the paste while retaining its real preface: %s", async preface => {
    const pasted = await import("../pasted-text");
    const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
    const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
    let outcome = "";
    try {
      fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
        const read = customTools.find(tool => tool.name === "read_pasted_text_attachment")!;
        const create = customTools.find(tool => tool.name === "create_project_session")!;
        const messages:unknown[]=[];
        return {session:{messages,prompt:async (text:string) => {
          const {pastedTextReferences} = await import("../mintbot-attachments");
          await read.execute("read",{id:pastedTextReferences(text)[0]},undefined,undefined,{} as never);
          try { await create.execute("create",{title:"新开发会话",userAuthorization:preface},undefined,undefined,{} as never); outcome="allowed"; }
          catch (error) { outcome = error instanceof Error ? error.message : String(error); }
          messages.push(fauxAssistantMessage("已处理。"));
        }}};
      });
      const text = "在当前项目新建一个会话。" + "补充资料".repeat(1_300);
      const [file] = await call("add-attachments", [{name:"pasted-text.txt",type:"text/plain",
        data:new TextEncoder().encode(text).buffer,pastedText:true}]) as {id:string}[];
      const requestId = randomUUID();
      const request = {text:preface,requestId,attachmentIds:[file!.id]};
      await expect(call("send",request)).resolves.toBe("accepted");
      await vi.waitFor(()=>expect(outcome).not.toBe(""));
      expect(outcome).toBe("allowed");
      await expect(call("send",request)).resolves.toBe("accepted");
      await expect(call("send",{...request,text:"另一条消息"})).rejects.toThrow("已绑定另一条消息");
    } finally { store.mockRestore(); }
  });

  it("reads a prior pasted attachment after MiBo compacts its visible context", async () => {
    const pasted = await import("../pasted-text");
    const {attachmentPrompt,uploadedPastedAttachment} = await import("../mintbot-attachments");
    const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
    const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
    let received = "";
    try {
      const original = "以前的粘贴内容".repeat(800);
      const file = await uploadedPastedAttachment({name:"pasted-text.txt",type:"text/plain",
        data:new TextEncoder().encode(original).buffer,pastedText:true},local);
      const old = randomUUID();
      const inputs = botInputs();
      inputs.accept({id:old,text:"",files:[file]});
      expect(inputs.claimNext()?.id).toBe(old);
      inputs.finish(old,"done");
      const manager = SessionManager.inMemory(fixture.directory);
      manager.appendCustomEntry("mintbot-input",old);
      manager.appendMessage({role:"user",content:attachmentPrompt("",[file]).text,timestamp:Date.now()-10});
      const kept = manager.appendMessage({role:"user",content:"新近消息",timestamp:Date.now()-5});
      manager.appendCompaction("旧消息已压缩",kept,10);
      fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
        const read = customTools.find(tool=>tool.name === "read_pasted_text_attachment")!;
        const messages:unknown[] = [...manager.buildSessionProjection().messages];
        return {session:{messages,sessionManager:manager,getContextUsage:()=>undefined,prompt:async()=>{
          const result = await read.execute("read",{id:file.name},undefined,undefined,{} as never);
          received = JSON.parse((result.content[0] as {text:string}).text).text;
          messages.push(fauxAssistantMessage("已读取。"));
        }}};
      });
      await expect(call("send",{text:"请读取刚才的附件。"})).resolves.toBe("accepted");
      await vi.waitFor(()=>expect(received).toBe(original));
    } finally { store.mockRestore(); }
  });

  it("binds journal reuse from a task report to its actual source, even within the same project", async () => {
    const {prepareWorkScope}=await import("../agent-templates");
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const ledger=new MintBotHandoff(taskFile(),()=>{});
    const requestId=randomUUID(), source=randomUUID(), unrelated=randomUUID();
    const stored=botInputs();
    stored.accept({id:requestId,text:"核对资料，必要时继续。目标路径：report.md。",files:[],source:{projectId:"project-a"}});
    stored.claimNext();stored.finish(requestId,"done");
    for (const id of [source,unrelated]) ledger.record({id,runId:id,requestId,revision:1,agentId:id,
      kind:"research",preparedRole:prepareWorkScope("web-research"),title:"公开资料",instruction:"核对",researchScope:"public",projectId:"project-a",state:id===source?"running":"result",muted:id===unrelated});
    let reused = "";
    fixture.reviewSession.mockImplementation(async (options:{customTools:ToolDefinition[]},finish:ToolDefinition)=>{
      const messages:unknown[]=[];
      const sessionManager=SessionManager.inMemory(fixture.directory);
      const dispatch=options.customTools.find(tool=>tool.name==="dispatch_agent")!;
      return {session:{messages,sessionManager,sendCustomMessage:async()=>{
        const args={title:"补充核对",instruction:"再查一处",contextScope:"public",delivery:"quiet"};
        await expect(dispatch.execute("unsolicited-file",{...args,project:"project-a",reportPath:"report.md"},undefined,undefined,{} as never))
          .rejects.toThrow("报告位置");
        await expect(dispatch.execute("wrong",{...args,reuseTaskId:unrelated},undefined,undefined,{} as never))
          .rejects.toThrow("本次任务回报关联");
        const receipt=await dispatch.execute("own",{...args,reuseTaskId:source},undefined,undefined,{} as never);
        reused=JSON.parse((receipt.content[0] as {text:string}).text).id;
        const disposition={outcome:"continued"};
        messages.push({role:"assistant",content:[{type:"toolCall",id:"continued",name:finish.name,arguments:disposition}]});
        await finish.execute("continued",disposition,undefined,undefined,{} as never);
        sessionManager.appendMessage(fauxAssistantMessage("正在继续核对。"));
      }}};
    });
    ledger.transition({runId:source,state:"result",result:"初查完成。"},1);
    await call("refresh-tasks");
    await vi.waitFor(()=>expect(ledger.details(source)[0]?.mainReview?.outcome).toBe("continued"));
    expect(ledger.all().find(task=>task.id===reused)?.agentId).toBe(source);
    expect(ledger.all().filter(task=>task.agentId===unrelated)).toHaveLength(1);
  });

  it("keeps a task-triggered ordinary-session action bound to the original project directory", async () => {
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const {bindProjectDirectory}=await import("../project-directory");
    const projectPath=path.join(fixture.directory,"early-workspace");
    mkdirSync(projectPath);
    const project={id:"project-b",name:"B",path:projectPath,exists:true};
    fixture.extraProjects=[project];
    const workspace={...bindProjectDirectory(projectPath),permissionMode:"standard" as const};
    const create=vi.fn(),send=vi.fn();
    await startHost({projectHistory:{read:vi.fn()},projectSessions:{create,send}});
    const requestId=randomUUID(),taskId=randomUUID();
    const stored=botInputs();
    stored.accept({id:requestId,text:"资料核对后在 B 项目新建会话。",files:[],source:{projectId:project.id}});
    stored.claimNext();stored.finish(requestId,"done");
    const ledger=new MintBotHandoff(taskFile(),()=>{});
    ledger.record({id:taskId,runId:taskId,requestId,revision:1,kind:"research",title:"核对 B",instruction:"核对资料",
      researchScope:"project",projectId:project.id,workspace,state:"running"});
    renameSync(projectPath,projectPath+"-original");
    mkdirSync(projectPath);

    fixture.reviewSession.mockImplementation(async (options:{customTools:ToolDefinition[]},finish:ToolDefinition)=>{
      const messages:unknown[]=[];
      const sessionManager=SessionManager.inMemory(fixture.directory);
      const createTool=options.customTools.find(tool=>tool.name==="create_project_session")!;
      return {session:{messages,sessionManager,sendCustomMessage:async()=>{
        await expect(createTool.execute("new",{projectId:project.id,title:"新会话"},undefined,undefined,{} as never))
          .rejects.toThrow("工作目录已变化");
        const disposition={outcome:"partial"};
        messages.push({role:"assistant",content:[{type:"toolCall",id:"partial",name:finish.name,arguments:disposition}]});
        await finish.execute("partial",disposition,undefined,undefined,{} as never);
        sessionManager.appendMessage(fauxAssistantMessage("资料已核对。需要先确认 B 的工作目录。"));
      }}};
    });
    ledger.transition({runId:taskId,state:"result",result:"资料已核对。"},1);
    await call("refresh-tasks");
    await vi.waitFor(()=>expect(ledger.details(taskId)[0]?.mainReview?.outcome).toBe("partial"));
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["send_to_project_session","create_project_session"] as const)("honors per-task quiet delivery through %s", async name => {
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const ledger=new MintBotHandoff(taskFile(),()=>{});
    let outcome:PromiseSettledResult<unknown> | undefined;
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
      session:{messages:[],prompt:async()=>{
        const tool=customTools.find(candidate=>candidate.name===name)!;
        const target=name==="send_to_project_session" ? {sessionId:"old-tab"} : {title:"Quiet project session",userAuthorization:"请新建普通会话核对这份资料"};
        [outcome]=await Promise.allSettled([tool.execute("quiet",
          {...target,instruction:"核对这份资料。",delivery:"quiet"},undefined,undefined,{} as never)]);
      }},
    }));
    await call("send",{text:name==="create_project_session"?"请新建普通会话核对这份资料，先别汇报。":"请用普通会话核对这份资料，先别汇报。"});
    await vi.waitFor(()=>expect(outcome).toBeDefined());
    expect(outcome).toMatchObject({status:"fulfilled"});
    await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledOnce());
    const task=ledger.all()[0]!;
    expect(ledger.details(task.id)[0]).toMatchObject({muted:true});
    ledger.transition({runId:task.runId,state:"result",result:"核对结果"},1);
    expect(ledger.details(task.id)[0]?.result).toBe("核对结果");
    expect(ledger.claimMainEvent()).toBeUndefined();
    expect(ledger.publishPending()).toBe(0);
  });

  it("gives an accepted user message a turn after one ready review instead of draining every event first", async () => {
    const {MintBotHandoff}=await import("../mintbot-handoff");
    const inputs=botInputs();
    const ledger=new MintBotHandoff(taskFile(),()=>{});
    let release!:()=>void;
    const active=new Promise<void>(resolve=>{release=resolve;});
    const user1="第一条普通聊天", user2="第二条普通聊天";
    const order:string[]=[];
    fixture.review.mockImplementation(event=>{
      order.push(event.title);
      return {outcome:"delivered"};
    });
    fixture.create.mockResolvedValue({session:{messages:[],prompt:async(text:string)=>{
      order.push(text);
      if(text===user1) await active;
    }}});
    try{
      await call("send",{text:user1});
      await vi.waitFor(()=>expect(order).toEqual([user1]));
      const titles=["已完成的任务 A","已完成的任务 B","已完成的任务 C"];
      for(const title of titles){
        const id=randomUUID();
        ledger.record({id,runId:id,revision:1,kind:"research",state:"running",title,instruction:title});
        ledger.transition({runId:id,state:"result",result:title},1);
      }
      expect(ledger.claimMainEvent(inputs.frontier())).toBeUndefined();
      await call("send",{text:user2});
      release();
      await vi.waitFor(()=>expect(ledger.notices()).toHaveLength(3));
      expect(order).toEqual([user1,titles[0],user2,titles[1],titles[2]]);
    }finally{release();}
  });

  it("checks revoked project access for both archived downloads and the legacy fallback",async()=>{
    const client={id:randomUUID(),label:"reader",online:true,access:{manage:false,projects:true}};
    const originalHome=fixture.directory;
    fixture.directory=path.join(originalHome,"file-download-host");
    mkdirSync(botRoot(),{recursive:true});
    try {
      await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
      const inputs=botInputs(),requestId=randomUUID(),id=randomUUID();
      inputs.accept({id:requestId,text:"send fixture",files:[],clientId:client.id});
      const {MiBoFileStore}=await import("../mibo-file-store");
      const stored=await new MiBoFileStore(path.join(botRoot(),"delivered-files")).receive({id,owner:requestId,name:"fixture.pdf"},(async function*(){yield Buffer.from("fixture");})());
      inputs.registerFile(stored);
      expect(await call("delivery-info",id,undefined,client.id)).toMatchObject({id,name:"fixture.pdf",size:7});
      client.access.projects=false;
      await expect(call("delivery-info",id,undefined,client.id)).rejects.toThrow("权限");
      await expect(call("open-delivery",id,undefined,client.id)).rejects.toThrow("权限");
      // An old ID must hit the same guard before any old path/base64 read.
      await expect(call("open-delivery",randomUUID(),undefined,client.id)).rejects.toThrow("权限");
    }finally{fixture.directory=originalHome;}
  });

  it("serves a paired chat-only client's private attachment without allowing host/project files or legacy receipts",async()=>{
    const {MiBoLink,rpcRequest}=await import("../mibo-link");
    const temp=mkdtempSync(path.join(tmpdir(),"em-private-delivery-")),previous=fixture.documents;
    const originalHome=fixture.directory; fixture.directory=path.join(temp,"host"); mkdirSync(fixture.directory);
    fixture.documents=path.join(temp,"Documents"); mkdirSync(fixture.documents);
    const gateway=new MiBoLink(temp,undefined,(method,args,id)=>call(method,args[0],undefined,id),async()=>({}),()=>{});
    const pairing=gateway.pair("Phone");
    const device={id:pairing.deviceId,label:"Phone",online:true,access:{manage:false,projects:false}};
    let paired=true, archived="",local="",file="",resultIssue:unknown;
    const svg='<svg xmlns="http://www.w3.org/2000/svg"><title>夜车</title>'+'<path d="M1 1L2 2"/>'.repeat(16000)+'</svg>';
    let drawingId="",draftId="";
    try {
      const url="http://127.0.0.1:"+await gateway.listen("127.0.0.1",0);
      await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>false,emit:()=>{},devices:{
        list:()=>paired?[device]:[],get:id=>paired&&id===device.id?device:undefined,
      }});
      const forbidden=path.join(fixture.documents,"existing.md");
      writeFileSync(forbidden,"not the model's file");
      fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
        session:{messages:[],async prompt(){
          try {
            const run=async(name:string,args:Record<string,unknown>)=>{
              const tool=customTools.find(t=>t.name===name)!;
              const res=await tool.execute(randomUUID(),args,undefined,undefined,{} as never);
              return JSON.parse((res.content[0] as {text:string}).text);
            };
            await expect(run("save_file",{action:"append",path:forbidden,content:"no"})).rejects.toThrow();
            await expect(run("send_file",{project:"project-a",path:"file.txt"})).rejects.toThrow("权限");
            const drawing=await run("save_file",{action:"create",destination:"host",path:"夜车.svg",content:svg});
            drawingId=(await run("send_file",{fileId:drawing.id})).id;
            const draft=await run("save_file",{action:"create",destination:"host",path:"草稿.html",content:"<p>草稿</p>"});
            draftId=draft.id;
            const saved=await run("save_file",{action:"create",destination:"host",path:"notes/file.txt",content:"hi"});
            const changed=await run("save_file",{action:"append",destination:"host",path:"notes/file.txt",content:"!"});
            await expect(run("send_file",{fileId:saved.id})).rejects.toThrow("内容已变化");
            local=changed.id;file=changed.path;
            archived=(await run("send_file",{fileId:local})).id;
          } catch(error){resultIssue=error;}
        }},
      }));
      await rpcRequest(url,"/chat",pairing.credential,{method:"send",args:[{text:"把刚才的发我"}]});
      await vi.waitFor(()=>{if(resultIssue)throw resultIssue;expect(archived).toBeTruthy();});
      const rpc=(method:string,id:string)=>rpcRequest(url,"/chat",pairing.credential,{method,args:[id]});
      const download=()=>fetch(url+"/files/"+archived,{headers:{authorization:"Bearer "+pairing.credential}});
      expect(await rpc("delivery-info",drawingId)).toMatchObject({name:"夜车.svg",size:Buffer.byteLength(svg)});
      const drawing=await fetch(url+"/files/"+drawingId,{headers:{authorization:"Bearer "+pairing.credential}});
      expect(await drawing.text()).toBe(svg);
      const draftOwner=botInputs().deliveredFile(draftId)!.owner;
      const before=botInputs().deliveredFiles(draftOwner,1);
      expect(await rpc("delivery-info",draftId)).toMatchObject({id:draftId,name:"草稿.html"});
      const draft=await fetch(url+"/files/"+draftId,{headers:{authorization:"Bearer "+pairing.credential}});
      expect(await draft.text()).toBe("<p>草稿</p>");
      expect(botInputs().deliveredFiles(draftOwner,1)).toEqual(before);
      expect(await rpc("delivery-info",archived)).toMatchObject({id:archived,size:3});
      const dl=await download(); expect(dl.status).toBe(200); expect(await dl.text()).toBe("hi!");
      expect(await rpc("open-delivery",local)).toMatchObject({base64:Buffer.from("hi!").toString("base64")});
      const db=botInputs(),owner=db.deliveredFile(local)!.owner;
      const legacy=db.saveFile(owner,1,forbidden,"create","not the model's file",()=>({identity:"old"}),()=>false);
      await expect(rpc("open-delivery",legacy.id)).rejects.toThrow("权限");
      writeFileSync(file,"changed");
      await expect(rpc("open-delivery",local)).rejects.toThrow("内容已变化");
      paired=false;
      expect((await download()).status).toBeGreaterThanOrEqual(400);
      await expect(rpc("delivery-info",draftId)).rejects.toThrow("权限");
    } finally {await gateway.close();fixture.directory=originalHome;fixture.documents=previous;rmSync(temp,{recursive:true,force:true});}
  });
}
