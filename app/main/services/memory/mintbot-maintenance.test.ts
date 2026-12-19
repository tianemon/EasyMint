import {maintenanceRuntime} from "../__fixtures__/mibo-memory-runtime";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {getCurrentTools} from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import {backgroundGrowth,type GrowthSource} from "../mibo-growth";
import {newCharacter} from "../../../shared/mibo-character";
import { interactionStore } from "../mibo-persona";
import { createMintBotMemoryTools } from "../mintbot-memory";
import { botSessionFile } from "../mintbot-generation";
import type { Store } from "../store";
import { readDocument, writeDocument } from "./document-store";
import { memoryFile } from "./markdown";
import type { MemoryBackend } from "./background";
import { MemoryService } from "./service";

const models = vi.hoisted(() => ({
  runtime: undefined as ModelRuntime | undefined,
  active: undefined as Model<Api> | undefined,
}));
vi.mock("../pi-init", () => ({ getModelRuntime: async () => models.runtime, getActiveModel: async () => models.active }));
vi.mock("electron", () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }));

const fixtures: { root: string; memory: MemoryService }[] = [];
afterEach(async () => {
  for (const { root, memory } of fixtures.splice(0)) {
    await memory.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

async function fixture(background = false, generation = randomUUID()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mintbot-markdown-memory-"));
  vi.stubEnv("EASYMINT_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "runtime"));
  const directory = path.join(root, "mintbot");
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "control.json"), JSON.stringify({ enabled: true, generation }));
  const file = botSessionFile(directory, generation);
  const journal = SessionManager.create(directory, path.dirname(file));
  journal.setSessionFile(file);
  let settings = { memory: { enabled: true, background } };
  const store = {
    getDataDir: () => root,
    getProjects: () => [{ id: "same-path", path: directory }],
    getSettings: () => settings,
    saveSettings: (value: typeof settings) => { settings = value; },
  } as unknown as Store;
  const complete = vi.fn<MemoryBackend["runtime"]["completeSimple"]>();
  const memory = new MemoryService(store, {
    owner:"mibo",
    busy: () => false,
    getBackend: async () => ({ model: { contextWindow: 100_000 } as Model<Api>, runtime:maintenanceRuntime(complete) }),
  });
  fixtures.push({ root, memory });
  await memory.initialize();
  memory.connectBotMaintenance({file,active:()=>true,model:()=>undefined});
  let readOnly = false;
  let usage: {tokens:number|null;contextWindow:number}|undefined = {tokens:1000,contextWindow:100_000};
  const context = () => ({ sessionId: journal.getSessionId(), projectPath: directory, entries: journal.getBranch(), usage, readOnly });
  const user = (text: string) => journal.appendMessage({ role: "user", content: text, timestamp: Date.now() });
  const finish = () => journal.appendMessage({ role: "assistant", stopReason: "stop", timestamp: Date.now(),
    content: [{ type: "text", text: "已确认。" }] } as AssistantMessage);
  const capture = async (text: string, queue = true,growth?:GrowthSource) => {
    user(text);
    finish();
    if (queue) await memory.capture(context(), file, true,growth);
  };
  const openTool = async (text: string, initialReadOnly = false) => {
    user(text);
    const [reader, writer] = await createMintBotMemoryTools(memory, context, { readOnly: initialReadOnly });
    const execute = (id: string, args: Record<string, unknown>, record = true) => {
      const tool = "mode" in args ? writer : reader;
      if (!tool) throw new Error("Fixture called an unregistered tool");
      if (record) journal.appendMessage({ role: "assistant", stopReason: "toolUse", timestamp: Date.now(),
        content: [{ type: "toolCall", id, name: tool.name, arguments: args }] } as AssistantMessage);
      return tool.execute(id, args, undefined, undefined, {} as never);
    };
    return { reader, writer, execute };
  };
  return { root, directory, file, generation, memory, context, capture, complete, store, openTool, finish,
    setReadOnly: (value: boolean) => { readOnly = value; }, setUsage: (value: typeof usage) => { usage = value; } };
}

it("collects into Bot Markdown, consults shared memory and yields to foreground chat", async () => {
  const f = await fixture(true, randomUUID());
  await f.capture("旧的普通问题。", false);
  await f.capture("从现在起我偏好先看简短结论。");
  f.memory.saveDocument("# MEMORY\n\n## 常驻约定\n\n- 全体会话共用的规定。\n", f.memory.readDocument().hash);
  f.complete.mockImplementation(async (_model, context) => {
    expect(JSON.stringify(context.messages)).toContain("先看简短结论");
    expect(JSON.stringify(context.messages)).toContain("全体会话共用的规定");
    return fauxAssistantMessage(fauxToolCall("edit_memory", { markdown: "- 用户偏好先看简短结论。" }),
      { stopReason: "toolUse" }) as AssistantMessage;
  });
  expect(f.memory.state().status.pending).toBe(1);
  const release = f.memory.holdForeground();
  await f.memory.pump(true);
  expect(f.complete).not.toHaveBeenCalled();
  release();
  await f.memory.pump(true);
  expect(f.complete).toHaveBeenCalledOnce();
  expect(f.memory.readDocument("bot").content).toContain("用户偏好先看简短结论");
  expect(f.memory.readDocument().content).not.toContain("用户偏好先看简短结论");
  expect(readDocument(memoryFile(f.root, "same-path"))).toBeNull();
  writeDocument(memoryFile(f.root, "same-path"), "# MEMORY\n\n- 项目私有约定。\n");
  const reference = f.memory.botReference(f.context().sessionId);
  expect(reference).toContain("全体会话共用的规定");
  expect(reference).not.toContain("用户偏好先看简短结论");
  expect(reference).not.toContain("项目私有约定");
  const {execute}=await f.openTool("我之前对工作答复有什么要求？");
  const lookup=await execute("find",{keyword:"简短"});
  expect(JSON.stringify(lookup.content)).toContain("用户偏好先看简短结论");
  expect(f.memory.readForAgent(f.context())).not.toContain("用户偏好先看简短结论");
});

it("drops queued Bot collection after a memory edit or conversation clear while confirmed memory stays available", async () => {
  const f = await fixture(true);
  f.memory.saveDocument("# MEMORY\n\n- 一条旧约定。\n", f.memory.readDocument("bot").hash, "bot");
  await f.capture("从现在起我偏好一条旧约定。");
  const { execute } = await f.openTool("请忘掉这条长期约定。");
  await execute("read", { keyword:"旧约定" });
  await execute("revoke", { mode:"replace",revision:f.memory.readDocument("bot").hash,before:"- 一条旧约定。",after:"" });
  f.finish();
  await f.memory.pump(true);
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.memory.state().status.pending).toBe(0);
  expect(f.memory.readDocument("bot").content).not.toContain("一条旧约定");

  f.memory.saveDocument("# MEMORY\n\n- 清空聊天后保留的专属约定。\n", f.memory.readDocument("bot").hash, "bot");
  await f.capture("以后请先给我结论。");
  expect(f.memory.state().status.pending).toBe(1);
  fs.writeFileSync(path.join(f.directory, "control.json"), JSON.stringify({ enabled: true, generation: randomUUID() }));
  await f.memory.pump(true);
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.memory.state().status.pending).toBe(0);
  expect(f.memory.readDocument("bot").content).toContain("清空聊天后保留的专属约定");
});

