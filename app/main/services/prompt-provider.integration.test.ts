import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModelRuntime, type AgentSession, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getCurrentSystemPrompt, getCurrentTools, type Context } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./pi-init", async original => ({ ...await original<object>(), getModelRuntime: vi.fn() }));
const compactionFixture = vi.hoisted(() => ({ supplySummary: true }));
vi.mock("./mcp-runtime", () => ({
  createMcpSessionExtensions: async () => [{ name: "forced-prompt-fixture", factory: (pi: ExtensionAPI) => {
    pi.on("before_agent_start", event => ({ systemPrompt: `${event.systemPrompt}\nEXTENSION_BASE` }));
    pi.on("input", event => event.text === "INTERCEPT_FIXTURE" ? { action: "handled" } : undefined);
    pi.on("session_before_compact", event => {
      if (!event.willRetry || !compactionFixture.supplySummary) return;
      const kept = event.branchEntries.filter(entry => entry.type === "message" && entry.message.role === "user").at(-1);
      if (kept) return { compaction: { summary: "OVERFLOW_FIXTURE_SUMMARY", firstKeptEntryId: kept.id, tokensBefore: event.preparation.tokensBefore } };
    });
  } }], disposeMcpSession: async () => {},
}));
let root: string;
let session: AgentSession | undefined;
beforeEach(() => {
  compactionFixture.supplySummary = true;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "em-forced-prompt-"));
  vi.stubEnv("EASYMINT_HOME", root); vi.stubEnv("PI_CODING_AGENT_DIR", path.join(root, "agent")); vi.resetModules();
});
afterEach(async () => {
  if (session) await (await import("./pi-session")).disposePiSession(session);
  session = undefined; vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
it("delivers current role/modes/visuals under a forced extension and leaves experience delivery untouched", async () => {
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "forced-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false });
  const { getModelRuntime } = await import("./pi-init"); vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const manager = await import("./system-prompt-manager");
  const { Store } = await import("./store");
  const { createPiSession } = await import("./pi-session");
  const { createUserTodoTool } = await import("./tools/user-todo-tool");
  const { createTaskTool } = await import("./task/tool");
  const { saveProjectDesign } = await import("./project-design");
  const requests: Array<{ prompt: string; payload: string }> = [];
  faux.setResponses([0, 1].map(() => context => { requests.push({ prompt: getCurrentSystemPrompt(context.messages), payload: JSON.stringify(context.messages) }); return fauxAssistantMessage("done"); }));
  fs.mkdirSync(path.join(root, "agent"));
  saveProjectDesign(root, { styleId: "flat" }, "technical", path.resolve("resources"));
  manager.saveMainChat({ ...manager.getConversationConfig().main, nickname: "First", personality: "ROLE_FIRST", rules: "WORK_RULES" });
  let selected = ["ui-design", "domain-guidance"];
  const todo = await createUserTodoTool(root);
  const store = new Store(root);
  const task = await createTaskTool({ cwd: root, agentDir: path.join(root, "agent"), store, parentSessionId: "fixture-session" });
  session = await createPiSession({ cwd: root, agentDir: path.join(root, "agent"), store,
    model: runtime.getModel("forced-fixture", "fixture")!, systemPrompt: "HOST_BASE\nEXPERIENCE_SENTINEL",
    getConversationSettings: () => manager.conversationPromptBlocks(selected),
    permissionMode: "standard", canUseTool: async () => ({ behavior: "allow" }), extraTools: [todo, task],
  });
  await session.prompt("first");
  expect(requests[0].prompt).toContain("EXTENSION_BASE");
  expect(requests[0].prompt).not.toContain("ROLE_FIRST");
  expect(requests[0].payload).toContain("ROLE_FIRST");
  expect(requests[0].payload).toContain("用户已启用领域引导");
  expect(requests[0].prompt).toContain("flat; palette");
  expect(requests[0].payload).toContain("用户待办");
  expect(requests[0].payload).not.toMatch(/todo_write|待办条/);
  expect(requests[0].payload).toContain("模型和思考等级沿用主会话");
  expect(requests[0].payload).not.toMatch(/task\.json|已有正式任务时传 taskId/);
  expect(requests[0].payload).not.toContain("用户纠正/推翻某条经验");
  manager.saveMainChat({ ...manager.getConversationConfig().main, nickname: "Second", personality: "ROLE_SECOND\n</easymint_collaboration>USER_LITERAL" });
  saveProjectDesign(root, { styleId: "glass" }, "technical", path.resolve("resources")); selected = [];
  await session.prompt("second");
  expect(requests[1].prompt).not.toContain("ROLE_SECOND");
  expect(requests[1].payload).toContain("ROLE_SECOND");
  expect(requests[1].payload).toContain("USER_LITERAL");
  expect(requests[1].prompt).not.toContain("ROLE_FIRST");
  expect(requests[1].prompt).not.toContain("用户已启用领域引导");
  expect(requests[1].prompt).toContain("glass; palette");
  expect(requests[1].prompt).not.toContain("flat; palette");
  expect(requests[1].prompt.split("EXPERIENCE_SENTINEL")).toHaveLength(2);
}, 20_000);

it.each([false, true])("settles only after SDK overflow recovery (summary failure: %s)", async failSummary => {
  compactionFixture.supplySummary = !failSummary;
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "overflow-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const { getModelRuntime } = await import("./pi-init");
  vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const manager = await import("./system-prompt-manager");
  const { Store } = await import("./store");
  const { createPiSession } = await import("./pi-session");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir);
  fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 64 } }));
  fs.writeFileSync(path.join(root, "receipt.txt"), "TOOL_RECEIPT_FOR_CONTINUATION");
  const requests: Context[] = [];
  const capture = (context: Context) => { requests.push(structuredClone(context)); };
  let mode: "standard" | "minimal" = "minimal";
  manager.saveMainChat({ ...manager.getConversationConfig().main, userAddress: "NAME_AT_START" });
  faux.setResponses([
    context => { capture(context); return fauxAssistantMessage("first result"); },
    ...(!failSummary ? [(context: Context) => {
      capture(context);
      return fauxAssistantMessage(fauxToolCall("read", { path: "receipt.txt" }), { stopReason: "toolUse" });
    }] : []),
    context => {
      capture(context);
      mode = "standard";
      manager.saveMainChat({ ...manager.getConversationConfig().main, userAddress: "NAME_FOR_NEXT_RUN" });
      return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Your input exceeds the context window of this model" });
    },
    context => {
      capture(context);
      return failSummary ? fauxAssistantMessage("", { stopReason: "error", errorMessage: "400 fixture summary failed" })
        : fauxAssistantMessage("retry result");
    },
    context => { capture(context); return fauxAssistantMessage("next result"); },
  ]);
  session = await createPiSession({ cwd: root, agentDir, store: new Store(root), model: runtime.getModel("overflow-fixture", "fixture")!,
    systemPrompt: "STABLE", permissionMode: "standard", canUseTool: async () => ({ behavior: "allow" }),
    getConversationSettings: () => manager.conversationPromptBlocks([], undefined, mode),
  });
  await session.prompt(`FIRST ${"repeated history ".repeat(150)}`);
  const second = await observePromptSettlement(session, "SECOND");
  expect(second.events.filter(event => event.type === "error")).toEqual([]);
  expect(second.events.filter(event => event.type === "compaction_finished")).toHaveLength(1);
  expect(second.settled).toHaveLength(1);
  if (failSummary) {
    expect(requests).toHaveLength(3); // no retry after SDK rejected the summarization
    expect(session.getLastAssistantText()).toBe("first result");
    expect(second.settled[0]).toMatchObject({
      result: { outcome: "failed" },
      error: { type: "error", operation: "compaction", message: expect.stringContaining("400 fixture summary failed") },
    });
    expect(second.events.some(event => event.type === "compacted")).toBe(false);
    return;
  }
  expect(second.settled[0]).toMatchObject({ result: { outcome: "completed" }, error: undefined });
  expect(second.events.filter(event => event.type === "compacted")).toHaveLength(1);
  expect(second.events.filter(event => event.type === "tool_progress")).toHaveLength(1);
  expect(requests).toHaveLength(4);
  expect(JSON.stringify(requests[3].messages)).toContain("OVERFLOW_FIXTURE_SUMMARY");
  expect(JSON.stringify(requests[3].messages)).toContain("TOOL_RECEIPT_FOR_CONTINUATION");
  // The settings snapshot from the start of this run survives recovery, not the premature next-run update.
  expect(JSON.stringify(requests[3].messages)).toContain("NAME_AT_START");
  expect(JSON.stringify(requests[3].messages)).toContain("一句话够用就不展开");
  expect(JSON.stringify(requests[3].messages)).not.toContain("NAME_FOR_NEXT_RUN");
  await session.prompt("THIRD");
  expect(JSON.stringify(requests[4].messages.at(-1))).toContain("NAME_FOR_NEXT_RUN");
  expect(JSON.stringify(requests[4].messages.at(-1))).toContain("长任务开始");
}, 20_000);

