import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import {maintenanceRuntime} from "../__fixtures__/mibo-memory-runtime";
import {randomUUID} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import type {Api,AssistantMessage,Model} from "@earendil-works/pi-ai";
import {fauxAssistantMessage,fauxToolCall,fauxProvider} from "@earendil-works/pi-ai/providers/faux";
import {ModelRuntime,SessionManager} from "@earendil-works/pi-coding-agent";
import type {Store} from "../store";
import {botSessionFile} from "../mintbot-generation";
import {MemoryService} from "./service";
import {backgroundGrowth,type GrowthSource} from "../mibo-growth";
import {interactionStore} from "../mibo-persona";
import {newCharacter} from "../../../shared/mibo-character";
import {attachmentPrompt} from "../mintbot-attachments";
import {memoryPath} from "./markdown";
import {localDay,nextMaintenanceAt,resumeMaintenance,type MaintenanceSession} from "./maintenance-session";
import type {MemoryBackend} from "./background";
vi.mock("electron",()=>({app:{isPackaged:false},BrowserWindow:{getAllWindows:()=>[]}}));

let root:string,base:string,file:string,gen:string;
let current:MemoryService|undefined;
const clock=(d:number,h=4,m=0)=>new Date(2026,11,d,h,m,0,0).getTime();
const say=(text:string)=>fauxAssistantMessage(text) as AssistantMessage;
const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(
  fauxToolCall(name,args,{id:randomUUID()}),{stopReason:"toolUse"}) as AssistantMessage;
const state=()=>JSON.parse(fs.readFileSync(memoryPath(root,"collection.mibo.json"),"utf8")).maintenance as MaintenanceSession;

beforeEach(()=>{
  vi.useFakeTimers({toFake:["Date","setTimeout","clearTimeout"]});
  vi.setSystemTime(clock(10,3,50));
  root=fs.mkdtempSync(path.join(os.tmpdir(),"mibo-maintainer-"));
  vi.stubEnv("EASYMINT_HOME",root);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(root,"runtime"));
  base=path.join(root,"mintbot");fs.mkdirSync(base);
  gen=randomUUID();file=botSessionFile(base,gen);
  fs.writeFileSync(path.join(base,"control.json"),JSON.stringify({generation:gen,enabled:true}));
});
afterEach(async()=>{
  await current?.close();current=undefined;
  vi.useRealTimers();vi.unstubAllEnvs();fs.rmSync(root,{force:true,recursive:true});
});

async function fixture(owner:"mibo"|"desktop"="mibo",background=true,grants={memory:true,portrait:true}){
  let settings={memory:{enabled:true,background}};
  let busy=false,active=true,model="sample";
  const store={getDataDir:()=>root,getProjects:()=>[],getSettings:()=>settings,
    saveSettings:(v:typeof settings)=>{settings=v;}} as unknown as Store;
  const complete=vi.fn<MemoryBackend["runtime"]["completeSimple"]>().mockResolvedValue(say("本次没有改动"));
  const getBackend=vi.fn(async()=>({model:{id:model,provider:"fixture",contextWindow:32000,maxTokens:2200} as Model<Api>,runtime:maintenanceRuntime(complete)}));
  const usage=vi.fn();
  const service=current=new MemoryService(store,{owner,busy:()=>busy,getBackend,onUsage:usage});
  await service.initialize();
  const context=vi.fn((requestId:string)=>({topic:{id:"example",title:"一起选声音"},deliveries:[{id:requestId,state:"published"}]}));
  const disconnect=service.connectBotMaintenance({file,model:()=>({provider:"fixture",id:model}),active:()=>active,context,grants:()=>grants});
  const journal=fs.existsSync(file)?SessionManager.open(file,base):SessionManager.create(base,base);
  journal.setSessionFile(file);
  const capture=async(text:string,growth?:GrowthSource)=>{
    const id=randomUUID();
    journal.appendCustomEntry("mintbot-input",id);
    journal.appendMessage({role:"user",timestamp:Date.now(),content:text});
    journal.appendMessage(say("这是 MiBo 的回答"));
    journal.appendCustomEntry("mintbot-input-end",id);
    await service.capture({sessionId:journal.getSessionId(),projectPath:base,entries:journal.getBranch()},file,true,growth,id);
    return id;
  };
  return {service,complete,getBackend,usage,context,disconnect,capture,journal,setActive:(v:boolean)=>{active=v;},setBusy:(v:boolean)=>{busy=v;},changeModel:()=>{model="other";}};
}

it("skips a completely idle day, including model lookup, and rejects stale or cleared inputs before calling",async()=>{
  const f=await fixture();
  vi.setSystemTime(clock(10,10));
  await f.service.pump();
  expect(f.getBackend).not.toHaveBeenCalled();
  await f.capture("只在旧对话里存在的内容");
  fs.writeFileSync(path.join(base,"control.json"),JSON.stringify({generation:randomUUID(),enabled:true}));
  await f.service.pump();
  expect(f.getBackend).not.toHaveBeenCalled();
  fs.writeFileSync(path.join(base,"control.json"),JSON.stringify({generation:gen,enabled:true}));
  fs.unlinkSync(file);
  await f.service.pump();
  expect(f.getBackend).not.toHaveBeenCalled();
  expect(f.service.state().status.pending).toBe(0);
});

