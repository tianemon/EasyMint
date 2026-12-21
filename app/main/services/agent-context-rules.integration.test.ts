import {getCurrentSystemPrompt} from "@earendil-works/pi-ai";
import { saveMintRules } from "./mint-rules";
import { getMintSessionRules } from "./pi-session";
import {markProjectRuleChanged} from "./project-rule-files";
import { getPromptDefaults } from "./system-prompt-manager";
const MINT_SYSTEM_PROMPT = getPromptDefaults().main.rules;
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
  const faux = fauxProvider({ provider: "delivery-fixture", models: [{ id: "fixture", input:["text","image"] }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false });
  vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const opts = { cwd, agentDir, store: new Store(root), model: runtime.getModel("delivery-fixture", "fixture")!, permissionMode: "readonly" };
  return { root, cwd, faux, opts, async create(systemPrompt?: string, deliveryMode: AgentDeliveryMode = "conversation", inlineChatPages = false) {
    const session = await createPiSession({ ...opts, systemPrompt, deliveryMode, inlineChatPages }); sessions.push(session); return session;
  } };
}

// Production create/resume + real SDK transport; scripted provider proves delivery, not model judgment.
describe("delivery rules in production sessions", () => {
  it("sends only the new delegation schema and keeps its invocation rules out of the system prompt", async () => {
    const env = await setup();
    const { AgentService } = await import("./agent-service");
    const { createTaskTool } = await import("./task/tool");
    const mint = new AgentService(env.opts.store) as unknown as {buildSystemPrompt(cwd:string):string};
    const tool = await createTaskTool({cwd:env.cwd, agentDir:env.opts.agentDir, store:env.opts.store, parentSessionId:"fixture"});
    const session = await createPiSession({...env.opts, permissionMode:"standard",
      canUseTool:async()=>({behavior:"allow"}), systemPrompt:mint.buildSystemPrompt(env.cwd), extraTools:[tool]});
    sessions.push(session);
    let payload: {system:string; tools?: unknown[]} | undefined;
    env.faux.setResponses([ctx=>{
      payload = { system:getCurrentSystemPrompt(ctx.messages), tools:session.agent.state.tools };
      return fauxAssistantMessage("完成");
    }]);
    await session.prompt("检查实际发送给模型的可用能力");
    expect(payload?.system).not.toMatch(/\bsubAgent\b|\b(?:使用|调用)\s*`?task`?(?![.\w])|\btask\s*工具|交给子 Agent 在后台执行/i);
    expect(payload?.tools).toEqual(expect.arrayContaining([expect.objectContaining({
      name:"subAgent", description:expect.stringContaining("可以同时推进"), parameters:expect.objectContaining({additionalProperties:false}),
    })]));
    expect(payload?.tools).not.toEqual(expect.arrayContaining([expect.objectContaining({name:"task"})]));
    expect(tool.parameters).not.toHaveProperty("properties.agent");
    expect(tool.parameters).not.toHaveProperty("properties.tasks.items.properties.agent");
  });

  it.each(["main", "project-worker"])("delivers browser tools through Pi and binds %s calls to the real session", async roleId => {
    const env = await setup();
    const { prepareWorkScope } = await import("./agent-templates");
    const { createBrowserTools, registerBrowserHost } = await import("./browser-tools");
    const run = vi.fn(async () => ({ text: "browser-receipt", tabId: 51 }));
    const unregister = registerBrowserHost({ project: () => env.cwd, run });
    try {
      const worker = roleId !== "main";
      const session = await createPiSession({ ...env.opts, permissionMode: "standard",
        canUseTool: async () => ({ behavior: "allow" }), extraTools: createBrowserTools(env.cwd),
        deliveryMode: worker ? "task" : "conversation",
        workerRole: worker ? { caller: "em", role: prepareWorkScope("project-work") } : undefined,
      });
      sessions.push(session);
      expect(session.getActiveToolNames()).toEqual(expect.arrayContaining(["show_prototype", "browser"]));
      expect(session.systemPrompt).toContain("默认使用 EasyMint 内置浏览器");
      const url = "http://localhost:5173/";
      env.faux.setResponses([
        fauxAssistantMessage(fauxToolCall("show_prototype", { url }), { stopReason: "toolUse" }),
        fauxAssistantMessage(fauxToolCall("browser", { action: "snapshot", tabId: 51 }), { stopReason: "toolUse" }),
        fauxAssistantMessage("完成"),
      ]);
      await session.prompt("打开项目并检查页面");
      expect(run).toHaveBeenCalledTimes(2);
      expect(run).toHaveBeenCalledWith(session.sessionId, { action: "open", url }, undefined, expect.anything());
      expect(run).toHaveBeenCalledWith(session.sessionId, expect.objectContaining({ action: "snapshot" }), 51, expect.anything());
    } finally { unregister(); }
  }, 15000);

  it("keeps the explicitly selected file in actual model context after answering", async () => {
    const env = await setup();
    const session = await env.create();
    const { selectionContext } = await import("../../shared/page-state");
    const selection = selectionContext({ path: "/synthetic/selected-file" });
    let followUp = "";
    env.faux.setResponses([
      fauxAssistantMessage("看到了。"),
      ctx => { followUp = JSON.stringify(ctx.messages); return fauxAssistantMessage("可以。"); },
    ]);
    await session.prompt("核对这个文件。\n" + selection);
    await session.prompt("刚才那个呢？");
    expect(followUp).toContain("/synthetic/selected-file");
    expect(followUp).toContain("刚才那个呢？");
  });

  it("reopens a current child through the real Pi runtime and delivers follow-ups only to its journal", async () => {
    const env = await setup();
    const parent = await env.create();
    const { sessionSubagentsDirectory } = await import("./session-log-paths");
    const { parentSubagents } = await import("./subagent-history");
    const { prepareWorkScope } = await import("./agent-templates");
    const role = prepareWorkScope("project-work",{readOnly:true});
    env.faux.setResponses([fauxAssistantMessage("parent-only-identity"),fauxAssistantMessage("child-only-result")]);
    await parent.prompt("记录一项任务");
    const child = await createPiSession({...env.opts,sessionDir:sessionSubagentsDirectory(parent.sessionFile!),
      workerRole:{caller:"em",role},canUseTool:async()=>({behavior:"deny",message:"offline fixture"}),deliveryMode:"task"});
    const id = child.sessionId;
    try {
      child.sessionManager.appendCustomEntry("em-execution-role", {template:role.template,profile:role.profile,profileRevision:role.profileRevision,mode:"readonly", parentId:parent.sessionId, delegationId:"offline-delegation", index:0});
      await child.prompt("核对本地文件");
    } finally { await disposePiSession(child); }
    const before = fs.readFileSync(parent.sessionFile!);
    const scope = () => parentSubagents(env.cwd,parent.sessionId,()=>{});
    expect(await (await scope()).list()).toMatchObject([{id,running:false}]);
    const { createReadAgentLogTool } = await import("./agent-service");
    const log = await createReadAgentLogTool(parent.sessionId, env.cwd);
    // No live registry record exists: resolve this owner-verified child after a restart.
    const persisted = await log.execute("read", { delegation_id: "offline-delegation", index: 0 }, undefined, undefined, {} as never);
    expect(JSON.stringify(persisted)).toContain("child-only-result");
    await expect(log.execute("read", { delegation_id: "another-delegation", index: 0 }, undefined, undefined, {} as never)).rejects.toThrow("不属于当前会话");
    const seen:string[]=[];
    const events:string[]=[];
    env.faux.setResponses(["first-child-reply","second-child-reply"].map(answer=>ctx=>{
      seen.push(JSON.stringify(ctx.messages));return fauxAssistantMessage(answer);
    }));
    for(const text of ["再看一下", "换个角度解释刚才的结果"]) {
      await (await scope()).followUp(id,text,env.opts.store,undefined,ev=>events.push(ev.type));
    }
    const png=fs.readFileSync(path.resolve("assets/icon.png"));
    await expect((await scope()).followUp(id,"",env.opts.store,undefined,undefined,[
      {name:"broken.png",data:new Uint8Array(png.subarray(0,10))}])).rejects.toThrow("图片");
    env.faux.setResponses([ctx=>{seen.push(JSON.stringify(ctx.messages));return fauxAssistantMessage("files received");}]);
    await (await scope()).followUp(id,"",env.opts.store,undefined,undefined,[
      {name:"图片.png",data:new Uint8Array(png)},
      {name:"资料.md",data:new TextEncoder().encode("document-only-sentinel")}]);
    expect(seen[2]).toContain("document-only-sentinel");
    expect(seen[2]).toContain("image/png");
    const upload = (await (await scope()).history(id)).filter(row=>row.type==="user").at(-1)!;
    expect(upload.message).toMatchObject({subagentDocuments:["资料.md"],content:expect.arrayContaining([expect.objectContaining({type:"image"})])});
    expect(JSON.stringify(upload.message)).not.toContain("document-only-sentinel");
    await expect((await scope()).followUp(id,"",env.opts.store,undefined,undefined,[{name:"../outside.md",data:new Uint8Array([1])}])).rejects.toThrow();
    const archive = "DOCUMENT_START" + "字".repeat(112_000) + "DOCUMENT_END";
    let documentId: string | undefined;
    env.faux.setResponses([
      ctx => {
        const current = [...ctx.messages].reverse().find(msg => msg.role === "user");
        const wire = typeof current?.content === "string" ? current.content :
          current?.content.map((part: { type: string; text?: string }) => part.type === "text" ? part.text : "").join("");
        documentId = /"documentId":"([^"]+)"/u.exec(wire ?? "")?.[1];
        expect(wire).not.toContain("DOCUMENT_START");
        if(!documentId)throw new Error("Missing uploaded document ID");
        return fauxAssistantMessage(fauxToolCall("read_subagent_document", { id: documentId, offset: archive.length - 12 }), { stopReason:"toolUse" });
      },
      ctx => {
        expect(JSON.stringify(ctx.messages.filter(message => message.role === "toolResult"))).toContain("DOCUMENT_END");
        return fauxAssistantMessage("文档尾部已读取。");
      },
    ]);
    await (await scope()).followUp(id,"检查长文档结尾",env.opts.store,undefined,undefined,[
      {name:"长文档.md",data:new TextEncoder().encode(archive)}]);
    const archiveBranch = await (await scope()).historyBranch(id);
    expect(archiveBranch.filter(e=>e.type === "custom" && e.customType === "em-subagent-document")).toMatchObject([{data:{id:documentId,text:archive}}]);
    env.faux.setResponses([
      () => {
        if(!documentId)throw new Error("Missing persisted document ID");
        return fauxAssistantMessage(fauxToolCall("read_subagent_document", { id: documentId }), { stopReason:"toolUse" });
      },
      ctx => {
        const replies = ctx.messages.filter(message => message.role === "toolResult");
        expect(JSON.stringify(replies.at(-1))).toContain("DOCUMENT_START");
        return fauxAssistantMessage("重新打开也能读取。");
      },
    ]);
    await (await scope()).followUp(id,"再看长文档开头",env.opts.store);
    expect(seen[0]).toContain("child-only-result");
    expect(seen[1]).toContain("first-child-reply");
    expect(seen.join("")).not.toContain("parent-only-identity");
    expect(events).toContain("message");
    expect(events.filter(e=>e==="user_message")).toHaveLength(2);
    expect(JSON.stringify(await (await scope()).history(id))).toContain("second-child-reply");
    expect(fs.readFileSync(parent.sessionFile!)).toEqual(before);
  },30000);

  it("pins only a finished Mint reply in the current SDK session, shares checklist state with the user, and preserves it across UI saves", async ()=>{
    const {getPins,checkPinItem,savePinLayout,dockPin}=await import("./pin-service");
    const env=await setup(), mint=await env.create();
    const call=(args:Parameters<typeof fauxToolCall>[1])=>fauxAssistantMessage(fauxToolCall("conversation_pin",args),{stopReason:"toolUse"});
    env.faux.setResponses([call({action:"next_reply"}),fauxAssistantMessage("请确认是否发布这个版本。")]);
    await mint.prompt("等我决定的那条，留在窗口里。");
    const [report]=getPins(mint.sessionId);
    expect(report?.content).toBe("请确认是否发布这个版本。");
    expect(report?.minimized).toBeUndefined();
    const entry=mint.sessionManager.getEntry(report!.sourceEntryId!);
    expect(entry).toMatchObject({type:"message",message:{role:"assistant"}});
    env.faux.setResponses([call({action:"reply",entryId:entry!.id,edge:"right"}),fauxAssistantMessage("已保留。")]);
    await mint.prompt("把刚刚那条再钉一下");expect(getPins(mint.sessionId)).toHaveLength(1);
    expect(getPins(mint.sessionId)[0]?.minimized).toBeUndefined();
    const secondReply=mint.sessionManager.getBranch().at(-1)!;
    env.faux.setResponses([call({action:"reply",entryId:secondReply.id,edge:"right"}),fauxAssistantMessage("新钉住的便签已靠右。")]);
    await mint.prompt("把另一条已经写好的答复靠右钉住。");
    expect(getPins(mint.sessionId).find(p=>p.sourceEntryId===secondReply.id)).toMatchObject({minimized:true,edge:"right",x:-1,y:-1});
    const user=mint.sessionManager.getBranch().find(e=>e.type==="message" && e.message.role==="user")!;
    env.faux.setResponses([call({action:"reply",entryId:user.id}),fauxAssistantMessage("不能钉用户消息。")]);
    await mint.prompt("能改成把我的原话放上去吗？"); expect(getPins(mint.sessionId)).toHaveLength(2);
    env.faux.setResponses([call({action:"checklist",title:"发布验收",edge:"left",items:["核对安装包","核对版本号"]}),fauxAssistantMessage("清单已建立。")]);
    await mint.prompt("给我做个能逐项打勾的验收单");
    const list=getPins(mint.sessionId).find(p=>p.checklist)!;
    expect(list).toMatchObject({minimized:true,edge:"left",x:-1,y:-1});
    const first=list.checklist!.items[0]!,second=list.checklist!.items[1]!;
    const saved=checkPinItem(mint.sessionId,list.id,first.id,true);
    expect(saved.changed).toBe(true);
    expect(saved.checklist.items.map(i=>i.checked)).toEqual([true,false]);
    expect(checkPinItem(mint.sessionId,list.id,first.id,true).changed).toBe(false);
    savePinLayout(mint.sessionId,[{...report!,x:60,y:70},list]);
    env.faux.setResponses([call({action:"check",pinId:list.id,itemId:second.id,checked:true}),fauxAssistantMessage("第二项也确认了。")]);
    await mint.prompt("版本号我也核对好了");
    expect(getPins(mint.sessionId).find(p=>p.id===list.id)!.checklist!.items.map(i=>i.checked)).toEqual([true,true]);
    env.faux.setResponses([call({action:"list"}),call({action:"dock",pinId:report!.id,edge:"left"}),fauxAssistantMessage("原便签已收起。")]);
    await mint.prompt("把已经钉住的那张报告收在左边。");
    expect(getPins(mint.sessionId)).toHaveLength(3);
    expect(getPins(mint.sessionId).find(p=>p.id===report!.id)).toMatchObject({...report,x:60,y:70,minimized:true,edge:"left"});
    expect(mint.sessionManager.getBranch().some(e=>e.type==="message" && e.message.role==="toolResult" &&
      e.message.content.some(c=>c.type==="text" && c.text.includes('"pins":') && c.text.includes(report!.id)))).toBe(true);
    const {editPin,pinAssistantReply}=await import("./pin-service");
    env.faux.setResponses([call({action:"read",pinId:report!.id}),call({action:"edit",pinId:report!.id,revision:0,title:"新标题",content:"只更新便签"}),fauxAssistantMessage("已更新。")]);
    await mint.prompt("把刚才的便签改一下，原话保留");
    expect(pinAssistantReply(mint.sessionId,entry!.id,report!.content)).toEqual({id:report!.id,alreadyPinned:true});
    savePinLayout(mint.sessionId,[report!]);
    expect(getPins(mint.sessionId).find(p=>p.id===report!.id)).toMatchObject({title:"新标题",content:"只更新便签",revision:1,sourceEntryId:entry!.id});
    expect(()=>editPin(mint.sessionId,report!.id,{revision:0,content:"旧内容"})).toThrow("PIN_CONFLICT");
    env.faux.setResponses([call({action:"edit",pinId:list.id,revision:0,rows:[{id:second.id,text:"核对新版本"},{text:"新条目"},{id:first.id,text:first.text}]}),fauxAssistantMessage("清单已更新。")]);
    await mint.prompt("在两个条目之间加一条，第二项移到最上面");
    const updated=getPins(mint.sessionId).find(p=>p.id===list.id)!.checklist!.items;
    expect(updated.map(i=>[i.text,i.checked])).toEqual([["核对新版本",true],["新条目",false],[first.text,true]]);
    expect(()=>editPin(mint.sessionId,list.id,{revision:1,rows:[{id:"foreign",text:"越界"}]})).toThrow();
    expect(()=>editPin(mint.sessionId,list.id,{revision:1,rows:[{id:first.id,text:"跳过",checked:true}]})).toThrow();
    expect(editPin(mint.sessionId,list.id,{revision:1,rows:[{id:first.id,text:first.text}]}).items).toHaveLength(1);
    const {getAssistantPinText}=await import("./session-service");
    expect(await getAssistantPinText(mint.sessionId,env.cwd,entry!.id)).toBe(report!.content);
    await expect(getAssistantPinText(mint.sessionId,env.cwd,user.id)).rejects.toThrow();
    await expect(getAssistantPinText(mint.sessionId,env.root,entry!.id)).rejects.toThrow();
    const other=await env.create();
    env.faux.setResponses([call({action:"reply",entryId:entry!.id}),fauxAssistantMessage("本会话没有这条回复。")]);
    await other.prompt("把其他会话那条报告钉过来"); expect(getPins(other.sessionId)).toEqual([]);
    expect(()=>checkPinItem(other.sessionId,list.id,first.id,false)).toThrow();
    expect(()=>editPin(other.sessionId,report!.id,{revision:1,title:"错误"})).toThrow();
    expect(()=>dockPin(other.sessionId,report!.id)).toThrow("找不到本会话便签");
    env.faux.setResponses([call({action:"next_reply"}),fauxAssistantMessage("部分内容", {stopReason:"length"})]);
    await other.prompt("这版报告写好再钉");
    expect(getPins(other.sessionId)).toEqual([]);
    env.faux.setResponses([fauxAssistantMessage("另一个话题")]);
    await other.prompt("换个话题"); expect(getPins(other.sessionId)).toEqual([]);
    env.faux.setResponses([call({action:"next_reply",edge:"left"}),fauxAssistantMessage("新答复靠左。")]);
    await other.prompt("这次答复钉在左边，收起来。");
    expect(getPins(other.sessionId)[0]).toMatchObject({minimized:true,edge:"left",content:"新答复靠左。"});

  });
  it.each([
    ["mint", MINT_SYSTEM_PROMPT, "conversation"], ["子代理", "EasyMint 任务会话", "task"],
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

  it("shows the last applied files, not the current disk view, until the next turn", async () => {
    const env = await setup({ "AGENTS.md": "PROJECT", "CLAUDE.md": "HIDDEN_PROJECT" });
    const sent: string[] = [];
    env.faux.setResponses(Array.from({ length: 3 }, () => ctx => {
      sent.push(getCurrentSystemPrompt(ctx.messages));
      return fauxAssistantMessage("ok");
    }));
    const session = await env.create();
    expect(getMintSessionRules(session)).toBeNull();
    await session.prompt("first");
    const loaded = getMintSessionRules(session)!;
    expect(loaded.pending).toBe(false);
    expect(loaded.sources).toMatchObject([
      { scope: "project", state: "loaded", bytes: 7, path: expect.stringMatching(/AGENTS[.]md$/) },
      { scope: "project", state: "skipped", selectedInstead: loaded.sources[0].path, path: expect.stringMatching(/CLAUDE[.]md$/) },
    ]);
    const saved = saveMintRules("NEW_GLOBAL", null);
    expect(getMintSessionRules(session)).toEqual({ ...loaded, pending: true });
    expect(sent[0]).not.toContain("NEW_GLOBAL");
    await session.prompt("second");
    const updated = getMintSessionRules(session)!;
    expect(updated.pending).toBe(false);
    expect(updated.sources[0]).toMatchObject({ scope: "global", state: "loaded", bytes: 10 });
    expect(sent[1]).toContain("NEW_GLOBAL");
    expect(sent[1]).not.toContain("HIDDEN_PROJECT");
    expect(JSON.stringify(updated)).not.toContain("NEW_GLOBAL");
    fs.writeFileSync(path.join(env.opts.agentDir, "AGENTS.override.md"), "");
    expect(getMintSessionRules(session)).toEqual(updated);
    saveMintRules("NEWER_GLOBAL", saved.revision);
    await session.prompt("third");
    const final = getMintSessionRules(session)!;
    expect(final.sources.slice(0, 2)).toMatchObject([
      { scope: "global", state: "empty" }, { scope: "global", state: "skipped", selectedInstead: final.sources[0].path },
    ]);
    expect(sent[2]).not.toContain("NEWER_GLOBAL");
    await disposePiSession(session);
    expect(getMintSessionRules(session)).toBeNull();
  });

  it("uses only Mint's own global AGENTS and the project's AGENTS on create, refresh and resume", async () => {
    const env=await setup({"AGENTS.md":"MINT_PROJECT_RULE"});
    const foreign=path.join(env.root,".claude");
    fs.mkdirSync(foreign);
    fs.writeFileSync(path.join(foreign,"CLAUDE.md"),"FOREIGN_HOME_CLAUDE");
    fs.writeFileSync(path.join(env.opts.agentDir,"CLAUDE.md"),"FOREIGN_AGENT_DIR_CLAUDE");
    const own=path.join(env.opts.agentDir,"AGENTS.md");
    fs.writeFileSync(own,"MINT_GLOBAL_RULE");
    const prompts:string[]=[];
    env.faux.setResponses(Array.from({length:3},()=>ctx=>{
      prompts.push(getCurrentSystemPrompt(ctx.messages));
      return fauxAssistantMessage("ok");
    }));
    const first=await env.create();
    await first.prompt("核对项目规则");
    fs.writeFileSync(own,"MINT_GLOBAL_UPDATED");
    markProjectRuleChanged(own);
    await first.prompt("继续");
    const resumeSessionFile=first.sessionFile!;
    await disposePiSession(first);
    const resumed=await resumePiSession({...env.opts,resumeSessionFile});
    sessions.push(resumed);
    await resumed.prompt("接着做");
    expect(prompts).toHaveLength(3);
    for (const [index,prompt] of prompts.entries()) {
      const expected=index===0?"MINT_GLOBAL_RULE":"MINT_GLOBAL_UPDATED";
      expect(prompt.split(expected)).toHaveLength(2);
      expect(prompt.split("MINT_PROJECT_RULE")).toHaveLength(2);
      expect(prompt).not.toMatch(/FOREIGN_(HOME|AGENT_DIR)_CLAUDE/);
    }
    expect(fs.readFileSync(path.join(foreign,"CLAUDE.md"),"utf8")).toBe("FOREIGN_HOME_CLAUDE");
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
      expect(prompt.split("默认使用 EasyMint 内置浏览器")).toHaveLength(2);
      expect(prompt).toContain("不主动启动或调用系统浏览器");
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
  it("refreshes controlled and external rule edits independent of user wording",async()=>{
    const env=await setup({"AGENTS.md":"ORIGINAL_RULE"}),requests:string[]=[];
    env.faux.setResponses(Array.from({length:4},()=>ctx=>{requests.push(getCurrentSystemPrompt(ctx.messages));return fauxAssistantMessage("DONE");}));
    const session=await env.create("ROLE");const reload=vi.spyOn(session,"reload");
    await session.prompt("first");
    fs.writeFileSync(path.join(env.cwd,"AGENTS.md"),"CONTROLLED_RULE");markProjectRuleChanged(path.join(env.cwd,"AGENTS.md"));await session.prompt("second");
    fs.writeFileSync(path.join(env.cwd,"AGENTS.override.md"),"NEW_OVERRIDE");await session.prompt("按刚才的约定继续。");
    fs.unlinkSync(path.join(env.cwd,"AGENTS.override.md"));fs.writeFileSync(path.join(env.cwd,"AGENTS.md"),"");markProjectRuleChanged(path.join(env.cwd,"AGENTS.md"));await session.prompt("last");
    expect(requests[0]).toContain("ORIGINAL_RULE");expect(requests[1]).toContain("CONTROLLED_RULE");expect(requests[2]).toContain("NEW_OVERRIDE");expect(requests[2]).not.toContain("CONTROLLED_RULE");expect(requests[3]).not.toContain("NEW_OVERRIDE");expect(reload).not.toHaveBeenCalled();
  });

});
