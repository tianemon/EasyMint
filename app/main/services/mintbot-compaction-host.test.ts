import { maintenanceRuntime } from "./__fixtures__/mibo-memory-runtime";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, vi } from "vitest";
import { ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { getCurrentTools } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { MiBoChannelManager } from "./mibo-channels/manager";
import type { BotHost } from "./mintbot-lifecycle";
import { MintBotHandoff } from "./mintbot-handoff";
import { MintBotInputs } from "./mintbot-inputs";
import { botSessionFile, botTaskFile } from "./mintbot-generation";
import type { MintBotView } from "../../shared/mintbot";
import { MemoryService } from "./memory/service";
import type { MemoryBackend } from "./memory/background";
import { ScheduledTasks } from "./schedule/service";
import { registerHistory } from "./mibo-tests/host-history";
import { registerInputs } from "./mibo-tests/host-inputs";
import { registerFollowUps } from "./mibo-tests/host-follow-ups";
import { registerTopics } from "./mibo-tests/host-topics";
import { registerReports } from "./mibo-tests/host-reports";
import { registerVoice } from "./mibo-tests/host-voice";
import { registerActivities } from "./mibo-tests/host-activities";
import { registerSteering } from "./mibo-tests/host-steering";
import { registerChannels } from "./mibo-tests/host-channels";
import { registerCompaction } from "./mibo-tests/host-compaction";
import { registerMemory } from "./mibo-tests/host-memory";
import { registerTools } from "./mibo-tests/host-tools";
import { registerPlugins } from "./mibo-tests/host-plugins";
import { registerResume } from "./mibo-tests/host-resume";

const fixtureGeneration = randomUUID();

const fixture = vi.hoisted(() => ({
  model: undefined as ReturnType<ReturnType<typeof fauxProvider>["getModel"]>,
  models: undefined as ModelRuntime | undefined,
  handlers: new Map<string, (event: { sender: unknown; senderFrame: unknown }, ...args: unknown[]) => unknown>(),
  wakeConnections: undefined as (() => void) | undefined,
  capabilityChanged: undefined as (()=>void)|undefined,
  pause: undefined as undefined | ((retire: boolean) => Promise<void>),
  resume: undefined as undefined | (() => void),
  searchPage: undefined as undefined | ((query:string)=>Promise<string>),
  fetchPage: undefined as undefined | ((url: string) => Promise<string>),
  onChange: undefined as (() => void) | undefined,
}));

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class TestWindow extends Emitter {
    id = 2;
    webContents = Object.assign(new Emitter(), {
      ipc: { handle: vi.fn() },
      id: 2, isDestroyed: () => false, setWindowOpenHandler: () => {},
      send(channel: string) { if (channel === "mintbot:changed") fixture.onChange?.(); },
    });
    isDestroyed = () => false;
    loadURL = async () => {};
    setTitle = () => {};
    show = () => {};
    removeMenu = () => {};
    destroy = () => {};
    static getAllWindows = () => [];
    static fromWebContents = (sender: { owner?: unknown }) => sender.owner;
  }
  return { app: { once: () => {}, removeListener: () => {}, isPackaged: false,
    getPath:(name:string)=>{if(!process.env.EASYMINT_HOME)throw Error("no fixture home");return path.join(process.env.EASYMINT_HOME,name)} }, BrowserWindow: TestWindow, dialog: {}, shell: {} };
});

vi.mock("./mintbot-lifecycle", () => ({
  registerBotHost(base: string, create: (host: BotHost) => { wakeConnections(): void; capabilityChanged():void; pause(retire: boolean): Promise<void>; resume(): void }) {
    mkdirSync(path.dirname(botTaskFile(base, fixtureGeneration)), { recursive: true });
    const control = path.join(base, "control.json");
    if (!existsSync(control)) writeFileSync(control, JSON.stringify({ enabled: true, generation: fixtureGeneration }));
    const host = {
      base, generation: fixtureGeneration, cycle: () => 0, active: () => true, waitEnabled: async (signal:AbortSignal) => signal.throwIfAborted(), registerBotWindow: () => {},
      handle(name: string, fn: (event: {sender: unknown;senderFrame: unknown}, ...args: unknown[]) => unknown) {
        fixture.handlers.set(name, fn);
      },
    } as unknown as BotHost;
    const runtime = create(host);
    fixture.wakeConnections = runtime.wakeConnections;
    fixture.capabilityChanged = runtime.capabilityChanged;
    fixture.pause = runtime.pause;
    fixture.resume = runtime.resume;
  },
}));

vi.mock("./pi-init", () => ({ getActiveModel: async () => fixture.model, getModelRuntime: async () => fixture.models }));

vi.mock("./window-manager", () => ({ getWindowProjectId: () => undefined }));

