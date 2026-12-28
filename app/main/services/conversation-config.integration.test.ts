import { getPromptDefaults } from "./system-prompt-manager";
const DEFAULT_MAIN_CHAT = getPromptDefaults().main;
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModelRuntime, type AgentSession } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemPrompt, type Context } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { DOMAIN_GUIDANCE_MODE_ID, UI_DESIGN_MODE_ID } from "../../shared/collaboration";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./pi-init", async original => ({ ...await original<object>(), getModelRuntime: vi.fn() }));
let root: string;
let session: AgentSession | undefined;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "em-conversation-config-"));
  vi.stubEnv("EASYMINT_HOME", root);
  vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "agent"));
  vi.resetModules();
});
afterEach(async () => {
  if (session) await (await import("./pi-session")).disposePiSession(session);
  session = undefined;
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("reads defaults without writing and preserves a legacy selected prompt through configuration saves", async () => {
  const manager = await import("./system-prompt-manager");
  expect(manager.getConversationConfig().main).toMatchObject({ nickname: "Mint", avatar: "", personality: DEFAULT_MAIN_CHAT.personality });
  expect(manager.getConversationConfig().main.personality).toContain("主对话助手");
  expect(manager.getConversationConfig().main.rules).not.toContain("<identity>");
  expect(manager.getConversationConfig().main.personality).toContain("简单问题用短段落");
  expect((await import("./agent-context-rules")).getAgentDeliveryRules()).toContain("用用户的语言沟通");
  expect(manager.getConversationConfig().main.rules).not.toContain("简单问题用短段落");
  expect(manager.getConversationConfig().main.rules).not.toContain("与用户交互时使用用户所用的语言");
  expect(manager.getConversationConfig().main.rules).toBe("");
  expect((await import("./agent-context-rules")).getAgentDeliveryRules()).toContain("授权");
  expect(fs.existsSync(path.join(root, "system-prompts-v2.json"))).toBe(false);
  fs.writeFileSync(path.join(root, "system-prompts.json"), JSON.stringify({ prompts: [{ id: "custom", content: "LEGACY_BASE" }], defaultPromptId: "custom" }));
  manager.saveMainChat({ ...DEFAULT_MAIN_CHAT, nickname: "Mori", personality: "PERSONALITY", rules: "USER_RULES" });
  expect(JSON.parse(fs.readFileSync(path.join(root, "system-prompts-v2.json"), "utf8")).legacyPrompts[0].content).toBe("LEGACY_BASE");
  expect(manager.conversationPromptBlocks([])["助手昵称"]).toBe("Mori");
  expect(manager.conversationPromptBlocks([])["人格"]).toBe("PERSONALITY");
  expect(manager.conversationPromptBlocks([])["用户规则"]).toBe("USER_RULES");
  manager.restoreMainChat();
  const restored = JSON.parse(fs.readFileSync(path.join(root, "system-prompts-v2.json"), "utf8"));
  expect(restored.version).toBe(2);
  expect(restored.main.rules).toBeUndefined();
  expect(manager.getConversationConfig().main.rules).not.toBe("LEGACY_BASE");
  expect(JSON.parse(fs.readFileSync(path.join(root, "system-prompts-v2.json"), "utf8")).legacyPrompts[0].content).toBe("LEGACY_BASE");
  expect(() => manager.saveMainChat({ ...DEFAULT_MAIN_CHAT, avatar: "data:image/svg+xml;base64,PHN2Zz4=" })).toThrow();
});

it("saves custom and built-in modes, keeps explicit empty selections, and restores only the requested default", async () => {
  const manager = await import("./system-prompt-manager");
  const ui = manager.getConversationConfig().modes.find(mode => mode.id === UI_DESIGN_MODE_ID)!;
  manager.saveCollaborationMode({ ...ui, prompt: "CUSTOM_UI", defaultEnabled: true });
  const saved = manager.saveCollaborationMode({ name: "Brand", scenario: "When applying our brand", prompt: "BRAND_RULES", defaultEnabled: true });
  const custom = saved.modes.find(mode => !mode.builtin)!;
  expect(manager.conversationPromptBlocks([UI_DESIGN_MODE_ID, custom.id])["协作模式"]).toContain("CUSTOM_UI");
  expect(manager.conversationPromptBlocks([UI_DESIGN_MODE_ID, custom.id])["协作模式"]).toContain("BRAND_RULES");
  expect(manager.conversationPromptBlocks([])["协作模式"]).toBe("标准");
  manager.restoreCollaborationMode(UI_DESIGN_MODE_ID);
  expect(manager.getConversationConfig().modes.find(mode => mode.id === custom.id)?.prompt).toBe("BRAND_RULES");
  expect(() => manager.deleteCollaborationMode(UI_DESIGN_MODE_ID)).toThrow();
  manager.deleteCollaborationMode(custom.id);
  expect(manager.getConversationConfig().modes.some(mode => mode.id === custom.id)).toBe(false);
});

it("persists only edited overrides so untouched defaults follow a new baseline", async () => {
  const manager = await import("./system-prompt-manager");
  const ui = manager.getConversationConfig().modes.find(mode => mode.id === UI_DESIGN_MODE_ID)!;
  manager.saveCollaborationMode({ ...ui, defaultEnabled: true });
  const stored = JSON.parse(fs.readFileSync(path.join(root, "system-prompts-v2.json"), "utf8"));
  expect(stored.main.rules).toBeUndefined();
  expect(stored.modes).toEqual([{ id: UI_DESIGN_MODE_ID, defaultEnabled: true }]);
  expect(manager.getConversationConfig().main.rules).toBe(manager.getPromptDefaults().main.rules);
});

it("does not seed design resources for a readonly active session", async () => {
  const { AgentService } = await import("./agent-service");
  const { Store } = await import("./store");
  const { writeCache } = await import("./session-cache");
  const seed = await import("./designer-seed");
  const seeded = vi.spyOn(seed, "ensureDesignerTemplates");
  const service = new AgentService(new Store(root));
  const internals = service as unknown as { activeChats: Map<string, unknown>; rebindToCurrentProvider(): Promise<void>; launchPrompt(): void };
  internals.activeChats.set("chat-test", { chatId: "chat-test", sessionId: "mode-session", projectPath: root, session: { isStreaming: false }, eventBuffer: [] });
  vi.spyOn(internals, "rebindToCurrentProvider").mockResolvedValue();
  vi.spyOn(internals, "launchPrompt").mockImplementation(() => {});
  writeCache("mode-session", { permissionMode: "readonly", collaborationModeIds: [UI_DESIGN_MODE_ID], collaborationModesLocked: true });
  await service.sendMessage(root, "review UI", "mode-session", "readonly", {} as never, undefined, false, undefined, undefined, undefined, undefined, [UI_DESIGN_MODE_ID]);
  expect(seeded).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(root, ".easymint", "templates"))).toBe(false);
  writeCache("mode-session", { permissionMode: "standard" });
  await service.sendMessage(root, "build UI", "mode-session", "standard", {} as never, undefined, false, undefined, undefined, undefined, undefined, [UI_DESIGN_MODE_ID]);
  expect(seeded).toHaveBeenCalledOnce();
  expect(fs.existsSync(path.join(root, ".easymint", "templates"))).toBe(false);
  vi.restoreAllMocks();
});

