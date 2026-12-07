import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, estimateTokens, ModelRuntime, SessionManager, SettingsManager,
  type AgentSession, type CreateAgentSessionOptions, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { acceptMintBotCut, compactionTailTokens, foregroundCompaction, finishedRounds, installMintBotRequestPolicy, mintBotCompaction, projectionMeasure,
  MintBotIdle } from "./mintbot-compaction";

const directories: string[] = [];
const sessions = new Set<AgentSession>();
function gate() {
  let open!: () => void;
  const ready = new Promise<void>(resolve => { open = resolve; });
  return { ready, open };
}

afterEach(() => {
  vi.useRealTimers();
  for (const session of sessions) session.dispose();
  sessions.clear();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function fixture(window = 12000) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mintbot-compact-"));
  directories.push(dir);
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: path.join(dir, "auth.json"), allowModelNetwork: false });
  const faux = fauxProvider({ provider: "mintbot-compaction-fixture", models: [{ id: "local", contextWindow: window, maxTokens: 800 }], tokensPerSecond: 0 });
  runtime.registerNativeProvider(faux.provider);
  await runtime.refresh({ allowNetwork: false });
  const model = faux.getModel();
  const manager = SessionManager.inMemory(dir);
  let added = 0;
  const fill = (count: number, incomplete = false, repetitions = 18) => {
    for (let i = 0; i < count; i++) {
      const id = "r" + (++added);
      manager.appendCustomEntry("mintbot-input", id);
      manager.appendMessage({ role: "user", content: "question " + id + " " + "context ".repeat(repetitions), timestamp: Date.now() });
      if (incomplete) continue;
      manager.appendMessage(fauxAssistantMessage("answer " + id + " " + "detail ".repeat(repetitions)));
      manager.appendCustomEntry("mintbot-input-end", id);
    }
  };
  function sample(tokens: number, stale = false) {
    const leaf = [...manager.buildSessionProjection().entries].reverse().find(entry => entry.messages.length > 0)?.sourceEntry.id;
    manager.appendCustomEntry("mintbot-budget", { model: model.provider + "/" + model.id, window, projectedLeaf: stale ? "old" : leaf, tokens });
  }
  async function create(signal: AbortSignal, maintenance: boolean, options: {
    extensions?: InlineExtension[]; tools?: CreateAgentSessionOptions["customTools"];
    projection?: Parameters<typeof installMintBotRequestPolicy>[2]["projection"];
  } = {}) {
    const settings = SettingsManager.inMemory({ compaction: foregroundCompaction(window, model.maxTokens) });
    if (maintenance) {
      settings.getCompactionKeepRecentTokens = () => mintBotCompaction(window, model.maxTokens,
        compactionTailTokens(manager.getBranch(), manager.buildSessionProjection(), estimateTokens)).keepRecentTokens;
    }
    const guard: InlineExtension = { name: "fixture-cut", factory: pi => {
      pi.on("session_before_compact", event => {
        if (!maintenance || signal.aborted || !acceptMintBotCut(event, manager.buildSessionProjection())) return { cancel: true };
      });
    }};
    const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true,
      disabledBuiltinExtensions: ["mcp"], systemPrompt: "local controlled fixture", extensionFactories: [guard, ...(options.extensions ?? [])] });
    await loader.reload();
    const { session } = await createAgentSession({ cwd: dir, agentDir: dir, sessionManager: manager, modelRuntime: runtime, model,
      resourceLoader: loader, settingsManager: settings, customTools: options.tools, tools: options.tools?.map(tool => tool.name) ?? [] });
    sessions.add(session);
    await session.bindExtensions({ mode: "rpc" });
    await installMintBotRequestPolicy(session, estimateTokens, { signal, maintenance, check: () => {}, projection: options.projection });
    return session;
  }
  const openDraft = async (signal: AbortSignal) => ({ session: await create(signal, true), commit: () => {} });
  return { dir, faux, manager, fill, sample, create, openDraft };
}

function release(session: AgentSession) {
  sessions.delete(session);
  session.dispose();
  return Promise.resolve();
}