it("runs at 04:00 with new chat and resumes one compact session after restart without polling a quiet day",async()=>{
  const first=await fixture();
  first.complete.mockResolvedValueOnce(call("maintenance_note",{text:"回看选择配色时的例外。"}));
  await first.capture("封面暂时用青色。");
  await vi.advanceTimersByTimeAsync(599_999);
  expect(first.complete).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await first.service.pump();
  await vi.waitFor(()=>expect(state().lastDay).toBe(localDay(clock(10))));
  expect(first.complete).toHaveBeenCalledOnce();
  const start=state();
  expect(start).toMatchObject({lastDay:localDay(clock(10)),status:"updated",checkpoint:"回看选择配色时的例外。"});
  expect(first.complete.mock.calls[0]?.[2]).toMatchObject({sessionId:start.id,maxRetries:0});
  expect(first.getBackend).toHaveBeenCalledWith(start.id,{provider:"fixture",id:"sample"});
  const context=first.complete.mock.calls[0]![1];
  expect(getCurrentSystemPrompt(context.messages)).toContain("记忆维护者");
  expect(getCurrentTools(context.messages).map(t=>t.name)).toEqual(["memory","edit_memory","maintenance_note","read_bot_history"]);
  await first.service.pump();
  expect(first.complete).toHaveBeenCalledOnce();
  await first.service.close();
  const next=await fixture();
  vi.setSystemTime(clock(11,10));
  await next.service.pump();
  expect(next.getBackend).not.toHaveBeenCalled();
  await next.capture("需要重新看看配色。");
  await next.service.close();
  vi.setSystemTime(clock(14,2));
  const resumed=await fixture();
  await resumed.service.pump();
  expect(resumed.complete).toHaveBeenCalledOnce();
  expect(resumed.complete.mock.calls[0]?.[2]?.sessionId).toBe(start.id);
  expect(JSON.stringify(resumed.complete.mock.calls[0]![1])).toContain("选择配色时的例外");
  expect(state().status).toBe("unchanged");
  vi.setSystemTime(clock(14,10));
  await resumed.capture("晚上再改");
  await resumed.service.pump();
  expect(resumed.complete).toHaveBeenCalledOnce();
  vi.setSystemTime(clock(15));
  await resumed.service.pump();
  expect(resumed.complete).toHaveBeenCalledTimes(2);
});

it("does not run on the project collector or without permission, a live binding and idle time",async()=>{
  const desktop=await fixture("desktop");
  vi.setSystemTime(clock(10,12));
  await desktop.service.pump();expect(desktop.complete).not.toHaveBeenCalled();
  await desktop.service.close();
  const f=await fixture("mibo",false);
  await f.service.pump();expect(f.complete).not.toHaveBeenCalled();
  await f.capture("关闭整理期间不采集");
  f.setBusy(true);
  await f.service.configure({background:true});
  await f.service.pump();expect(f.complete).not.toHaveBeenCalled();
  f.setBusy(false);f.setActive(false);
  await f.service.pump();expect(f.complete).not.toHaveBeenCalled();
  f.setActive(true);
  await f.service.pump();expect(f.complete).not.toHaveBeenCalled();
  await f.capture("这是开启后的第一句。");
  await f.service.pump();expect(f.complete).toHaveBeenCalledOnce();
  expect(JSON.stringify(f.complete.mock.calls)).not.toContain("关闭整理期间不采集");
  f.disconnect();
  vi.setSystemTime(clock(11));
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledOnce();
});

it("separates a one-off reminder from durable memory and portrait in the maintenance request",async()=>{
  const f=await fixture();
  const once="五分钟后提醒我去倒垃圾，我只是试试提醒功能。";
  await f.capture(once);
  vi.setSystemTime(clock(10,5));
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledOnce();
  const sent=JSON.stringify(f.complete.mock.calls[0]?.[1]);
  expect(sent).toContain(once);
  expect(sent).toContain("一次性提醒、当轮待办、随口说的计划与临时试用留在原始聊天或任务");
  expect(sent).toContain("不写成记忆、画像或共同经历");
  expect(sent).toContain("不把软件缺陷、通道异常或用户正在验收的产品功能算成 MiBo 行为过失");
  expect(f.service.readDocument("bot").content).not.toContain("倒垃圾");
});

