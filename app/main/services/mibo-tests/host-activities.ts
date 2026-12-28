import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import type { MintBotTopicSummary, MintBotTopicView, MintBotView } from "../../../shared/mintbot";
import type { HostFixture } from "../mintbot-compaction-host.test";

export function registerActivities({ fixture, fixtureIpc, gate, toolNames, openTopicFixture, topicCall }: HostFixture) {
  it("keeps proactive and manual pins in the actual paired chatbot generation and resolves the turn's persisted final reply",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-pin-e2e-")),admin=randomUUID(),peer=randomUUID();
    try{
      const {faux}=await openTopicFixture(home,undefined,undefined,undefined,admin,peer);
      const requestId=randomUUID(),ipc=fixtureIpc(peer);
      faux.setResponses([
        ()=>fauxAssistantMessage([fauxToolCall("pin_chat_reply",{edge:"left"})],{stopReason:"toolUse"}),
        ()=>fauxAssistantMessage([fauxToolCall("chat_confirmation_checklist",{action:"create",items:["确认颜色","确认尺寸"],edge:"right"})],{stopReason:"toolUse"}),
        ()=>fauxAssistantMessage("请确认颜色和尺寸。")
      ]);
      await ipc("send",{requestId,text:"给我验收项。"});
      const read=async()=>await ipc("view") as MintBotView;
      await vi.waitFor(async()=>expect((await read()).pins?.[0]?.text).toBe("请确认颜色和尺寸。"),{timeout:7000});
      const view=await read(),ref=view.pins![0]!.ref,gen=view.generation,card=view.checklists![0]!,item=card.items[0]!;
      expect(card.ref).toBe(ref);
      expect(view.pins![0]!.pinEdge).toBe("left");
      expect(card.pinEdge).toBe("right");
      await expect(fixtureIpc(randomUUID())("set-pin",{generation:gen,ref,pinned:false})).rejects.toThrow("配对");
      expect(await ipc("set-pin-check-item",{generation:gen,id:card.id,itemId:item.id,checked:true})).toBe(true);
      expect(view.supportsPinCheckReceipt).toBe(true);
      const change={generation:gen,id:card.id,itemId:card.items[1]!.id,checked:true,returnReceipt:true};
      const first=await ipc("set-pin-check-item",change);
      expect(first).toEqual({changed:true,checklist:{items:card.items.map(i=>({...i,checked:true}))}});
      expect(await fixtureIpc(admin)("set-pin-check-item",change)).toEqual({...first as object,changed:false});
      await expect(ipc("set-pin-check-item",{...change,itemId:randomUUID()})).rejects.toThrow("当前对话");
      await expect(ipc("set-pin-check-item",{...change,generation:"stale"})).rejects.toThrow("当前对话");
      const reread=await fixtureIpc(admin)("view") as MintBotView;
      expect(reread.checklists?.[0]?.items[0]?.checked).toBe(true);
      await expect(ipc("set-pin",{generation:gen,ref:view.messages.find(m=>m.role==="user")!.ref,pinned:true})).rejects.toThrow();
      await expect(ipc("set-pin",{generation:"stale",ref,pinned:true})).rejects.toThrow();
      await ipc("set-pin",{generation:gen,ref,pinned:false});
      expect((await read()).pins).toEqual([]);
      expect((await read()).checklists?.[0]?.id).toBe(card.id);
      await ipc("set-pin",{generation:gen,ref,pinned:true});
      expect((await read()).pins?.map(x=>x.ref)).toEqual([ref]);
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("binds authenticated targeted replies to an exact visible source; passes the quote as data without rewriting the user's message",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-quote-e2e-")),admin=randomUUID(),peer=randomUUID();
    try{
      const {faux}=await openTopicFixture(home,undefined,undefined,undefined,admin,peer);
      const ipc=fixtureIpc(peer),read=async()=>await ipc("view") as MintBotView;
      const sourceText="方案 B：五分钟后检查日志。",text="具体看哪里？";
      faux.setResponses([fauxAssistantMessage(sourceText),ctx=>{
        expect(getSystemMessageText(getCurrentSystemMessage(ctx.messages)!)).not.toContain(sourceText);
        expect(JSON.stringify(ctx.messages)).toContain("用户此条消息选中的历史引用");
        expect(JSON.stringify(ctx.messages)).toContain('"role":');return fauxAssistantMessage("看服务日志。");
      }]);
      await ipc("send",{requestId:randomUUID(),text:"给个方案"});
      await vi.waitFor(async()=>expect((await read()).messages.some(m=>m.text===sourceText)).toBe(true));
      const initial=await read(),ref=initial.messages.find(m=>m.text===sourceText)!.ref,requestId=randomUUID();
      const boundary={generation:initial.generation,sequence:initial.sequence,replyToRef:ref};
      await expect(ipc("send",{text,requestId,boundary:{...boundary,replyToRef:"foreign:"+ref}})).rejects.toThrow("原消息");
      await ipc("send",{text,requestId,boundary});
      await vi.waitFor(async()=>expect((await read()).messages.some(m=>m.text==="看服务日志。")).toBe(true));
      expect((await read()).messages.find(m=>m.requestId===requestId)).toMatchObject({text,quote:{ref,role:"assistant",text:sourceText}});
      await expect(ipc("send",{text,requestId,boundary})).resolves.toBe("accepted");
      await expect(ipc("send",{text,requestId,boundary:{...boundary,replyToRef:initial.messages[0]!.ref}})).rejects.toThrow("绑定");
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("shares private host todos across paired non-manager clients, not chat generations or hosts",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-personal-todos-")),manager=randomUUID(),peer=randomUUID();
    try{
      const f=await openTopicFixture(home,undefined,undefined,undefined,manager,peer);
      const client=fixtureIpc(peer),other=fixtureIpc(randomUUID());
      expect((await client("view") as MintBotView).supportsTodos).toBe(true);
      const first=await client("mutate-todo",{action:"create",text:"  核对发货日期  "}) as import("../../../shared/mintbot-todo").MintBotTodo;
      expect(first).toMatchObject({text:"核对发货日期",completed:false,revision:1});
      expect(await f.ipc("list-todos")).toEqual([first]);
      const done=await f.ipc("mutate-todo",{action:"update",id:first.id,revision:1,completed:true});
      await expect(client("mutate-todo",{action:"remove",id:first.id,revision:1})).rejects.toThrow("刷新");
      await expect(other("list-todos")).rejects.toThrow("配对");
      await expect(other("mutate-todo",{action:"create",text:"越权"})).rejects.toThrow("配对");
      f.inputs.clearHistory();
      const {MintBotTodos}=await import("../mintbot-todos");
      expect(new MintBotTodos(f.base).list()).toEqual([done]);
      expect(new MintBotTodos(path.join(home,"other-host")).list()).toEqual([]);
      expect(await client("mutate-todo",{action:"remove",id:first.id,revision:2})).toBeNull();
      expect(await f.ipc("list-todos")).toEqual([]);
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("gives the main MiBo agent and paired desktops the same persistent todo list without creating a schedule",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-personal-todo-tool-"));
    const manager=randomUUID(),peer=randomUUID();
    try{
      const {ipc:owner,faux,base}=await openTopicFixture(home,undefined,undefined,undefined,manager,peer);
      const other=fixtureIpc(peer);
      const entered=await owner("mutate-todo",{action:"create",text:"桌面端手动记的待办"}) as {id:string;revision:number};
      expect(await other("list-todos")).toEqual([expect.objectContaining({id:entered.id,text:"桌面端手动记的待办"})]);
      await expect(fixtureIpc(randomUUID())("list-todos")).rejects.toThrow("配对");
      faux.setResponses([
        context=>{
          const todo=getCurrentTools(context.messages).find(tool=>tool.name==="mibo_todo");
          expect(todo?.description).toContain("不发通知、不触发任务、不创建定时");
          return fauxAssistantMessage(fauxToolCall("mibo_todo",{action:"list"},{id:"list"}),{stopReason:"toolUse"});
        },
        context=>{
          expect(JSON.stringify(context.messages.at(-1))).toContain("桌面端手动记的待办");
          return fauxAssistantMessage(fauxToolCall("mibo_todo",{action:"create",text:"等用户确认正式版截图"},{id:"create"}),{stopReason:"toolUse"});
        },
        ()=>fauxAssistantMessage("记进待办了。"),
      ]);
      expect(await other("send",{text:"记一下，以后再确认正式版截图。"})).toBe("accepted");
      await vi.waitFor(async()=>expect((await other("view") as MintBotView).messages.at(-1)?.text).toBe("记进待办了。"));
      expect(await owner("list-todos")).toEqual(expect.arrayContaining([expect.objectContaining({text:"等用户确认正式版截图",completed:false})]));
      const {MintBotTodos}=await import("../mintbot-todos");
      expect(new MintBotTodos(base).list()).toHaveLength(2);
      await other("mutate-todo",{action:"update",id:entered.id,revision:entered.revision,completed:true});
      expect(await owner("list-todos")).toEqual(expect.arrayContaining([expect.objectContaining({id:entered.id,completed:true,revision:2})]));
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("accepts three ordinary messages without aborting, steers the next one, and preserves receipts across reconnect",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-continuous-fifo-"));
    const firstStarted=gate(),finishFirst=gate(),secondStarted=gate(),finishSecond=gate();
    const [a,b,c]=[randomUUID(),randomUUID(),randomUUID()] as const,owner=randomUUID();
    const first="记一个待办：周五核对 Kestrel 报价",second="那个待办里说的是哪个项目？",third="我刚才问的是项目还是日期？";
    const answers=["已记下待办，写的是 Kestrel 项目","你刚才问的是项目"];
    let aborted=0;
    try{
      const {ipc,faux,base}=await openTopicFixture(home,undefined,undefined,undefined,owner);
      const reconnect=fixtureIpc(owner),view=async()=>await reconnect("view",30) as MintBotView;
      faux.setResponses([
        async(context,options)=>{
          expect(JSON.stringify(context.messages.at(-1))).toContain(first);
          options?.signal?.addEventListener("abort",()=>{aborted++;},{once:true});
          firstStarted.release();await finishFirst.ready;
          return fauxAssistantMessage(fauxToolCall("mibo_todo",{action:"create",text:"周五核对 Kestrel 报价"},{id:"create-one"}),{stopReason:"toolUse"});
        },
        async context=>{
          expect(context.messages).toContainEqual(expect.objectContaining({role:"toolResult",toolCallId:"create-one",isError:false}));
          const h=JSON.stringify(context.messages.at(-1));expect(h).toContain(second);expect(h).not.toContain(third);
          secondStarted.release();await finishSecond.ready;return fauxAssistantMessage(answers[0]!);
        },
        context=>{const h=JSON.stringify(context.messages);expect(h).toContain(answers[0]);expect(h).toContain(third);return fauxAssistantMessage(answers[1]!);},
      ]);
      await ipc("send",{requestId:a,text:first});await firstStarted.ready;
      expect(await ipc("send",{requestId:b,text:second})).toBe("accepted");
      expect(await reconnect("send",{requestId:c,text:third})).toBe("accepted");
      await new Promise(resolve=>setTimeout(resolve,650)); // Past the previous automatic preemption window.
      expect(await reconnect("send",{requestId:a,text:first})).toBe("accepted");
      expect(await reconnect("send",{requestId:c,text:third})).toBe("accepted");
      expect(await view()).toMatchObject({busy:true,turnId:a,supportsContinuousChat:true,queuedRequestIds:[c]});
      expect((await reconnect("view",1) as MintBotView).queuedRequestIds).toEqual([c]);
      const live=await view();expect(live.messages.filter(m=>m.role==="user").map(m=>m.requestId)).toEqual([a,b,c]);
      expect(faux.state.callCount).toBe(1);expect(aborted).toBe(0);
      finishFirst.release();await secondStarted.ready;
      expect(await view()).toMatchObject({busy:true,turnId:a,queuedRequestIds:[c]});
      expect((await view()).messages.find(m=>m.requestId===b)?.read).toBe(true);
      expect((await view()).messages.map(m=>m.text)).not.toContain(answers[0]);
      expect(await reconnect("send",{requestId:a,text:first})).toBe("accepted");
      finishSecond.release();
      await vi.waitFor(async()=>expect(await view()).toMatchObject({busy:false,queuedRequestIds:[]}));
      expect((await view()).messages.filter(m=>m.role==="assistant").map(m=>m.text)).toEqual(answers);
      expect((await view()).messages.filter(m=>m.role==="user").map(m=>m.requestId)).toEqual([a,b,c]);
      expect(faux.state.callCount).toBe(3);expect(aborted).toBe(0);
      const {MintBotTodos}=await import("../mintbot-todos");
      expect(new MintBotTodos(base).list().map(t=>t.text)).toEqual(["周五核对 Kestrel 报价"]);
      // Fresh service + SDK runtime, same generation and durable DB: an acknowledged
      // request that already wrote user data is never executed again on reconnect.
      await fixture.pause?.(true);fixture.handlers.clear();
      const restarted=await openTopicFixture(home,undefined,undefined,undefined,owner);
      expect(await restarted.ipc("send",{requestId:a,text:first})).toBe("accepted");
      expect(await restarted.ipc("view",30)).toMatchObject({busy:false,queuedRequestIds:[]});
      expect(restarted.faux.state.callCount).toBe(0);
      expect(new MintBotTodos(base).list()).toHaveLength(1);
    }finally{finishFirst.release();finishSecond.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("keeps a slow read in its original run and answers the steered question with that tool's receipt",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-read-fifo-")),entered=gate(),release=gate();
    const first=randomUUID(),next=randomUUID(),stage="已找到入口，接下来核对具体日期。",answer="查的是 Kestrel，资料显示六月开放。";
    const fetch=vi.fn(async()=>{entered.release();await release.ready;return "Kestrel：六月开放";});fixture.fetchPage=fetch;
    try{
      const {ipc,faux,ledger}=await openTopicFixture(home);
      faux.setResponses([fauxAssistantMessage([{type:"text",text:stage},fauxToolCall("web_fetch",{url:"https://example.test/kestrel"},{id:"read"})],{stopReason:"toolUse"}),
        context=>{
          const evidence=context.messages.find(msg=>msg.role==="toolResult"&&msg.toolCallId==="read");
          expect(JSON.stringify(evidence)).toContain("六月开放");
          expect(JSON.stringify(context.messages.at(-1)?.content)).toContain("查的是谁？");
          return fauxAssistantMessage(answer);
        }]);
      await ipc("send",{requestId:first,text:"查 Kestrel 的开放时间"});await entered.ready;
      await ipc("send",{requestId:next,text:"查的是谁？"});
      expect(await ipc("view",30)).toMatchObject({busy:true,turnId:first,queuedRequestIds:[],
        messages:expect.arrayContaining([expect.objectContaining({role:"assistant",text:stage})])});
      expect(ledger.all()).toHaveLength(0);expect(faux.state.callCount).toBe(1);
      release.release();
      await vi.waitFor(async()=>{
        const view=await ipc("view",30) as MintBotView;
        expect(view.messages.filter(m=>m.role==="assistant").map(m=>m.text)).toEqual([stage,answer]);
        expect(view.turnId).toBeUndefined();
      });
      expect(faux.state.callCount).toBe(2);
      expect(fetch).toHaveBeenCalledOnce();expect(ledger.all()).toHaveLength(0);
    }finally{release.release();await fixture.pause?.(true);fixture.handlers.clear();fixture.fetchPage=undefined;vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("answers in the main Pi journal while a genuinely dispatched Pi worker is still busy and cancels only that worker by ID",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-two-fifo-sessions-")),release=gate();
    const first=randomUUID(),title="Kestrel 公告",opening="Kestrel 公告已经交给后台核对",answer="在核对的是 Kestrel 公告",stopped="已停止这次公告核对";
    let workerRunning=false,workerAborts=0;
    try{
      const {ipc,faux,ledger}=await openTopicFixture(home);
      const forkOrAck:FauxResponseFactory=async(context,opts)=>{
        if(toolNames(context).includes("report_to_parent")){
          workerRunning=true;opts?.signal?.addEventListener("abort",()=>{workerAborts++;},{once:true});
          await release.ready;return fauxAssistantMessage("已经停止的旧任务不应发布");
        }
        expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"dispatch",isError:false});
        return fauxAssistantMessage(opening);
      };
      faux.setResponses([fauxAssistantMessage(fauxToolCall("dispatch_agent",{contextScope:"public",title,instruction:"查询公告发布时间",delivery:"quiet"},{id:"dispatch"}),{stopReason:"toolUse"}),forkOrAck,forkOrAck]);
      await ipc("send",{requestId:first,text:"请后台核对 Kestrel 公告"});
      await vi.waitFor(async()=>{expect(ledger.all()[0]).toMatchObject({state:"running",requestId:first});
        expect(workerRunning).toBe(true);
        const view=await ipc("view",20) as MintBotView;
        expect(view.messages.at(-1)?.text).toBe(opening);
        expect(view.turnId).toBeUndefined();
      },{timeout:4000});
      const task=ledger.all()[0]!;
      expect(task.state).toBe("running");
      faux.setResponses([context=>{expect(JSON.stringify(context.messages)).toContain(opening);expect(workerAborts).toBe(0);
        return fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{openOnly:true},{id:"open-work"}),{stopReason:"toolUse"});
        },context=>{const turn=context.messages.at(-1);
        expect(turn).toMatchObject({role:"toolResult",toolCallId:"open-work",isError:false});
        expect(JSON.stringify(turn)).toContain(task.id);expect(JSON.stringify(turn)).toContain(title);
        return fauxAssistantMessage(answer);},fauxAssistantMessage(fauxToolCall("update_task",{taskId:task.id,action:"stop"},{id:"stop-one"}),{stopReason:"toolUse"}),
        context=>{expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"stop-one",isError:false});return fauxAssistantMessage(stopped);}]);
      await ipc("send",{text:"刚才交给后台的是哪件事？"});
      await vi.waitFor(async()=>expect((await ipc("view",20) as MintBotView).messages.at(-1)?.text).toBe(answer));
      expect(ledger.all()[0]?.state).toBe("running");expect(workerAborts).toBe(0);
      const visible=await ipc("view",20) as MintBotView;
      expect(await ipc("topics")).toMatchObject([{id:task.id,executionStatus:"running"}]);
      await ipc("send",{text:"这项先不用继续了。",boundary:{generation:visible.generation,sequence:visible.sequence,topicId:task.id}});
      await vi.waitFor(async()=>expect((await ipc("view",20) as MintBotView).messages.at(-1)?.text).toBe(stopped));
      expect(await ipc("topics")).toMatchObject([{id:task.id,executionStatus:"stopping"}]);
      expect(workerAborts).toBe(1);release.release();
      await vi.waitFor(()=>expect(ledger.all()[0]?.state).toBe("stopped"));
      expect(await ipc("topics")).toMatchObject([{id:task.id,executionStatus:"stopped"}]);
      expect((await ipc("view",20) as MintBotView).messages.filter(m=>m.role==="assistant").map(m=>m.text)).toEqual([opening,answer,stopped]);
    }finally{release.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  },9000);

  it("keeps one activity and one delivery when a background result races two accepted chat messages", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-activity-fifo-")), entered=gate(), release=gate();
    const topicId=randomUUID(), taskId=randomUUID();
    const ids=[randomUUID(),randomUUID(),randomUUID()];
    const answers=["先回答第一个问题。","再回答第二个问题。","第三个问题也答完了。"];
    const delivered="之前安排的附件核对已完成。";
    try {
      const {ipc,faux,inputs,ledger}=await openTopicFixture(home);
      ledger.record({id:taskId,runId:taskId,revision:1,kind:"research",title:"核对附件",instruction:"查看附件",state:"running"});
      expect(await ipc("tasks")).toMatchObject([{id:taskId,state:"running"}]);
      expect(await ipc("topics")).toMatchObject([{id:taskId,state:"running",executionStatus:"running"}]);
      expect(await ipc("topic",{topicId:taskId,historyLimit:30})).toMatchObject({topic:{id:taskId,title:"核对附件"}});
      inputs.topics.record(topicId,{id:"fixture-topic",title:"核对附件",state:"running"},[{kind:"task",ref:taskId}]);
      expect((await ipc("topics") as MintBotTopicSummary[]).map(topic=>topic.id)).toEqual([topicId]);
      faux.setResponses([
        async()=>{entered.release();await release.ready;return fauxAssistantMessage(answers[0]!);},
        fauxAssistantMessage(answers[1]!),
        fauxAssistantMessage(answers[2]!),
        topicCall("finish-activity",{action:"record",topicId,state:"completed",summary:"附件核对完成"}),
        fauxAssistantMessage(delivered),
      ]);
      await ipc("send",{requestId:ids[0],text:"先聊第一个问题。"});await entered.ready;
      await ipc("send",{requestId:ids[1],text:"另外还有个问题。"});
      await ipc("send",{requestId:ids[2],text:"再补一句，刚才的任务继续。"});
      ledger.transition({runId:taskId,state:"result",result:"执行端的附件核对结果"},1);
      expect(await ipc("view",30)).toMatchObject({turnId:ids[0],queuedRequestIds:ids.slice(2)});
      expect(ledger.notices()).toHaveLength(0);
      expect(await ipc("topics")).toMatchObject([{id:topicId,state:"running"}]);
      release.release();
      await vi.waitFor(async()=>{
        const view=await ipc("view",30) as MintBotView;
        expect(view.messages.filter(row=>row.role==="assistant").map(row=>row.text)).toEqual([...answers,delivered]);
        expect(view.messages.filter(row=>row.role==="user").map(row=>row.requestId)).toEqual(ids);
        expect(view).toMatchObject({busy:false,queuedRequestIds:[]});
        expect(await ipc("topics")).toMatchObject([{id:topicId,state:"completed"}]);
        const detail=await ipc("topic",{topicId,historyLimit:30}) as MintBotTopicView;
        expect(detail.messages.filter(row=>row.role==="assistant").map(row=>row.text)).toEqual([delivered]);
      },{timeout:5000});
      expect(ledger.notices().map(notice=>notice.text)).toEqual([delivered]);
      expect(ledger.all()).toHaveLength(1);
      expect(ledger.deliveryReceipts([taskId],Infinity).get(taskId)).toMatchObject({state:"published"});
    } finally {
      release.release();await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("records a foreground activity before the actual tool starts and closes the same activity on its receipt", async () => {
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-foreground-activity-")),entered=gate(),release=gate();
    let topicId:string|undefined;
    fixture.fetchPage=async()=>{
      entered.release();await release.ready;return "Kestrel 六月开放，预览时间为四月。";
    };
    try {
      const {ipc,faux}=await openTopicFixture(home);
      faux.setResponses([
        context=>{
          const prompt=getSystemMessageText(getCurrentSystemMessage(context.messages)!);
          expect(prompt).toContain("主题用于跟进，不是开始工作的前置条件");
          expect(prompt).toContain("不要求先报一句");
          return topicCall("admit-direct",{action:"record",title:"核对 Kestrel 公告",state:"running",summary:"核对正式开放和预览日期"});
        },
        context=>{
          const result=context.messages.at(-1);
          expect(result).toMatchObject({role:"toolResult",toolCallId:"admit-direct",isError:false});
          if (result?.role!=="toolResult") throw new Error("Missing admission receipt");
          topicId=JSON.parse((result.content[0] as {text:string}).text).topicId;
          return fauxAssistantMessage(fauxToolCall("web_fetch",{url:"https://example.test/kestrel"},{id:"check-date"}),{stopReason:"toolUse"});
        },
        context=>{
          expect(context.messages).toContainEqual(expect.objectContaining({role:"toolResult",toolCallId:"check-date",isError:false}));
          expect(JSON.stringify(context.messages.at(-1)?.content)).toContain("刚才核对的是什么？");
          if (!topicId) throw new Error("Missing activity identity");
          return topicCall("finish-direct",{action:"record",topicId,state:"completed",summary:"已核对两个日期"});
        },
        fauxAssistantMessage("我核对的是 Kestrel 公告：六月开放，四月可预览。"),
      ]);
      await ipc("send",{text:"核对 Kestrel 的公告，确认正式开放和预览分别是什么时候。"});
      await entered.ready;
      expect(topicId).toBeTruthy();
      expect(await ipc("topics")).toMatchObject([{id:topicId,state:"running",summary:"核对正式开放和预览日期"}]);
      const during=await ipc("view",30) as MintBotView;
      expect(during.messages.filter(row=>row.role==="assistant")).toHaveLength(0);
      await ipc("send",{text:"顺便问一句，刚才核对的是什么？"});
      release.release();
      await vi.waitFor(async()=>{
        expect(await ipc("topics")).toMatchObject([{id:topicId,state:"completed",summary:"已核对两个日期"}]);
        expect((await ipc("view",30) as MintBotView).messages.filter(row=>row.role==="assistant").map(row=>row.text))
          .toEqual(["我核对的是 Kestrel 公告：六月开放，四月可预览。"]);
      });
    } finally {
      release.release();await fixture.pause?.(true);fixture.pause=undefined;fixture.fetchPage=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
    }
  });

  it("keeps a new dispatch visible when the user replies from an execution without a saved topic",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-activity-follow-on-")),release=gate();
    try{
      const {ipc,faux,ledger}=await openTopicFixture(home);
      const sourceId=randomUUID(),requestId=randomUUID();
      ledger.record({id:sourceId,runId:sourceId,revision:1,kind:"research",title:"原公告",instruction:"查原公告",state:"running"});
      const view=await ipc("view",30) as MintBotView;
      const respond:FauxResponseFactory=async context=>{
        if(toolNames(context).includes("report_to_parent")){await release.ready;return fauxAssistantMessage("结果");}
        expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"dispatch-follow-on",isError:false});
        return fauxAssistantMessage("已经另行安排。");
      };
      faux.setResponses([fauxAssistantMessage(fauxToolCall("dispatch_agent",{contextScope:"public",title:"第二份公告",instruction:"核对第二份公告",delivery:"quiet"},{id:"dispatch-follow-on"}),{stopReason:"toolUse"}),respond,respond]);
      await ipc("send",{requestId,text:"原任务继续，另外交给后台核对第二份公告。",boundary:{generation:view.generation,sequence:view.sequence,topicId:sourceId}});
      await vi.waitFor(async()=>expect((await ipc("view",30) as MintBotView).messages.at(-1)?.text).toBe("已经另行安排。"));
      const next=ledger.all().find(task=>task.requestId===requestId);
      expect(next?.id).toBeTruthy();
      const activities=await ipc("topics") as MintBotTopicSummary[];
      expect(activities.map(topic=>topic.id)).toHaveLength(2);
      expect(activities.map(topic=>topic.id)).toEqual(expect.arrayContaining([sourceId,next?.id]));
      expect(await ipc("topic",{topicId:next?.id})).toMatchObject({topic:{id:next?.id,title:"第二份公告"}});
    }finally{release.release();await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("uses the linked execution receipt in activity list and detail even when completion is quiet",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-activity-quiet-receipt-"));
    try{
      const {ipc,inputs,ledger}=await openTopicFixture(home);
      const runId=randomUUID(),topicId=randomUUID();
      inputs.topics.record(topicId,{id:"quiet-topic",title:"原公告",state:"running",summary:"按原要求核对"},[{kind:"task",ref:runId}]);
      ledger.record({id:runId,runId,revision:1,kind:"research",title:"原公告",instruction:"查原公告",state:"running",muted:true});
      expect(await ipc("topics")).toMatchObject([{id:topicId,state:"running",executionStatus:"running"}]);
      ledger.transition({runId,state:"result",result:"真实完成结果"},1);
      const projected={id:topicId,state:"completed",executionStatus:"result",summary:"按原要求核对"};
      expect(await ipc("topics")).toMatchObject([projected]);
      expect(await ipc("topic",{topicId})).toMatchObject({topic:projected});
      expect(ledger.notices()).toHaveLength(0);
      expect(inputs.topics.get(topicId,new Set())?.state).toBe("running"); // No model update or topic overwrite.
      inputs.topics.record(topicId,{id:"manual-decision",state:"waiting",summary:"还等你决定下一步"},[]);
      expect(await ipc("topics")).toMatchObject([{id:topicId,state:"waiting",summary:"还等你决定下一步"}]);
    }finally{await fixture.pause?.(true);fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });

  it("persists one user reaction per exact assistant reply, shared across paired clients without running the model",async()=>{
    const home=mkdtempSync(path.join(os.tmpdir(),"mibo-user-reaction-"));
    const owner=randomUUID(), peer=randomUUID();
    try{
      const {ipc,faux}=await openTopicFixture(home,undefined,undefined,undefined,owner,peer);
      faux.setResponses([fauxAssistantMessage("第一条答复。"),fauxAssistantMessage("第二条答复。")]);
      await ipc("send",{text:"第一问"});await ipc("send",{text:"第二问"});
      const view=async()=>await ipc("view",30) as MintBotView;
      await vi.waitFor(async()=>expect((await view()).messages.filter(row=>row.role==="assistant")).toHaveLength(2));
      const initial=await view(), user=initial.messages.find(row=>row.role==="user")!;
      const [first,second]=initial.messages.filter(row=>row.role==="assistant");
      expect(initial.supportsUserReactions).toBe(true);
      const change={generation:initial.generation,ref:first!.ref,emoji:"❤️"};
      await expect(ipc("set-user-reaction",{...change,ref:user.ref})).rejects.toThrow("助手回复");
      await expect(ipc("set-user-reaction",{...change,generation:"stale"})).rejects.toThrow("助手回复");
      await expect(ipc("set-user-reaction",{...change,emoji:"👍👍"})).rejects.toThrow();
      await expect(fixtureIpc(randomUUID())("set-user-reaction",change)).rejects.toThrow("配对");
      expect(await ipc("set-user-reaction",change)).toBe(true);
      expect(await ipc("set-user-reaction",change)).toBe(true);
      expect((await view()).messages.find(row=>row.ref===first!.ref)?.userReaction).toBe("❤️");
      expect((await view()).messages.find(row=>row.ref===second!.ref)?.userReaction).toBeUndefined();
      const paired=fixtureIpc(peer);
      const peerView=async()=>await paired("view",30) as MintBotView;
      expect((await peerView()).messages.find(row=>row.ref===first!.ref)?.userReaction).toBe("❤️");
      expect(await paired("set-user-reaction",{...change,emoji:"👩‍💻"})).toBe(true);
      expect((await view()).messages.find(row=>row.ref===first!.ref)?.userReaction).toBe("👩‍💻");
      expect(faux.state.callCount).toBe(2);
      await fixture.pause?.(true);fixture.handlers.clear();
      const reopened=await openTopicFixture(home,undefined,undefined,undefined,owner,peer);
      expect((await reopened.ipc("view",30) as MintBotView).messages.find(row=>row.ref===first!.ref)?.userReaction).toBe("👩‍💻");
      expect(await reopened.ipc("set-user-reaction",{...change,emoji:null})).toBe(true);
      expect((await reopened.ipc("view",30) as MintBotView).messages.find(row=>row.ref===first!.ref)?.userReaction).toBeUndefined();
      expect(reopened.faux.state.callCount).toBe(0);
      await reopened.ipc("set-user-reaction",{...change,emoji:"✅"});
      expect(reopened.faux.state.callCount).toBe(0);
      let observed="";
      reopened.faux.setResponses([context=>{
        observed=JSON.stringify(context.messages);
        return fauxAssistantMessage("看到第一条答复上的勾了。");
      }]);
      await reopened.ipc("send",{text:"看到我给你的表情了吗？"});
      await vi.waitFor(async()=>expect((await reopened.ipc("view",30) as MintBotView).messages.at(-1)?.text).toBe("看到第一条答复上的勾了。"));
      expect(observed).toContain("assistantReplyExcerpt");
      expect(observed).toContain("第一条答复。");
      expect(observed).toContain("✅");
      expect(observed).not.toContain("👩‍💻");
      await reopened.ipc("set-user-reaction",{...change,emoji:null});
      let afterRemove="";
      reopened.faux.setResponses([context=>{afterRemove=JSON.stringify(context.messages);return fauxAssistantMessage("当前没有表情了。");}]);
      await reopened.ipc("send",{text:"现在还有吗？"});
      await vi.waitFor(async()=>expect((await reopened.ipc("view",30) as MintBotView).messages.at(-1)?.text).toBe("当前没有表情了。"));
      expect(afterRemove.match(/assistantReplyExcerpt/g)).toHaveLength(1);
      expect(afterRemove).toContain("removed");
      expect(afterRemove).toContain(first!.ref);
    }finally{await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });
}