it("checks the idle delay, exact 75% threshold and complete-round threshold before the provider", async () => {
  const f = await fixture();
  f.fill(49);
  f.fill(2, true);
  f.sample(9000);
  f.faux.setResponses([fauxAssistantMessage("bounded summary")]);
  const idle = new MintBotIdle(() => true, f.openDraft, release);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(179_999);
  expect(idle.busy).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(finishedRounds(f.manager.getBranch(), f.manager.buildSessionProjection())).toBe(49);
  expect(f.faux.state.callCount).toBe(0);
  f.fill(1);
  f.sample(8999);
  idle.activity();
  await vi.advanceTimersByTimeAsync(180_000);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(0);
  f.sample(9000, true);
  idle.activity();
  await vi.advanceTimersByTimeAsync(180_000);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(0);
  f.sample(9000);
  idle.activity();
  await vi.advanceTimersByTimeAsync(180_000);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(1);
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(true);
  expect(finishedRounds(f.manager.getBranch(),f.manager.buildSessionProjection())).toBe(0);
});

it("measures a 128k conversation without a stored usage sample and preserves the latest 20 complete rounds", async () => {
  const capacity = 128_000;
  const f = await fixture(capacity);
  f.fill(50,false,520);
  f.fill(2,true,520);
  f.fill(5,false,520);
  const measure=await projectionMeasure(estimateTokens);
  const before=measure(f.manager.buildSessionProjection().messages);
  expect(before).toBeGreaterThanOrEqual(capacity * 0.75);
  expect(before).toBeLessThan(capacity);
  f.faux.setResponses([fauxAssistantMessage("只压早期已收口的事实")]);
  const idle = new MintBotIdle(() => true, f.openDraft, release);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(180_000);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  const projection = f.manager.buildSessionProjection().messages;
  expect(f.faux.state.callCount).toBe(1);
  expect(measure(projection)).toBeLessThan(capacity * 0.75);
  expect(projection.filter(message => message.role === "user")).toHaveLength(22);
  expect(JSON.stringify(projection)).toContain("question r36 ");
  expect(JSON.stringify(projection)).not.toContain("question r35 ");
  expect(f.manager.getEntries().some(entry => entry.type === "message" && entry.message.role === "user" &&
    String(entry.message.content).includes("question r1 "))).toBe(true);
});

it("skips the summary request if the latest full rounds cannot fit the SDK cut budget", async () => {
  const f = await fixture(4000);
  f.fill(30);
  f.fill(20,false,120);
  f.sample(3900);
  const idle = new MintBotIdle(() => true, f.openDraft, release);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(180_000);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(0);
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(false);
});

it("cancels during Pi preflight before its own controller exists and disposes the draft", async () => {
  const f = await fixture();
  f.fill(50);
  f.sample(9200);
  const preflight = gate(), resume = gate();
  const cleaning = gate(), clean = gate();
  const idle = new MintBotIdle(() => true, async signal => {
    const draft = await f.openDraft(signal);
    const { session } = draft;
    const abort = session.abort.bind(session);
    session.abort = async () => { preflight.open(); await resume.ready; await abort(); };
    return draft;
  }, async session => { cleaning.open(); await clean.ready; await release(session); });
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(180_000);
  try {
    await preflight.ready;
    const stopping = idle.cancel();
    expect(idle.busy).toBe(true);
    expect(f.faux.state.callCount).toBe(0);
    resume.open();
    await cleaning.ready;
    expect(idle.busy).toBe(true);
    clean.open();
    await stopping;
    expect(idle.busy).toBe(false);
    expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(false);
    expect(f.faux.state.callCount).toBe(0);
  } finally { resume.open(); clean.open(); await idle.cancel(); }
});

it("keeps at most one idle draft in flight after a slow provider cancels", async () => {
  const f = await fixture();
  f.fill(50);
  f.sample(9200);
  const entered = gate(), late = gate();
  let providerSignal: AbortSignal | undefined;
  f.faux.setResponses([async (_context, options) => {
    providerSignal = options?.signal;
    entered.open();
    await late.ready;
    return fauxAssistantMessage("late summary");
  }]);
  const dispose = vi.fn(release);
  const warning = vi.spyOn(console,"warn").mockImplementation(() => {});
  const idle = new MintBotIdle(() => true, f.openDraft, dispose);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(180_000);
  try {
    await entered.ready;
    const stopping = idle.cancel();
    expect(providerSignal?.aborted).toBe(true);
    expect(idle.busy).toBe(true);
    expect(dispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(idle.busy).toBe(true);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("已暂停"));
    idle.activity();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(f.faux.state.callCount).toBe(1);
    expect(dispose).not.toHaveBeenCalled();
    late.open();
    await stopping;
    expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(false);
    expect(dispose).toHaveBeenCalledOnce();
    idle.activity();
    await vi.advanceTimersByTimeAsync(180_000);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
    expect(f.faux.state.callCount).toBe(1);
  } finally { late.open(); await idle.cancel(); warning.mockRestore(); }
});