it("lets the maintenance model recall admitted history, read selected memory and write a compact understanding without a second user chat",async()=>{
  const f=await fixture();
  f.service.saveDocument("# MEMORY\n\n- 全局手写偏好。",f.service.readDocument().hash);
  const id=await f.capture("琴房那盏灯想换成暖光，因为练琴太晚了。");
  vi.setSystemTime(clock(10,5));await f.service.pump();
  expect(f.complete).toHaveBeenCalledOnce();
  const last=state();
  await f.capture("那个房间的灯应该怎么选？");
  expect(last.sources).toHaveLength(1);
  expect(JSON.stringify(last)).not.toContain("练琴太晚");
  f.complete.mockResolvedValueOnce(call("read_bot_history",{query:"琴房",includeContext:true}))
    .mockResolvedValueOnce(call("memory",{scope:"global",query:"手写"}))
    .mockResolvedValueOnce(call("edit_memory",{overview:true,markdown:"晚间练琴时在意舒适感，其他场合未确认。"}));
  vi.setSystemTime(clock(11,5));await f.service.pump();
  expect(f.complete).toHaveBeenCalledTimes(4);
  const contexts=f.complete.mock.calls.map(row=>row[1]);
  expect(JSON.stringify(contexts[1])).not.toContain("练琴太晚");
  expect(JSON.stringify(contexts[2])).toContain("练琴太晚");
  expect(JSON.stringify(contexts[2])).toContain("一起选声音");
  expect(f.context).toHaveBeenCalledWith(id);
  expect(JSON.stringify(contexts[3]?.messages.at(-1))).toContain("全局手写偏好");
  const bot=f.service.readDocument("bot");
  expect(bot.content).toContain("晚间练琴");
  expect(f.service.readDocument().content).not.toContain("晚间练琴");
  const intro=f.service.botReference("bot");
  expect(intro??"").not.toContain("晚间练琴");
  expect(f.usage).toHaveBeenCalledTimes(4);
  expect(f.complete.mock.calls.every(row=>row[2]?.sessionId===last.id)).toBe(true);
});

it("protects manually edited notes and invalidates checkpoints and references after a correction",async()=>{
  const f=await fixture();
  await f.capture("已过期的旧线索");
  f.complete.mockResolvedValueOnce(call("maintenance_note",{text:"旧的未决问题"}));
  vi.setSystemTime(clock(10,5));await f.service.pump();
  const before=state();
  f.service.saveDocument("# MEMORY\n\n- 本人原文。",f.service.readDocument("bot").hash,"bot");
  expect(state().checkpoint).toBeUndefined();
  expect(state().sources).toEqual([]);
  await f.capture("新的材料");
  f.complete.mockResolvedValueOnce(call("edit_memory",{replace:"- 本人原文。",markdown:"错误覆盖"}))
    .mockResolvedValueOnce(say("保留原文"));
  vi.setSystemTime(clock(11,5));await f.service.pump();
  expect(f.service.readDocument("bot").content).toContain("本人原文");
  expect(state().id).toBe(before.id);
  expect(JSON.stringify(f.complete.mock.calls.slice(1))).not.toMatch(/旧的未决问题|已过期的旧线索/u);
  expect(f.complete.mock.calls.at(-1)?.[1].messages.at(-1)).toMatchObject({isError:true});
});

it("interruption invalidates a staged edit, retries with a ceiling and never marks a failure as completed",async()=>{
  const f=await fixture();
  await f.capture("一次正常聊天。");
  let release!: (message:AssistantMessage)=>void;
  let entered!:()=>void;
  const done=new Promise<void>(resolve=>{entered=resolve;});
  f.complete.mockImplementationOnce(async()=>{entered();return new Promise(resolve=>{release=resolve;});});
  vi.setSystemTime(clock(10,5));
  const work=f.service.pump();
  await done;
  const resume=f.service.holdForeground();
  release(call("edit_memory",{markdown:"迟到的内容"}));
  await work;resume();
  expect(state().status).toBe("interrupted");
  expect(state().lastDay).toBeUndefined();
  expect(f.service.readDocument("bot").content).not.toContain("迟到");
  f.complete.mockRejectedValue(new Error("模型不可用"));
  for(const hour of [6,7,8,9]){
    vi.setSystemTime(clock(10,hour));
    await f.service.pump();
  }
  expect(f.complete).toHaveBeenCalledTimes(3);
  expect(state().status).toBe("failed");
  expect(state().lastDay).toBeUndefined();
  expect(nextMaintenanceAt(state(),clock(10,9))).toBe(clock(11));
  f.complete.mockResolvedValue(say("完成"));
  vi.setSystemTime(clock(11));await f.service.pump();
  expect(state().lastDay).toBe(localDay(clock(11)));
});

it("rejects a stale provider response and an old generation without resending checkpoint data",async()=>{
  const f=await fixture();
  await f.capture("模型改变前的对话。");
  f.complete.mockImplementationOnce(async()=>{f.changeModel();return call("edit_memory",{markdown:"不应落盘"});});
  vi.setSystemTime(clock(10,5));await f.service.pump();
  expect(state().status).toBe("failed");
  expect(f.service.readDocument("bot").content).not.toContain("不应落盘");
  const first=resumeMaintenance(state(),file,null,null);
  const restored=resumeMaintenance({...first,checkpoint:"不再使用"},file+".new",null,null);
  expect(restored.checkpoint).toBeUndefined();
  expect(restored.id).toBe(first.id);
});

