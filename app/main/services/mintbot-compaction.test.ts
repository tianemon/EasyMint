import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAgentSession, DefaultResourceLoader, estimateTokens, ModelRuntime, SessionManager, SettingsManager,
  type AgentSession, type CompactionResult, type CreateAgentSessionOptions, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { effectiveMintBotThreshold, acceptMintBotCut, compactionTail, foregroundCompaction, finishedRounds, projectionMeasure,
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
    projection?: (messages:Parameters<typeof estimateTokens>[0][])=>Parameters<typeof estimateTokens>[0][];
  } = {}) {
    const settings = SettingsManager.inMemory({ compaction: {...foregroundCompaction(window, model.maxTokens),enabled:!maintenance} });
    let tail: ReturnType<typeof compactionTail>;
    if (maintenance) {
      settings.getCompactionKeepRecentTokens = () => {
        tail = compactionTail(manager.getBranch(), manager.buildSessionProjection(), estimateTokens, window);
        return tail?.tokens ?? 1;
      };
    }
    const guard: InlineExtension = { name: "fixture-cut", factory: pi => {
      if(options.projection) pi.on("context_with_system",event=>({messages:options.projection!(event.messages)}));
      pi.on("session_before_compact", event => {
        if(!maintenance)return;
        if (signal.aborted || !acceptMintBotCut(event, manager.buildSessionProjection(), tail?.first)) return { cancel: true };
      });
    }};
    const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true,
      disabledBuiltinExtensions: ["mcp"], systemPrompt: "local controlled fixture", extensionFactories: [guard, ...(options.extensions ?? [])] });
    await loader.reload();
    const { session } = await createAgentSession({ cwd: dir, agentDir: dir, sessionManager: manager, modelRuntime: runtime, model,
      resourceLoader: loader, settingsManager: settings, customTools: options.tools, tools: options.tools?.map(tool => tool.name) ?? [] });
    sessions.add(session);
    await session.bindExtensions({ mode: "rpc" });
    return session;
  }
  const openDraft = async (signal: AbortSignal) => ({ session: await create(signal, true), commit: (result:CompactionResult) => {
    manager.appendCompaction(result.summary,result.firstKeptEntryId,result.tokensBefore,result.details,false,result.usage);
  } });
  return { dir, faux, manager, fill, sample, create, openDraft };
}

function release(session: AgentSession) {
  sessions.delete(session);
  session.dispose();
  return Promise.resolve();
}

it("uses the requested token budget or the smaller actual foreground limit", () => {
  expect(effectiveMintBotThreshold(1_000_000,64000)).toBe(500_000);
  expect(effectiveMintBotThreshold(1_000_000,64000,300_000)).toBe(300_000);
  expect(effectiveMintBotThreshold(360_000,128_000)).toBe(232_000);
  expect(effectiveMintBotThreshold(12_000,800)).toBe(9_600);
});

it("checks at the queue boundary without delay and requires enough history to make a safe cut", async () => {
  const f = await fixture();
  f.fill(1);
  f.fill(2, true);
  f.sample(9600);
  f.faux.setResponses([fauxAssistantMessage("bounded summary")]);
  const idle = new MintBotIdle(() => true, f.openDraft, release);
  vi.useFakeTimers();
  idle.activity();
  expect(idle.busy).toBe(true);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(finishedRounds(f.manager.getBranch(), f.manager.buildSessionProjection())).toBe(1);
  expect(f.faux.state.callCount).toBe(0);
  f.fill(1);
  f.sample(9599);
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(0);
  f.sample(9600, true);
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(0);
  f.sample(9600);
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(1);
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(true);
  expect(finishedRounds(f.manager.getBranch(),f.manager.buildSessionProjection())).toBe(0);
});

it("never polls and only checks at an enabled safe queue boundary", async () => {
  const f = await fixture();
  f.fill(3);
  f.sample(9599);
  const open = vi.fn(f.openDraft);
  let enabled = true, busy = true;
  const idle = new MintBotIdle(() => !busy, open, release, () => enabled);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
  expect(open).not.toHaveBeenCalled();
  busy = false;
  idle.activity();
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(open).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(86_400_000);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(open).toHaveBeenCalledTimes(1);
  enabled = false;
  idle.activity();
  await vi.advanceTimersByTimeAsync(86_400_000);
  expect(open).toHaveBeenCalledTimes(1);
  expect(f.faux.state.callCount).toBe(0);
  await idle.cancel();
});