it("skips Bot collection when an obsolete control file is encountered", async () => {
  const f = await fixture(true);
  await f.capture("以后请先给我结论。");
  expect(f.memory.state().status.pending).toBe(1);
  fs.writeFileSync(path.join(f.directory, "control.json"), JSON.stringify({ enabled: true, generation: "initial" }));
  await f.memory.pump(true);
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.memory.state().status.pending).toBe(0);
});

it("lets one existing background pass reflect on multiple turns, independent of user memory and manual style",async()=>{
  const f=await fixture(true),s=interactionStore(f.directory);
  const initial=s.get();
  const manual={...newCharacter(),mode:"detailed" as const,enabled:true,growing:true,notes:{nature:"保留我的手动设定"},rapport:"别用套话"};
  s.save({revision:initial.revision,action:"save",settings:{...initial.settings,characters:{maid:manual}}});
  const source:GrowthSource={clientId:"manager",avatar:"maid",epoch:s.effective().epoch!};
  f.memory.connectBotGrowth(f.file,backgroundGrowth(s,scope=>scope.clientId==="manager"));
  const first="相处久了，我喜欢把还没起名的点子叫作没长出尾巴的彗星。";
  const second="我偶尔会画一条想象中的彗尾，给我们没有讲完的故事留白。";
  const notes="只有回顾时才需要的来历";
  const prompts:string[]=[];
  f.complete.mockImplementation(async(_model,context)=>{
    prompts.push(JSON.stringify(context));
    return fauxAssistantMessage(fauxToolCall("update_personality",prompts.length===1?{portrait:first,notes}:{edits:[{field:"portrait",before:first,after:second}]}),
      {stopReason:"toolUse"}) as AssistantMessage;
  });
  await f.capture("我们把这个想法先搁在窗边，等它发芽。",true,source);
  await f.capture("上次窗边那个小东西还没有名字呢。",true,source);
  await f.memory.pump(true);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("窗边那个小东西");
  expect(prompts[0]).toContain("等它发芽");
  expect(prompts[0]).toContain("update_personality");
  expect(prompts[0]).not.toMatch(/nuance|interactionHabits|常用三项/u);
  expect(s.effective().character).toContain(first);
  expect(s.effective().character).not.toContain(notes);
  expect(s.get().settings.characters?.maid).toMatchObject({...manual,growthText:first,growthNotes:notes});
  await f.capture("我现在更喜欢留一点没说完的。",true,source);
  await f.memory.pump(true);
  expect(prompts[1]).toContain(first);expect(prompts[1]).toContain(notes);
  expect(s.effective().character).toContain(second);
  expect(s.effective().character).not.toContain(first);
  expect(f.memory.readDocument("bot").content).not.toContain("彗");
  expect(f.memory.readDocument().content).not.toContain(notes);
});