it("splits large batches without losing or duplicating rounds",async()=>{
  const f=await fixture();
  for(let i=0;i<15;i++)await f.capture("轮次 "+i+" "+("长对话".repeat(660)));
  vi.setSystemTime(clock(10,7));
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledTimes(2);
  expect(f.service.state().status.pending).toBe(0);
  const body=JSON.stringify(f.complete.mock.calls.map(call=>call[1]));
  for(let i=0;i<15;i++)expect(body.split("轮次 "+i+" "+("长对话".repeat(660)))).toHaveLength(2);
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledTimes(2);
  expect(f.complete.mock.calls.every(row=>row[2]?.sessionId===state().id)).toBe(true);
});

it("stays within four requests for tool continuations and retries, including a restart",async()=>{
  const f=await fixture();
  await f.capture("先查资料");
  f.complete.mockResolvedValue(call("memory",{query:"线索"}));
  vi.setSystemTime(clock(10,8));
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledTimes(4);
  expect(f.service.state().status.pending).toBe(1);
  await f.service.close();
  vi.setSystemTime(clock(10,13));
  const next=await fixture();
  await next.service.pump();
  expect(next.getBackend).not.toHaveBeenCalled();
  vi.setSystemTime(clock(11,5));
  await next.service.pump();
  expect(next.complete).toHaveBeenCalledOnce();
  expect(next.service.state().status.pending).toBe(0);
});

it("lets the keeper revise its own paragraphs, keeps manual additions and refuses to own an edited overview",async()=>{
  const f=await fixture();
  const save=(content:string)=>f.service.saveDocument(content,f.service.readDocument("bot").hash,"bot");
  await f.capture("讨论点子时，先看看有没有现成方案。");
  f.complete.mockResolvedValueOnce(call("edit_memory",{overview:true,markdown:"喜欢先验证替代方案。"}));
  vi.setSystemTime(clock(10,5));await f.service.pump();
  const first=f.service.readDocument("bot").content;
  expect(first).toContain("喜欢先验证替代方案");
  await f.capture("只是玩玩时不用调研。");
  save(first+"\n- 我手写的工作约定。\n");
  expect(f.service.state().status.pending).toBe(1);
  f.complete.mockResolvedValueOnce(call("edit_memory",{overview:true,markdown:"在商业投入前先验证替代，玩的时候不要求。"}));
  vi.setSystemTime(clock(11,5));await f.service.pump();
  const latest=f.service.readDocument("bot").content;
  expect(latest).toContain("我手写的工作约定");
  expect(latest).toContain("商业投入前");
  expect(latest).not.toContain("喜欢先验证");
  save(latest.replace("商业投入前","重大决定前"));
  await f.capture("再聊聊这件事。");
  f.complete.mockResolvedValueOnce(call("edit_memory",{overview:true,markdown:"假设所有投入都要调研。"}))
    .mockResolvedValueOnce(say("尊重用户的修正"));
  vi.setSystemTime(clock(12,5));await f.service.pump();
  expect(f.service.readDocument("bot").content).toContain("重大决定前");
  expect(f.service.readDocument("bot").content).not.toContain("所有投入");
  expect(f.complete.mock.calls.at(-1)?.[1].messages.at(-1)).toMatchObject({isError:true});
});

it("does not repopulate a cleared session after an in-flight call, and does not charge for an empty queue on later days",async()=>{
  const f=await fixture();
  await f.capture("第一段");
  f.complete.mockResolvedValueOnce(call("maintenance_note",{text:"过时的材料"}));
  vi.setSystemTime(clock(10,5));await f.service.pump();
  expect(state().checkpoint).toBeTruthy();
  await f.capture("第二段");
  f.complete.mockImplementationOnce(async()=>{
    f.service.clearBotHistory();
    return call("edit_memory",{markdown:"迟到的内容"});
  });
  vi.setSystemTime(clock(11,5));await f.service.pump();
  expect(state().checkpoint).toBeUndefined();
  expect(state().sources).toEqual([]);
  expect(f.service.state().status.pending).toBe(0);
  expect(f.service.readDocument("bot").content).not.toContain("迟到的内容");
  vi.setSystemTime(clock(14,5));await f.service.pump();
  expect(f.complete).toHaveBeenCalledTimes(2);
});

it("does not treat quiet days as missed runs for a new conversation that starts before 04:00",async()=>{
  const f=await fixture();
  await f.capture("讨论最初方案");
  vi.setSystemTime(clock(10,5));await f.service.pump();
  vi.setSystemTime(clock(16,2));
  await f.capture("这是今天刚开始的新话题。");
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledOnce();
  vi.setSystemTime(clock(16,4));await f.service.pump();
  expect(f.complete).toHaveBeenCalledTimes(2);
});