it("keeps the main profile and archived execution overrides out of worker prompts", async () => {
  const manager = await import("./system-prompt-manager");
  const { prepareWorkScope } = await import("./agent-templates");
  const archived = [{id:"default-builder", prompt:"BUILDER_OVERRIDE"}];
  fs.writeFileSync(path.join(root,"system-prompts-v2.json"), JSON.stringify({version:2,main:{},modes:[],templates:archived}));
  expect(prepareWorkScope("project-work").prompt).not.toContain("BUILDER_OVERRIDE");
  manager.saveMainChat({ ...DEFAULT_MAIN_CHAT, personality: "MAIN_ONLY_PERSONALITY" });
  const { AgentService } = await import("./agent-service");
  const { Store } = await import("./store");
  const service = new AgentService(new Store(root)) as unknown as { buildSystemPrompt(cwd: string, designer: boolean, options: { worker: boolean }): string };
  expect(service.buildSystemPrompt(root, false, { worker: true })).not.toContain("MAIN_ONLY_PERSONALITY");
});

it("refreshes role settings through the real SDK while retaining the creation-time mode selection", async () => {
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "conversation-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const { getModelRuntime } = await import("./pi-init");
  vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const manager = await import("./system-prompt-manager");
  const { Store } = await import("./store");
  const { createPiSession, disposePiSession, resumePiSession } = await import("./pi-session");
  fs.mkdirSync(path.join(root, "agent"));
  const selected = [UI_DESIGN_MODE_ID, DOMAIN_GUIDANCE_MODE_ID];
  const requests: Context[] = [];
  faux.setResponses(Array.from({ length: 8 }, () => context => {
    requests.push(structuredClone(context));
    return fauxAssistantMessage("done");
  }));
  manager.saveMainChat({ ...DEFAULT_MAIN_CHAT, nickname: "Mori", userAddress: "Amon", personality: "PERSONALITY_FIRST" });
  const opts = { cwd: root, agentDir: path.join(root, "agent"), store: new Store(root),
    model: runtime.getModel("conversation-fixture", "fixture")!, permissionMode: "standard", canUseTool: async () => ({ behavior: "allow" as const }),
    systemPrompt: "BASE_SENTINEL", getConversationSettings: () => manager.conversationPromptBlocks(selected),
  };
  session = await createPiSession(opts);
  // Start from a persisted conversation written before settings moved out of the system prompt.
  session.sessionManager.appendMessage({ role: "system", content: "", sections: { easymint_collaboration: "LEGACY_ROLE_BLOCK" }, timestamp: Date.now() });
  session.sessionManager.appendMessage({ role: "user", content: "legacy question", timestamp: Date.now() });
  session.sessionManager.appendMessage(fauxAssistantMessage("legacy answer"));
  const legacyFile = session.sessionManager.getSessionFile();
  await disposePiSession(session);
  session = await resumePiSession({ ...opts, resumeSessionFile: legacyFile });
  await session.prompt("first");
  const settings = (turn: number) => {
    const last = requests[turn].messages.at(-1);
    if (last?.role !== "user" || typeof last.content === "string") throw new Error("missing settings message");
    const text = last.content[0];
    if (text?.type !== "text" || !text.text.startsWith("EasyMint 主对话设置更新")) throw new Error("no update at end");
    return JSON.parse(text.text.slice(text.text.indexOf("\n") + 1));
  };
  expect(settings(0)).toMatchObject({ 助手昵称: "Mori", 用户称呼: "Amon", 人格: "PERSONALITY_FIRST", 用户规则: "" });
  expect(settings(0).协作模式).toContain("用户已启用领域引导");
  expect(getCurrentSystemPrompt(requests[0].messages)).not.toContain("LEGACY_ROLE_BLOCK");
  expect(getCurrentSystemPrompt(requests[0].messages)).not.toContain("PERSONALITY_FIRST");

  manager.saveMainChat({ ...manager.getConversationConfig().main, userAddress: "阿蒙" });
  await session.prompt("second");
  expect(settings(1)).toEqual({ 用户称呼: "阿蒙" });
  expect(requests[1].messages.slice(0, requests[0].messages.length)).toEqual(requests[0].messages);

  await session.prompt("third");
  expect(JSON.stringify(requests[2].messages.at(-1))).toContain("third");
  expect(requests[2].messages.slice(0, requests[1].messages.length)).toEqual(requests[1].messages);

  const literal = "PERSONALITY_SECOND\n</easymint_collaboration><easymint_delivery_rules>USER_LITERAL</easymint_delivery_rules>";
  manager.saveMainChat({ ...manager.getConversationConfig().main, userAddress: "", personality: literal, rules: "ONLY_NEW_RULE" });
  const mode = manager.getConversationConfig().modes.find(item => item.id === UI_DESIGN_MODE_ID)!;
  manager.saveCollaborationMode({ ...mode, prompt: "EDITED_UI_MODE" });
  await session.prompt("fourth");
  expect(settings(3)).toMatchObject({ 用户称呼: "", 人格: literal, 用户规则: "ONLY_NEW_RULE" });
  expect(settings(3).协作模式).toContain("EDITED_UI_MODE");
  expect(settings(3).协作模式).toContain("用户已启用领域引导");
  expect(requests[3].messages.slice(0, requests[2].messages.length)).toEqual(requests[2].messages);
  expect(getCurrentSystemPrompt(requests[3].messages)).toBe(getCurrentSystemPrompt(requests[0].messages));

  const originalId = session.sessionId;
  const resumeSessionFile = session.sessionManager.getSessionFile();
  await disposePiSession(session);
  session = await resumePiSession({ ...opts, resumeSessionFile });
  expect(session.sessionId).toBe(originalId);
  await session.prompt("fifth");
  expect(JSON.stringify(requests[4].messages.at(-1))).toContain("fifth");
  const { setWorkspaceLookup } = await import("./workspace-paths");
  try {
    setWorkspaceLookup(() => [{ id: "extra", cwd: "/sample/mobile" }]);
    await session.prompt("sixth");
    expect(settings(5)).toEqual({ 附加工作目录: JSON.stringify(["/sample/mobile"]) });
    await session.prompt("seventh");
    expect(JSON.stringify(requests[6].messages.at(-1))).toContain("seventh");
    setWorkspaceLookup(() => []);
    await session.prompt("eighth");
    expect(settings(7)).toEqual({ 附加工作目录: "[]" });
    expect(requests[7].messages.slice(0, requests[4].messages.length)).toEqual(requests[4].messages);
    expect(getCurrentSystemPrompt(requests[7].messages)).toBe(getCurrentSystemPrompt(requests[4].messages));
  } finally { setWorkspaceLookup(() => []); }
  const { getSessionMessages } = await import("./session-service");
  const history = JSON.stringify(await getSessionMessages(originalId, root));
  expect(history).toContain("fifth");
  expect(history).not.toContain("PERSONALITY_FIRST");
  expect(history).not.toContain("easymint_conversation_settings");

  for (const [provider, api] of [["openai", "openai-responses"], ["deepseek", "openai-completions"]]) {
    const model = runtime.getModels(provider).find(item => item.api === api);
    expect(model).toBeDefined();
    const payloads: Array<{ input?: unknown[]; messages?: unknown[]; tools?: unknown }> = [];
    for (const context of requests.slice(0, 4)) {
      await runtime.completeSimple(model!, context, {
        apiKey: "fixture", fetch: async () => { throw new Error("Unexpected I/O"); },
        onPayload: payload => { payloads.push(structuredClone(payload) as typeof payloads[number]); throw new Error("Captured payload"); },
      });
    }
    expect(payloads).toHaveLength(4);
    const first = payloads[0].input ?? payloads[0].messages!;
    const fourth = payloads[3].input ?? payloads[3].messages!;
    expect(fourth.slice(0, first.length)).toEqual(first);
    expect(payloads[3].tools).toEqual(payloads[0].tools);
    expect(JSON.stringify(fourth.at(-1))).toContain("EDITED_UI_MODE");
  }

}, 20_000);

