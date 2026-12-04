import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemMessage, getCurrentTools, getSystemMessageText } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxThinking, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import type { BotHost } from "./mintbot-lifecycle";
import {seedLegacyPublication} from "./__fixtures__/mintbot-published-history";
import { MintBotHandoff } from "./mintbot-handoff";
import { MintBotInputs } from "./mintbot-inputs";
import { MintBotTimeline } from "./mintbot-timeline";
import { beginMintBotEvent, mintBotReactionType, mintBotTaskEventMessage, readMintBotReaction, recordMintBotEventDisposition } from "./mintbot-event-journal";
import type { MintBotRoleSnapshot, MintBotTopicSummary, MintBotTopicView, MintBotView } from "../../shared/mintbot";
import { MintBotTopics } from "./mintbot-topics";
import { MemoryService } from "./memory/service";

it("does not count a queued turn's visible acknowledgement as a final answer", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mibo-history-reply-boundary-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.parse("2026-12-06T01:00:00Z"), firstId = randomUUID(), followupId = randomUUID();
  const file = path.join(root, "conversation.jsonl");
  const inputs = new MintBotInputs(root);
  const ledger = new MintBotHandoff(path.join(root, "tasks.json"), () => {});
  const journal = SessionManager.create(root, root);
  journal.setSessionFile(file);
  try {
    vi.setSystemTime(start);
    inputs.accept({ id: firstId, text: "核对报告。", files: [] });
    inputs.claimNext();
    journal.appendCustomEntry("mintbot-input", firstId);
    journal.appendMessage({ role: "user", content: "核对报告。", timestamp: Date.now() });
    vi.setSystemTime(start + 100);
    journal.appendMessage(fauxAssistantMessage([{ type: "text", text: "我先核对。" }, fauxToolCall("read", { path: "fixture" })], { stopReason: "toolUse" }));
    vi.setSystemTime(start + 200);
    inputs.accept({ id: followupId, text: "结论出来了吗？", files: [] });
    vi.setSystemTime(start + 300);
    journal.appendMessage(fauxAssistantMessage("报告符合要求。"));
    journal.appendCustomEntry("mintbot-input-end", firstId);
    inputs.finish(firstId, "done");
    const tool = await new MintBotTimeline(file, root, "initial", inputs, ledger).tool(followupId, start + 200, 0, () => {});
    const result = await tool.execute("probe-latest", { action: "latest" }, undefined, undefined, {} as never);
    const latest = JSON.parse((result.content[0] as { text: string }).text);
    expect(latest.messages.map((message: { text: string }) => message.text)).toEqual(["核对报告。", "我先核对。"]);
    expect(latest.answered).toBe(false);
  } finally {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});

const fixture = vi.hoisted(() => ({
  model: undefined as ReturnType<ReturnType<typeof fauxProvider>["getModel"]>,
  models: undefined as ModelRuntime | undefined,
  handlers: new Map<string, (event: { sender: unknown; senderFrame: unknown }, ...args: unknown[]) => unknown>(),
  pause: undefined as undefined | ((retire: boolean) => Promise<void>),
  onChange: undefined as (() => void) | undefined,
}));

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class TestWindow extends Emitter {
    id = 2;
    webContents = Object.assign(new Emitter(), {
      id: 2, isDestroyed: () => false, setWindowOpenHandler: () => {},
      send(channel: string) { if (channel === "mintbot:changed") fixture.onChange?.(); },
    });
    isDestroyed = () => false;
    loadURL = async () => {};
    show = () => {};
    removeMenu = () => {};
    destroy = () => {};
    static getAllWindows = () => [];
    static fromWebContents = (sender: { owner?: unknown }) => sender.owner;
  }
  return { app: { once: () => {}, removeListener: () => {}, isPackaged: false }, BrowserWindow: TestWindow, dialog: {}, shell: {} };
});

vi.mock("./mintbot-lifecycle", () => ({
  registerBotHost(base: string, create: (host: BotHost) => { pause(retire: boolean): Promise<void> }) {
    const host = {
      base, generation: "initial", cycle: () => 0, active: () => true, registerBotWindow: () => {},
      handle(name: string, fn: (event: {sender: unknown;senderFrame: unknown}, ...args: unknown[]) => unknown) {
        fixture.handlers.set(name, fn);
      },
    } as unknown as BotHost;
    fixture.pause = create(host).pause;
  },
}));
vi.mock("./pi-init", () => ({ getActiveModel: async () => fixture.model, getModelRuntime: async () => fixture.models }));
vi.mock("./window-manager", () => ({ getWindowProjectId: () => undefined }));
vi.mock("./builtin-mcp", () => ({ createWebTools: async () => [] }));
vi.mock("./ipc-broadcast", () => ({ broadcast: () => {} }));