it("does not turn ordinary model notes into standing instructions when a user's last heading is pinned",async()=>{
  const f=await fixture();
  const pinned="# MEMORY\n\n## 常驻约定\n\n- 请先给结论。";
  f.service.saveDocument(pinned,f.service.readDocument("bot").hash,"bot");
  await f.capture("周末再试试那架钢琴。");
  f.complete.mockResolvedValueOnce(call("edit_memory",{markdown:"- 周末想试钢琴。"}));
  vi.setSystemTime(clock(10,6));await f.service.pump();
  const document=f.service.readDocument("bot").content;
  expect(document.startsWith(pinned)).toBe(true);
  expect(document).toContain("周末想试钢琴");
  const reference=f.service.botReference("bot");
  expect(reference).toContain("请先给结论");
  expect(reference).not.toContain("钢琴");
});

it("lets the same maintainer record a lesson and a good memory, then look up and revise only the lesson", async () => {
  const f = await fixture();
  const original = "MiBo 覆盖了手绘稿，用户不得不重画。下次先另存。";
  const improved = "MiBo 覆盖了手绘稿，后来从备份恢复了。下次先另存并核对源文件。";
  const moment = "用户很喜欢一起选的薄荷色车铃。";
  await f.capture("你又动了我的手稿，我真的很生气。");
  await f.capture("好在我们选的车铃很合心意。");
  f.complete.mockResolvedValueOnce(fauxAssistantMessage([
    fauxToolCall("edit_memory", {experience:"lesson", markdown:original, recall:"线稿 插画导出"}, {id:randomUUID()}),
    fauxToolCall("edit_memory", {experience:"moment", markdown:moment}, {id:randomUUID()}),
  ], {stopReason:"toolUse"}) as AssistantMessage);
  vi.setSystemTime(clock(10,5));
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledOnce();
  const initial = f.complete.mock.calls[0]![1];
  expect(getCurrentSystemPrompt(initial.messages)).toContain("道歉或补救后也保留重要教训");
  expect(getCurrentTools(initial.messages).find(tool => tool.name === "edit_memory")?.parameters).toHaveProperty("properties.experience");
  const doc = f.service.readDocument("bot");
  expect(doc.content).toContain("## 需要记住的教训\n\n- " + original);
  expect(doc.content).toContain("## 值得记住的时刻\n\n- " + moment);
  expect(f.service.readDocument().content).not.toMatch(/手绘稿|薄荷色/u);
  expect(state().owned).toHaveLength(2);
  const session = state().id;
  const replace = doc.content.split("\n").find(line => line.includes(original))!;
  const context = {sessionId:"bot",projectPath:base,entries:[]};
  expect(f.service.botReference(context.sessionId)).toBeUndefined();
  await f.capture("改口一下，那份手绘稿从备份找到了。");
  f.complete.mockResolvedValueOnce(call("memory",{experience:"lesson",query:"手绘稿"}))
    .mockResolvedValueOnce(call("edit_memory",{experience:"lesson",replace,markdown:improved}));
  vi.setSystemTime(clock(11,5));
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(f.complete.mock.calls[1]![1].messages)).not.toContain(original);
  const lookup = JSON.stringify(f.complete.mock.calls[2]![1].messages.at(-1));
  expect(lookup).toContain(original);
  expect(lookup).not.toContain(moment);
  const revised = f.service.readDocument("bot");
  expect(revised.content).toContain(improved);
  expect(revised.content).toContain("线稿 插画导出");
  expect(revised.content).not.toContain(original);
  expect(revised.content).toContain(moment);
  expect(state()).toMatchObject({id:session, status:"updated"});
  expect(state().owned).toHaveLength(2);
  vi.setSystemTime(clock(29,5));
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledTimes(3);
  expect(f.service.readDocument("bot").content).toBe(revised.content);
});

it("keeps pending chat evidence independent of a correction to a different note",async()=>{
  const f=await fixture();
  const save=(content:string)=>f.service.saveDocument(content,f.service.readDocument("bot").hash,"bot");
  save("# MEMORY\n\n- 饮料选红茶。\n");
  await f.capture("昨天报告交到错误的位置了。");
  save("# MEMORY\n\n- 饮料选绿茶。\n");
  expect(f.service.state().status.pending).toBe(1);
  vi.setSystemTime(clock(10,5));await f.service.pump();
  expect(f.complete).toHaveBeenCalledOnce();
  expect(JSON.stringify(f.complete.mock.calls[0]![1].messages)).toContain("报告交到错误的位置");
  expect(f.service.readDocument("bot").content).toContain("绿茶");
  await f.capture("新的待办");
  save("# MEMORY\n\n");
  expect(f.service.state().status.pending).toBe(0);
});