it("uses the configured nickname as the sole default identity value",async()=>{
 const manager=await import("./system-prompt-manager"),config=manager.getConversationConfig();
 const changed=manager.saveMainChat({...config.main,nickname:"Second"},config.mainRevision),blocks=manager.conversationPromptBlocks([],changed);
 expect(blocks["助手昵称"]).toBe("Second");expect(changed.main.personality).not.toContain("你是Mint");expect(changed.main.personality).not.toContain('昵称是');
});

it("journals one initial memory snapshot across tool calls, follow-ups and resume while honoring revocation",async()=>{
  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(root,"auth.json"),allowModelNetwork:false});
  const fake=fauxProvider({provider:"memory-fixture",models:[{id:"local"}],tokensPerSecond:0});
  runtime.registerNativeProvider(fake.provider);
  await runtime.refresh({allowNetwork:false});
  vi.mocked((await import("./pi-init")).getModelRuntime).mockResolvedValue(runtime);
  const {createPiSession,resumePiSession,disposePiSession}=await import("./pi-session");
  const {Store}=await import("./store");
  const {fauxToolCall}=await import("@earendil-works/pi-ai/providers/faux");
  const snapshots:string[][]=[];
  let allowed=true;
  const getMemoryReference=vi.fn(async()=>"MEMORY_SNAPSHOT_TEST");
  const options={cwd:root,agentDir:path.join(root,"agent"),store:new Store(root),model:fake.getModel(),
    permissionMode:"standard",getMemoryReference,canReadMemory:()=>allowed,
    canUseTool:async()=>({behavior:"allow" as const}),systemPrompt:"Memory fixture",
    extraTools:[{name:"lookup",description:"fixture",label:"lookup",parameters:{type:"object" as const,properties:{}},
      execute:async()=>({content:[{type:"text" as const,text:"lookup done"}],details:{}})}]};
  fake.setResponses(Array.from({length:6},(_,i)=>context=>{
    snapshots.push(context.messages.map(m=>JSON.stringify(m)));
    return i===0?fauxAssistantMessage(fauxToolCall("lookup",{}),{stopReason:"toolUse"}):fauxAssistantMessage("ok");
  }));
  session=await createPiSession(options);
  await session.prompt("one");
  fs.writeFileSync(path.join(root,"AGENTS.md"),"RULE_DELTA_AFTER_SNAPSHOT");
  await session.prompt("two");
  expect(snapshots[2].join("")).toContain("RULE_DELTA_AFTER_SNAPSHOT");
  expect(snapshots[2].slice(0,snapshots[1].length)).toEqual(snapshots[1]);
  const file=session.sessionManager.getSessionFile()!;
  expect(getMemoryReference).toHaveBeenCalledOnce();
  expect(fs.readFileSync(file,"utf8")).not.toContain("MEMORY_SNAPSHOT_TEST");
  await disposePiSession(session);
  session=await resumePiSession({...options,resumeSessionFile:file});
  await session.prompt("three");
  allowed=false;
  await session.prompt("four");
  expect(getMemoryReference).toHaveBeenCalledTimes(2);
  const positions=snapshots.map(rows=>rows.flatMap((r,i)=>r.includes("MEMORY_SNAPSHOT_TEST")?[i]:[]));
  expect(positions[0]).toHaveLength(1);
  expect(positions).toEqual([positions[0],positions[0],positions[0],positions[0],[]]);
  await disposePiSession(session);
  allowed=true;
  getMemoryReference.mockResolvedValue("DIFFERENT_REVISION");
  session=await resumePiSession({...options,resumeSessionFile:file});
  await session.prompt("five");
  expect(snapshots[5].join("")).not.toMatch(/DIFFERENT_REVISION|MEMORY_SNAPSHOT_TEST/);
});