vi.mock("./builtin-mcp", () => ({ createWebTools: async () => [
 ...(fixture.searchPage?[{
  name:"web_search",label:"Fixture search",description:"Search public sources",
  parameters:{type:"object",required:["query"],properties:{query:{type:"string"}}},
  async execute(_id:string,{query}:{query:string}){return {content:[{type:"text",text:await fixture.searchPage!(query)}]}}
 }]:[]),
 ...(fixture.fetchPage ? [{
  name: "web_fetch", label: "Fixture webpage", description: "Returns a local test document",
  parameters: { type: "object", required: ["url"], properties: { url: { type: "string" } } },
  async execute(_id: string, { url }: { url: string }) {
    return { content: [{ type: "text", text: await fixture.fetchPage!(url) }] };
  },
}] : [])] }));

vi.mock("./ipc-broadcast", () => ({ broadcast: () => {} }));

function fixtureIpc(miboClientId?: string) {
  const owner = Object.assign(new EventEmitter(), { id: 1, webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false }) });
  const frame = {};
  const event = { sender: { id: 2, owner, mainFrame: frame }, senderFrame: frame, miboClientId };
  return async (name: string, ...args: unknown[]) => {
    const input = args[0];
    if (name === "send" && input && typeof input === "object" && !("boundary" in input)) {
      const { generation, sequence } = await fixture.handlers.get("mintbot:view")!(event) as MintBotView;
      args[0] = { ...input, boundary: { generation, sequence } };
    }
    return fixture.handlers.get("mintbot:" + name)!(event, ...args);
  };
}

function gate() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

async function wireRequest(context: Parameters<FauxResponseFactory>[0], supportsMidConvoSystemMessages=true) {
  const { stream } = await import("@earendil-works/pi-ai/api/openai-completions");
  const { DEEPSEEK_MODELS } = await import("@earendil-works/pi-ai/providers/deepseek.models");
  const model=DEEPSEEK_MODELS["deepseek-flash"];
  let encoded: {messages:Array<{role:string; content:unknown}>;tools:unknown[]} | undefined;
  const result = await stream({...model,compat:{...model.compat,supportsMidConvoSystemMessages}}, context, {
    apiKey: "offline-test-key",
    fetch: async (_url, init) => {
      encoded = JSON.parse(String(init?.body));
      return new Response('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } });
    },
  }).result();
  expect(result.stopReason).toBe("stop");
  expect(encoded).toBeDefined();
  return encoded!;
}

async function wireToolPrefix(context: Parameters<FauxResponseFactory>[0]) {
  return JSON.stringify((await wireRequest(context)).tools);
}

function toolNames(context: Parameters<FauxResponseFactory>[0]) {
  return getCurrentTools(context.messages).map(tool => tool.name).sort();
}

async function openTopicFixture(home:string, schedules?: ScheduledTasks, completeMemory?: MemoryBackend["runtime"]["completeSimple"], notifyMessage?: (id: string) => void,voiceOwner?:string,remotePeer?:string,channels?:MiBoChannelManager,maintenance?:{window:number; enabled:boolean},ownerProjects=false,features?:Record<string,boolean>,imageStore?:()=>import("./store").Store|undefined,modules?:readonly import("./mibo-agents/catalog").MiBoModule[],device?:import("./mintbot-service").MintBotDevice) {
  vi.stubEnv("EASYMINT_HOME",home);
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(home,"agent"));
  const runtime=await ModelRuntime.create({modelsPath:null,authPath:path.join(home,"auth.json"),allowModelNetwork:false});
  const faux=fauxProvider({provider:"mibo-topic-fixture",models:[{id:"local",contextWindow:maintenance?.window??64000,maxTokens:800}],tokensPerSecond:0});
  runtime.registerNativeProvider(faux.provider);await runtime.refresh({allowNetwork:false});
  fixture.models=runtime;fixture.model=faux.getModel();
  const {registerMintBot}=await import("./__fixtures__/mintbot-test-host");
  const store = { getSettings: () => completeMemory ? { memory: { enabled: true, background: true } } : {},
    getDataDir: () => home, getProjects: () => [] } as unknown as Parameters<typeof registerMintBot>[0];
  const memory = completeMemory && new MemoryService(store, { owner:"mibo",busy: () => false,
    getBackend: async () => ({ model: faux.getModel(), runtime:maintenanceRuntime(completeMemory) }) });
  await memory?.initialize();
  const runScheduled = registerMintBot(store,
    {} as Parameters<typeof registerMintBot>[1],{list:()=>[],get:()=>undefined} as unknown as Parameters<typeof registerMintBot>[2],
    { memory } as Parameters<typeof registerMintBot>[3],"http://localhost:5173","/preload", device, schedules, voiceOwner ? {
      modules,imageStore,channels,async setExtension(id,enabled,check){check();if(features)features[id]=enabled;return enabled;},emit(){},enabled:capability=>features?.[capability]??(capability==="memory"||capability==="memory-maintenance"?!!completeMemory:capability==="idle-compaction" && maintenance?.enabled===true),hostRuntime:remotePeer?{hosting:"standalone",listenScope:"network",platform:"linux"}:{hosting:"easymint",listenScope:"loopback",platform:"darwin"},
      devices:{list:()=>[],get:id=>id===voiceOwner||id===remotePeer?{id,label:"Fixture",online:true,executionOnline:!!device&&id===remotePeer,access:{manage:id===voiceOwner,projects:ownerProjects&&id===voiceOwner}}:undefined,sameHost:id=>!remotePeer&&id===voiceOwner},
    } : notifyMessage && {
      notifyMessage, emit() {}, enabled: (capability: string) => capability !== "automatic-discovery",
      hostRuntime: { hosting: "standalone", listenScope: "loopback", platform: "linux" },
    });
  const ipc = fixtureIpc(voiceOwner??(notifyMessage ? randomUUID() : undefined));
  if (!notifyMessage&&!voiceOwner) await ipc("open",undefined);
  const base=path.join(home,"mintbot");
  return {ipc,faux,base,memory,runScheduled,inputs:new MintBotInputs(base, fixtureGeneration),ledger:new MintBotHandoff(botTaskFile(base, fixtureGeneration),()=>{})};
}