async function observePromptSettlement(target: AgentSession, text: string) {
  const { createProjectRunEventBridge } = await import("./event-bridge");
  const events: import("./event-bridge").PiChatEvent[] = [];
  const settled: Parameters<Parameters<typeof createProjectRunEventBridge>[1]>[0][] = [];
  const unsubscribe = target.subscribe(createProjectRunEventBridge({ onEvent: event => events.push(event) },
    result => settled.push(result)));
  try { await target.prompt(text); } finally { unsubscribe(); }
  return { events, settled };
}

it("follows native retries, terminal provider errors, tool-only endings and intercepted inputs", async () => {
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "settlement-fixture", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const { getModelRuntime } = await import("./pi-init");
  vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const { Store } = await import("./store");
  const { createPiSession } = await import("./pi-session");
  const { Type } = await import("typebox");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir);
  fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ retry: { baseDelayMs: 1 } }));
  faux.setResponses([
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "529 overloaded" }),
    fauxAssistantMessage("retry succeeded"),
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "fixture permanent provider error" }),
    fauxAssistantMessage(fauxToolCall("fixture_receipt", {}), { stopReason: "toolUse" }),
    fauxAssistantMessage("", { stopReason: "aborted" }),
  ]);
  const execute = vi.fn(async () => ({ content: [{ type: "text" as const, text: "receipt" }], details: {}, terminate: true }));
  session = await createPiSession({ cwd: root, agentDir, store: new Store(root), model: runtime.getModel("settlement-fixture", "fixture")!,
    systemPrompt: "STABLE", permissionMode: "standard", canUseTool: async () => ({ behavior: "allow" }),
    extraTools: [{ name: "fixture_receipt", label: "Receipt", description: "Fixture", parameters: Type.Object({}), execute }],
  });
  const retried = await observePromptSettlement(session, "retry");
  expect(retried.events.some(event => event.type === "retry_state")).toBe(true);
  expect(retried.events.some(event => event.type === "error")).toBe(false);
  expect(retried.settled).toEqual([expect.objectContaining({ result: expect.objectContaining({ outcome: "completed" }), error: undefined })]);
  const failed = await observePromptSettlement(session, "provider fails");
  expect(failed.events.some(event => event.type === "error")).toBe(false);
  expect(failed.settled).toEqual([expect.objectContaining({ result: expect.objectContaining({ outcome: "failed" }), error: expect.objectContaining({ message: "fixture permanent provider error" }) })]);
  const toolOnly = await observePromptSettlement(session, "tool only");
  expect(execute).toHaveBeenCalledOnce();
  expect(toolOnly.settled).toEqual([expect.objectContaining({ result: expect.objectContaining({ outcome: "completed" }), error: undefined })]);
  const aborted = await observePromptSettlement(session, "abort");
  expect(aborted.settled).toEqual([expect.objectContaining({ result: expect.objectContaining({ outcome: "cancelled" }), error: undefined })]);
  const intercepted = await observePromptSettlement(session, "INTERCEPT_FIXTURE");
  expect(intercepted.settled).toEqual([]);
}, 20_000);