it("can retry a failed summary only after a new idle opportunity", async () => {
  const f = await fixture();
  f.fill(50);
  f.sample(9100);
  f.faux.setResponses([fauxAssistantMessage("", {stopReason:"error",errorMessage:"invalid test response"}),
    fauxAssistantMessage("summary at the next idle opportunity")]);
  const idle = new MintBotIdle(() => true, f.openDraft, release);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(180_000);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(false);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(f.faux.state.callCount).toBe(1);
  idle.activity();
  await vi.advanceTimersByTimeAsync(180_000);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(2);
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(true);
});

it("blocks an oversized context added by an extension before the provider, without automatic compaction", async () => {
  const f = await fixture(4000);
  const oversized: InlineExtension = { name: "late-context", factory: pi => {
    pi.on("context", event => ({messages: [...event.messages,{role:"user",content:"late context ".repeat(3000),timestamp:Date.now()}]}));
  }};
  const session = await f.create(new AbortController().signal, false, { extensions: [oversized] });
  await session.prompt("short input");
  expect(f.faux.state.callCount).toBe(0);
  expect(session.messages.at(-1)).toMatchObject({role:"assistant",stopReason:"error",errorMessage:expect.stringContaining("上下文预算")});
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(false);
});

it("filters the final projection first and leaves provider overflow without auto-summary or an implicit replay", async () => {
  const f = await fixture(4000);
  const seen: unknown[] = [];
  f.faux.setResponses([context => {
    seen.push(context.messages);
    return fauxAssistantMessage("",{stopReason:"error",errorMessage:"Your input exceeds the context window of this model"});
  }]);
  const extension: InlineExtension = { name: "late-filter-fixture", factory: pi => {
    pi.on("context", event => ({messages:[...event.messages,{role:"custom",customType:"later-report",
      content:"AFTER_CUTOFF_FIXTURE".repeat(3000),display:false,timestamp:Date.now()}]}));
  }};
  const session = await f.create(new AbortController().signal,false,{
    extensions:[extension],
    projection: messages => messages.filter(message => message.role !== "custom" || message.customType !== "later-report"),
  });
  await session.prompt("first request only");
  expect(f.faux.state.callCount).toBe(1);
  expect(seen).toHaveLength(1);
  expect(JSON.stringify(seen)).not.toContain("AFTER_CUTOFF_FIXTURE");
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(false);
});

it("removes large tool output only from provider projection and preserves tool-call pairing", async () => {
  const f = await fixture(4000);
  const seen: unknown[] = [];
  f.faux.setResponses([fauxAssistantMessage(fauxToolCall("lookup",{}, {id:"actual-lookup"}),{stopReason:"toolUse"}),
    context => { seen.push(context.messages); return fauxAssistantMessage("done"); }]);
  const session = await f.create(new AbortController().signal,false,{
    tools:[{ name:"lookup",label:"Lookup",description:"Fixture lookup",parameters:{type:"object",properties:{}},
      execute:async()=>({details:{},content:[{type:"text",text:"ORIGINAL_TOOL_OUTPUT ".repeat(3000)}]}) }],
  });
  await session.prompt("use lookup");
  expect(f.faux.state.callCount).toBe(2);
  expect(JSON.stringify(seen)).toContain("actual-lookup");
  expect(JSON.stringify(seen)).not.toContain("ORIGINAL_TOOL_OUTPUT");
  expect(f.manager.getEntries().some(entry => entry.type === "message" && entry.message.role === "toolResult" &&
    JSON.stringify(entry.message.content).includes("ORIGINAL_TOOL_OUTPUT"))).toBe(true);
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(false);
});