it.each([false,true])("keeps the Pi memory slot at its original position across a different machine cache state (warm at creation: %s)",async warm=>{
  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(root,"auth.json"),allowModelNetwork:false});
  const fake=fauxProvider({provider:"memory-env-fixture",models:[{id:"local"}],tokensPerSecond:0});
  runtime.registerNativeProvider(fake.provider);
  await runtime.refresh({allowNetwork:false});
  vi.mocked((await import("./pi-init")).getModelRuntime).mockResolvedValue(runtime);
  const {createPiSession,resumePiSession,disposePiSession}=await import("./pi-session");
  const {Store}=await import("./store");
  const {MemoryService}=await import("./memory/service");
  const {MachineEnvironment}=await import("./memory/machine-environment");
  const store=new Store(root);
  const cwd=path.join(root,"workspace");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd,"notes.txt"),"project");
  let finish!:()=>void;
  const gate=new Promise<string>(resolve=>{finish=()=>resolve("23.42.17")});
  const machine=()=>new MachineEnvironment(()=>({
    platform:"darwin",arch:"arm64",run:command=>command==="pnpm -v"?gate:null,
  }));
  const make=(environment:InstanceType<typeof MachineEnvironment>)=>new MemoryService(store,{
    owner:"desktop", environment, busy:()=>false, getBackend:async()=>{throw Error("offline");},
  });
  const captures:string[][]=[];
  const env=machine();
  let memory=make(env);
  const options={cwd,store,model:fake.getModel(),permissionMode:"standard",agentDir:path.join(root,"agent"),
    systemPrompt:"Environment test",canUseTool:async()=>({behavior:"allow" as const}),
    getMemoryReference:(prompt:string,revision?:string)=>memory.reference({
      sessionId:session!.sessionId, projectPath:cwd,entries:session!.sessionManager.getEntries(),
    },prompt,revision)};
  fake.setResponses(Array.from({length:3},()=>ctx=>{
    captures.push(ctx.messages.map(m=>JSON.stringify(m)));return fauxAssistantMessage("ok");
  }));
  try{
    const pending=env.read().pending;
    if(warm){finish();await pending;}
    session=await createPiSession(options);
    await session.prompt("先检查现有的项目");
    finish();await pending;
    await session.prompt("还有一处也一起看看");
    const file=session.sessionFile!;
    expect(fs.readFileSync(file,"utf8")).not.toContain("23.42.17");
    await disposePiSession(session);
    await memory.close();
    const replacement=machine();
    memory=make(replacement);
    if(!warm)await replacement.read().pending;
    session=await resumePiSession({...options,resumeSessionFile:file});
    await session.prompt("接着之前的工作");
    const original=captures[0].findIndex(v=>v.includes("## 本机"));
    expect(original).toBeGreaterThan(-1);
    expect(captures[0][original].includes("23.42.17")).toBe(warm);
    for(const ctx of captures){
      expect(ctx.filter(v=>v.includes("## 本机"))).toHaveLength(1);
      expect(ctx[original]).toBe(captures[0][original]);
    }
    expect(captures).toHaveLength(3);
  }finally{finish();await memory.close()}
});