it("gives the maintainer a failure receipt even when the answer claimed success, without copying attachments, arguments or secrets",async()=>{
  const f=await fixture();
  const submit=async(reason:"stop"|"aborted"|"error",text:string)=>{
    const id=randomUUID(),log=f.journal;
    const input=attachmentPrompt(text,[{name:"私人文件.txt",text:"RAW_BODY_PRIVATE"} as never]);
    log.appendCustomEntry("mintbot-input",id);
    log.appendMessage({role:"user",content:input.text,timestamp:Date.now()});
    log.appendMessage(call("export_document",{file:"PRIVATE_TOOL_ARGUMENT"}));
    log.appendMessage({role:"toolResult",toolName:"export_document",toolCallId:"id",isError:true,
      content:[{type:"text",text:"EXPORT_FAILED password=test-password"}],timestamp:Date.now()});
    log.appendMessage({...say(reason==="stop"?"已经导出成功。":""),stopReason:reason});
    log.appendCustomEntry("mintbot-input-end",id);
    await f.service.capture({sessionId:log.getSessionId(),entries:log.getBranch(),projectPath:base},file,true,undefined,id);
  };
  await submit("error","你的尝试报错了");
  await submit("aborted","这次我叫停了");
  await submit("stop","确认文件真的导出了吗？");
  f.complete.mockResolvedValueOnce(call("read_bot_history",{query:"EXPORT_FAILED"})).mockResolvedValueOnce(say("核实"));
  vi.setSystemTime(clock(10,5));await f.service.pump();
  expect(f.complete).toHaveBeenCalledTimes(2);
  const first=JSON.stringify(f.complete.mock.calls[0]![1].messages);
  for(const part of ["你的尝试报错了","这次我叫停了","aborted","已经导出成功","EXPORT_FAILED","export_document"])expect(first).toContain(part);
  const again=JSON.stringify(f.complete.mock.calls[1]![1].messages.at(-1));
  expect(again).toContain("EXPORT_FAILED");
  expect(first+again).not.toMatch(/test-password|RAW_BODY_PRIVATE|PRIVATE_TOOL_ARGUMENT|私人文件/u);
  expect(JSON.stringify(state())).not.toMatch(/EXPORT_FAILED|导出|私人文件/u);
  expect(state().sources).toHaveLength(3);
});

async function avatarFixture(){
  const f=await fixture();
  let avatar:"maid"|"teacher"="maid";
  const store=interactionStore(base,()=>avatar);
  const original=store.get();
  const live={...newCharacter(),mode:"detailed" as const,enabled:true,growing:true};
  store.save({action:"save",revision:original.revision,settings:{...original.settings,characters:{maid:live,teacher:live}}});
  f.service.connectBotGrowth(file,backgroundGrowth(store,()=>true));
  const chat=async(id:typeof avatar,text:string)=>{
    avatar=id;
    await f.capture(text,{clientId:"manager",avatar,epoch:store.effective().epoch!});
  };
  return {...f,store,chat};
}

it("preserves chronology across switches and binds each reflection to its originating avatar",async()=>{
  const f=await avatarFixture();
  await f.chat("maid","一号主题");await f.chat("teacher","二号主题");await f.chat("maid","三号主题");
  for(const portrait of ["甲开始变化","乙自己的变化","甲最后的变化"]){
    f.complete.mockResolvedValueOnce(call("update_personality",{portrait}));
  }
  vi.setSystemTime(clock(10,5));await f.service.pump();
  const batches=f.complete.mock.calls.map(c=>JSON.stringify(c[1].messages));
  expect(batches.map(t=>t.match(/[一二三]号主题/gu))).toEqual([["一号主题"],["二号主题"],["三号主题"]]);
  expect(batches[1]).not.toContain("甲开始变化");
  expect(batches[2]).toContain("甲开始变化");
  expect(f.store.get().settings.characters?.maid?.growthText).toBe("甲最后的变化");
  expect(f.store.get().settings.characters?.teacher?.growthText).toBe("乙自己的变化");
  expect(f.service.state().status.pending).toBe(0);
});

it("tracks committed growth and never reports a refused or invalid proposal as an update",async()=>{
  const f=await avatarFixture();
  await f.chat("maid","第一次聊天");
  f.complete.mockResolvedValueOnce(call("update_personality",{edits:[{field:"portrait",before:"未存在的旧文字",after:"不要写入"}]})).mockResolvedValueOnce(say("不修改"));
  vi.setSystemTime(clock(10,5));await f.service.pump();
  expect(f.complete.mock.calls[1]![1].messages.at(-1)).toMatchObject({role:"toolResult",isError:true});
  expect(state().status).toBe("unchanged");
  await f.chat("maid","这次讨论时我暂停了成长");
  f.complete.mockImplementationOnce(async()=>{
    const {settings,revision}=f.store.get();
    f.store.save({action:"save",revision,settings:{...settings,characters:{
      ...settings.characters,maid:{...settings.characters!.maid!,growing:false},
    }}});
    return call("update_personality",{portrait:"暂停后不得生效"});
  });
  vi.setSystemTime(clock(11,5));await f.service.pump();
  expect(f.store.get().settings.characters?.maid?.growthText).toBeUndefined();
  expect(state().status).toBe("unchanged");
});

