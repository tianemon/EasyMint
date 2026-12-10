import {getCurrentSystemPrompt} from "@earendil-works/pi-ai";
import {markProjectRuleChanged} from "./project-rule-files";
import { getPromptDefaults } from "./system-prompt-manager";
const MINT_SYSTEM_PROMPT = getPromptDefaults().main.rules;
const BUILDER_AGENT_PROMPT = getPromptDefaults().templates.find(item => item.id === "default-builder")!.prompt;
const EVALUATOR_AGENT_PROMPT = getPromptDefaults().templates.find(item => item.id === "default-evaluator")!.prompt;
const THINKING_LANGUAGE_PROMPT = "<thinking_language>USER_CUSTOM_LANGUAGE_HINT</thinking_language>";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRuntime, type AgentSession } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createPiSession, resumePiSession, disposePiSession } from "./pi-session";
import { getModelRuntime } from "./pi-init";
import { Store } from "./store";
import { CHAT_REPLY_RULES, INLINE_PAGE_RULES } from "./agent-core";
import { discoverAvailableExtensions, setPiExtensionApproved } from "./pi-extension-service";
import { getAgentDeliveryRules } from "./agent-context-rules";
import type { AgentDeliveryMode } from "./agent-context-rules";
import { conversationArtifactGuidance } from "./conversation-artifact-guidance";


vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null } }));
vi.mock("./pi-init", async original => ({ ...await original<object>(), getModelRuntime: vi.fn() }));
const AGENT_DELIVERY_RULES = getAgentDeliveryRules();
const roots: string[] = [], sessions: AgentSession[] = [];
const priorHome = process.env.EASYMINT_HOME, priorPi = process.env.PI_CODING_AGENT_DIR;
afterEach(async () => {
  await Promise.all(sessions.splice(0).map(disposePiSession));
  vi.restoreAllMocks();
  if (priorHome === undefined) delete process.env.EASYMINT_HOME; else process.env.EASYMINT_HOME = priorHome;
  if (priorPi === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = priorPi;
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function setup(files: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-delivery-session-")); roots.push(root);
  const cwd = path.join(root, "project"), agentDir = path.join(root, "agent");
  fs.mkdirSync(cwd); fs.mkdirSync(agentDir);
  process.env.EASYMINT_HOME = root; process.env.PI_CODING_AGENT_DIR = agentDir;
  vi.spyOn(os, "homedir").mockReturnValue(root);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), content);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "delivery-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false });
  vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const opts = { cwd, agentDir, store: new Store(root), model: runtime.getModel("delivery-fixture", "fixture")!, permissionMode: "readonly" };
  return { root, cwd, faux, opts, async create(systemPrompt?: string, deliveryMode: AgentDeliveryMode = "conversation", inlineChatPages = false) {
    const session = await createPiSession({ ...opts, systemPrompt, deliveryMode, inlineChatPages }); sessions.push(session); return session;
  } };
}

// Production create/resume + real SDK transport; scripted provider proves delivery, not model judgment.
describe("delivery rules in production sessions", () => {
  it("pins only a finished Mint reply in the current SDK session, shares checklist state with the user, and preserves it across UI saves", async ()=>{
    const {getPins,checkPinItem,savePinLayout}=await import("./pin-service");
    const env=await setup(), mint=await env.create();
    const call=(args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall("conversation_pin",args),{stopReason:"toolUse"});
    env.faux.setResponses([call({action:"next_reply"}),fauxAssistantMessage("请确认是否发布这个版本。")]);
    await mint.prompt("等我决定的那条，留在窗口里。");
    const [report]=getPins(mint.sessionId);
    expect(report?.content).toBe("请确认是否发布这个版本。");
    const entry=mint.sessionManager.getEntry(report!.sourceEntryId!);
    expect(entry).toMatchObject({type:"message",message:{role:"assistant"}});
    env.faux.setResponses([call({action:"reply",entryId:entry!.id}),fauxAssistantMessage("已保留。")]);
    await mint.prompt("把刚刚那条再钉一下");expect(getPins(mint.sessionId)).toHaveLength(1);
    const user=mint.sessionManager.getBranch().find(e=>e.type==="message" && e.message.role==="user")!;
    env.faux.setResponses([call({action:"reply",entryId:user.id}),fauxAssistantMessage("不能钉用户消息。")]);
    await mint.prompt("能改成把我的原话放上去吗？"); expect(getPins(mint.sessionId)).toHaveLength(1);
    env.faux.setResponses([call({action:"checklist",title:"发布验收",items:["核对安装包","核对版本号"]}),fauxAssistantMessage("清单已建立。")]);
    await mint.prompt("给我做个能逐项打勾的验收单");
    const list=getPins(mint.sessionId).find(p=>p.checklist)!;
    const first=list.checklist!.items[0]!,second=list.checklist!.items[1]!;
    const saved=checkPinItem(mint.sessionId,list.id,first.id,true);
    expect(saved.changed).toBe(true);
    expect(saved.checklist.items.map(i=>i.checked)).toEqual([true,false]);
    expect(checkPinItem(mint.sessionId,list.id,first.id,true).changed).toBe(false);
    savePinLayout(mint.sessionId,[{...report!,x:60,y:70},list]);
    env.faux.setResponses([call({action:"check",pinId:list.id,itemId:second.id,checked:true}),fauxAssistantMessage("第二项也确认了。")]);
    await mint.prompt("版本号我也核对好了");
    expect(getPins(mint.sessionId).find(p=>p.id===list.id)!.checklist!.items.map(i=>i.checked)).toEqual([true,true]);
    const {getAssistantPinText}=await import("./session-service");
    expect(await getAssistantPinText(mint.sessionId,env.cwd,entry!.id)).toBe(report!.content);
    await expect(getAssistantPinText(mint.sessionId,env.cwd,user.id)).rejects.toThrow();
    await expect(getAssistantPinText(mint.sessionId,env.root,entry!.id)).rejects.toThrow();
    const other=await env.create();
    env.faux.setResponses([call({action:"reply",entryId:entry!.id}),fauxAssistantMessage("本会话没有这条回复。")]);
    await other.prompt("把其他会话那条报告钉过来"); expect(getPins(other.sessionId)).toEqual([]);
    expect(()=>checkPinItem(other.sessionId,list.id,first.id,false)).toThrow();
    env.faux.setResponses([call({action:"next_reply"}),fauxAssistantMessage("部分内容", {stopReason:"length"})]);
    await other.prompt("这版报告写好再钉");
    expect(getPins(other.sessionId)).toEqual([]);
    env.faux.setResponses([fauxAssistantMessage("另一个话题")]);
    await other.prompt("换个话题"); expect(getPins(other.sessionId)).toEqual([]);

  });
  it.each([
    ["mint", MINT_SYSTEM_PROMPT, "conversation"], ["builder", BUILDER_AGENT_PROMPT, "task"], ["evaluator", EVALUATOR_AGENT_PROMPT, "task"],
    ["custom-main", "CUSTOM_ROLE", "conversation"], ["custom-task", "CUSTOM_ROLE", "task"],
    ["no-template-main", undefined, "conversation"], ["no-template-task", undefined, "task"],
  ] as const)("%s receives one responsibility block without project files or skills", async (_role, base, mode) => {
    const env = await setup();
    const session = await env.create(base, mode);
    const prompt = session.systemPrompt;
    expect(prompt.split(getAgentDeliveryRules(mode))).toHaveLength(2);
    expect(prompt.split("<easymint_delivery_rules>")).toHaveLength(2);
    if (mode === "conversation") expect(prompt.split(conversationArtifactGuidance)).toHaveLength(2);
    else expect(prompt).not.toContain(conversationArtifactGuidance);
    if (base) expect(prompt).toContain(base);
    else expect(prompt).toContain("You are a coding assistant running inside pi");
    expect(session.resourceLoader.getAgentsFiles().agentsFiles).toEqual([]);
    expect(fs.readdirSync(env.cwd)).toEqual([]);
  });

  it("offers the built-in pin tool and guidance even when no Mint conversation preset is selected", async () => {
    const env = await setup();
    const session = await createPiSession(env.opts); sessions.push(session);
    let sentPrompt = "";
    env.faux.setResponses([ctx => {
      sentPrompt = getCurrentSystemPrompt(ctx.messages);
      return fauxAssistantMessage(fauxToolCall("conversation_pin",{action:"next_reply"}),{stopReason:"toolUse"});
    },fauxAssistantMessage("这是要反复查阅的发布报告。")]);
    await session.prompt("把这次发布调查的结果整理给我，后续要继续核对。");
    expect(sentPrompt.split(conversationArtifactGuidance)).toHaveLength(2);
    const {getPins}=await import("./pin-service");
    expect(getPins(session.sessionId)).toEqual([expect.objectContaining({content:"这是要反复查阅的发布报告。"})]);
  });

  it.each([
    [{ "AGENTS.md": "" , "CLAUDE.md": "TEAM_RULE" }, []],
    [{ "AGENTS.md": "USE_PNPM" }, ["USE_PNPM"]],
    [{ "CLAUDE.md": "CLAUDE_ONLY" }, ["CLAUDE_ONLY"]],
    [{ "AGENTS.override.md": "OVERRIDE", "AGENTS.md": "IGNORED", "CLAUDE.md": "IGNORED" }, ["OVERRIDE"]],
  ] as [Record<string, string>, string[]][])("loads applicable rules while keeping responsibility: %j", async (files, expected) => {
    const env = await setup(files);
    const session = await env.create("CUSTOM_ROLE");
    expect(session.systemPrompt).toContain(AGENT_DELIVERY_RULES);
    for (const marker of expected) expect(session.systemPrompt).toContain(marker);
    expect(session.systemPrompt).not.toContain("IGNORED");
    expect(fs.readdirSync(env.cwd).sort()).toEqual(Object.keys(files).sort());
  });

  it.each(["conversation", "task"] as const)("sends %s rules once across a tool turn and disk resume, preserving the complete editable body", async mode => {
    const env = await setup({ "AGENTS.md": "USE_PNPM", "CLAUDE.md": "TEAM_RULE" });
    const requests: string[] = [];
    env.faux.setResponses([
      ctx => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage(fauxToolCall("read", { path: "AGENTS.md" }), { stopReason: "toolUse" }); },
      ctx => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage("fixture read complete"); },
      ctx => { requests.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage("fixture resumed"); },
    ]);
    const base = `CUSTOM_ROLE\n\n${THINKING_LANGUAGE_PROMPT}`;
    const first = await env.create(base, mode, true);
    expect(first.resourceLoader.getSystemPrompt()).toContain(base);
    await first.prompt("Read the existing project rule");
    const resumeSessionFile = first.sessionFile!;
    await disposePiSession(first);
    const resumed = await resumePiSession({ ...env.opts, systemPrompt: base, resumeSessionFile, deliveryMode: mode, inlineChatPages: true }); sessions.push(resumed);
    await resumed.prompt("Continue");
    expect(requests).toHaveLength(3);
    for (const prompt of requests) {
      expect(prompt.split(JSON.stringify(getAgentDeliveryRules(mode, true)).slice(1, -1))).toHaveLength(2);
      expect(prompt).toContain("CUSTOM_ROLE");
      expect(prompt).toContain("USE_PNPM");
      expect(prompt).not.toContain("TEAM_RULE");
    }
  });

  it("keeps one copy of the same formats when the user steers an active turn", async () => {
    const env = await setup({ "AGENTS.md": "PROJECT_RULE" });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const received: { system: string; steering: boolean }[] = [];
    env.faux.setResponses([
      async ctx => {
        received.push({ system: getCurrentSystemPrompt(ctx.messages), steering: false });
        await held;
        return fauxAssistantMessage(fauxToolCall("read", { path: "AGENTS.md" }), { stopReason: "toolUse" });
      },
      ctx => {
        received.push({ system: getCurrentSystemPrompt(ctx.messages), steering: JSON.stringify(ctx.messages).includes("STEERING_FIXTURE") });
        return fauxAssistantMessage("done");
      },
    ]);
    const session = await env.create("CUSTOM_ROLE", "conversation", true);
    const pending = session.prompt("Read the project instructions");
    try {
      await vi.waitFor(() => expect(received).toHaveLength(1));
      await session.steer("STEERING_FIXTURE");
    } finally { release(); }
    await pending;
    expect(received.map(request => request.steering)).toEqual([false, true]);
    for (const {system} of received) expect(system.split(getAgentDeliveryRules("conversation", true))).toHaveLength(2);
  });

  it("keeps the host chat formats in the actual request after an approved extension supplies a replacement prompt", async () => {
    const env = await setup({ "AGENTS.md": "PROJECT_FIXTURE" });
    const file = path.join(env.root, ".pi", "agent", "extensions", "chat-formats.ts");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'export default pi => { pi.on("before_agent_start", () => ({systemPrompt: "CUSTOM_EXTENSION_ROLE"})) }');
    const config = { projectPath: env.cwd, settingsDir: env.root };
    const extension = (await discoverAvailableExtensions(config)).find(item => item.name === "chat-formats")!;
    await setPiExtensionApproved(extension.id, extension.fingerprint, true, config);
    const actual: string[] = [];
    env.faux.setResponses([ctx => { actual.push(getCurrentSystemPrompt(ctx.messages)); return fauxAssistantMessage("done"); }]);
    const session = await createPiSession({ ...env.opts, permissionMode: "full", inlineChatPages: true });
    sessions.push(session);
    await session.prompt("测试项目说明");
    expect(actual).toHaveLength(1);
    expect(actual[0]).toContain("CUSTOM_EXTENSION_ROLE");
    expect(actual[0]).toContain("PROJECT_FIXTURE");
    for (const rule of [CHAT_REPLY_RULES, INLINE_PAGE_RULES, "<easymint_delivery_rules>"])
      expect(actual[0]!.split(rule)).toHaveLength(2);
  });

  it.each([[undefined, "conversation"], ["CUSTOM_ROLE", "conversation"], [undefined, "task"], ["CUSTOM_ROLE", "task"]] as const)("keeps the session usable with base %s and %s responsibilities", async (base, mode) => {
    const env = await setup({ "AGENTS.md": "UNREADABLE_RULE" });
    const read = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
      if (String(args[0]).toLowerCase() === path.join(fs.realpathSync(env.cwd), "AGENTS.md").toLowerCase()) throw Object.assign(new Error("fixture denied"), { code: "EACCES" });
      return read(...args);
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = await env.create(base, mode);
    expect(session.systemPrompt).not.toContain("UNREADABLE_RULE");
    expect(session.systemPrompt).toContain("EACCES");
    expect(session.systemPrompt).toContain("不得声称已读这些文件");
    expect(session.systemPrompt.split("<easymint_rule_loading>")).toHaveLength(2);
    expect(session.systemPrompt.split(getAgentDeliveryRules(mode))).toHaveLength(2);
    expect(warn).toHaveBeenCalledOnce();
  });
  it("refreshes controlled rule edits and explicit reloads without reloading the SDK session",async()=>{
    const env=await setup({"AGENTS.md":"ORIGINAL_RULE"}),requests:string[]=[];
    env.faux.setResponses(Array.from({length:4},()=>ctx=>{requests.push(getCurrentSystemPrompt(ctx.messages));return fauxAssistantMessage("DONE");}));
    const session=await env.create("ROLE");const reload=vi.spyOn(session,"reload");
    await session.prompt("first");
    fs.writeFileSync(path.join(env.cwd,"AGENTS.md"),"CONTROLLED_RULE");markProjectRuleChanged(path.join(env.cwd,"AGENTS.md"));await session.prompt("second");
    fs.writeFileSync(path.join(env.cwd,"AGENTS.override.md"),"NEW_OVERRIDE");await session.prompt("重新读取项目规则");
    fs.unlinkSync(path.join(env.cwd,"AGENTS.override.md"));fs.writeFileSync(path.join(env.cwd,"AGENTS.md"),"");markProjectRuleChanged(path.join(env.cwd,"AGENTS.md"));await session.prompt("last");
    expect(requests[0]).toContain("ORIGINAL_RULE");expect(requests[1]).toContain("CONTROLLED_RULE");expect(requests[2]).toContain("NEW_OVERRIDE");expect(requests[2]).not.toContain("CONTROLLED_RULE");expect(requests[3]).not.toContain("NEW_OVERRIDE");expect(reload).not.toHaveBeenCalled();
  });

});