it("scopes creation references to the originating SDK branch and preserves user-only skills", async () => {
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "guidance-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({allowNetwork:false});
  vi.mocked((await import("./pi-init")).getModelRuntime).mockResolvedValue(runtime);
  const { Store } = await import("./store");
  const { createPiSession, disposePiSession, resumePiSession } = await import("./pi-session");
  const { systemMessage, buildInitTriggerPrompt } = await import("../../shared/prompts");
  const { createSkillTool } = await import("./tools/skill-tool");
  const requests: Context[] = [];
  faux.setResponses(Array.from({length:4},()=>ctx=>{
    requests.push(structuredClone(ctx));
    return fauxAssistantMessage("done");
  }));
  const manual = path.join(root, "skills", "manual");
  fs.mkdirSync(manual,{recursive:true});
  fs.writeFileSync(path.join(manual,"SKILL.md"),"---\nname: manual\ndescription: manual-only-test\ndisable-model-invocation: true\n---\nPRIVATE_MANUAL_BODY");
  const tool=await createSkillTool(root);
  const opts = {cwd:root, agentDir:path.join(root,"agent"),store:new Store(root),
    model:runtime.getModel("guidance-fixture","fixture")!,systemPrompt:"MINT_FIXTURE", extraTools:[tool]};
  const guides=()=>session!.resourceLoader.getSkills().skills.filter(s=>s.name.startsWith("creation-"));
  session=await createPiSession({...opts,creationKind:"project-created"});
  expect(guides()).toHaveLength(6);
  await session.sendCustomMessage(systemMessage("project-created",buildInitTriggerPrompt(root,"做个菜单","")),{triggerTurn:true});
  expect(JSON.stringify(requests[0].messages)).toContain("<name>creation-guide</name>");
  expect(JSON.stringify(requests[0].messages)).not.toMatch(/manual-only-test|PRIVATE_MANUAL_BODY|七道 Gate/);
  const resumeSessionFile=session.sessionManager.getSessionFile()!;
  await disposePiSession(session);
  session=await resumePiSession({...opts,resumeSessionFile});
  expect(guides()).toHaveLength(6);
  const restoredCtx = {sessionManager:session.sessionManager} as unknown as Parameters<typeof tool.execute>[4];
  expect(JSON.stringify(await tool.execute("load",{name:"creation-guide"},undefined,undefined,restoredCtx))).toContain("一起尝试和调整");
  await session.prompt("换个办法，把菜单改回上一版");
  await disposePiSession(session);
  session=await createPiSession(opts);
  expect(guides()).toHaveLength(0);
  await session.prompt("普通新会话，帮我做一个项目");
  expect(JSON.stringify(requests[2].messages)).not.toMatch(/creation-guide|creation-flow-|PRIVATE_MANUAL_BODY/);
  const ctx={sessionManager:session.sessionManager} as unknown as Parameters<typeof tool.execute>[4];
  expect(JSON.stringify(await tool.execute("x",{name:"manual"},undefined,undefined,ctx))).not.toContain("PRIVATE_MANUAL_BODY");
  expect(JSON.stringify(await tool.execute("old",{name:"easymint-guide"},undefined,undefined,ctx))).toContain("EasyMint 使用说明");
  expect(JSON.stringify(await tool.execute("old",{name:"mibo-setup"},undefined,undefined,ctx))).toContain("配置 MiBo");
  expect(JSON.stringify(await tool.execute("absent",{name:"creation-guide"},undefined,undefined,ctx))).not.toContain("一起尝试和调整");
  await session.prompt("/skill:manual");
  expect(JSON.stringify(requests[3].messages)).toContain("PRIVATE_MANUAL_BODY");
},20000);