it("leaves room for a real lookup on a small model and appends the budget with the result",async()=>{
  const f=await fixture();
  f.service.saveDocument("# MEMORY\n\n## 需要记住的教训\n\n"+Array.from({length:12},(_,i)=>"- "+i+"重写"+"开头".repeat(70)).join("\n\n"),f.service.readDocument("bot").hash,"bot");
  await f.capture("重写"+"很多".repeat(825));
  f.getBackend.mockImplementation(async()=>({model:{id:"sample",provider:"fixture",contextWindow:6200,maxTokens:2000} as Model<Api>,runtime:maintenanceRuntime(f.complete)}));
  f.complete.mockResolvedValueOnce(call("memory",{experience:"lesson"})).mockResolvedValueOnce(say("完成"));
  vi.setSystemTime(clock(10,5));await f.service.pump();
  expect(f.service.state().status.error).toBeUndefined();
  expect(f.complete).toHaveBeenCalledTimes(2);
  const [first,second]=f.complete.mock.calls.map(c=>c[1]);
  expect(getCurrentSystemPrompt(first!.messages)).toBe(getCurrentSystemPrompt(second!.messages));
  expect(getCurrentTools(first!.messages)).toEqual(getCurrentTools(second!.messages));
  expect(second!.messages.slice(0,first!.messages.length)).toEqual(first!.messages);
  expect(JSON.stringify(second!.messages.at(-1))).not.toContain("nextOffset");
  expect(JSON.stringify(second!.messages.at(-1))).toContain("11重写");
  expect(JSON.stringify(second!.messages.at(-1))).toContain("剩余 3 次");
  expect(f.service.state().status.pending).toBe(0);
});

it("preserves the middle of a long message both in initial input and on explicit lookup",async()=>{
  const f=await fixture();
  await f.capture("开头"+"背景".repeat(840)+"蓝莓夹心的薄饼"+"背景".repeat(900));
  vi.setSystemTime(clock(10,5));await f.service.pump();
  const ref=state().sources[0]!.entryId;
  expect(JSON.stringify(f.complete.mock.calls[0]![1].messages)).toContain("蓝莓夹心");
  await f.capture("先读那次聊天的中间");
  f.complete.mockResolvedValueOnce(call("read_bot_history",{ref,offset:1400})).mockResolvedValueOnce(say("明白"));
  vi.setSystemTime(clock(11,5));await f.service.pump();
  expect(JSON.stringify(f.complete.mock.calls.at(-1)![1].messages.at(-1))).toContain("蓝莓夹心");
});

it("reports pending work and daily attempts without exposing notes or waking the model on a settings read",async()=>{
  const f=await fixture();
  expect(f.service.botUsage()).toEqual({calls:0,pending:0,failed:false});
  await f.capture("这条内容不进费用设置");
  expect(f.service.botUsage()).toEqual({calls:0,pending:1,failed:false});
  expect(f.getBackend).not.toHaveBeenCalled();
  vi.setSystemTime(clock(10,5));f.complete.mockRejectedValueOnce(new Error("private backend detail"));
  await f.service.pump();
  expect(f.service.botUsage()).toEqual({calls:1,pending:1,failed:true});
  await f.service.close();
  const next=await fixture();
  expect(next.service.botUsage()).toEqual({calls:1,pending:1,failed:true});
  vi.setSystemTime(clock(11,5));
  expect(next.service.botUsage()).toEqual({calls:0,pending:1,failed:true});
  expect(next.getBackend).not.toHaveBeenCalled();
  await next.service.pump();
  expect(next.service.botUsage()).toEqual({calls:1,pending:0,failed:false});
});

it("uses the native Pi model runtime end to end, including lookup and a write-only finish",async()=>{
  const f=await fixture();
  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(root,"offline-auth.json"),allowModelNetwork:false});
  const faux=fauxProvider({provider:"maintenance-sdk",models:[{id:"local",contextWindow:16000,maxTokens:1600}],tokensPerSecond:0});
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({allowNetwork:false});
  f.getBackend.mockImplementation(async()=>({model:faux.getModel(),runtime}));
  f.service.saveDocument("# MEMORY\n\n## 需要记住的教训\n\n- 上次没有核对原件。",f.service.readDocument("bot").hash,"bot");
  await f.capture("刚才在副本上做的方式很合适。");
  const seen:string[]=[];
  faux.setResponses([
    ctx=>{
      seen.push(JSON.stringify(ctx.messages));
      expect(getCurrentTools(ctx.messages).map(t=>t.name)).toContain("memory");
      return call("memory",{experience:"lesson",query:"原件"});
    },
    ctx=>{
      const result=ctx.messages.at(-1);
      expect(result).toMatchObject({role:"toolResult",toolName:"memory",isError:false});
      seen.push(JSON.stringify(result));
      return call("edit_memory",{experience:"moment",markdown:"用户喜欢在副本上试完再确认。"});
    },
  ]);
  vi.setSystemTime(clock(10,5));await f.service.pump();
  expect(f.service.state().status.error).toBeUndefined();
  expect(faux.state.callCount).toBe(2);
  expect(seen[0]).not.toContain("上次没有核对原件");
  expect(seen[1]).toContain("上次没有核对原件");
  expect(f.service.readDocument("bot").content).toContain("用户喜欢在副本上试完再确认");
  expect(state()).toMatchObject({calls:2,status:"updated"});
  expect(f.usage).toHaveBeenCalledTimes(2);
  expect(f.complete).not.toHaveBeenCalled();
});