it("never turns old corrections, unowned batches, paused or revoked sources into growth",async()=>{
  const f=await fixture(true),s=interactionStore(f.directory);
  const current={...newCharacter(),mode:"detailed" as const,enabled:true,growing:true};
  const edit=(growing:boolean)=>{
    const {revision,settings}=s.get();
    s.save({revision,action:"save",settings:{...settings,characters:{maid:{...current,growing}}}});
  };
  edit(true);
  let allowed=true;
  const source=():GrowthSource=>({clientId:"manager",avatar:"maid",epoch:s.effective().epoch!});
  f.memory.connectBotGrowth(f.file,backgroundGrowth(s,()=>allowed));
  const sent:boolean[]=[];
  f.complete.mockImplementation(async(_model,context)=>{
    const offered=getCurrentTools(context.messages).some(t=>t.name==="update_personality");
    sent.push(offered);
    if(!offered)return fauxAssistantMessage("没有可更新的形象");
    return fauxAssistantMessage(fauxToolCall("update_personality",{portrait:"不应落盘"}),{stopReason:"toolUse"}) as AssistantMessage;
  });
  await f.capture("以后先说结论");await f.capture("你先说结论");
  await f.memory.pump(true);
  expect(s.get().settings.characters?.maid?.growthText).toBeUndefined();
  await f.capture("旧授权里的对话。",true,source());
  edit(false);edit(true);
  await f.memory.pump(true);
  await f.capture("这轮以后设备被撤销。",true,source());
  allowed=false;
  await f.memory.pump(true);
  expect(sent).toEqual([false,false,false]);
  expect(s.effective().character).not.toContain("不应落盘");
  allowed=true;
  f.complete.mockImplementationOnce(async()=>{
    edit(false);
    return fauxAssistantMessage(fauxToolCall("update_personality",{portrait:"迟到的人格"}),{stopReason:"toolUse"}) as AssistantMessage;
  });
  await f.capture("整理时暂停。",true,source());
  await f.memory.pump(true);
  expect(s.get().settings.characters!.maid?.growthText).toBeUndefined();
  expect(f.memory.state().status.pending).toBe(0);
}, 15_000);