function gate() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

async function openTopicFixture(home:string) {
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
  const faux=fauxProvider({provider:"mibo-topic-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
  runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
  fixture.models=runtime;fixture.model=faux.getModel();
  const {registerMintBot}=await import("./mintbot-service");
  registerMintBot({getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0],
    {} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
    {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
  const owner=Object.assign(new EventEmitter(),{id:1,webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false})});
  const frame={};
  const ipc=(name:string,...args:unknown[])=>fixture.handlers.get("mintbot:"+name)!({sender:{id:2,owner,mainFrame:frame},senderFrame:frame},...args);
  await ipc("open",undefined);
  const base=path.join(home,"mintbot");
  return {ipc,faux,base,inputs:new MintBotInputs(base),ledger:new MintBotHandoff(path.join(base,"tasks.json"),()=>{})};
}

const topicCall = (id:string,args:Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall("mintbot_topic",args,{id}),{stopReason:"toolUse"});

it("links topic replies to the real main chat, deduplicates retries and recovers a read after compaction", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-topic-roundtrip-"));
  try {
    const {ipc,faux,base,inputs}=await openTopicFixture(home);
    const waitForReply=(text:string)=>vi.waitFor(async()=>{
      const view=await ipc("view") as MintBotView;
      expect(view.busy).toBe(false);
      expect(view.messages.at(-1)?.text).toBe(text);
    });
    const oldAnswer="我们采用蓝杉协议，因为离线设备只接受 8197 端口。";
    const first="我查到了原决定，离线设备只接受 8197 端口。";
    faux.setResponses([topicCall("new",{action:"record",title:"接口选型",state:"completed",summary:"已确定接口方案"}),fauxAssistantMessage(oldAnswer)]);
    await ipc("send",{text:"把接口选型这件事整理一下。"});
    await waitForReply(oldAnswer);
    const [topic]=await ipc("topics") as MintBotTopicSummary[];
    expect(topic).toMatchObject({title:"接口选型",state:"completed"});
    const another=randomUUID();
    inputs.topics.record(another,{id:"fixture",title:"另一件事"},[]);
    faux.setResponses([fauxAssistantMessage("这只是无关聊天。")]);
    await ipc("send",{text:"中午好。"});
    await waitForReply("这只是无关聊天。");
    const file=path.join(base,"conversation.jsonl");
    const old=SessionManager.open(file,base);
    old.appendCompaction("选型工作已经记录。",old.getBranch().at(-1)!.id,1200);
    const priorView=await ipc("topic",{topicId:topic.id,historyLimit:80}) as MintBotTopicView;
    expect(priorView.messages.map(row=>row.text)).toEqual(["把接口选型这件事整理一下。",oldAnswer]);

    faux.setResponses([
      context=>{
        const system=getCurrentSystemMessage(context.messages);
        expect(system && getSystemMessageText(system)).toContain(topic.id);
        expect(JSON.stringify(context.messages)).not.toContain("8197");
        return topicCall("lookup",{action:"read",query:"端口"});
      },
      context=>{
        expect(JSON.stringify(context.messages.at(-1)?.content)).toContain("8197");
        return fauxAssistantMessage(first);
      },
    ]);
    const requestId=randomUUID();
    const send=(id:string,topicId:string)=>ipc("send",{requestId:id,text:"继续",boundary:{generation:"initial",sequence:0,topicId}});
    await expect(send(requestId,topic.id)).resolves.toBe("accepted");
    await expect(send(requestId,topic.id)).resolves.toBe("accepted");
    await expect(send(requestId,another)).rejects.toThrow("绑定另一个回复入口");
    await waitForReply(first);

    const writeFailure=vi.spyOn(MintBotTopics.prototype,"record").mockImplementationOnce(()=>{throw new Error("主题记录暂时写失败");});
    try {
      faux.setResponses([
        topicCall("record-again",{action:"record",topicId:topic.id}),
        context=>{
          expect(context.messages.at(-1)).toMatchObject({role:"toolResult",isError:true});
          return fauxAssistantMessage("这是你再问一次的回复。");
        },
      ]);
      await send(randomUUID(),topic.id);
      await waitForReply("这是你再问一次的回复。");
    } finally { writeFailure.mockRestore(); }
    faux.setResponses([fauxAssistantMessage("这是另一个主题的回复。")]);
    await send(randomUUID(),another);
    await waitForReply("这是另一个主题的回复。");

    const before=readFileSync(file,"utf8");
    const failure=vi.spyOn(MintBotTopics.prototype,"references").mockImplementationOnce(()=>{throw new Error("主题视图暂时读失败");});
    try { await expect(ipc("topic",{topicId:topic.id,historyLimit:80})).rejects.toThrow("主题视图暂时读失败"); }
    finally { failure.mockRestore(); }
    const main=await ipc("view") as MintBotView;
    expect(main.messages.filter(row=>row.text==="继续").map(row=>row.replyTopic?.id)).toEqual([topic.id,topic.id,another]);
    const result=await ipc("topic",{topicId:topic.id,historyLimit:80}) as MintBotTopicView;
    expect(result.topic).toMatchObject({state:"completed",updatedAt:topic.updatedAt});
    expect(result.messages.map(row=>row.text)).toEqual(["把接口选型这件事整理一下。",oldAnswer,"继续",first,"继续","这是你再问一次的回复。"]);
    expect((await ipc("topic",{topicId:another,historyLimit:80}) as MintBotTopicView).messages.map(row=>row.text))
      .toEqual(["继续","这是另一个主题的回复。"]);
    expect(readFileSync(file,"utf8")).toBe(before);
  } finally {
    await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});

it("keeps obsolete report updates out of a topic after the requirement changes", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-topic-report-version-"));
  const release=gate();
  let claimed=false;
  try {
    const {ipc,faux,inputs,ledger}=await openTopicFixture(home);
    const topicId=randomUUID(), requestId=randomUUID(), taskId=randomUUID();
    inputs.topics.record(topicId,{id:"initial",title:"核对导出格式",summary:"等待核对"},[{kind:"request",ref:requestId}]);
    inputs.accept({id:requestId,text:"帮我核对导出格式。",topicId,files:[]});
    inputs.claimNext();inputs.finish(requestId,"done");
    // Resolve the topic from the original request even without a separate task link.
    const run={id:taskId,runId:taskId,revision:1,kind:"research" as const,title:"导出格式",instruction:"核对两种格式",requestId,state:"running" as const};
    ledger.record(run);
    faux.setResponses([
      topicCall("old-progress",{action:"record",topicId,state:"completed",summary:"旧版核对已经完成"}),
      async ()=>{claimed=true;await release.ready;return fauxAssistantMessage("旧版核对答复。");},
    ]);
    ledger.transition({runId:taskId,state:"result",result:"旧版工作已结束"},1);
    await ipc("refresh-tasks");
    await vi.waitFor(()=>expect(claimed).toBe(true),{timeout:2500});
    expect((await ipc("topics") as MintBotTopicSummary[])[0]).toMatchObject({state:"running",summary:"等待核对"});
    const revised={...run,runId:randomUUID(),revision:2,instruction:"现在只核对 CSV"};
    ledger.record(revised);
    inputs.topics.record(topicId,{id:"revise",state:"running",summary:"已改为核对 CSV"},[]);
    release.release();
    await vi.waitFor(async()=>expect((await ipc("view") as MintBotView).busy).toBe(false));
    expect((await ipc("topics") as MintBotTopicSummary[])[0]).toMatchObject({state:"running",summary:"已改为核对 CSV"});
    expect((await ipc("topic",{topicId,historyLimit:80}) as MintBotTopicView).messages.some(row=>row.text==="旧版核对答复。")).toBe(false);

    faux.setResponses([
      topicCall("new-progress",{action:"record",topicId,state:"completed",summary:"已核对 CSV"}),
      fauxAssistantMessage("CSV 的实际导出已经核对。"),
    ]);
    ledger.transition({runId:revised.runId,state:"result",result:"新版 CSV 验证结果"},1);
    await ipc("refresh-tasks");
    await vi.waitFor(async()=>{
      const detail=await ipc("topic",{topicId,historyLimit:80}) as MintBotTopicView;
      expect(detail.topic).toMatchObject({state:"completed",summary:"已核对 CSV"});
      expect(detail.messages.filter(row=>row.role==="assistant").map(row=>row.text)).toEqual(["CSV 的实际导出已经核对。"]);
    });
  } finally {
    release.release();await fixture.pause?.(true);fixture.pause=undefined;fixture.handlers.clear();vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});
  }
});