it("uses the same overview in portrait-only mode and never grants memory, discovery or personality writes",async()=>{
  const grants={memory:false,portrait:true};
  const f=await fixture("mibo",true,grants);
  const store=interactionStore(base);
  const {settings,revision}=store.get();
  store.save({action:"save",settings:{...settings,characters:{maid:{...newCharacter(),mode:"detailed",enabled:true,growing:true,
    notes:{nature:"仅角色设定"},growthText:"仅角色成长",growthNotes:"仅角色札记"}}},revision});
  const role=store.get();
  f.service.connectBotGrowth(file,backgroundGrowth(store,()=>true));
  const research=vi.fn(()=>[]);
  f.service.connectBotResearch(file,{notes:research,apply:()=>true},()=>true);
  const seed="# MEMORY\n\n- 很喜欢清晨练琴。\n";
  f.service.saveDocument(seed,f.service.readDocument("bot").hash,"bot");
  await f.capture("早起练琴是因为琴房安静。",{clientId:"manager",avatar:"maid",epoch:store.effective().epoch!});
  f.complete.mockResolvedValueOnce(call("memory",{query:"练琴"}))
    .mockResolvedValueOnce(call("edit_memory",{markdown:"在安静的环境里练琴更专注。"}));
  vi.setSystemTime(clock(10,5));await f.service.pump();
  const sent=f.complete.mock.calls[0]![1].messages;
  const tools=getCurrentTools(sent);
  expect(tools.map(tool=>tool.name)).toEqual(["memory","edit_memory","read_bot_history"]);
  expect(tools[1]!.parameters).toHaveProperty("properties",{markdown:{type:"string"}});
  expect(getCurrentSystemPrompt(sent)).toContain("结合已有记忆和新交流");
  expect(JSON.stringify(sent)).not.toContain("仅角色");
  expect(research).not.toHaveBeenCalled();
  expect(store.get()).toEqual(role);
  expect(getCurrentSystemPrompt(sent)).not.toContain("整理具体事实");
  expect(JSON.stringify(f.complete.mock.calls[1]![1])).toContain("很喜欢清晨练琴");
  const record=f.service.readDocument("bot").content;
  expect(record).toContain(seed);
  expect(record).toContain("**MiBo 对用户的理解** 在安静的环境里练琴更专注。");
  expect(f.service.botReference("bot")??"").not.toContain("在安静的环境里练琴更专注");
  expect(f.service.botUsage()?.calls).toBe(2);
  grants.portrait=false;grants.memory=true;
  await f.capture("今天终于学完了一首曲子。");
  f.complete.mockResolvedValueOnce(call("edit_memory",{markdown:"**MiBo 对用户的理解** 越权追加"}))
    .mockResolvedValueOnce(call("edit_memory",{replace:"**MiBo 对用户的理解** 在安静的环境里练琴更专注。",markdown:"越权替换"}))
    .mockResolvedValueOnce(call("edit_memory",{markdown:"练完了第一首曲子。"}));
  vi.setSystemTime(clock(11,5));await f.service.pump();
  const facts=f.complete.mock.calls[2]![1].messages;
  expect(getCurrentSystemPrompt(facts)).toContain("开心的片段");
  expect(getCurrentSystemPrompt(facts)).not.toContain("结合已有记忆和新交流");
  expect(getCurrentTools(facts)[1]!.parameters).not.toHaveProperty("properties.overview");
  const result=f.service.readDocument("bot").content;
  expect(result).toContain("练完了第一首曲子");
  expect(result).toContain("在安静的环境里练琴更专注");
  expect(result).not.toContain("越权");
});

it("retains capture scope across restarts, drops incompatible grants and revokes in-flight portrait edits",async()=>{
  const old=await fixture("mibo",true,{memory:true,portrait:false});
  await old.capture("只为事实整理，不提供给画像");
  await old.service.close();
  const grants={memory:false,portrait:true};
  const f=await fixture("mibo",true,grants);
  vi.setSystemTime(clock(10,5));await f.service.pump();
  expect(f.getBackend).not.toHaveBeenCalled();
  await f.capture("只为画像");
  grants.memory=true;
  f.complete.mockImplementationOnce(async()=>{
    grants.portrait=false;
    return call("edit_memory",{markdown:"停用后的迟到更新"});
  });
  await f.service.pump();
  expect(f.complete).toHaveBeenCalledOnce();
  const first=f.complete.mock.calls[0]![1].messages;
  expect(JSON.stringify(first)).not.toContain("只为事实整理");
  expect(getCurrentTools(first).map(tool=>tool.name)).not.toContain("maintenance_note");
  expect(f.service.readDocument("bot").content).not.toContain("迟到更新");
  await f.service.configure({enabled:false,background:true});
  grants.portrait=true;
  await f.capture("停用记忆时的材料");
  vi.setSystemTime(clock(11,5));await f.service.pump();
  expect(f.complete).toHaveBeenCalledOnce();
  expect(f.service.botReference("bot")).toBeUndefined();
});
