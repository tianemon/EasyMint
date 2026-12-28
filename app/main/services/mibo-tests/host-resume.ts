import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { MiBoChannelManager } from "../mibo-channels/manager";
import type { ChannelOptions } from "../mibo-channels/types";
import { MintBotHandoff } from "../mintbot-handoff";
import { MintBotInputs } from "../mintbot-inputs";
import { botSessionFile, botTaskFile } from "../mintbot-generation";
import type { MintBotTopicView, MintBotView } from "../../../shared/mintbot";
import { ScheduledTasks } from "../schedule/service";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerResume({ fixtureGeneration, fixture, fixtureIpc, gate, wireRequest, wireToolPrefix, toolNames, openTopicFixture }: HostFixture) {
  it("resumes main work after steer and queued questions, accepts another steer during the wake, and delivers once",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-main-work-"));
    const owner=randomUUID(),first=randomUUID(),one=gate(),two=gate(),release=gate(),again=gate();
    const ask="核对游记的页码，写一份校对记录",later="对了，检查的是哪份资料？",change="顺便改一下，只核对前三页",last="刚才我说的是几页？";
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    const seen:string[]=[],wakes:string[]=[];
    const packets:Awaited<ReturnType<typeof wireRequest>>[]=[];
    let taskId="";
    try{
      const {ipc,faux,ledger,inputs}=await openTopicFixture(home,undefined,undefined,undefined,owner);
      faux.setResponses([
        async ctx=>{
          packets.push(await wireRequest(ctx));
          return call("create_task",{title:"游记校对",goal:"核对页码，保存记录"});
        },
        async ctx=>{
          const result=ctx.messages.at(-1);
          if(result?.role==="toolResult"&&result.content[0]?.type==="text")taskId=JSON.parse(result.content[0].text).taskId;
          one.release();await release.ready;
          return call("update_task",{taskId,action:"progress",text:"第 1 页已核对"});
        },
        ctx=>{seen.push(JSON.stringify(ctx.messages.at(-1)));return fauxAssistantMessage("是游记。");},
        ctx=>{seen.push(JSON.stringify(ctx.messages.at(-1)));return fauxAssistantMessage("只核对前三页。");},
        async ctx=>{
          packets.push(await wireRequest(ctx));
          wakes.push(JSON.stringify(ctx.messages.at(-1)));
          two.release();await again.ready;
          return call("update_task",{taskId,action:"progress",text:"第 2 页已核对"});
        },
        ctx=>{seen.push(JSON.stringify(ctx.messages.at(-1)));return fauxAssistantMessage("你说的是三页。");},
        async ctx=>{
          packets.push(await wireRequest(ctx));
          wakes.push(JSON.stringify(ctx.messages.at(-1)));
          return call("save_file",{destination:"host",action:"create",path:"校对.md",content:"前三页已核对"});
        },
        ctx=>{
          const result=ctx.messages.at(-1);
          if(result?.role!=="toolResult"||result.isError)throw Error(JSON.stringify(result));
          return call("update_task",{taskId,action:"complete",text:"前三页已核对，记录已保存"});
        },
        fauxAssistantMessage("前三页已核对，校对记录在附件里。"),
      ]);
      await ipc("send",{requestId:first,text:ask});
      await one.ready;
      await ipc("send",{requestId:randomUUID(),text:later});
      await ipc("send",{requestId:randomUUID(),text:change});
      release.release();await two.ready;
      await ipc("send",{requestId:randomUUID(),text:last});
      again.release();
      await vi.waitFor(async()=>{
        expect(ledger.details(taskId)[0]?.state).toBe("result");
        expect((await ipc("view") as MintBotView).busy).toBe(false);
      },{timeout:5000});
      const messages=(await ipc("view") as MintBotView).messages;
      expect(messages.filter(m=>m.role==="user").map(m=>m.text)).toEqual([ask,later,change,last]);
      const replies=messages.filter(m=>m.role==="assistant");
      expect(replies.map(m=>m.text)).toEqual(["是游记。","只核对前三页。","你说的是三页。","前三页已核对，校对记录在附件里。"]);
      expect(replies.at(-1)?.files).toHaveLength(1);
      expect(replies.at(-1)?.replyToRequestId).toBe(first);
      const topic=await ipc("topic",{topicId:taskId,historyLimit:10}) as MintBotTopicView;
      expect(topic.messages.map(m=>m.text)).toEqual([ask,"前三页已核对，校对记录在附件里。"]);
      const file=replies.at(-1)!.files![0]!;
      expect(inputs.currentDelivery(inputs.deliveredFile(file.id)!.owner)).toBe(true);
      expect(await ipc("delivery-info",file.id)).toMatchObject({name:"校对.md"});
      expect(seen).toEqual([later,change,last].map(s=>expect.stringContaining(s)));
      expect(wakes).toEqual([expect.stringContaining(taskId),expect.stringContaining(taskId)]);
      expect(wakes.join("")).not.toContain(ask);
      expect(new Set(packets.map(p=>JSON.stringify(p.tools))).size).toBe(1);
      expect(JSON.stringify(packets[0]!.messages)).toContain("需要持续操作或稍后跟进");
      expect(JSON.stringify(packets[0]!.tools)).toContain("wait 记录等待原因");
      for(const [i,packet] of packets.entries()){
        const previous=packets[i-1];
        if(previous)expect(packet.messages.slice(0,previous.messages.length)).toEqual(previous.messages);
        expect(JSON.stringify(packet.messages).split(ask)).toHaveLength(2);
        expect(JSON.stringify(packet.messages).split("插话后的未完任务（续做事件）")).toHaveLength(i+1);
      }
      expect(ledger.details(taskId)[0]?.reports?.map(r=>r.text)).toEqual(["核对页码，保存记录","第 1 页已核对","第 2 页已核对","前三页已核对，记录已保存"]);
      expect(inputs.pending()).toBe(false);
      expect(faux.state.callCount).toBe(9);
    }finally{
      release.release();again.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  },15000);

  it.each([
    ["先停一下，等我选好照片","pause","recorded"],
    ["照片我还没传，等我发给你再整理","wait","waiting"],
    ["这个相册不用再做了","stop","stopped"],
    ["那就按目前的结果结项吧","complete","result"],
  ] as const)("honors a queued change before waking main work: %s",async (decision,action,state)=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-main-decision-")),entered=gate(),release=gate();
    try{
      const {ipc,faux,ledger,inputs}=await openTopicFixture(home);
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("create_task",{title:"相册整理",goal:"生成一份相册目录"}),{stopReason:"toolUse"}),
        async()=>{entered.release();await release.ready;return fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{openOnly:true}),{stopReason:"toolUse"});},
        fauxAssistantMessage("正在核对相册。"),
        ()=>fauxAssistantMessage(fauxToolCall("update_task",{taskId:ledger.all()[0]!.id,action,text:decision}),{stopReason:"toolUse"}),
        fauxAssistantMessage("已经按你的最新要求更新了。"),
      ]);
      await ipc("send",{requestId:randomUUID(),text:"把照片做成相册目录"});
      await entered.ready;
      await ipc("send",{requestId:randomUUID(),text:"现在在干什么？"});
      await ipc("send",{requestId:randomUUID(),text:decision});
      release.release();
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false));
      expect(ledger.all()[0]).toMatchObject({state,...(action==="pause"?{paused:true}:{})});
      const topic=await ipc("topic",{topicId:ledger.all()[0]!.id}) as MintBotTopicView;
      expect(topic.topic.progress.at(-1)?.text).toBe(decision);
      expect(ledger.activeMainWork()).toEqual([]);
      expect(ledger.claimMainWork(fixtureGeneration,3,()=>false)).toBeUndefined();
      expect(faux.state.callCount).toBe(5);
      expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("已经按你的最新要求更新了。");
    }finally{release.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },10000);

  it("answers an owner WeChat interruption once before resuming the original app task",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-work-incoming-weixin-")),entered=gate(),release=gate();
    const owner=randomUUID(),instanceId=randomUUID(),requestId=randomUUID();
    const reply=vi.fn(async()=>{});
    let online!:ChannelOptions;
    const channels=new MiBoChannelManager(home,instanceId,[{
      id:"weixin",name:"WeChat",description:"",fields:[],async start(options){
        online=options;options.status("connected");
        await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
      },
    }],async()=>{throw Error("unexpected isolated model");},async()=>({}),()=>{},()=>fixture.wakeConnections?.());
    try{
      const {ipc,faux,ledger}=await openTopicFixture(home,undefined,undefined,undefined,owner,undefined,channels);
      const seen:string[]=[];
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("create_task",{title:"比较报价",goal:"按单价比较"}),{stopReason:"toolUse"}),
        async()=>{entered.release();await release.ready;return fauxAssistantMessage("我查到单价了。");},
        ctx=>{seen.push(JSON.stringify(ctx.messages.at(-1)));return fauxAssistantMessage("比较的是单价。");},
        ctx=>{
          seen.push(JSON.stringify(ctx.messages.at(-1)));
          expect(reply).toHaveBeenCalledOnce();
          return fauxAssistantMessage(fauxToolCall("update_task",{taskId:ledger.all()[0]!.id,action:"complete",text:"甲低两元"}),{stopReason:"toolUse"});
        },
        fauxAssistantMessage("甲的报价每件低两元。"),
      ]);
      channels.save({instanceId,id:"weixin",revision:0,enabled:true,allowedSenders:["owner"],ownerSenderId:"owner",values:{}},
        {clientId:owner,canManage:()=>true});
      channels.start();
      await ipc("send",{requestId,text:"帮我比较这两份报价"});
      await entered.ready;
      await online.receive({direct:true,externalId:"interrupt",peerId:"owner",senderId:"owner",text:"你比较的是单价还是总价？",route:"private-route",reply});
      release.release();
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("甲的报价每件低两元。"),{timeout:5000});
      expect(seen[0]).toContain("你比较的是单价还是总价？");
      expect(seen[1]).toContain(ledger.all()[0]!.id);
      expect(reply).toHaveBeenCalledExactlyOnceWith("比较的是单价。",expect.any(AbortSignal));
      expect(ledger.all()[0]).toMatchObject({requestId,state:"result"});
      expect(faux.state.callCount).toBe(5);
    }finally{release.release();await channels.close();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },12000);

  it("keeps the uploaded workbook for a queued interruption and releases it after a verified export",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-resume-workbook-")),entered=gate(),release=gate();
    const client=randomUUID(),first=randomUUID(),question=randomUUID();
    const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
    try{
      const {default:Excel}=await import("exceljs");
      const book=new Excel.Workbook();
      book.addWorksheet("明细").addRows([["项目","销量"],["甲",12],["甲",6],["乙",7]]);
      const {ipc,faux,ledger,base}=await openTopicFixture(home,undefined,undefined,undefined,client);
      const [source]=await ipc("add-attachments",[{name:"销售表.xlsx",type:"",data:Uint8Array.from(Buffer.from(await book.xlsx.writeBuffer())).buffer}]) as {id:string}[];
      const evidence:string[]=[],request="把这张表按项目汇总成 Excel";
      let workbookId="";
      faux.setResponses([
        call("create_task",{title:"销售统计",goal:"导出汇总表"}),
        async()=>{entered.release();await release.ready;return call("tool_search",{query:"Excel",limit:1});},
        fauxAssistantMessage("已经确认了表格。"),
        fauxAssistantMessage("按项目汇总。"),
        ctx=>{
          expect(toolNames(ctx)).toContain("office_workbook");
          expect(JSON.stringify(ctx.messages).split(request)).toHaveLength(2);
          return call("office_workbook",{action:"export",workbookId:source!.id,name:"汇总.xlsx",aggregate:{op:"sum",by:[1],column:2,label:"合计"}});
        },
        ctx=>{
          const r=ctx.messages.at(-1);
          if(r?.role==="toolResult"&&r.content[0]?.type==="text")workbookId=JSON.parse(r.content[0].text).id;
          return call("office_workbook",{action:"read",workbookId});
        },
        ctx=>{
          evidence.push(JSON.stringify(ctx.messages.at(-1)));
          return call("update_task",{taskId:ledger.all()[0]!.id,action:"complete",text:"甲 18，乙 7",refs:[workbookId]});
        },fauxAssistantMessage("汇总已核对。"),
      ]);
      await ipc("send",{requestId:first,text:request,attachmentIds:[source!.id]});
      await entered.ready;
      await ipc("send",{requestId:question,text:"你按什么分组？"});
      release.release();
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).messages.at(-1)?.text).toBe("汇总已核对。"),{timeout:8000});
      const replies=(await ipc("view") as MintBotView).messages.filter(m=>m.role==="assistant");
      expect(replies.map(m=>m.replyToRequestId)).toEqual([first,question,first]);
      expect(replies.map(m=>m.files?.length??0)).toEqual([0,0,1]);
      expect(workbookId).toBeTruthy();
      expect(evidence[0]).toContain("18");
      expect(evidence[0]).toContain("乙");
      expect(await ipc("delivery-info",workbookId)).toMatchObject({name:"汇总.xlsx"});
      const {DatabaseSync}=await import("node:sqlite");
      const db=new DatabaseSync(path.join(base,"inputs.sqlite"),{readOnly:true});
      try{await vi.waitFor(()=>expect(db.prepare("SELECT files FROM inputs WHERE id=?").get(first)?.files).toBeNull());}
      finally{db.close();}
    }finally{release.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },15000);

  it.each([false,true])("recovers a reserved main wake behind queued input and rechecks its original client (revoked: %s)",async revoked=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-recover-main-work-")),base=path.join(home,"mintbot");
    const owner=randomUUID(),original=revoked?randomUUID():owner,first=randomUUID(),second=randomUUID(),taskId=randomUUID();
    const incoming="对了，刚才我让你看的是哪份表？";
    try{
      const queue=new MintBotInputs(base,fixtureGeneration);
      queue.accept({id:first,clientId:original,text:"核实周报并给我结论",files:[]});
      queue.claimNext();
      const ledger=new MintBotHandoff(botTaskFile(base,fixtureGeneration),()=>{});
      const work={taskId,requestId:first,executionId:first,main:fixtureGeneration,sessionId:fixtureGeneration,
        foreground:{requestId:first,through:queue.frontier().accepted}};
      ledger.dialogueTask({...work,operation:randomUUID(),action:"create",title:"核实周报",text:"对比进度"});
      ledger.dialogueTask({...work,operation:randomUUID(),action:"progress",text:"已经对完前半段"});
      const journal=SessionManager.create(base,base);
      journal.setSessionFile(botSessionFile(base,fixtureGeneration));
      journal.appendCustomEntry("mintbot-input",first);
      journal.appendMessage({role:"user",content:"核实周报并给我结论",timestamp:Date.now()});
      journal.appendMessage(fauxAssistantMessage("我核对了前半段。"));
      journal.appendCustomEntry("mintbot-input-end",first);
      queue.finish(first,"done");
      ledger.finishMainWork(first,1,{channelPending:true});
      expect(ledger.claimMainWork(fixtureGeneration,1,()=>false)).toBeDefined();
      queue.accept({id:second,clientId:owner,text:incoming,files:[]});
      const {ipc,faux}=await openTopicFixture(home,undefined,undefined,undefined,owner);
      const seen:string[]=[];
      faux.setResponses([
        ctx=>{seen.push(JSON.stringify(ctx.messages.at(-1)));return fauxAssistantMessage("是周报。");},
        ctx=>{seen.push(JSON.stringify(ctx.messages.at(-1)));return fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{taskId}),{stopReason:"toolUse"});},
        ctx=>{
          expect(JSON.stringify(ctx.messages.at(-1))).toContain("已经对完前半段");
          return fauxAssistantMessage(fauxToolCall("update_task",{taskId,action:"complete",text:"数字一致"}),{stopReason:"toolUse"});
        },
        fauxAssistantMessage("周报的数字都一致。"),
      ]);
      await vi.waitFor(async()=>{
        expect(ledger.details(taskId)[0]?.state).toBe(revoked?"attention":"result");
        expect((await ipc("view") as MintBotView).busy).toBe(false);
      },{timeout:5000});
      expect(seen[0]).toContain(incoming);
      expect(seen).toHaveLength(revoked?1:2);
      if(!revoked)expect(seen[1]).toContain(taskId);
      expect(faux.state.callCount).toBe(revoked?1:4);
      expect(ledger.activeMainWork()).toEqual([]);
      await fixture.pause?.(true);fixture.handlers.clear();
      const restarted=await openTopicFixture(home,undefined,undefined,undefined,owner);
      await restarted.ipc("view");
      await new Promise<void>(resolve=>setImmediate(resolve));
      expect(restarted.faux.state.callCount).toBe(0);
      expect(restarted.ledger.claimMainWork(fixtureGeneration,2,()=>false)).toBeUndefined();
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },12000);

  it("marks a failed foreground task for review and preserves its last progress",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-work-error-"));
    try{
      const {ipc,faux,ledger,inputs}=await openTopicFixture(home);
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("create_task",{title:"整理报价",goal:"核对全部报价"}),{stopReason:"toolUse"}),
        ()=>fauxAssistantMessage(fauxToolCall("update_task",{taskId:ledger.all()[0]!.id,action:"progress",text:"已查前两份"}),{stopReason:"toolUse"}),
        fauxAssistantMessage("",{stopReason:"error",errorMessage:"HTTP 400 fixture"}),
      ]);
      await ipc("send",{requestId:randomUUID(),text:"整理报价并核对"});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:4000});
      const task=ledger.details(ledger.all()[0]!.id)[0]!;
      expect(task.state).toBe("attention");
      expect(task.reports?.at(-2)?.text).toBe("已查前两份");
      expect(task.reports?.at(-1)?.sender).toBe("host");
      expect(ledger.activeMainWork()).toEqual([]);
      expect(faux.state.callCount).toBe(3);
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },10000);

  it.each([["qq",false],["weixin",false],["weixin",true]] as const)("keeps a private channel continuation in %s history only (failure: %s)",async (id,failed)=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-work-private-")),entered=gate(),release=gate();
    const manager=randomUUID(),guest=randomUUID(),instanceId=randomUUID(),owner={clientId:manager,canManage:()=>true};
    const reply=vi.fn(async()=>{});
    let online!:ChannelOptions;
    const channels=new MiBoChannelManager(home,instanceId,[{
      id,name:id,description:"",fields:[],async start(options){
        online=options;options.status("connected");
        await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
      },
    }],async()=>{throw Error("unexpected isolated model");},async()=>({}),()=>{},()=>fixture.wakeConnections?.());
    try{
      const {ipc,faux,ledger}=await openTopicFixture(home,undefined,undefined,undefined,manager,guest,channels);
      const result="私聊续做结果 417";
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall("create_task",{title:"核查",goal:"核查记录"}),{stopReason:"toolUse"}),
        async()=>{entered.release();await release.ready;return failed?fauxAssistantMessage("",{stopReason:"error",errorMessage:"HTTP 400 fixture"}):fauxAssistantMessage("正在核查");},
        fauxAssistantMessage("你好。"),
        ()=>fauxAssistantMessage(fauxToolCall("update_task",{taskId:ledger.all()[0]!.id,action:"complete",text:"已核查"}),{stopReason:"toolUse"}),
        fauxAssistantMessage(result),
      ]);
      channels.save({instanceId,id,revision:0,enabled:true,allowedSenders:["alice"],ownerSenderId:"alice",values:{}},owner);
      channels.start();
      await online.receive({direct:true,externalId:"private",peerId:"private",senderId:"alice",text:"核查一下",route:"private-route",reply});
      await entered.ready;
      if(failed){
        release.release();
        await vi.waitFor(()=>expect(ledger.all()[0]?.state).toBe("attention"));
        expect(ledger.details(ledger.all()[0]!.id)[0]?.reports?.at(-1)?.sender).toBe("host");
        expect(reply).not.toHaveBeenCalled();
        return;
      }
      await ipc("send",{requestId:randomUUID(),text:"你好"});
      release.release();
      await vi.waitFor(()=>expect(ledger.all()[0]?.state).toBe("result"),{timeout:4000});
      await vi.waitFor(()=>expect(ledger.activeMainWork()).toEqual([]));
      await vi.waitFor(()=>expect(faux.state.callCount).toBe(5));
      await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).busy).toBe(false));
      expect(JSON.stringify(await ipc("view",80,true))).not.toContain(result);
      channels.saveFromClient({instanceId,id:"chat-display",enabled:true,revision:0},owner);
      await vi.waitFor(async()=>expect((await ipc("view",80,true) as MintBotView).platformMessages?.map(m=>m.text)).toContain(result));
      expect(JSON.stringify(await fixtureIpc(guest)("view",80,true))).not.toContain(result);
      expect(reply).toHaveBeenCalledOnce();
    }finally{release.release();await channels.close();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },12000);

  it.each(["weixin","qq"])("authorizes the same owner operations from the app and bound %s DM without impersonating a device",async id=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-owner-tools-")),instanceId=randomUUID();
    const owner=randomUUID(),pc=randomUUID(),projectId=pc+"/demo",sessionId=randomUUID();
    let online!:ChannelOptions;
    const channels=new MiBoChannelManager(home,instanceId,[{
      id,name:id,description:"",fields:[],fileReplies:true,async start(options){
        online=options;options.status("connected");
        await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
      },
    }],async()=>{throw Error("unexpected isolated model");},async()=>({}),()=>{},()=>fixture.wakeConnections?.());
    const operations:string[]=[],requests:string[]=[],guidance:string[]=[];
    const settings=vi.fn(async()=>({ok:true}));
    const device:import("../mintbot-service").MintBotDevice={
      projectControls:settings,
      projectHistory:{async read(){operations.push("list");return {projects:[{id:projectId,name:"demo",path:"",exists:true}],total:1,nextOffset:null};}},
      projectSessions:{
        async create(input){operations.push("create");requests.push(input.requestId);return {projectId,sessionId,title:input.title};},
        async send(input){operations.push("send");return {taskId:input.operationId,projectId,sessionId,title:"检查",execution:1,state:"running"};},
        async follow(input){operations.push("follow");return {taskId:input.operationId,projectId,sessionId,title:"检查",execution:1,state:"running"};},
      },
      async exportOrdinaryFile(target,file,id,request){
        if(target!==pc||file.location!=="documents"||file.relative!=="报告.txt")throw Error("错误的目标");
        const {createHash}=await import("node:crypto");
        const body=Buffer.from("已核实的设备原件");
        const stored=path.join(home,id);
        writeFileSync(stored,body);
        return {id,owner:request,path:stored,name:file.relative,sha256:createHash("sha256").update(body).digest("hex"),size:body.length};
      },
      async scheduleTarget(projectId,sessionId){return {kind:"development",projectId,sessionId,cwd:home};},
      async guide(task,instruction){guidance.push(task.runId+instruction);},
      async runCommand(target){operations.push(target);return {code:0,stdout:"done",stderr:"",truncated:false,platform:"darwin",cwd:"demo",timedOut:false};},
    };
    const features={"project-read":true,"project-work":true,schedule:true,notes:false};
    const schedules=new ScheduledTasks({file:path.join(home,"schedule.sqlite"),owner:"mibo",notify(){},changed(){},
      workspace:()=>({cwd:home,directoryId:"fixture"}),async execute(){throw Error("unexpected execution")}});
    try{
      const {ipc,faux,inputs,ledger}=await openTopicFixture(home,schedules,undefined,undefined,owner,pc,channels,undefined,true,features,undefined,undefined,device);
      channels.save({instanceId,id,revision:0,enabled:true,allowedSenders:["alice"],ownerSenderId:"alice",values:{}},{clientId:owner,canManage:()=>true});
      channels.start();
      const text="查看项目，新建一个会话，发去检查并跟进，再运行 pwd",reply=vi.fn(async()=>{});
      const receive=(senderId:string,externalId:string)=>online.receive({senderId,externalId,direct:true,text,peerId:senderId,reply});
      await receive("other","ignored");
      const steps:[string,Parameters<typeof fauxToolCall>[1]][]=[
        ["list_mibo_devices",{}],["project_session_read",{action:"list_projects"}],
        ["create_project_session",{projectId,userAuthorization:"新建一个会话"}],
        ["send_to_project_session",{projectId,sessionId,instruction:"检查"}],
        ["follow_project_session",{projectId,sessionId}],["device_exec",{deviceId:pc,command:"pwd"}],
        [id,{action:"status"}],["create_project_session",{projectId,userAuthorization:"不存在的授权"}],
      ];
      const results:string[][]=[],prefixes:string[]=[];
      const responses=()=>{
        const row:string[]=[];results.push(row);
        return [...steps,undefined].map((step):FauxResponseFactory=>async ctx=>{
          const last=ctx.messages.at(-1);
          if(last?.role==="toolResult")row.push(last.isError?JSON.stringify(last.content):"ok");
          else prefixes.push(await wireToolPrefix(ctx));
          return step?fauxAssistantMessage(fauxToolCall(step[0],step[1],{id:randomUUID()}),{stopReason:"toolUse"}):fauxAssistantMessage("完成核对");
        });
      };
      faux.setResponses([...responses(),...responses()]);
      await ipc("send",{requestId:randomUUID(),text});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:5000});
      await receive("alice","owner-1");
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledOnce(),{timeout:5000});
      expect(results[0]?.slice(0,-1)).toEqual(Array(7).fill("ok"));
      expect(results[1]).toEqual(results[0]);
      expect(results[1]?.at(-1)).toContain("授权新建");
      expect(operations).toEqual([...Array(2)].flatMap(()=>["list","create","send","follow",pc]));
      expect(inputs.requestClient(requests[0])).toBe(owner);
      expect(inputs.requestClient(requests[1])).toBeUndefined();
      expect(inputs.ownerCommission(requests[1])).toBe(true);
      expect(inputs.originalRequest(requests[1])?.text).toBe(text);
      expect(inputs.executionBindings([requests[1]!],[]).deviceId).toBe(pc);
      expect(prefixes[1]===prefixes[0]).toBe(true);
      const taskId=randomUUID(),runId=randomUUID();
      ledger.record({id:taskId,runId,requestId:requests[0],sessionId,projectId,kind:"session",trackedSession:true,revision:1,
        title:"检查",instruction:"核对状态",state:"running"});
      const change="改为只查日志";
      const guide=(quote:string)=>fauxAssistantMessage(fauxToolCall("update_task",{taskId,runId,action:"scope",text:change,userAuthorization:quote},
        {id:randomUUID()}),{stopReason:"toolUse"});
      faux.setResponses([guide("用户没有说过"),guide(change),fauxAssistantMessage("已更新")]);
      await online.receive({senderId:"alice",externalId:"guide",direct:true,text:change,peerId:"alice",reply});
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledTimes(2));
      expect(guidance).toEqual([runId+change]);
      const taskCall=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
      const planText="开启笔记，每晚九点让这个开发会话检查日志";
      const receipts:string[]=[];
      faux.setResponses([taskCall("set_extension",{id:"notes",enabled:true}),ctx=>{
        receipts.push(JSON.stringify(ctx.messages.at(-1)));
        return taskCall("create_scheduled_task",{title:"晚间检查",instructions:"查日志",kind:"agent",repeat:"daily",
          time:"21:00",timeZone:"Asia/Shanghai",target:{projectId,sessionId}});
      },ctx=>{receipts.push(JSON.stringify(ctx.messages.at(-1)));return fauxAssistantMessage("已安排");}]);
      await online.receive({senderId:"alice",externalId:"schedule",direct:true,text:planText,peerId:"alice",reply});
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledTimes(3));
      expect(features.notes,receipts[0]).toBe(true);
      const plans=schedules.list(fixtureGeneration,"status");
      expect(plans,receipts[1]).toHaveLength(1);
      expect(plans[0]!.task.sessionTarget).toMatchObject({kind:"development",projectId,sessionId});
      expect(inputs.originalRequest(schedules.originRequest(plans[0]!.task.id,fixtureGeneration))?.text).toBe(planText);
      const configure={action:"configure",id:"example",installId:randomUUID(),revision:2,enabled:true};
      const tools=()=>[taskCall("tool_search",{query:"em_project"}),taskCall("em_project",{project:projectId,action:"plugins"}),
        taskCall("em_project",{project:projectId,...configure}),fauxAssistantMessage("已核对插件")];
      faux.setResponses([...tools(),...tools()]);
      await ipc("send",{requestId:randomUUID(),text:"看看这个项目的插件，把 example 打开"});
      await vi.waitFor(()=>expect(inputs.pending()).toBe(false),{timeout:5000});
      const pluginReply=vi.fn(async()=>{});
      await online.receive({senderId:"alice",externalId:"extension",direct:true,text:"查一下项目扩展，启用 example",peerId:"alice",reply:pluginReply});
      await vi.waitFor(()=>expect(pluginReply).toHaveBeenCalledOnce(),{timeout:5000});
      expect(settings.mock.calls).toEqual(Array(2).fill(0).flatMap(()=>[
        [projectId,{action:"plugins"},expect.any(AbortSignal)],[projectId,configure,expect.any(AbortSignal)],
      ]));
      const fileReply=vi.fn<Parameters<ChannelOptions["receive"]>[0]["reply"]>(async()=>{});
      faux.setResponses([taskCall("send_file",{deviceId:pc,location:"documents",path:"报告.txt"}),fauxAssistantMessage("已传回")]);
      await online.receive({senderId:"alice",externalId:"file",direct:true,text:"把电脑文档里的报告发来",peerId:"alice",reply:fileReply});
      await vi.waitFor(()=>expect(fileReply).toHaveBeenCalledOnce());
      expect(fileReply.mock.calls[0]![2]).toMatchObject({name:"报告.txt",bytes:Buffer.from("已核实的设备原件")});
      features["project-work"]=false;
      faux.setResponses(responses());
      await receive("alice","owner-2");
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledTimes(4),{timeout:5000});
      expect(prefixes[2]).not.toContain('"name":"create_project_session"');
      expect(results[2]?.[2]).toContain("Tool create_project_session not found");
      expect(operations.filter(o=>o==="create")).toHaveLength(2);
    }finally{await channels.close();await fixture.pause?.(true);await schedules.close();fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },20000);

  it("processes an owner platform workbook, returns the export once and never publishes it as an app attachment",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-owner-workbook-")),instanceId=randomUUID(),owner=randomUUID();
    let online!:ChannelOptions;
    const channels=new MiBoChannelManager(home,instanceId,[{
      id:"qq",name:"QQ",description:"",fields:[],fileReplies:true,async start(options){
        online=options;options.status("connected");
        await new Promise<void>(done=>options.signal.addEventListener("abort",()=>done(),{once:true}));
      },
    }],async()=>{throw Error("unexpected isolated model");},async()=>({}),()=>{},()=>fixture.wakeConnections?.());
    try{
      const {default:Excel}=await import("exceljs");
      const source=new Excel.Workbook();
      source.addWorksheet("明细").addRows([["品名","库存"],["甲",5],["甲",7]]);
      const bytes=Buffer.from(await source.xlsx.writeBuffer());
      const {ipc,faux,inputs}=await openTopicFixture(home,undefined,undefined,undefined,owner,undefined,channels,undefined,true);
      channels.save({instanceId,id:"qq",revision:0,enabled:true,allowedSenders:["alice"],ownerSenderId:"alice",values:{}},{clientId:owner,canManage:()=>true});
      channels.start();
      const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"});
      const reply=vi.fn<Parameters<ChannelOptions["receive"]>[0]["reply"]>(async()=>{});
      let fileId="",output="",problem="";
      faux.setResponses([
        ctx=>{
          fileId=JSON.stringify(ctx.messages.at(-1)?.content).match(/fileId[^a-z0-9]+([a-f0-9-]{36})/)?.[1]??"";
          return call("tool_search",{query:"Excel",limit:1});
        },
        ()=>call("office_workbook",{action:"export",workbookId:fileId,name:"汇总.xlsx",aggregate:{op:"sum",column:2,by:[1],label:"合计"}}),
        ctx=>{
          const r=ctx.messages.at(-1);
          if(r?.role==="toolResult"&&r.content[0]?.type==="text"&&!r.isError)output=JSON.parse(r.content[0].text).id;
          else problem=JSON.stringify(r);
          return call("send_file",{fileId:output});
        },
        ctx=>{if(ctx.messages.at(-1)?.role!=="toolResult")problem="missing receipt";return fauxAssistantMessage("汇总完毕");},
      ]);
      await online.receive({direct:true,externalId:"table",senderId:"alice",peerId:"private",text:"按品名汇总后把表发给我",
        files:[{name:"数据.xlsx",load:async()=>bytes}],reply});
      await vi.waitFor(()=>expect(reply).toHaveBeenCalledOnce(),{timeout:6000});
      expect(problem).toBe("");
      expect(fileId).toBeTruthy();
      const file=reply.mock.calls[0]![2]!;
      expect(file?.name).toBe("汇总.xlsx");
      const book=new Excel.Workbook();
      await book.xlsx.load(Uint8Array.from(file.bytes).buffer);
      expect(book.worksheets[0]?.getCell("B2").value).toBe(12);
      expect(inputs.currentDelivery(inputs.deliveredFile(output)!.owner)).toBe(false);
      expect((await ipc("view") as MintBotView).messages).toEqual([]);
      inputs.clearHistory();
      expect(inputs.privateChatDigest(output)).toBeUndefined();
    }finally{await channels.close();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },15000);
}