it("settles an explicit emoji action without a chat bubble and reopens it on the original message after compaction", async () => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-reaction-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  try {
    const {registerMintBot}=await import("./mintbot-service");
    const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux=fauxProvider({provider:"mibo-emoji-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({allowNetwork:false});
    fixture.models=runtime;
    fixture.model=faux.getModel();
    registerMintBot({getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0],
      {} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
    const owner=Object.assign(new EventEmitter(),{id:1,webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false})});
    const frame={};
    const ipc=(name:string,...args:unknown[])=>fixture.handlers.get("mintbot:"+name)!({sender:{id:2,owner,mainFrame:frame},senderFrame:frame},...args);
    const text="给这条只回一个表情";
    const first=randomUUID(), second=randomUUID();
    let requests = 0;
    faux.setResponses([
      context=>{
        requests++;
        expect(getCurrentTools(context.messages).some(tool=>tool.name==="react_to_message")).toBe(true);
        expect(getSystemMessageText(getCurrentSystemMessage(context.messages)!)).toContain("当一个表情就能接住这句话时");
        return fauxAssistantMessage(fauxToolCall("react_to_message",{emoji:"👩‍💻"},{id:"emoji"}),{stopReason:"toolUse"});
      },
      context=>{
        requests++;
        expect(JSON.stringify(context.messages)).not.toContain(mintBotReactionType);
        return fauxAssistantMessage("😄");
      },
    ]);
    await ipc("open",undefined);
    await ipc("send",{text,requestId:first});
    await vi.waitFor(async()=>{
      const view=await ipc("view") as MintBotView;
      expect(view.busy).toBe(false);
      expect(view.replyCount).toBe(0);
      expect(view.messages).toEqual([expect.objectContaining({ref:"initial:input/"+first,reaction:"👩‍💻",role:"user"})]);
    });
    expect(requests).toBe(1);
    await ipc("send",{text,requestId:second});
    await vi.waitFor(async()=>{
      const view=await ipc("view") as MintBotView;
      expect(view.busy).toBe(false);
      expect(view.messages.map(row=>[row.role,row.reaction])).toEqual([["user","👩‍💻"],["user",undefined],["assistant",undefined]]);
      expect(view.messages.at(-1)?.text).toBe("😄");
    });
    expect(requests).toBe(2);
    const directory=path.join(home,"mintbot");
    const file=path.join(directory,"conversation.jsonl");
    const manager=SessionManager.open(file,directory);
    expect(manager.getBranch().flatMap(entry=>readMintBotReaction(entry) ?? [])).toEqual([{requestId:first,emoji:"👩‍💻"}]);
    const retained=manager.getBranch().filter(e=>e.type==="message" && e.message.role==="user").at(-1)!;
    manager.appendCompaction("早期对话摘要",retained.id,1000);
    const inputs=new MintBotInputs(directory), ledger=new MintBotHandoff(path.join(directory,"tasks.json"),()=>{});
    const reopened=new MintBotTimeline(file,directory,"initial",inputs,ledger);
    expect((await reopened.page()).messages).toMatchObject([{requestId:first,reaction:"👩‍💻"},{requestId:second},{text:"😄"}]);
    const cleared=new MintBotTimeline(file,directory,"next",new MintBotInputs(directory,"next"),ledger);
    expect((await cleared.page()).messages.every(message=>message.reaction===undefined)).toBe(true);
  } finally {
    await fixture.pause?.(true);
    fixture.handlers.clear();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});

it("uses saved role edits on the next turn of the same chat and exposes the direct private memory writer", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mibo-role-host-"));
  vi.stubEnv("EASYMINT_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home, "runtime"));
  const { registerMintBot } = await import("./mintbot-service");
  const store = { getSettings: () => ({ memory: { enabled: true, background: false } }), getProjects: () => [],
    getDataDir: () => home } as unknown as Parameters<typeof registerMintBot>[0];
  const memory = new MemoryService(store, { busy: () => false, getBackend: async () => { throw new Error("Unexpected model request"); } });
  try {
    await memory.initialize();
    const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(home, "auth.json"), allowModelNetwork: false });
    const faux = fauxProvider({ provider: "mibo-role-fixture", models: [{ id: "local", contextWindow: 64000, maxTokens: 800 }], tokensPerSecond: 0 });
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({ allowNetwork: false });
    fixture.models = runtime;
    fixture.model = faux.getModel();
    registerMintBot(store, {} as Parameters<typeof registerMintBot>[1], { list: () => [], get: () => undefined } as unknown as Parameters<typeof registerMintBot>[2],
      { memory } as Parameters<typeof registerMintBot>[3], "http://localhost:5173", "/preload");
    const owner = Object.assign(new EventEmitter(), { id: 1, webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false }) });
    const frame = {};
    const ipc = (name: string, ...args: unknown[]) => fixture.handlers.get("mintbot:" + name)!({ sender: { id: 2, owner, mainFrame: frame }, senderFrame: frame }, ...args);
    const view = async () => await ipc("view", 10) as MintBotView;
    const save = async (personality: string, rules: string) => {
      const { revision } = await ipc("role-settings") as MintBotRoleSnapshot;
      await ipc("save-role-settings", { role: { personality, rules }, revision });
    };
    const send = async (text: string, reply: string) => {
      const { generation, sequence } = await view();
      expect(await ipc("send", { text, boundary: { generation, sequence } })).toBe("accepted");
      await vi.waitFor(async () => expect((await view()).messages.some(message => message.text === reply)).toBe(true));
    };
    const prompts: string[] = [];
    const quote = "请记住：我喜欢图注带日期。";
    faux.setResponses([context => {
      prompts.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
      expect(getCurrentTools(context.messages).map(tool => tool.name)).toEqual(expect.arrayContaining(["memory", "write_memory"]));
      return fauxAssistantMessage(fauxToolCall("write_memory", { text: "图注带日期。", quote }, { id: "write-fixture" }), { stopReason: "toolUse" });
    }, () => fauxAssistantMessage("第一轮已写入"), context => {
      prompts.push(getSystemMessageText(getCurrentSystemMessage(context.messages)!));
      expect(JSON.stringify(context.messages)).toContain("第一轮已写入");
      return fauxAssistantMessage("第二轮完成");
    }]);
    await ipc("open", undefined);
    await save("ROLE_FIRST", "RULE_FIRST");
    await send("临时调试目录不用记住。" + quote, "第一轮已写入");
    expect(memory.readDocument("bot").content).toContain("图注带日期。");
    expect(memory.readDocument("bot").content).not.toContain("临时调试目录");
    expect(memory.readDocument("global").content).not.toContain("图注带日期。");
    await save("ROLE_SECOND", "");
    await send("我们继续。", "第二轮完成");
    expect(prompts[0]).toContain("ROLE_FIRST");
    expect(prompts[0]).toContain("RULE_FIRST");
    expect(prompts[1]).toContain("ROLE_SECOND");
    expect(prompts[1]).not.toMatch(/ROLE_FIRST|RULE_FIRST/u);

    const withheld = "请记住：图注用斜体";
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("write_memory",{text:"图注用斜体。",quote:withheld},{id:"withheld-memory"}),{stopReason:"toolUse"}),
      context=>{
        expect(context.messages.at(-1)).toMatchObject({role:"toolResult",toolCallId:"withheld-memory",isError:true});
        return fauxAssistantMessage("这条先不记。");
      },
    ]);
    await send("这条先不要记住，" + withheld + "。", "这条先不记。");
    expect(memory.readDocument("bot").content).not.toContain("图注用斜体");
  } finally {
    await fixture.pause?.(true);
    fixture.handlers.clear();
    await memory.close();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

it("durably accepts real foreground work while Pi waits for a late summary and starts it only after release", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "mintbot-compaction-host-"));
  vi.stubEnv("EASYMINT_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(home,"runtime"));
  const directory = path.join(home, "mintbot");
  mkdirSync(directory);
  const file = path.join(directory,"conversation.jsonl");
  const summaryStarted = gate(), lateSummary = gate();
  try {
    const runtime = await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux = fauxProvider({provider:"mintbot-host-fixture",models:[{id:"local",contextWindow:16000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);
    await runtime.refresh({allowNetwork:false});
    fixture.models = runtime;
    fixture.model = faux.getModel();
    const manager = SessionManager.create(directory,directory);
    manager.setSessionFile(file);
    for (let index = 0; index < 55; index++) {
      const requestId = randomUUID();
      manager.appendCustomEntry("mintbot-input",requestId);
      manager.appendMessage({role:"user",content:"fixture past question " + index,timestamp:Date.now()});
      manager.appendMessage(fauxAssistantMessage("fixture past answer " + index));
      manager.appendCustomEntry("mintbot-input-end",requestId);
    }
    const leaf = [...manager.buildSessionProjection().entries].reverse().find(entry => entry.messages.length > 0)?.sourceEntry.id;
    manager.appendCustomEntry("mintbot-budget",{model:fixture.model!.provider+"/"+fixture.model!.id,window:16000,projectedLeaf:leaf,tokens:14000});
    let summarySignal: AbortSignal | undefined, foregroundRequest = "";
    faux.setResponses([async (_context, options) => {
      summarySignal = options?.signal;
      summaryStarted.release();
      await lateSummary.ready;
      return fauxAssistantMessage("LATE_SUMMARY_MUST_NOT_COMMIT");
    }, context => {
      foregroundRequest = JSON.stringify(context.messages);
      return fauxAssistantMessage("FOREGROUND_AFTER_WRITER_RELEASE");
    }]);
    vi.useFakeTimers();
    const {registerMintBot} = await import("./mintbot-service");
    const store = {getSettings:()=>({}),getProjects:()=>[]} as unknown as Parameters<typeof registerMintBot>[0];
    registerMintBot(store, {} as Parameters<typeof registerMintBot>[1], {list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
    const owner = Object.assign(new EventEmitter(),{id:1,webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false})});
    const frame = {};
    const ipc = (name: string, ...args: unknown[]) => fixture.handlers.get("mintbot:"+name)!({sender:{id:2,owner,mainFrame:frame},senderFrame:frame}, ...args);
    await ipc("open",undefined);
    await vi.advanceTimersByTimeAsync(180_000);
    await summaryStarted.ready;
    const ledger = new MintBotHandoff(path.join(directory,"tasks.json"),()=>{});
    const report = (body:string) => {
      const id = randomUUID();
      ledger.record({id,runId:id,agentId:id,revision:1,kind:"research",researchScope:"public",state:"running",title:"测试报告",instruction:"查资料"});
      ledger.transition({runId:id,state:"result",result:body},1);
      seedLegacyPublication(path.join(directory,"tasks.json"),id,body);
    };
    report("FIRST_VISIBLE_REPORT");
    await ipc("refresh-tasks");
    await vi.waitFor(() => expect(ledger.notices().length).toBe(1));
    const visible = await ipc("view",5) as MintBotView;
    expect(visible.messages.filter(message=>message.text==="FIRST_VISIBLE_REPORT")).toHaveLength(1);
    const user = "第一份报告请给我第二点";
    expect(await ipc("send",{text:user,boundary:{generation:visible.generation,sequence:visible.sequence,replyToNotice:ledger.notices()[0]!.id}})).toBe("accepted");
    expect(summarySignal?.aborted).toBe(true);
    expect(faux.state.callCount).toBe(1);
    report("LATER_REPORT_AFTER_ACCEPTANCE");
    await ipc("refresh-tasks");
    const queued = await ipc("view",5) as MintBotView;
    expect(queued.messages.some(message => message.text === user)).toBe(true);
    expect(queued.busy).toBe(true);
    expect(queued.turnId).toBeUndefined();
    lateSummary.release();
    await vi.waitFor(() => expect(faux.state.callCount).toBe(2));
    await vi.waitFor(async () => {
      const view = await ipc("view",5) as MintBotView;
      expect(view.messages.some(message => message.text === "FOREGROUND_AFTER_WRITER_RELEASE")).toBe(true);
      expect(view.messages.filter(message=>message.text==="LATER_REPORT_AFTER_ACCEPTANCE")).toHaveLength(1);
    });
    expect(foregroundRequest.match(/FIRST_VISIBLE_REPORT/gu)).toHaveLength(1);
    expect(foregroundRequest.indexOf("FIRST_VISIBLE_REPORT")).toBeLessThan(foregroundRequest.indexOf(user));
    expect(foregroundRequest).not.toMatch(/LATE_SUMMARY_MUST_NOT_COMMIT|LATER_REPORT_AFTER_ACCEPTANCE/u);
    expect(faux.state.callCount).toBe(2);
    expect(SessionManager.open(file,directory).getBranch().some(entry => entry.type === "compaction")).toBe(false);
  } finally {
    lateSummary.release();
    await fixture.pause?.(true);
    fixture.handlers.clear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(home,{recursive:true,force:true});
  }
});

it.each([false, true])("finishes a promised device recheck in the original MiBo journal (separate revisions: %s)", async revised => {
  const home=mkdtempSync(path.join(os.tmpdir(),"mibo-main-event-"));
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const {registerMintBot}=await import("./mintbot-service");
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
    const owner=Object.assign(new EventEmitter(),{id:1,webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false})});
    const frame={};
    const ipc=(name:string,...args:unknown[])=>fixture.handlers.get("mintbot:"+name)!({sender:{id:2,owner,mainFrame:frame},senderFrame:frame},...args);
    await ipc("open",undefined);
    const ledger=new MintBotHandoff(path.join(directory,"tasks.json"),()=>{});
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
    faux.setResponses([
      tool("project_session_read",query,"baseline"),
      tool("wait_for_task_reports",{taskIds:tasks,when:"results",instruction:"文件结束后，再查 B 的会话列表并比较。",
        evidenceRequired:"reports",recheckRef:"baseline"},"wait"),
      fauxAssistantMessage("我会在文件检查结束后再核对列表。"),
      async()=>{otherStarted.release();await releaseOther.ready;return fauxAssistantMessage("B 的另一条答复。");},
      context=>{
        const names = getCurrentTools(context.messages).map(t=>t.name);
        expect(names).toContain("project_session_read");
        if (revised) expect(names).not.toContain("send_to_project_session");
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
    const entries=SessionManager.open(path.join(directory,"conversation.jsonl"),directory).getBranch();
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
  const directory=path.join(home,"mintbot"),file=path.join(directory,"conversation.jsonl");
  mkdirSync(directory,{recursive:true});
  const ledger=new MintBotHandoff(path.join(directory,"tasks.json"),()=>{});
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

    const {registerMintBot}=await import("./mintbot-service");
    const store={getSettings:()=>({})} as unknown as Parameters<typeof registerMintBot>[0];
    fixture.model=undefined;
    registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
    const owner=Object.assign(new EventEmitter(),{id:1,webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false})});
    const frame={};
    const ipc=(name:string,...args:unknown[])=>fixture.handlers.get("mintbot:"+name)!({sender:{id:2,owner,mainFrame:frame},senderFrame:frame},...args);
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
  const file=path.join(directory,"conversation.jsonl");
  const signal=new AbortController().signal;
  const {botSessionFactory}=await import("./mintbot-session");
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
          JSON.stringify({items:[{sequence:1,text:oldReport}]}),false,{generation:"initial",first:1,through:1,privateProjects:["other"]});
      }
      if(i===64) manager.appendCustomMessageEntry("easymint_memory",previousMemory,false);
      manager.appendMessage(fauxAssistantMessage("fixture answer "+i+" "+"completed ".repeat(26)));
      manager.appendCustomEntry("mintbot-input-end",requestId);
    }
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
    const open=botSessionFactory({base:home,generation:"initial",active:()=>true,cycle:()=>0},store,directory,file,
      ()=>({name:"MiBo",style:"maid"}),()=>true);
    const task=await open({systemPrompt:"Local context fixture",file,customTools:[],
      memoryReference:async()=>undefined,canUseMemory:()=>true,foregroundPolicy:{signal,cutoff:1,eventId:id}});
    try{
      beginMintBotEvent(task.sessionManager,id);
      await task.sendCustomMessage({customType:"mintbot-task-event",content:eventMarker,display:false,details:{eventId:id}},{triggerTurn:true});
    }finally{task.dispose();}
    expect(observed[0]).toContain(eventMarker);
    expect(observed[0]).not.toContain(previousMemory);
    expect(observed[0]).not.toContain(legacyNotice);

    const maintenance=await open({systemPrompt:"Local summary fixture",file,customTools:[],foregroundPolicy:{signal,maintenance:true,cutoff:1}});
    try{await maintenance.compact();}finally{maintenance.dispose();}
    expect(observed[1]).toContain("fixture request");
    expect(observed[1]).not.toContain(pastMemory);
    expect(observed[1]).not.toContain(oldReport);
    expect(observed[1]).not.toContain(legacyNotice);
    expect(observed[1]).not.toContain(eventMarker);

    const normal=await open({systemPrompt:"Local ordinary fixture",file,customTools:[],foregroundPolicy:{signal,cutoff:1}});
    try{await normal.prompt("A separate new question");}finally{normal.dispose();}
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
      import("./mintbot-service"),import("./project-directory"),import("./mintbot-history-mcp"),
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
    const owner=Object.assign(new EventEmitter(),{id:1,webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false})});
    const frame={};
    const ipc=(name:string,...args:unknown[])=>fixture.handlers.get("mintbot:"+name)!({sender:{id:2,owner,mainFrame:frame},senderFrame:frame},...args);
    await ipc("open",undefined);
    const ledger=new MintBotHandoff(path.join(directory,"tasks.json"),()=>{});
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
    const {registerMintBot}=await import("./mintbot-service");
    const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
    const faux=fauxProvider({provider:"mibo-create-fixture",models:[{id:"local",contextWindow:64000,maxTokens:800}],tokensPerSecond:0});
    runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
    fixture.models=runtime;fixture.model=faux.getModel();
    registerMintBot({getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0],
      {} as Parameters<typeof registerMintBot>[1],{list:()=>[project],get:()=>project} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload",{
        projectHistory:{read:vi.fn()},projectSessions:{create,send},
      });
    const owner=Object.assign(new EventEmitter(),{id:1,webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false})});
    const frame={};
    const ipc=(name:string,...args:unknown[])=>fixture.handlers.get("mintbot:"+name)!({sender:{id:2,owner,mainFrame:frame},senderFrame:frame},...args);
    await ipc("open",undefined);
    const liveViews:MintBotView[]=[];
    fixture.onChange=()=>{void Promise.resolve(ipc("view") as Promise<MintBotView>).then(view=>liveViews.push(view));};
    faux.setResponses([
      context=>{
        const tools=getCurrentTools(context.messages);
        expect(tools.some(tool=>tool.name==="create_project_session")).toBe(true);
        expect(JSON.stringify(tools)).not.toMatch(/replyOnAccept|presentFinal/u);
        return fauxAssistantMessage([{type:"text",text:opening},fauxToolCall("create_project_session",{
          projectId:project.id,title:"天气查询",instruction:"查天气",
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
    const {currentBotDirectory}=await import("./mintbot-generation");
    const journal = path.join(currentBotDirectory(path.join(home,"mintbot")),"conversation.jsonl");
    const manager = SessionManager.open(journal);
    expect(manager.getCwd()).toBe(path.join(home,"mintbot"));
    const entries=manager.getBranch();
    expect(entries.find(e=>e.type==="message" && e.message.role==="assistant" && JSON.stringify(e.message.content).includes(reply))).toBeTruthy();
    expect(entries.some(e=>e.type==="custom_message" && e.customType==="mintbot-ack")).toBe(false);
    const directory=path.dirname(journal);
    const reopened=new MintBotTimeline(journal,directory,"initial",new MintBotInputs(path.join(home,"mintbot")),new MintBotHandoff(path.join(directory,"tasks.json"),()=>{}));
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
    const {registerMintBot}=await import("./mintbot-service");
    const store={getSettings:()=>({}),getDataDir:()=>home} as unknown as Parameters<typeof registerMintBot>[0];
    registerMintBot(store,{} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
      {} as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload");
    const owner=Object.assign(new EventEmitter(),{id:1,webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false})});
    const frame={};
    const ipc=(name:string,...args:unknown[])=>fixture.handlers.get("mintbot:"+name)!({sender:{id:2,owner,mainFrame:frame},senderFrame:frame},...args);
    await ipc("open",undefined);
    const ledger=new MintBotHandoff(path.join(directory,"tasks.json"),()=>{});
    const worker=(id:string,title:string)=>ledger.record({id,runId:id,revision:1,state:"running",kind:"research",title,instruction:title});
    const current=randomUUID(), pending=randomUUID();
    worker(current,"第一项核对");
    faux.setResponses([
      async()=>{ entered.release();await release.ready;return fauxAssistantMessage("先回答你刚才的另一个问题。"); },
      context=>{
        expect(JSON.stringify(context.messages)).toContain("先回答你刚才的另一个问题。");
        expect(JSON.stringify(context.messages)).toContain("执行端原始结论");
        expect(getCurrentTools(context.messages).some(tool=>tool.name==="react_to_message")).toBe(false);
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

    worker(pending,"第二项核对");
    ledger.transition({runId:pending,state:"result",result:"另一份已取得的终稿"},1);
    const interrupted=ledger.claimMainEvent()!;
    expect(interrupted.taskId).toBe(pending);
    ledger.interruptMainEvent(interrupted.id,"旧回合缺少处置");
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{taskId:pending,deliverInReply:true},{id:"read-result"}),{stopReason:"toolUse"}),
      context=>{
        const output=context.messages.at(-1);
        if (output?.role!=="toolResult") throw new Error("Expected a task read receipt");
        const body=output.content.find(block=>block.type==="text");
        expect(body && JSON.parse(body.text)).toMatchObject({
          delivery:{state:"interrupted"},result:"另一份已取得的终稿",
        });
        return fauxAssistantMessage("第二项结果已核对，可以照此继续。");
      },
    ]);
    await ipc("send",{text:"把第二项的结果告诉我。"});
    await vi.waitFor(()=>expect(ledger.deliveryReceipts([pending],Infinity).get(pending)).toMatchObject({
      state:"published",replyEntryId:expect.any(String),
    }),{timeout:5000});
    expect(ledger.hasUnpublishedFinal(pending)).toBe(false);
    expect(ledger.publishPending()).toBe(0);
    expect(ledger.notices()).toHaveLength(1);
    expect((await ipc("view") as MintBotView).messages.filter(message=>message.text==="第二项结果已核对，可以照此继续。")).toHaveLength(1);

    const receipt=ledger.deliveryReceipts([pending],Infinity).get(pending)!;
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("read_mintbot_tasks",{taskId:pending},{id:"check-delivery"}),{stopReason:"toolUse"}),
      context=>{
        const output=context.messages.at(-1);
        if(output?.role!=="toolResult") throw new Error("Expected a delivery status");
        const body=output.content.find(block=>block.type==="text");
        expect(body && JSON.parse(body.text)).toMatchObject({
          delivery:{state:"published",replyRef:"initial:pi/"+receipt.replyEntryId},pendingFinal:false,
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