it("uses the journal cooldown after a restart and never re-summarizes an unchanged retained tail", async () => {
  const f = await fixture();
  f.fill(8);
  f.sample(9700);
  f.faux.setResponses([fauxAssistantMessage("first summary"),fauxAssistantMessage("next summary")]);
  vi.useFakeTimers();
  const first = new MintBotIdle(() => true, f.openDraft, release);
  first.activity();
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(first.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(1);
  await first.cancel();

  f.fill(1);
  f.sample(9800);
  const restarted = new MintBotIdle(() => true, f.openDraft, release);
  restarted.activity();
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(restarted.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(1);
  await vi.advanceTimersByTimeAsync(86_400_000);
  restarted.activity();
  await vi.waitFor(() => expect(restarted.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(2);
  expect(f.manager.getBranch().filter(entry=>entry.type==="compaction")).toHaveLength(2);
  expect(JSON.stringify(f.manager.buildSessionProjection().messages)).toContain("question r9 ");
  // A high usage marker without a newly completed turn never triggers another summary.
  f.sample(9900);
  await vi.advanceTimersByTimeAsync(86_400_000 * 2);
  restarted.activity();
  await vi.waitFor(() => expect(restarted.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(2);
  await restarted.cancel();
});

it("summarizes a large early exchange even in a two-turn conversation, keeping the entire newest tool pair", async () => {
  const f = await fixture();
  f.fill(1, false, 1800);
  f.manager.appendCustomEntry("mintbot-input", "new");
  f.manager.appendMessage({role:"user",content:"new request",timestamp:Date.now()});
  f.manager.appendMessage(fauxAssistantMessage(fauxToolCall("lookup",{}, {id:"tail-call"}),{stopReason:"toolUse"}));
  f.manager.appendMessage({role:"toolResult",toolCallId:"tail-call",toolName:"lookup",content:[{type:"text",text:"tool output ".repeat(1600)}],isError:false,timestamp:Date.now()});
  f.manager.appendMessage(fauxAssistantMessage("latest answer"));
  f.manager.appendCustomEntry("mintbot-input-end", "new");
  f.sample(11500);
  f.faux.setResponses([fauxAssistantMessage("long early exchange")]);
  const idle = new MintBotIdle(() => true, f.openDraft, release);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(1);
  const messages=f.manager.buildSessionProjection().messages;
  expect(messages.slice(-4).map(message=>message.role)).toEqual(["user","assistant","toolResult","assistant"]);
  expect(messages.at(-2)).toMatchObject({toolCallId:"tail-call"});
  expect(JSON.stringify(messages)).not.toContain("question r1 ");
  expect(f.manager.getBranch().some(entry=>entry.type==="message" && entry.message.role==="user" &&
    String(entry.message.content).includes("question r1 "))).toBe(true);
  await idle.cancel();
});

it("measures a 128k conversation without a stored usage sample and preserves the latest 20 complete rounds", async () => {
  const capacity = 128_000;
  const f = await fixture(capacity);
  f.fill(50,false,545);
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
  await vi.advanceTimersByTimeAsync(0);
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

it("shrinks an oversized 20-round tail only at complete round boundaries", async () => {
  const f = await fixture(4000);
  f.fill(30);
  f.fill(20,false,120);
  f.sample(3900);
  f.faux.setResponses([fauxAssistantMessage("adaptive tail")]);
  const idle = new MintBotIdle(() => true, f.openDraft, release);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(1);
  const users=f.manager.buildSessionProjection().messages.filter(message=>message.role==="user");
  expect(users.length).toBeGreaterThan(0);
  expect(users.length).toBeLessThan(20);
  expect(users.at(-1)?.content).toContain("question r50 ");
});

it("cancels during Pi preflight before its own controller exists and disposes the draft", async () => {
  const f = await fixture();
  f.fill(50);
  f.sample(9800);
  const preflight = gate(), resume = gate();
  const cleaning = gate(), clean = gate();
  const idle = new MintBotIdle(() => true, async signal => {
    const draft = await f.openDraft(signal);
    preflight.open(); await resume.ready;
    return draft;
  }, async session => { cleaning.open(); await clean.ready; await release(session); });
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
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
  f.sample(9800);
  const entered = gate(), late = gate();
  let providerSignal: AbortSignal | undefined;
  f.faux.setResponses([async (_context, options) => {
    providerSignal = options?.signal;
    entered.open();
    await late.ready;
    return fauxAssistantMessage("late summary");
  },fauxAssistantMessage("after cancellation")]);
  const dispose = vi.fn(release);
  const warning = vi.spyOn(console,"warn").mockImplementation(() => {});
  const idle = new MintBotIdle(() => true, f.openDraft, dispose);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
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
    await vi.advanceTimersByTimeAsync(0);
    expect(f.faux.state.callCount).toBe(1);
    expect(dispose).not.toHaveBeenCalled();
    late.open();
    await stopping;
    expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(false);
    expect(dispose).toHaveBeenCalledOnce();
    idle.activity();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(2));
    expect(f.faux.state.callCount).toBe(2);
    expect(f.manager.getBranch().at(-1)).toMatchObject({type:"compaction",summary:"after cancellation"});
  } finally { late.open(); await idle.cancel(); warning.mockRestore(); }
});

it("can retry a failed summary only after a new idle opportunity", async () => {
  const f = await fixture();
  f.fill(50);
  f.sample(9900);
  f.faux.setResponses([fauxAssistantMessage("", {stopReason:"error",errorMessage:"invalid test response"}),
    fauxAssistantMessage("summary at the next idle opportunity")]);
  const idle = new MintBotIdle(() => true, f.openDraft, release);
  vi.useFakeTimers();
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.faux.state.callCount).toBe(1);
  idle.activity();
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(2);
  expect(f.manager.getBranch().some(entry => entry.type === "compaction")).toBe(true);
});

it("leaves extension context intact and lets Pi handle provider capacity", async () => {
  const f = await fixture(4000);
  const oversized: InlineExtension = { name: "late-context", factory: pi => {
    pi.on("context", event => ({messages: [...event.messages,{role:"user",content:"late context ".repeat(3000),timestamp:Date.now()}]}));
  }};
  const session = await f.create(new AbortController().signal, false, { extensions: [oversized] });
  let sent="";
  f.faux.setResponses([ctx=>{sent=JSON.stringify(ctx.messages);return fauxAssistantMessage("accepted");},fauxAssistantMessage("summary")]);
  await session.prompt("short input");
  expect(sent).toContain("late context ".repeat(3000));
});

it("admits a short post-checkpoint request despite the retained reply's old full-window usage", async () => {
  const f=await fixture(4000);
  f.fill(1,false,930);
  const recent=f.manager.appendMessage({role:"user",content:"recent question",timestamp:Date.now()});
  const retained=fauxAssistantMessage("recent answer");
  const model=f.faux.getModel();
  f.manager.appendMessage({...retained,api:model.api,provider:model.provider,model:model.id,
    usage:{...retained.usage,input:3900,output:100,totalTokens:4000}});
  f.manager.appendCompaction("Summary of the old prefix.",recent,4000);
  let seen:Parameters<FauxResponseFactory>[0]["messages"]|undefined;
  f.faux.setResponses([context=>{seen=context.messages;return fauxAssistantMessage("The current input fits.");}]);
  const session=await f.create(new AbortController().signal,false);
  await session.prompt("A short follow-up after compression.");
  expect(f.faux.state.callCount).toBe(1);
  expect(seen?.find(message=>message.role==="assistant")).toMatchObject({usage:{totalTokens:4000}});
  expect(JSON.stringify(seen)).toContain("Summary of the old prefix.");
  expect(JSON.stringify(seen)).toContain("A short follow-up after compression.");
  expect(JSON.stringify(seen)).not.toContain("question r1 ");
  expect(session.messages.at(-1)).toMatchObject({role:"assistant",stopReason:"stop",content:[{type:"text",text:"The current input fits."}]});
});

it("keeps authorization filtering through Pi overflow recovery", async () => {
  const f = await fixture(4000);
  const seen: unknown[] = [];
  f.fill(6,false,120);
  f.faux.setResponses([context => {
    seen.push(context.messages);
    return fauxAssistantMessage("",{stopReason:"error",errorMessage:"Your input exceeds the context window of this model"});
  },...Array.from({length:4},()=> (context:Parameters<FauxResponseFactory>[0])=>{
    if(JSON.stringify(context.messages).includes("context summarization assistant"))return fauxAssistantMessage("Summary of earlier turns");
    seen.push(context.messages);return fauxAssistantMessage("retried");
  })]);
  const extension: InlineExtension = { name: "late-filter-fixture", factory: pi => {
    pi.on("context", event => ({messages:[...event.messages,{role:"custom",customType:"later-report",
      content:"AFTER_CUTOFF_FIXTURE".repeat(3000),display:false,timestamp:Date.now()}]}));
  }};
  const session = await f.create(new AbortController().signal,false,{
    extensions:[extension],
    projection: messages => messages.filter(message => message.role !== "custom" || message.customType !== "later-report"),
  });
  await session.prompt("first request only");
  expect(seen).toHaveLength(2);
  expect(JSON.stringify(seen)).not.toContain("AFTER_CUTOFF_FIXTURE");
  expect(JSON.stringify(seen[1])).toContain("first request only");
  expect(f.manager.getBranch().some(entry=>entry.type==="compaction")).toBe(true);
});

it("keeps large tool results and lets Pi handle compaction after delivery", async () => {
  const f = await fixture(64000);
  const seen: unknown[] = [];
  f.faux.setResponses([fauxAssistantMessage(fauxToolCall("lookup",{}, {id:"actual-lookup"}),{stopReason:"toolUse"}),
    context => { seen.push(context.messages); return fauxAssistantMessage("done"); },fauxAssistantMessage("summary")]);
  const session = await f.create(new AbortController().signal,false,{
    tools:[{ name:"lookup",label:"Lookup",description:"Fixture lookup",parameters:{type:"object",properties:{}},
      execute:async()=>({details:{},content:[{type:"text",text:"ORIGINAL_TOOL_OUTPUT ".repeat(3000)}]}) }],
  });
  await session.prompt("use lookup");
  expect(JSON.stringify(seen)).toContain("actual-lookup");
  expect(JSON.stringify(seen)).toContain("ORIGINAL_TOOL_OUTPUT ".repeat(3000));
  expect(JSON.stringify(seen)).not.toContain("原回执引用");
  expect(f.manager.getEntries().some(e=>e.type==="message" && e.message.role==="toolResult")).toBe(true);
});

it("only schedules a single unref wake for a completed over-threshold turn inside cooldown",async()=>{
  const f=await fixture();
  vi.useFakeTimers();
  const due=vi.fn(()=>idle.activity());
  const idle:MintBotIdle=new MintBotIdle(()=>true,f.openDraft,release,()=>true,()=>500_000,{settled:()=>{},due});
  f.fill(3);
  f.sample(9800);
  f.faux.setResponses([fauxAssistantMessage("first"),fauxAssistantMessage("second")]);
  idle.activity();
  await vi.waitFor(()=>expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(1);
  f.fill(1);f.sample(9599);idle.activity();
  await vi.waitFor(()=>expect(idle.busy).toBe(false));
  expect(idle.deferred).toBe(false);
  f.fill(1);f.sample(9600);idle.activity();
  await vi.waitFor(()=>expect(idle.busy).toBe(false));
  expect(idle.deferred).toBe(true);
  const checkpoint=f.manager.getBranch().find(e=>e.type==="compaction")!;
  await vi.advanceTimersByTimeAsync(Date.parse(checkpoint.timestamp)+86_400_000-Date.now()-1);
  expect(due).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(()=>expect(idle.busy).toBe(false));
  expect(f.faux.state.callCount).toBe(2);
  expect(due).toHaveBeenCalledTimes(1);
  expect(idle.deferred).toBe(false);
  await vi.advanceTimersByTimeAsync(86_400_000*2);
  expect(due).toHaveBeenCalledTimes(1);
  await idle.cancel();
});

it.each(["schedule","follow-up"])("counts only visible completed %s results and cuts at their enclosing start marker",async kind=>{
  const f=await fixture();
  const {prepareMintBotEventHistory}=await import("./mintbot-event-journal");
  let expected="";
  for(let i=0;i<3;i++){
    const runId="job-"+i;
    const start=f.manager.appendCustomEntry("mintbot-"+kind+"-start",runId);
    f.manager.appendCustomMessageEntry("private-evidence","unpublished evidence",false);
    const replyId=f.manager.appendMessage(fauxAssistantMessage(i===1?"unpublished draft":"published "+i));
    f.manager.appendCustomEntry("mintbot-"+kind+"-end",{runId,replyId:i===1?undefined:replyId});
    if (i===2) expected=start;
  }
  prepareMintBotEventHistory(f.manager,"owner",[],0);
  const branch=f.manager.getBranch(),projection=f.manager.buildSessionProjection();
  expect(finishedRounds(branch,projection)).toBe(2);
  expect(compactionTail(branch,projection,estimateTokens,12000)?.first).toBe(expected);
  expect(JSON.stringify(projection.messages)).not.toContain("unpublished");
});