const topicCall = (id:string,args:Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall("mintbot_topic",args,{id}),{stopReason:"toolUse"});

async function fillForegroundBudget(f:Awaited<ReturnType<typeof openTopicFixture>>,target:number){
  const file=botSessionFile(f.base,fixtureGeneration);
  const branch=()=>SessionManager.open(file,f.base).getBranch();
  const samples=()=>branch().flatMap(entry=>entry.type==="custom"&&entry.customType==="mintbot-budget"
    ? [entry.data as {tokens:number;window:number}] : []);
  let tokens=0,turns=0;
  while(tokens<target-50&&turns<15){
    const length=turns===0?16_000:Math.min(20_000,Math.max(8,(target-tokens)*4-200));
    const text=("prior "+turns+" "+"valid material ".repeat(Math.ceil(length/15))).slice(0,length).trimEnd();
    const reply="synthetic reply "+turns;
    f.faux.setResponses([fauxAssistantMessage(reply)]);
    expect(await f.ipc("send",{text})).toBe("accepted");
    // Real SDK token measurement and durable history writes can take longer
    // than the default one-second poll deadline on a loaded CI runner.
    await vi.waitFor(async()=>{
      const view=await f.ipc("view") as MintBotView;
      expect(view.busy).toBe(false);
      expect(view.messages.at(-1)?.text===reply,view.messages.at(-1)?.issue).toBe(true);
    }, { timeout: 5000 });
    tokens=samples().at(-1)!.tokens;
    turns++;
  }
  expect(tokens).toBeGreaterThan(target-450);
  expect(samples()).toHaveLength(turns);
  expect(f.faux.state.callCount).toBe(turns);
  expect(branch().filter(entry=>entry.type==="compaction")).toHaveLength(0);
  return {tokens,turns,branch,samples};
}

async function installFixturePackages(ipc:ReturnType<typeof fixtureIpc>) {
 const {lists,units}=await import("./mibo-packages/examples")
 const admin=(request:object)=>ipc("plugin-runtime",{action:"admin",request}) as Promise<Record<string,unknown>>
 for(const bundle of [units,{...lists,manifest:{...lists.manifest,defaultMode:"direct"}}]){
   const ready=await admin({action:"import",bundle})
   await admin({action:"install",digest:ready.digest})
 }
}

const context = { fixtureGeneration, fixture, fixtureIpc, wireToolPrefix, toolNames, openTopicFixture, gate, topicCall, wireRequest, fillForegroundBudget, installFixturePackages };
export type HostFixture = typeof context;

describe("host/history", () => registerHistory(context));
describe("host/inputs", () => registerInputs(context));
describe("host/follow-ups", () => registerFollowUps(context));
describe("host/topics", () => registerTopics(context));
describe("host/reports", () => registerReports(context));
describe("host/voice", () => registerVoice(context));
describe("host/activities", () => registerActivities(context));
describe("host/steering", () => registerSteering(context));
describe("host/channels", () => registerChannels(context));
describe("host/compaction", () => registerCompaction(context));
describe("host/memory", () => registerMemory(context));
describe("host/tools", () => registerTools(context));
describe("host/plugins", () => registerPlugins(context));
describe("host/resume", () => registerResume(context));