it("sends only one active output policy, preserving tools and complete provider text", async () => {
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(root, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "output-mode-fixture", models: [{ id: "fixture", reasoning: true, maxTokens: 4096 }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider); await runtime.refresh({ allowNetwork: false });
  const { getModelRuntime } = await import("./pi-init"); vi.mocked(getModelRuntime).mockResolvedValue(runtime);
  const { Store } = await import("./store");
  const manager = await import("./system-prompt-manager");
  const { createPiSession, disposePiSession, resumePiSession } = await import("./pi-session");
  const { bridgeSessionEvents } = await import("./event-bridge");
  const { createAskUserTool, getPendingAskSnapshots, respondAsk } = await import("./agent-service");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir);
  fs.writeFileSync(path.join(root, "fixture.txt"), "FILE_RECEIPT");
  let mode: "standard" | "minimal" = "standard";
  const requests: Context[] = [];
  const deliveryOptions: unknown[] = [];
  const script = (response: ReturnType<typeof fauxAssistantMessage>): import("@earendil-works/pi-ai/providers/faux").FauxResponseFactory => (context, options, _state, model) => {
    requests.push(structuredClone(context));
    deliveryOptions.push({
      model: model.id,
      provider: model.provider,
      reasoning: options?.reasoning,
      reasoningBudgets: options?.thinkingBudgets,
      maxTokens: options?.maxTokens ?? model.maxTokens,
      tools: structuredClone(getCurrentTools(context.messages)),
    });
    return response;
  };
  const fullReport = "# 说明\n\n第一段。\n\n## 第二段\n\n完整内容。";
  faux.setResponses([
    script(fauxAssistantMessage("常规回复")),
    script(fauxAssistantMessage(fauxToolCall("read", { path: "fixture.txt" }), { stopReason: "toolUse" })),
    script(fauxAssistantMessage("已完成。")),
    script(fauxAssistantMessage(fullReport)),
    // Verify that the mode never hides text the provider still chooses to emit.
    script(fauxAssistantMessage([{ type: "text", text: "需要你决定。" }, fauxToolCall("ask_user", {
      questions: [{ id: "approval", question: "确认发布吗？", options: [{ value: "review", label: "只审阅" }] }],
    })], { stopReason: "toolUse" })),
    script(fauxAssistantMessage("只完成了审阅。")),
    script(fauxAssistantMessage("后台核对完成。")),
    script(fauxAssistantMessage("恢复常规。")),
  ]);
  const opts = {
    cwd: root, agentDir, store: new Store(root), model: runtime.getModel("output-mode-fixture", "fixture")!,
    thinkingLevel: "low" as const,
    systemPrompt: "STABLE", permissionMode: "standard",
    extraTools: [await createAskUserTool("fixture-ask")],
    getConversationSettings: () => manager.conversationPromptBlocks([], undefined, mode),
  };
  session = await createPiSession(opts);
  const raw: string[][] = [];
  const emitted: import("./event-bridge").PiChatEvent[] = [];
  const subscribe = (target: AgentSession) => target.subscribe(event => {
    if (event.type === "message_end" && event.message.role === "assistant") {
      raw.push(event.message.content.flatMap(block => block.type === "text" ? [block.text] : []));
    }
    bridgeSessionEvents(event, { onEvent: event => emitted.push(event) });
  });
  const unsubscribe = subscribe(session);
  await session.prompt("平时的对话");
  mode = "minimal";
  await session.prompt("读一下这个文件，完成就告诉我。");
  unsubscribe();
  const resumeSessionFile = session.sessionFile!;
  await disposePiSession(session);
  session = await resumePiSession({ ...opts, resumeSessionFile });
  const unsubscribeResumed = subscribe(session);
  await session.prompt("给我完整的 Markdown 说明");
  const approval = session.prompt("先审，发布要问我");
  try {
    await vi.waitFor(() => expect(getPendingAskSnapshots("fixture-ask")).toHaveLength(1));
    expect(raw.at(-1)).toEqual(["需要你决定。"]);
    const ask = getPendingAskSnapshots("fixture-ask")[0]!;
    expect(ask.questions[0]?.question).toBe("确认发布吗？");
    expect(respondAsk(ask.requestId, [{ questionId: "approval", values: ["review"] }])).toBe("fixture-ask");
  } finally {
    for (const ask of getPendingAskSnapshots("fixture-ask")) respondAsk(ask.requestId, null);
    await approval;
  }
  const { systemMessage } = await import("../../shared/prompts");
  await session.sendCustomMessage(systemMessage("delegation", "ASYNC_COMPLETION_RECEIPT"), { triggerTurn: true });
  mode = "standard";
  await session.prompt("恢复常规输出");
  unsubscribeResumed();
  const decodeUpdates = (context: Context) => context.messages.flatMap(message => {
    if (message.role !== "user") return [];
    const content = typeof message.content === "string" ? [message.content] : message.content.flatMap(block => block.type === "text" ? [block.text] : []);
    return content.filter(text => text.startsWith("EasyMint 主对话设置更新")).map(text => JSON.parse(text.slice(text.indexOf("\n") + 1))["输出方式"]).filter(Boolean);
  });
  const active = requests.map(request => decodeUpdates(request).at(-1));
  expect(active[0]).toContain("长任务开始");
  expect(active.slice(1, 7)).toEqual(Array(6).fill(active[1]));
  expect(active[1]).toContain("一句话够用就不展开");
  expect(active[1]).toContain("你的内部推理和思考不受此要求影响");
  expect(active[1]).toContain("执行范围与交付质量保持不变");
  expect(active[1]).toContain("按任务需要充分分析、查证、使用工具和验证");
  expect(active[1]).toContain("省去例行播报、逐步操作解说、重复解释和不必要的格式");
  expect(active[1]).toContain("主动简短报告关键进展、影响结果的问题、重要变化和必要指标");
  expect(active[1]).toContain("验证没通过");
  expect(deliveryOptions[0]).toMatchObject({ model: "fixture", reasoning: "low", tools: expect.arrayContaining([expect.objectContaining({ name: "read" })]) });
  expect(deliveryOptions[1]).toEqual(deliveryOptions[0]);
  expect(deliveryOptions[2]).toEqual(deliveryOptions[0]);
  expect(active[1]).toContain("按要求完整提供");
  expect(active[0]).not.toContain("已关闭极简输出模式");
  expect(active[1]).toMatch(/^已开启极简输出模式。/);
  expect(active[7]).toBe(`已关闭极简输出模式。请正常回答。\n${active[0]}`);
  expect(decodeUpdates(requests[7]!)).toHaveLength(3);
  const offContext = JSON.stringify(requests[7]!.messages);
  expect(offContext.lastIndexOf("恢复常规输出")).toBeLessThan(offContext.lastIndexOf("已关闭极简输出模式"));
  expect(getCurrentSystemPrompt(requests[7]!.messages)).toBe(getCurrentSystemPrompt(requests[0]!.messages));
  expect(decodeUpdates(requests[3]!)).toHaveLength(2);
  expect(getCurrentSystemPrompt(requests[1]!.messages)).toBe(getCurrentSystemPrompt(requests[0]!.messages));
  expect(getCurrentSystemPrompt(requests[1]!.messages)).not.toContain("长任务开始");
  expect(JSON.stringify(requests[2]!.messages)).toContain("FILE_RECEIPT");
  expect(JSON.stringify(requests[5]!.messages)).toContain("只审阅(review)");
  expect(JSON.stringify(requests[6]!.messages)).toContain("ASYNC_COMPLETION_RECEIPT");
  expect(raw).toEqual([["常规回复"], [], ["已完成。"], [fullReport], ["需要你决定。"], ["只完成了审阅。"], ["后台核对完成。"], ["恢复常规。"]]);
  expect(emitted.some(event => event.type === "message" && !event.partial &&
    event.blocks?.some(block => block.type === "text" && block.text === "需要你决定。"))).toBe(true);
  expect(emitted.some(event => event.type === "message" && !event.partial &&
    event.blocks?.some(block => block.type === "text" && block.text === fullReport))).toBe(true);
});
