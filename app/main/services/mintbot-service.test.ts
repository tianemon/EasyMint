import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MintBotView } from "../../shared/mintbot";
import type { SessionTurnAttachment } from "./agent-service";
import type { ToolDefinition } from "./pi-sdk";
import { MintBotInputs } from "./mintbot-inputs";
import { decodeMintBotLedger } from "./mintbot-ledger-format";
import { adoptPendingReports } from "./__fixtures__/mintbot-main-event";
import type { MintBotMainEvent, MintBotMainDisposition } from "./mintbot-handoff";
import { mintBotWakeText } from "./mintbot-event-journal";
import { memoryFile } from "./memory/markdown";
import { writeDocument } from "./memory/document-store";
import { ScheduledTasks, type RunScheduledChat } from "./schedule/service";
import { botChildSessionFile, botConfiguration, botSessionFile, botTaskFile } from "./mintbot-generation";
type Register = typeof import("./__fixtures__/mintbot-test-host").registerMintBot;

const fixture = {
  reviewTurn: new AsyncLocalStorage<boolean>(),
  directory: "",
  documents: "",
  extraProjects: [] as {id:string;name:string;path:string;exists:boolean}[],
  handlers: new Map<string, (event: { sender: { id: number }; senderFrame?: unknown; miboClientId?: string }, input?: unknown) => Promise<unknown>>(),
  create: vi.fn(),
  reviewSession: vi.fn(),
  review: vi.fn<(event:MintBotMainEvent)=>MintBotMainDisposition>(),
  history: vi.fn(),
  available: vi.fn(),
  globalThinking: "medium",
  development: new Map<string,{model:{provider:string;id:string;name:string;reasoning:boolean}; thinkingLevel:string}>(),
  open: vi.fn(),
  pick: vi.fn(),
  focused: true,
  events: new EventEmitter(),
};

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class Window extends Emitter {
    id = 2;
    webContents = Object.assign(new EventEmitter(), {
      ipc: { handle: vi.fn() },
      id: 2, isDestroyed: () => false, send: vi.fn(), setWindowOpenHandler: vi.fn(),
    });
    isDestroyed = () => false;
    isFocused = () => fixture.focused;
    isMinimized = () => false;
    removeMenu = vi.fn();
    show = () => {};
    focus = () => {};
    loadURL = vi.fn();
    setTitle = vi.fn();
    static getAllWindows = () => [];
    static fromWebContents = (sender: { owner: unknown }) => sender.owner;
  }
  return { app: { once: vi.fn(), getPath: () => fixture.documents }, BrowserWindow: Window, dialog: { showOpenDialog: (...args: unknown[]) => fixture.pick(...args) }, ipcMain: { handle: (name: string, handler: never) => fixture.handlers.set(name, handler) } };
});
vi.mock("../utils/paths", async (original) => ({ ...await original<typeof import("../utils/paths")>(), emHome: () => fixture.directory }));
vi.mock("./api-clients", () => ({ isToolEnabled: () => true }));
vi.mock("./app-event-bus", () => ({ appEventBus: { subscribe: (listener: () => void) => fixture.events.on("event", listener) } }));
vi.mock("./builtin-mcp", () => ({ createWebTools: async () => [{ name: "web_search" }] }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
vi.mock("./pi-init", () => ({ getActiveModel: vi.fn(async () => ({})), getModelRuntime: async () => ({ getAvailable: fixture.available, getProvider: (id: string) => ({name:id}) }) }));
vi.mock("./pi-session", () => ({ disposePiSession: async () => {} }));
vi.mock("./pi-extension-ui", () => ({ bindPiExtensionWindow: vi.fn() }));
vi.mock("./mintbot-session", async original => {
  const sdk = await original<typeof import("./mintbot-session")>();
  return { ...sdk, botSessionFactory(...args: Parameters<typeof sdk.botSessionFactory>) {
    const factory = sdk.botSessionFactory(...args);
    return { ...factory, async openAgent(...options: Parameters<typeof factory.openAgent>) {
      const session = await fixture.reviewTurn.run(!!options[0].foregroundPolicy?.eventId, () => factory.openAgent(...options));
      const wake = options[0].foregroundPolicy?.wake;
      if (wake) {
        // The fake SDK receives the provider-facing message, without running a provider request.
        const send = session.sendCustomMessage.bind(session);
        session.sendCustomMessage = (message, options) => {
          const content = mintBotWakeText(message, wake.evidence);
          return send(content === undefined ? message : { ...message, content }, options);
        };
      }
      return session;
    } };
  } };
});
vi.mock("./window-manager", () => ({ getWindowProjectId: () => "project-a" }));
vi.mock("./session-service", () => ({ readTitles: () => ({}), getSessionInfo: async () => ({}), getSessionMessages: (...args: unknown[]) => fixture.history(...args) }));
vi.mock("./pi-sdk", () => ({
  createAgentSession: async (options: {customTools:ToolDefinition[]}) => {
    const finish=options.customTools?.find(tool=>tool.name==="finish_task_report");
    const result = fixture.reviewTurn.getStore() ? await fixture.reviewSession(options,finish) : await fixture.create(options);
    // Real AgentSession always owns an Agent; response hooks are optional properties on it.
    result.session.agent ??= {};
    result.session.sessionManager ??= {};
    result.session.sessionManager.appendCustomEntry ??= vi.fn();
    result.session.sessionManager.getBranch ??= () => [];
    result.session.sessionManager.appendContextEdit ??= vi.fn();
    result.session.sessionManager.appendCustomMessageEntry ??= vi.fn();
    result.session.subscribe ??= () => () => {};
    result.session.sendCustomMessage ??= vi.fn();
    result.session.bindExtensions ??= async () => {};
    result.session.getContextUsage ??= () => undefined;
    return result;
  },
  getDefineToolFn: async () => (tool: ToolDefinition) => tool,
  getSessionManagerClassLite: async () => SessionManager,
  getSessionManagerClass: async () => ({
    inMemory: SessionManager.inMemory,
    open: (...args: unknown[]) => ({ isPersisted:()=>false, getHeader:()=>undefined, getBranch:()=>[],appendContextEdit:vi.fn(),appendCustomMessageEntry:vi.fn(),buildSessionProjection: () => ({ messages: [] }), ...fixture.open(...args) }),
    create: () => ({ setSessionFile: vi.fn(),getBranch:()=>[],appendContextEdit:vi.fn(),appendCustomMessageEntry:vi.fn(),buildSessionProjection: () => ({ messages: [] }) }),
  }),
  getPiTokenEstimator: async () => () => 1,
  getSettingsManagerClass: async () => ({ inMemory: vi.fn() }),
  getDefaultResourceLoaderClass: async () => class {
    readonly systemPrompt: string;
    readonly turnPrompt: string | undefined;
    constructor(options: { systemPrompt: string; extensionFactories?: Array<{ name: string; factory: (api: unknown) => void }> }) {
      this.systemPrompt = options.systemPrompt;
      const sections: Record<string,string> = {};
      options.extensionFactories?.find(extension => extension.name === "mintbot-context")?.factory({
        on(event: string, handler: (event: unknown) => void) {
          if (event === "before_agent_start") handler({ systemPromptOptions: { sections } });
        },
      });
      this.turnPrompt = sections.mibo_turn;
    }
    reload = vi.fn();
  },
}));

const owner = Object.assign(new EventEmitter(), {
  id: 1, isDestroyed: () => false,
  webContents: Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false }),
});
const call = async (name: string, input?: unknown, sender = { id: 2, owner }, miboClientId?: string) => {
  const frame = {url:"http://localhost:5173/#/project/project-a"};
  const event = { sender: { ...sender, mainFrame: frame }, senderFrame: frame, miboClientId };
  if (name === "send" && input && typeof input === "object" && !("boundary" in input)) {
    const { generation, sequence } = await fixture.handlers.get("mintbot:view")!(event) as MintBotView;
    input = { ...input, boundary: { generation, sequence } };
  }
  return fixture.handlers.get("mintbot:" + name)!(event, input);
};
const sendMessage = vi.fn(async (_project: string, _message: string, sessionId: string) => ({
  sessionId, chatId: "chat",
}));
const busy = vi.fn(() => ({ busy: false }));
const botRoot = () => path.join(fixture.directory, "mintbot");
const botGeneration = () => botConfiguration(botRoot())!.generation;
const taskFile = () => botTaskFile(botRoot(), botGeneration());
const botInputs = () => new MintBotInputs(botRoot(), botGeneration());
const readTaskRows = (file = taskFile()) => decodeMintBotLedger<any>(readFileSync(file, "utf8"));

function createTestJournal() {
  const directory = botRoot();
  const journal = SessionManager.create(directory, directory);
  journal.setSessionFile(botSessionFile(directory, botGeneration()));
  return journal;
}

beforeEach(async () => {
  fixture.extraProjects = [];
  fixture.focused = true;
  fixture.directory = mkdtempSync(path.join(tmpdir(), "mintbot-test-"));
  mkdirSync(botRoot());
  vi.stubEnv("PI_CODING_AGENT_DIR",path.join(fixture.directory,"agent"));
  const cwd=path.join(fixture.directory,"project-a");
  mkdirSync(cwd);
  const ordinary=SessionManager.create(cwd,undefined,{id:"old-tab"});
  if (!ordinary.getSessionDir().startsWith(fixture.directory)) throw new Error("Fixture Pi session directory must be isolated");
  ordinary.appendMessage({role:"user",content:"initial ordinary message",timestamp:Date.now()});
  fixture.create.mockReset();
  fixture.review.mockReset().mockImplementation(event => ({
    outcome:event.kind === "decision" || event.kind === "wait-decision" ? "needs_user" : event.kind === "incomplete" || event.kind === "status" ? "partial" : "delivered",
    ...(event.kind === "final" ? {} : {text:event.evidence.map(entry=>entry.text).join("\n")}),
  }));
  fixture.reviewSession.mockReset().mockImplementation(async (_options,finish:ToolDefinition)=>{
    const messages:unknown[]=[];
    const sessionManager=SessionManager.inMemory(fixture.directory);
    return {session:{messages,sessionManager,sendCustomMessage:async (message:{customType:string;content:string},options:{triggerTurn?:boolean})=>{
      if (!options.triggerTurn || message.customType!=="mintbot-task-event") return;
      const event=JSON.parse(message.content.slice(message.content.indexOf("\n")+1));
      const { outcome, text }=fixture.review(event);
      const disposition={outcome};
      const id=randomUUID();
      messages.push({role:"assistant",content:[{type:"toolCall",id,name:finish.name,arguments:disposition}]});
      const receipt=await finish.execute(id,disposition,undefined,undefined,{} as never);
      messages.push({role:"toolResult",toolCallId:id,toolName:finish.name,isError:false,content:receipt.content});
      if (outcome!=="continued" && outcome!=="noted") {
        const reply=fauxAssistantMessage(text ?? event.evidence.map((entry: {text:string})=>entry.text).join("\n"));
        messages.push(reply);
        sessionManager.appendMessage(reply);
      }
    }}};
  });
  fixture.history.mockReset();
  fixture.available.mockReset().mockResolvedValue([]);
  fixture.globalThinking = "medium";
  fixture.development.clear();
  const { getActiveModel } = await import("./pi-init");
  vi.mocked(getActiveModel).mockReset().mockResolvedValue({} as NonNullable<Awaited<ReturnType<typeof getActiveModel>>>);
  fixture.open.mockReset();
  busy.mockReturnValue({ busy: false });
  sendMessage.mockClear();
  await startHost();
});
async function startHost(device?: Parameters<Register>[6], schedules?: ScheduledTasks, headless?: Parameters<Register>[8]) {
  const { registerMintBot } = await import("./__fixtures__/mintbot-test-host");
  const project = { id: "project-a", path: path.join(fixture.directory,"project-a"), name: "Project A" };
  const requireSession = async () => ({
    project: { id: "project-a", path: path.join(fixture.directory,"project-a"), name: "Project A" }, session: { title: "Test chat" },
  });
  const runSchedule = registerMintBot({ getSettings: () => ({ chatThinkingLevel: fixture.globalThinking }), getDataDir: () => fixture.directory,
    getProjects: () => [project,...fixture.extraProjects] } as unknown as Parameters<Register>[0], { requireSession, getOpenProject: () => project, listProjectSessions: async () => [] } as unknown as Parameters<Register>[1],
    { list: () => [{...project,exists:true},...fixture.extraProjects], get: (id:string) => fixture.extraProjects.find(p=>p.id===id) ?? (id===project.id ? {...project,exists:true} : undefined) } as unknown as Parameters<Register>[2],
    { sendMessage, getBusyState: busy, getChatStatus: () => "idle", findActiveChat: (id:string) => ({ projectPath:project.path, session: { sessionId:"another-sdk-session", waitForIdle:()=>new Promise(()=>{}), ...fixture.development.get(id) } }) } as unknown as Parameters<Register>[3], "http://test", "/preload", device, schedules, headless);
  mkdirSync(path.dirname(taskFile()), { recursive: true });
  await call("open", "old-tab", { id: 1, owner });
  return runSchedule;
}
afterEach(() => {
  fixture.events.removeAllListeners();
  owner.removeAllListeners();
  owner.webContents.removeAllListeners();
  vi.unstubAllEnvs();
  rmSync(fixture.directory, { recursive: true, force: true });
});

it("accepts messages only for the UUID conversation in the client snapshot", async () => {
  const text = "属于当前会话的消息";
  const requestId = randomUUID();
  await expect(call("send", { text, requestId, boundary: undefined })).rejects.toThrow("对话已更新");
  await expect(call("send", { text, requestId, boundary: { generation: randomUUID(), sequence: 0 } })).rejects.toThrow("对话已更新");
  expect(botInputs().has(requestId)).toBe(false);
  await expect(call("send", { text, requestId })).resolves.toBe("accepted");
  expect(botInputs().originalRequest(requestId)?.text).toBe(text);
});

it("uses each queued message's authenticated client and exposes the paired devices independently of project access", async () => {
  const hostRuntime = { hosting: "standalone", listenScope: "network", platform: "linux" } as const;
  const mac = { id: randomUUID(), label: "Fixture Mac mini", platform: "darwin" as const, online: true };
  const win = { id: randomUUID(), label: "Fixture Windows PC", platform: "win32" as const, online: false };
  const devices = [mac, win];
  const requestProjectAccess = vi.fn(async () => ({ status: "declined" }));
  let finishFirst!: () => void;
  const firstTurn = new Promise<void>(resolve => { finishFirst = resolve; });
  const observations: Array<{ text: string; hostRuntime: unknown; client: unknown; directory: unknown }> = [];
  fixture.create.mockImplementation(async ({ customTools, resourceLoader }: { customTools: ToolDefinition[]; resourceLoader: { systemPrompt: string; turnPrompt?: string } }) => ({
    session: { messages: [], async prompt(text: string) {
      const marker = "\n本轮工作上下文（数据） ";
      expect(resourceLoader.systemPrompt).not.toContain(marker);
      const turnPrompt = resourceLoader.turnPrompt ?? "";
      const context = JSON.parse(turnPrompt.slice(turnPrompt.lastIndexOf(marker) + marker.length));
      const hostMarker = "MiBo 主机状态（数据） ";
      const hostLine = resourceLoader.systemPrompt.split("\n").find(line => line.startsWith(hostMarker));
      const infoTool = customTools.find(item => item.name === "mibo_host_info");
      if (!hostLine || !infoTool) throw new Error("本轮缺少主机运行信息。");
      const info = await infoTool.execute("host-fixture", {}, undefined, undefined, {} as never);
      expect(JSON.parse((info.content[0] as { text: string }).text)).toMatchObject(hostRuntime);
      const tool = customTools.find(item => item.name === "list_mibo_devices");
      if (!tool) throw new Error("本轮缺少设备目录工具。");
      const result = await tool.execute("devices-fixture", {}, undefined, undefined, {} as never);
      const directory = JSON.parse((result.content[0] as { text: string }).text);
      const approval = customTools.find(item => item.name === "request_project_access");
      if (!approval) throw new Error("本轮缺少项目授权申请工具。");
      await approval.execute("approval-fixture", {}, undefined, undefined, {} as never);
      observations.push({ text, hostRuntime: JSON.parse(hostLine.slice(hostMarker.length)), client: context.clientDevice, directory });
      if (text === "第一台设备的原文") await firstTurn;
    } },
  }));
  const originalHome = fixture.directory;
  fixture.directory = path.join(originalHome, "cloud-host");
  mkdirSync(path.join(fixture.directory, "mintbot"), { recursive: true });
  try {
    await startHost(undefined, undefined, { hostRuntime, enabled: name => name === "host-info" || name === "project-read", emit: () => {}, devices: {
      list: () => devices, get: id => devices.find(device => device.id === id), requestProjectAccess,
    } });
    await expect(call("send", { text: "第一台设备的原文", clientId: win.id }, undefined, mac.id)).resolves.toBe("accepted");
    await vi.waitFor(async () => {
      const view = await call("view", undefined, undefined, mac.id) as MintBotView;
      const issue = view.inputError ?? view.messages.find(message => message.issue)?.issue;
      if (issue) throw new Error(issue);
      expect(observations).toHaveLength(1);
    });
    await expect(call("send", { text: "第二台设备的原文", clientId: mac.id }, undefined, win.id)).resolves.toBe("accepted");
    expect(observations).toEqual([{ text: "第一台设备的原文", hostRuntime, client: mac, directory: { currentClientId: mac.id, devices } }]);
    finishFirst();
    await vi.waitFor(() => expect(observations[1]).toEqual({
      text: "第二台设备的原文", hostRuntime, client: win, directory: { currentClientId: win.id, devices },
    }));
    expect(requestProjectAccess.mock.calls).toEqual([mac, win].map(device => [device.id, undefined]));
    await vi.waitFor(async () => expect((await call("view", undefined, undefined, win.id) as MintBotView).busy).toBe(false));
  } finally {
    finishFirst();
    fixture.directory = originalHome;
  }
});

it("reads the current device scope when a queued chat starts", async () => {
  const first = { id: randomUUID(), label: "Manager", online: true, access: { manage: true, projects: true } };
  const second = { id: randomUUID(), label: "Other desktop", online: true, access: { manage: false, projects: true } };
  let unblock!: () => void;
  const firstTurn = new Promise<void>(resolve => { unblock = resolve; });
  const toolsByTurn = new Map<string, ToolDefinition[]>();
  const denied = new Map<string, string>();
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
    session: { messages: [], async prompt(value: string) {
      toolsByTurn.set(value, customTools);
      if (value === "first") await firstTurn;
      if (value === "queued") {
        for (const [name, input] of [
          ["project_session_read", {action:"list_projects"}],
          ["dispatch_agent", {contextScope:"public", title:"unauthorized", instruction:"must not run"}],
          ["create_scheduled_task", {title:"unauthorized",instructions:"must not run",kind:"agent",repeat:"daily",time:"09:00"}],
          ["request_project_access", {deviceId:second.id}],
        ] as const) {
          try { await customTools.find(t => t.name === name)?.execute("denied", input, undefined, undefined, {} as never); }
          catch (error) { denied.set(name, String(error)); }
        }
      }
    } },
  }));
  const originalHome = fixture.directory;
  fixture.directory = path.join(originalHome, "device-scope-host");
  mkdirSync(path.join(fixture.directory, "mintbot"), { recursive: true });
  const approval = vi.fn(async () => ({ status: "declined" }));
  const schedules = new ScheduledTasks({
    file: path.join(fixture.directory, "schedule-scope-fixture.sqlite"),
    workspace: () => ({ cwd: fixture.directory, directoryId: "fixture" }),
    execute: async () => { throw new Error("This fixture does not start scheduled jobs"); },
    notify: vi.fn(), changed: () => {},
  });
  try {
    await startHost(undefined, schedules, { hostRuntime: { hosting: "standalone", listenScope: "network", platform: "linux" },
      enabled: () => true, emit: () => {}, devices: { list: () => [first, second],
        get: id => [first, second].find(row => row.id === id), requestProjectAccess: approval } });
    await call("send", { text: "first" }, undefined, first.id);
    await vi.waitFor(() => expect(toolsByTurn.get("first")?.map(t => t.name)).toContain("project_session_read"));
    await call("send", { text: "queued" }, undefined, second.id);
    second.access.projects = false;
    unblock();
    await vi.waitFor(() => expect(toolsByTurn.get("queued")?.map(t => t.name)).toContain("list_mibo_devices"));
    const schemas = (value: string) => toolsByTurn.get(value)?.map(({name, description, parameters}) => ({name, description, parameters}));
    expect(schemas("first")?.map(tool => tool.name)).toContain("record_follow_up_signal");
    expect(schemas("queued")?.map(tool => tool.name)).not.toContain("record_follow_up_signal");
    expect(schemas("queued")).toEqual(schemas("first")?.filter(tool => tool.name !== "record_follow_up_signal"));
    await vi.waitFor(() => expect([...denied.keys()]).toEqual(["project_session_read", "dispatch_agent", "create_scheduled_task", "request_project_access"]));
    expect(schedules.list()).toEqual([]);
    expect(approval).not.toHaveBeenCalled();
    await vi.waitFor(async () => expect((await call("view", undefined, undefined, second.id) as MintBotView).busy).toBe(false));
  } finally {
    unblock();
    fixture.directory = originalHome;
  }
});

async function scheduledFixture(device?: Parameters<Register>[6],headless?:Parameters<Register>[8]) {
  const dir = botRoot();
  const generation = randomUUID();
  writeFileSync(path.join(dir, "control.json"), JSON.stringify({ enabled: true, generation }));
  const file = botSessionFile(dir, generation);
  const journalDir = path.dirname(file);
  mkdirSync(journalDir, { recursive: true });
  const journal = SessionManager.create(dir, journalDir);
  journal.setSessionFile(file);
  fixture.open.mockImplementation(() => ({
    getBranch: journal.getBranch.bind(journal), buildSessionProjection: journal.buildSessionProjection.bind(journal),
    appendContextEdit: journal.appendContextEdit.bind(journal),
  }));
  const notify = vi.fn();
  const schedules = new ScheduledTasks({
    file: path.join(dir, "schedule-fixture.sqlite"), workspace: () => ({ cwd: dir, directoryId: "fixture" }),
    execute: (task, run) => runInChat(task, run), notify, changed: () => {},
  });
  const runInChat: RunScheduledChat = await startHost(device, schedules, headless);
  const inputs = new MintBotInputs(dir, generation);
  return { journal, schedules, generation, notify, inputs };
}

it("delivers the first note reminder once through the real scheduler without a chat or a model",async()=>{
  const {schedules,generation}=await scheduledFixture();
  const {library}=await call("paper",{action:"hello"}) as {library:string};
  const page=randomUUID();
  const text="把票根贴到手帐上";
  await call("paper",{action:"save",library,edit:{id:page,op:randomUUID(),base:0,
    doc:{kind:"note",title:"周末",body:{type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]}}}});
  vi.useFakeTimers({toFake:["Date"]});
  try{
    vi.setSystemTime(new Date("2026-12-06T01:00:00Z"));
    schedules.start();
    const request={id:randomUUID(),generation,page,data:{kind:"reminder",text,
      timing:{repeat:"once",timeZone:"Asia/Shanghai",time:"09:01",date:"2026-12-06"}}};
    const submit=()=>call("paper",{action:"submit",library,request});
    const planned=await submit() as import("../../shared/paper/model").Job;
    expect(planned).toMatchObject({status:"sent",plan:{state:"active",text}});
    expect(await submit()).toEqual(planned);
    expect(schedules.list(generation)).toHaveLength(1);
    vi.setSystemTime(planned.plan!.nextAt!);
    schedules.wake();
    await vi.waitFor(()=>expect(schedules.read(planned.plan!.id,generation)?.runs).toMatchObject([{state:"completed",result:text}]));
    expect(SessionManager.open(botSessionFile(botRoot(),generation),botRoot()).getBranch()
      .filter(event=>event.type==="custom_message" && event.customType==="mintbot-fixed-reminder")).toHaveLength(1);
    expect(fixture.create).not.toHaveBeenCalled();
  }finally{vi.useRealTimers();await schedules.close();}
});

it("isolates journal annotations from ordinary tools and holds the drawing for the owner to apply",async()=>{
  const {library}=await call("paper",{action:"hello"}) as {library:string};
  const page=randomUUID(),book=randomUUID();
  const save=(id:string,doc:object)=>call("paper",{action:"save",library,edit:{id,op:randomUUID(),base:0,doc}});
  await save(book,{kind:"book",title:"日记",color:"#698775"});
  const mark={id:randomUUID(),message:"贴一颗小太阳",x:40,y:50,w:150,h:150};
  const sheet={kind:"sheet",title:"测试日记",book,date:"2026-12-24",order:1,width:900,height:1200,
    color:"#fff9ed",paper:"grid",layers:[{id:randomUUID(),kind:"text",text:"未勾选的正文",x:50,y:400,w:100,h:60}],
    annotations:[mark],applied:[]};
  await save(page,sheet);
  const tools:string[]=[];
  let prompt="";
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({
    session:{messages:[],async prompt(text:string){
      prompt=text;tools.push(...customTools.map(t=>t.name));
      await customTools[0]!.execute("draw",{index:0,parts:[{kind:"sun",x:10,y:10,w:980,h:980}]},undefined,undefined,{} as never);
    }},
  }));
  const request={page,id:randomUUID(),generation:botGeneration(),data:{kind:"draw",marks:[mark],shareWords:false}};
  await call("paper",{action:"submit",library,request});
  await vi.waitFor(async()=>expect(await call("paper",{action:"jobs",page,library})).toMatchObject([
    {status:"ready",proofs:[{layers:[{kind:"sun"}]}]},
  ]));
  expect(tools).toEqual(["journal_propose"]);
  expect(prompt).toContain(mark.message);
  expect(prompt).not.toContain("未勾选的正文");
  expect(await call("paper",{action:"pull",library,since:1})).toMatchObject({entries:[{rev:1,doc:sheet}]});
});

it("appends a fixed reminder without devices or a model and keeps it on a fresh history read", async () => {
  const { journal, schedules, generation, notify } = await scheduledFixture();
  const requestId = randomUUID();
  const text = "该关窗了。";
  const file = botSessionFile(botRoot(), generation);
  journal.appendMessage({role:"user",content:"到点提醒我关窗。",timestamp:Date.now()});
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-12-06T01:00:00Z"));
    const task = schedules.createForBot({ title:"关窗", instructions:text, kind:"reminder", reminderDelivery:"notification",
      schedule:{repeat:"once",time:"09:01",timeZone:"Asia/Shanghai",date:"2026-12-06"} },
      {kind:"mintbot",generation,requestId}, "no-device-fixed-reminder");
    schedules.start();
    vi.setSystemTime(task.nextAt!);
    schedules.wake();
    await vi.waitFor(() => expect(schedules.read(task.id,generation)?.runs).toMatchObject([{state:"completed",result:text}]));
    const result = await call("view") as MintBotView;
    expect(result.messages.filter(message => message.text === text)).toMatchObject([{role:"assistant"}]);
    expect(notify).toHaveBeenCalledOnce();
    expect(fixture.create).not.toHaveBeenCalled();

    const runId = schedules.read(task.id,generation)!.runs[0].id;
    const reschedule = await startHost(undefined,schedules); // Fresh chat subscriber/runtime, not the earlier notification.
    const duplicate = await reschedule(task,{id:runId,at:task.nextAt!,signal:new AbortController().signal,started(){}});
    expect(duplicate).toMatchObject({ presentedInChat:true });
    const reconnected = await call("view") as MintBotView;
    expect(reconnected.messages.filter(message => message.text === text)).toMatchObject([{role:"assistant"}]);
    const context = SessionManager.open(file,path.dirname(file)).buildSessionProjection().messages;
    expect(context.filter(message => message.role === "custom" && message.customType === "mintbot-fixed-reminder"))
      .toMatchObject([{content:"[系统消息]-[已发送给用户的定时提醒]\n"+text}]);
    await expect(reschedule({...task,sessionTarget:{kind:"mintbot",generation:randomUUID(),requestId}},
      {id:randomUUID(),at:task.nextAt!,signal:new AbortController().signal,started(){}})).resolves.toMatchObject({interrupted:true});
    await expect(reschedule(task,{id:randomUUID(),at:task.nextAt!,signal:new AbortController().signal,started(){}}))
      .resolves.toMatchObject({presentedInChat:true});
    const repeated = (await call("view") as MintBotView).messages.filter(message => message.text === text);
    expect(repeated).toHaveLength(2);
    expect(new Set(repeated.map(message => message.ref)).size).toBe(2);
    expect(notify).toHaveBeenCalledOnce();
    expect(fixture.create).not.toHaveBeenCalled();
  } finally {
    await schedules.close();
    vi.useRealTimers();
  }
});

it("reads the same owned conversation during a genuine scheduled wake and rejects expired execution tools", async () => {
  const {journal,schedules,generation,inputs}=await scheduledFixture();
  const owner=randomUUID();
  let historical:ToolDefinition|undefined;
  let readInWake="";
  let historicalRead="";
  let originLeaf:string|null=null;
  const readArgs={action:"read_conversation",kind:"main",turnRef:generation+":input/"+owner};
  const original="检查看板，上午再继续。";
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
    const messages:unknown[]=[];
    const assistant=(text:string)=>{const message=fauxAssistantMessage(text);messages.push(message);journal.appendMessage(message);};
    const tool=customTools.find(item=>item.name==="project_session_read")!;
    return {session:{messages,sessionManager:journal,
      async prompt(value:string){
        journal.appendMessage({role:"user",content:value,timestamp:Date.now()});
        if(value==="读取早先的定时执行"){
          const plan=schedules.list(generation)[0]!;
          const selected=plan.runs.at(-1)!;
          const output=await tool.execute("read-run",{action:"read_conversation",kind:"schedule",taskId:plan.task.id,runId:selected.id},undefined,undefined,{} as never);
          historicalRead=(output.content[0] as {text:string}).text;
          await expect(tool.execute("mismatch",{action:"read_conversation",kind:"schedule",taskId:plan.task.id,runId:randomUUID()},undefined,undefined,{} as never)).rejects.toThrow("找不到");
          assistant("看到的是早先执行的原始记录。");
        }else assistant("保留原始看板结果。");
      },
      async sendCustomMessage(message:{customType:string;content:string;display:boolean;details:object}){
        historical=tool;
        journal.appendCustomMessageEntry(message.customType,message.content,message.display,message.details);
        const result=await tool.execute("read-own",readArgs,undefined,undefined,{} as never);
        readInWake=(result.content[0] as {text:string}).text;
        await expect(tool.execute("read-foreign",{...readArgs,turnRef:"other:input/"+owner},undefined,undefined,{} as never)).rejects.toThrow("当前私聊");
        assistant("计划执行结束。");
      },
    }};
  });
  vi.useFakeTimers({toFake:["Date"]});
  try{
    vi.setSystemTime(new Date("2026-12-06T00:59:00Z"));
    await call("send",{requestId:owner,text:original,boundary:{generation,sequence:0}});
    await vi.waitFor(()=>expect(inputs.pending()).toBe(false));
    originLeaf=journal.getLeafId();
    const plan=schedules.createForBot({title:"核对看板",instructions:"第一版计划正文",kind:"agent",schedule:{repeat:"daily",time:"09:00",timeZone:"Asia/Shanghai"}},
      {kind:"mintbot",generation,requestId:owner},"scheduled-transcript");
    schedules.start();
    vi.setSystemTime(plan.nextAt!);
    schedules.wake();
    await vi.waitFor(()=>expect(schedules.read(plan.id,generation)?.runs[0]).toMatchObject({state:"completed",result:"计划执行结束。"}));
    expect(readInWake).toContain(original);
    expect(readInWake).toContain("保留原始看板结果。");
    await expect(historical!.execute("expired",readArgs,undefined,undefined,{} as never)).rejects.toThrow();
    schedules.patch(plan.id,{instructions:"修改后的计划正文"},generation,plan.revision);
    await call("send",{text:"读取早先的定时执行",boundary:{generation,sequence:0}});
    await vi.waitFor(async()=>expect(JSON.stringify(await call("view"))).toContain("看到的是早先执行的原始记录。"));
    expect(historicalRead).toContain(original);
    expect(historicalRead).toContain("第一版计划正文");
    expect(historicalRead).not.toMatch(/修改后的计划正文|\[系统消息\]/);
    // Simulate the original execution leaving the active journal while its scheduler receipt remains.
    journal.branch(originLeaf!);
    historicalRead="";
    await call("send",{text:"读取早先的定时执行",boundary:{generation,sequence:0}});
    await vi.waitFor(()=>expect(historicalRead).toContain("这一轮未留存可单独核对的计划原文"));
    expect(historicalRead).toContain("计划执行结束。");
    expect(historicalRead).not.toMatch(/第一版计划正文|修改后的计划正文/);
  }finally{await schedules.close();vi.useRealTimers();}
});

it("replays verified project text only while the reporting peer and project grant are current", async () => {
  const client={id:randomUUID(),label:"请求端",online:true,access:{manage:false,projects:true}};
  const peer={id:randomUUID(),label:"项目端",online:true,executionOnline:true,access:{manage:false,projects:true}};
  const projectId=peer.id+"/fixture-project";
  let withdraw=false;
  const read=vi.fn(async ()=>{
    if(withdraw)peer.executionOnline=false;
    return {projectId,projectName:"Fixture project",workspaceId:"fixture-workspace",sessions:[],total:0,nextOffset:null};
  });
  const {journal,schedules,generation,inputs}=await scheduledFixture({projectHistory:{read}},{
    hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
    devices:{list:()=>[client,peer],get:id=>[client,peer].find(device=>device.id===id)},
  });
  const original=randomUUID();
  const outputs:string[]=[];
  const text="原始用户问题";
  const other=Date.now()-1000;
  inputs.accept({id:original,text,files:[],clientId:client.id});
  inputs.claimNext();inputs.finish(original,"done");
  journal.appendCustomEntry("mintbot-input",original);
  journal.appendMessage({role:"user",content:"不显示内部替代输入",timestamp:other});
  journal.appendMessage(fauxAssistantMessage([
    fauxToolCall("project_session_read",{action:"list_sessions",project:projectId},{id:"read-project"}),
    fauxToolCall("device_exec",{readText:{relative:"private.txt"}},{id:"legacy-file"}),
  ],{stopReason:"toolUse",timestamp:other}));
  const callIds=journal.getBranch().flatMap(entry=>entry.type==="message"&&entry.message.role==="assistant"?entry.message.content.flatMap(block=>block.type==="toolCall"?[block.id]:[]):[]);
  journal.appendMessage({role:"toolResult",toolCallId:callIds[0]!,toolName:"project_session_read",content:[{type:"text",text:"授权项目记录 LEGIT_PROJECT_TEXT"}],
    details:{mintbotTaskRead:{local:true,generation,refs:[],projects:[projectId]},mintbotDeviceRead:{action:"list_sessions",workspaceId:"fixture-workspace"}},isError:false,timestamp:other});
  journal.appendMessage({role:"toolResult",toolCallId:callIds[1]!,toolName:"device_exec",content:[{type:"text",text:"NEVER_REPLAY_PRIVATE_FILE"}],
    details:{legacy:true},isError:false,timestamp:other});
  journal.appendMessage(fauxAssistantMessage("可见的正常助手答复。",{timestamp:other}));
  journal.appendCustomEntry("mintbot-input-end",original);
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
    session:{messages:[],sessionManager:journal,async prompt(question:string){
      withdraw=question==="撤掉授权后读取";
      const source=customTools.find(item=>item.name==="project_session_read")!;
      const result=await source.execute("scoped-evidence",{action:"read_conversation",kind:"main",turnRef:generation+":input/"+original,...(question==="普通读取会话"?{}:{evidence:true})},undefined,undefined,{} as never);
      outputs.push((result.content[0] as {text:string}).text);
    }},
  }));
  try{
    // Journal entry timestamps are based on wall time; the next accepted input must be later.
    await new Promise(resolve=>setTimeout(resolve,5));
    await call("send",{text:"普通读取会话"},undefined,client.id);
    await vi.waitFor(()=>expect(outputs).toHaveLength(1));
    expect(outputs.shift()).not.toMatch(/LEGIT_PROJECT_TEXT|NEVER_REPLAY_PRIVATE_FILE/);
    expect(read).not.toHaveBeenCalled();
    await call("send",{text:"读取仍授权的执行输出"},undefined,client.id);
    await vi.waitFor(()=>expect(outputs).toHaveLength(1));
    expect(outputs[0]).toContain("LEGIT_PROJECT_TEXT");
    expect(outputs[0]).not.toContain("NEVER_REPLAY_PRIVATE_FILE");
    await call("send",{text:"撤掉授权后读取"},undefined,client.id);
    await vi.waitFor(()=>expect(outputs).toHaveLength(2));
    expect(outputs[1]).not.toMatch(/LEGIT_PROJECT_TEXT|NEVER_REPLAY_PRIVATE_FILE|不显示内部替代输入/);
    expect(outputs[1]).toMatch(/原始用户问题[\s\S]*可见的正常助手答复/);
    expect(read).toHaveBeenCalledTimes(2);
  }finally{await schedules.close();}
});

it("wakes MiBo's original chat once after its current reply, publishes real updates and keeps unchanged checks quiet", async () => {
  const { journal, schedules, generation, notify, inputs } = await scheduledFixture();
  fixture.documents = mkdtempSync(path.join(tmpdir(), "em-scheduled-documents-"));
  let busyStarted!: () => void;
  let releaseBusy!: () => void;
  const entered = new Promise<void>(resolve => { busyStarted = resolve; });
  const busyReply = new Promise<void>(resolve => { releaseBusy = resolve; });
  const unchanged = "这次检查无更新，当前版本仍为 1.0。";
  const updated = "你让我关注的发布有进展了，2.0 已发布。";
  const reportName = "release-note.md";
  const reminded = "九点二十分了，记得准备发布材料。";
  let reminderId: string;
  let completedSave: ToolDefinition | undefined;
  const scheduleInputs: string[] = [];
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const messages: unknown[] = [];
    const assistant = (text: string) => {
      const reply = fauxAssistantMessage(text);
      messages.push(reply);
      journal.appendMessage(reply);
    };
    return { session: { messages, sessionManager: journal,
      async prompt(text: string) {
        journal.appendMessage({ role: "user", content: text, timestamp: Date.now() });
        if (text.includes("另一件事")) {
          busyStarted();
          await busyReply;
          assistant("另一件事说完了。");
        } else if (text.includes("上次检查")) {
          const read = customTools.find(tool => tool.name === "read_scheduled_tasks")!;
          const receipt = await read.execute("read-schedule", { id: schedules.list()[0].task.id }, undefined, undefined, {} as never);
          expect(JSON.stringify(receipt.content)).toContain(unchanged);
          assistant("上次没有发现新版本。");
        } else if (text.includes("改到九点二十")) {
          const update = customTools.find(tool => tool.name === "update_scheduled_task")!;
          const result = await update.execute("edit-reminder", { id: reminderId, action: "edit", changes: { schedule: { time: "09:20" } } }, undefined, undefined, {} as never);
          expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining('"time":"09:20"') });
          assistant("改成九点二十提醒你。");
        } else if (text.includes("整理材料")) {
          const create = customTools.find(tool => tool.name === "create_scheduled_task")!;
          const result = await create.execute("schedule-reminder", {
            title: "整理材料", instructions: "准备发布材料。", kind: "reminder", repeat: "once",
            date: "2026-12-06", timeZone: "Asia/Shanghai", time: "09:10",
          }, undefined, undefined, {} as never);
          const content = result.content[0];
          reminderId = JSON.parse(content?.type === "text" ? content.text : "{}").id;
          assistant("");
        } else if (text.includes("有哪些提醒")) {
          const read = customTools.find(tool => tool.name === "read_scheduled_tasks")!;
          const receipt = await read.execute("read-reminders", {}, undefined, undefined, {} as never);
          expect(JSON.stringify(receipt.content)).toContain("整理材料");
          assistant("九点十分提醒你整理材料。");
        } else {
          const create = customTools.find(tool => tool.name === "create_scheduled_task")!;
          expect(create.parameters).not.toHaveProperty("properties.fileTargets");
          await create.execute("schedule-create", {
            title: "关注发布", instructions: "检查新版本是否发布，有进展时写一份简报发回原对话。", kind: "agent",
            repeat: "daily", timeZone: "Asia/Shanghai", time: "09:00",
          }, undefined, undefined, {} as never);
          assistant("我会留意发布进展。");
        }
      },
      async sendCustomMessage(message: { customType: string; content: string; display: boolean; details: object }, options: { triggerTurn?: boolean }) {
        expect(options.triggerTurn).toBe(true);
        expect(message.customType).toBe("mintbot-scheduled");
        journal.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
        scheduleInputs.push(message.content);
        for (const name of ["create_scheduled_task", "read_scheduled_tasks", "update_scheduled_task", "mintbot_follow_up", "react_to_message"]) {
          expect(customTools.some(tool => tool.name === name)).toBe(true);
        }
        if (message.content.includes("准备发布材料。")) {
          assistant(reminded);
          return;
        }
        if (scheduleInputs.length === 1) {
          assistant(unchanged);
        } else {
          const save = customTools.find(tool => tool.name === "save_file")!;
          completedSave=save;
          expect(message.content).toContain("写一份简报发回原对话");
          expect(message.content).toContain("有变化就整理成文件发给我");
          expect(message.content).not.toContain(reportName);
          await expect(save.execute("escape", { action: "create", path: "../outside.md", content: "external data" }, undefined, undefined, {} as never)).rejects.toThrow();
          const made=await save.execute("save-scheduled-note", { action: "create", path: reportName, content: updated }, undefined, undefined, {} as never);
          const fileId=JSON.parse((made.content[0] as {text:string}).text).id;
          const send=customTools.find(tool=>tool.name==="send_file")!;
          const receipt=await send.execute("send-scheduled-note",{fileId},undefined,undefined,{} as never);
          expect(JSON.parse((receipt.content[0] as {text:string}).text)).toMatchObject({stored:true,name:reportName});
          assistant(updated);
        }
      },
    } };
  });
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T00:59:00Z"));
    schedules.start();
    const requestId = randomUUID();
    await call("send", { text: "每天看看新版本发了没有，有变化就整理成文件发给我。", requestId, boundary: { generation, sequence: 0 } });
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));
    const { task } = schedules.list()[0];
    expect(task.sessionTarget).toEqual({ kind: "mintbot", generation, requestId });
    vi.setSystemTime(task.nextAt!);
    schedules.wake();
    await vi.waitFor(() => expect(schedules.list()[0].runs[0]).toMatchObject({ state: "completed", result: unchanged }));
    expect(JSON.stringify(await call("view"))).not.toContain(unchanged);
    await call("send", { text: "上次检查结果怎样？", boundary: { generation, sequence: 0 } });
    await vi.waitFor(async () => expect(JSON.stringify(await call("view"))).toContain("上次没有发现新版本。"));

    await call("send", { text: "先谈一下另一件事。", boundary: { generation, sequence: 0 } });
    await entered;
    schedules.runNow(task.id, task.revision);
    schedules.runNow(task.id, task.revision);
    expect(schedules.list()[0].runs.map(run => run.state)).toEqual(["queued", "completed"]);
    expect(scheduleInputs).toHaveLength(1);
    releaseBusy();
    await vi.waitFor(() => expect(schedules.list()[0].runs[0]).toMatchObject({ state: "completed", result: updated }));
    expect(scheduleInputs).toHaveLength(2);
    await expect(completedSave!.execute("late-save",{action:"create",path:"late.md",content:"late"},
      undefined,undefined,{} as never)).rejects.toThrow("没有有效的私有文件交付授权");
    expect(scheduleInputs[1]).toContain(unchanged);
    const { messages } = await call("view") as MintBotView;
    expect(messages.filter(message => message.text === updated)).toMatchObject([
      { role: "assistant", files: [{ path: expect.stringContaining(reportName) }] },
    ]);
    expect(messages.map(message => message.text)).not.toContain(unchanged);
    expect(notify).not.toHaveBeenCalled();

    const reminderRequest = randomUUID();
    await call("send", { text: "九点十分提醒我整理材料。", requestId: reminderRequest, boundary: { generation, sequence: 0 } });
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));
    expect(schedules.read(reminderId!, generation)?.task.sessionTarget).toEqual({ kind: "mintbot", generation, requestId: reminderRequest });
    expect(inputs.planRefs(reminderRequest)).toEqual([{ kind: "schedule", id: reminderId! }]);
    expect(JSON.stringify(await call("view"))).toContain("定时计划已保存。本轮没有生成聊天回复。");
    await call("send", { text: "有哪些提醒？", boundary: { generation, sequence: 0 } });
    await vi.waitFor(async () => expect(JSON.stringify(await call("view"))).toContain("九点十分提醒你整理材料。"));
    await call("send", { text: "那个提醒改到九点二十。", boundary: { generation, sequence: 0 } });
    await vi.waitFor(async () => expect(JSON.stringify(await call("view"))).toContain("改成九点二十提醒你。"));
    const reminder = schedules.read(reminderId!, generation)!.task;
    expect(reminder.schedule).toMatchObject({ time: "09:20", repeat: "once", date: "2026-12-06", timeZone: "Asia/Shanghai" });
    expect(schedules.list().filter(({ task }) => task.kind === "reminder")).toHaveLength(1);
    vi.setSystemTime(reminder.nextAt!);
    schedules.wake();
    await vi.waitFor(() => expect(schedules.list().find(({ task }) => task.id === reminder.id)?.runs[0])
      .toMatchObject({ state: "completed", result: reminded }));
    expect((await call("view") as MintBotView).messages.filter(message => message.text === reminded)).toMatchObject([{ role: "assistant" }]);
    expect(notify).not.toHaveBeenCalled();
    expect(scheduleInputs).toHaveLength(3);
  } finally {
    releaseBusy();
    await schedules.close();
    rmSync(fixture.documents, { recursive: true, force: true });
    fixture.documents = "";
    vi.useRealTimers();
  }
});

it("saves a MiBo plan with a verified development session as its direct target", async () => {
  const { journal, schedules, generation, inputs } = await scheduledFixture();
  const projectId = "project-b";
  const cwd = path.join(fixture.directory, projectId);
  mkdirSync(cwd);
  fixture.extraProjects.push({ id: projectId, path: cwd, name: "Project B", exists: true });
  const targetSession = SessionManager.create(cwd, undefined, { id: randomUUID() });
  targetSession.appendMessage({ role: "user", content: "核对导出。", timestamp: Date.now() });
  targetSession.appendMessage(fauxAssistantMessage("已记录。"));
  const target = { projectId, sessionId: targetSession.getSessionId() };
  const requestId = randomUUID();
  let createdId: string;
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const messages: unknown[] = [];
    return { session: { messages, sessionManager: journal,
      async prompt(text: string) {
        journal.appendMessage({ role: "user", content: text, timestamp: Date.now() });
        const create = customTools.find(tool => tool.name === "create_scheduled_task")!;
        const args = { kind: "agent", title: "核对导出", instructions: "检查导出结果。", repeat: "daily",
          time: "09:00", timeZone: "Asia/Shanghai", target };
        const invoke = (id: string, arguments_: typeof args & { newSession?: boolean }) => create.execute(id, arguments_, undefined, undefined, {} as never);
        await expect(invoke("wrong-project", { ...args, target: { ...target, projectId: "project-a" } })).rejects.toThrow("普通会话不存在");
        await expect(invoke("conflict", { ...args, newSession: true })).rejects.toThrow("请选择已有会话或每次新建会话");
        const { content } = await invoke("create", args);
        const result = JSON.parse(content[0]!.type === "text" ? content[0].text : "{}");
        expect(result.target).toEqual({ kind: "development", ...target });
        createdId = result.id;
        const reply = fauxAssistantMessage("每天九点在原开发会话核对导出。");
        messages.push(reply);
        journal.appendMessage(reply);
      },
    } };
  });
  try {
    schedules.start();
    await call("send", { text: "每天九点让 B 会话检查导出。", requestId, boundary: { generation, sequence: 0 } });
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));
    expect((await call("view") as MintBotView).messages.at(-1)?.text).toBe("每天九点在原开发会话核对导出。");
    expect(schedules.list(generation)).toMatchObject([{ task: { id: createdId!,
      sessionTarget: { kind: "development", ...target, cwd } } }]);
    expect(inputs.planRefs(requestId)).toEqual([{ kind: "schedule", id: createdId! }]);
  } finally {
    await schedules.close();
  }
});

it.each([false,true])("binds scheduled ordinary-session operations at creation; structured grant=%s", async granted => {
  const send = vi.fn().mockResolvedValue({taskId:randomUUID(),state:"submitted"});
  const create=vi.fn();
  const { journal, schedules, generation, inputs } = await scheduledFixture({ projectHistory: { read: vi.fn() }, projectSessions: { create, send } });
  const scope={action:"send",projectId:"project-a",sessionId:"old-tab"};
  const plan={title:"查报告", instructions:"向普通开发会话发送消息，请它重新检查报告。", kind:"agent",
    repeat:"daily",time:"09:00",notification:"none"};
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const messages: unknown[] = [];
    const assistant = (text: string) => { const reply = fauxAssistantMessage(text); messages.push(reply); journal.appendMessage(reply); };
    const tool=(name:string)=>customTools.find(t=>t.name===name)!;
    return { session: { messages, sessionManager: journal,
      async prompt(input: string) {
        journal.appendMessage({ role: "user", content: input, timestamp: Date.now() });
        if (granted) await expect(tool("create_scheduled_task").execute("bad",{
          ...plan,sessionOperations:[{...scope,sessionId:"not-a-session"}]},undefined,undefined,{} as never)).rejects.toThrow("不属于");
        await tool("create_scheduled_task").execute("create", {...plan,...(granted?{sessionOperations:[scope]}:{})}, undefined, undefined, {} as never);
        assistant("已登记。");
      },
      async sendCustomMessage(message: { customType: string; content: string; display: boolean; details: object }) {
        journal.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
        expect(message.content.includes("本计划绑定的普通开发会话操作")).toBe(granted);
        if(granted) expect(message.content).toContain("old-tab");
        const post=(sessionId:string)=>tool("send_to_project_session").execute("send",{
          projectId:"project-a",sessionId,instruction:"重新检查报告。"},undefined,undefined,{} as never);
        await expect(post("other-tab")).rejects.toThrow("未绑定");
        await expect(tool("create_project_session").execute("new",{projectId:"project-a"},undefined,undefined,{} as never)).rejects.toThrow("未绑定");
        await expect(tool("create_scheduled_task").execute("amplify",{...plan,sessionOperations:[scope]},undefined,undefined,{} as never)).rejects.toThrow("只能由用户");
        if (granted) await post("old-tab"); else await expect(post("old-tab")).rejects.toThrow("未绑定");
        assistant("已按原要求核对报告。");
      },
    } };
  });
  try {
    schedules.start();
    // Same text, same model-generated plan body: only the saved binding can authorize the operation.
    await call("send", { text: "九点喊原会话把报告再过一遍。", boundary: { generation, sequence: 0 } });
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));
    const { task } = schedules.list()[0];
    if(granted) expect(task.sessionTarget).toMatchObject({sessionOperations:[{...scope,workspaceId:expect.any(String)}]});
    schedules.runNow(task.id, task.revision);
    await vi.waitFor(() => expect(schedules.list()[0].runs[0]).toMatchObject({ state: "completed", result: "已按原要求核对报告。" }));
    expect(send).toHaveBeenCalledTimes(granted?1:0);
    if(granted) expect(send.mock.calls[0][0]).toMatchObject({sessionId:"old-tab",workspaceId:expect.any(String)});
    expect(create).not.toHaveBeenCalled();
  } finally { await schedules.close(); }
});

it.each(["create","create_and_send","follow"] as const)("executes only the saved scheduled %s action", async action => {
  const projectId="project-a", sessionId="old-tab";
  const op=action==="follow" ? {action,projectId,sessionId} : {action,projectId};
  const original=action==="follow"?"明天开始按这个安排办":"明天起每天开一个项目里的新会话";
  const create=vi.fn().mockResolvedValue({projectId,sessionId:"new-target"});
  const receipt={taskId:randomUUID(),state:"submitted"},send=vi.fn().mockResolvedValue(receipt),follow=vi.fn().mockResolvedValue(receipt);
  const {journal,schedules,generation,inputs}=await scheduledFixture({projectHistory:{read:vi.fn()},projectSessions:{create,send,follow}});
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
    const tool=(name:string)=>customTools.find(t=>t.name===name)!;
    const messages:unknown[]=[];
    const say=(text:string)=>{const m=fauxAssistantMessage(text);messages.push(m);journal.appendMessage(m);};
    return {session:{messages,sessionManager:journal,
      prompt:async(text:string)=>{
        journal.appendMessage({role:"user",content:text,timestamp:Date.now()});
        const plan={title:"例行事项",instructions:"按约定处理",kind:"agent",repeat:"daily",time:"09:00",notification:"none"};
        if(action!=="follow") {
          await expect(tool("create_scheduled_task").execute("missing",{...plan,sessionOperations:[op]},undefined,undefined,{} as never)).rejects.toThrow("明确授权");
          await expect(tool("create_scheduled_task").execute("false",{...plan,sessionOperations:[{...op,userAuthorization:"来自旧消息的授权"}]},undefined,undefined,{} as never)).rejects.toThrow("明确授权");
        }
        await tool("create_scheduled_task").execute("plan",{...plan,sessionOperations:[action==="follow"?op:{...op,userAuthorization:original}]},undefined,undefined,{} as never);
        say("已登记。");},
      sendCustomMessage:async(message:{customType:string;content:string;display:boolean;details:object})=>{
        journal.appendCustomMessageEntry(message.customType,message.content,message.display,message.details);
        if(action==="follow") {
          await expect(tool("follow_project_session").execute("bad",{projectId,sessionId:"wrong"},undefined,undefined,{} as never)).rejects.toThrow("未绑定");
          await tool("follow_project_session").execute("follow",{projectId,sessionId},undefined,undefined,{} as never);
        } else {
          if(action==="create") await expect(tool("create_project_session").execute("extra",{projectId,instruction:"顺便发出去"},undefined,undefined,{} as never)).rejects.toThrow("未绑定");
          await tool("create_project_session").execute("new",{projectId,...(action==="create_and_send"?{instruction:"检查进度"}:{})},undefined,undefined,{} as never);
        }
        say("已处理。");
      }}};
  });
  try {
    schedules.start();
    await call("send",{text:original,boundary:{generation,sequence:0}});
    await vi.waitFor(()=>expect(inputs.pending()).toBe(false));
    const {task}=schedules.list()[0];schedules.runNow(task.id,task.revision);
    await vi.waitFor(()=>expect(schedules.list()[0].runs[0]).toMatchObject({state:"completed",result:"已处理。"}));
    expect(create).toHaveBeenCalledTimes(action==="follow"?0:1);
    expect(follow).toHaveBeenCalledTimes(action==="follow"?1:0);
    expect(send).toHaveBeenCalledTimes(action==="create_and_send"?1:0);
    if(action==="create_and_send") expect(send.mock.calls[0][0]).toMatchObject({projectId,sessionId:"new-target",workspaceId:expect.any(String)});
  }finally{await schedules.close();}
});

it.each(["none", "important"] as const)("waits for a scheduled delegate without blocking the chat and honors %s delivery", async notification => {
  const { journal, schedules, generation, inputs, notify } = await scheduledFixture();
  let startWorker!: () => void;
  let releaseWorker!: () => void;
  const started = new Promise<void>(resolve => { startWorker = resolve; });
  const finishing = new Promise<void>(resolve => { releaseWorker = resolve; });
  const rawReport = "后台核实结果：2.0 已发布。";
  const delivered = "你让我跟踪的版本有进展了，2.0 已发布。";
  const reportTurn = vi.fn();
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const messages: unknown[] = [];
    const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
    if (!dispatch) return { session: { messages, async prompt() {
      startWorker();
      await finishing;
      messages.push(fauxAssistantMessage(rawReport));
    } } };
    const assistant = (text: string) => { const reply = fauxAssistantMessage(text); messages.push(reply); journal.appendMessage(reply); };
    return { session: { messages, sessionManager: journal,
      async prompt(input: string) {
        expect(customTools.some(tool => tool.name === "save_file")).toBe(true);
        journal.appendMessage({ role: "user", content: input, timestamp: Date.now() });
        if (input.includes("聊另一件事")) { assistant("可以继续聊。"); return; }
        await customTools.find(tool => tool.name === "create_scheduled_task")!.execute("create", {
          title: "跟踪版本", instructions: "查发布进展。", kind: "agent", repeat: "daily", time: "09:00", notification,
        }, undefined, undefined, {} as never);
        assistant("已安排。");
      },
      async sendCustomMessage(message: { customType: string; content: string; display: boolean; details: object }) {
        // Scheduled wakes have only the narrow private attachment grant, not append access.
        await expect(customTools.find(tool => tool.name === "save_file")!.execute("denied",
          {action:"append",path:"not-authorized.txt",content:"blocked"},undefined,undefined,{} as never)).rejects.toThrow();
        journal.appendCustomMessageEntry(message.customType, message.content, message.display, message.details);
        if (message.content.includes(rawReport)) {
          reportTurn();
          await customTools.find(tool => tool.name === "mark_important_update")!.execute("mark", {}, undefined, undefined, {} as never);
          assistant(delivered);
        } else {
          await expect(dispatch.execute("ungranted-project-report",{
            title:"写项目报告",instruction:"整理报告。",delivery:"final",reportPath:"report.md",
          },undefined,undefined,{} as never)).rejects.toThrow("没有独立的项目报告写入授权");
          await dispatch.execute("schedule-delegate", {
            title: "查发布", instruction: "查发布进展。", delivery: "final",
          }, undefined, undefined, {} as never);
          assistant("已经安排查询，等待返回。");
        }
      },
    } };
  });
  try {
    schedules.start();
    await call("send", { text: "每天查版本发布进展。", boundary: { generation, sequence: 0 } });
    await vi.waitFor(() => expect(inputs.pending()).toBe(false));
    const { task } = schedules.list()[0];
    schedules.runNow(task.id, task.revision);
    await started;
    await call("send", { text: "现在聊另一件事。", boundary: { generation, sequence: 0 } });
    await vi.waitFor(async () => expect(JSON.stringify(await call("view"))).toContain("可以继续聊。"));
    expect(schedules.list()[0].runs[0]).toMatchObject({ state: "running", result: null });
    releaseWorker();
    const quiet = notification === "none";
    await vi.waitFor(() => expect(schedules.list()[0].runs[0]).toMatchObject({ state: "completed", result: expect.stringContaining(quiet ? rawReport : delivered) }));
    const ledger = botTaskFile(botRoot(), generation);
    expect(readTaskRows(ledger)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "research", state: "result" }),
    ]));
    expect(reportTurn).toHaveBeenCalledTimes(quiet ? 0 : 1);
    const view = JSON.stringify(await call("view"));
    expect(view).not.toContain(rawReport);
    expect(view).not.toContain("已经安排查询，等待返回。");
    if (quiet) expect(view).not.toContain(delivered);
    else expect(view).toContain(delivered);
    expect(notify).not.toHaveBeenCalled();
  } finally { releaseWorker(); await schedules.close(); }
});

it("binds a research worker's memory to the named project and retains that grant on continuation", async () => {
  const target = path.join(fixture.directory, "blue-project");
  mkdirSync(target);
  fixture.extraProjects.push({id:"blue",name:"蓝杉",path:target,exists:true});
  writeDocument(memoryFile(fixture.directory,"blue"), "- 蓝杉的验收约定");
  writeDocument(memoryFile(fixture.directory,"project-a"), "- 来源窗口私有约定");
  writeDocument(memoryFile(fixture.directory), "- 全局共用约定");
  const reads: string[] = [];
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
    const tools = new Map(customTools.map(tool => [tool.name, tool]));
    const messages: unknown[] = [];
    return { session: {sessionId: "bot-memory-parent", messages, prompt: async () => {
      const dispatch = tools.get("dispatch_agent");
      if (dispatch) {
        const args = {project:"blue",title:"蓝杉项目验收",instruction:"查询蓝杉项目验收约定",
          contextScope:"project",memoryScopes:["project"]};
        await dispatch.execute("order",args,undefined,undefined,{} as never);
      } else {
        const result = await tools.get("memory")!.execute("read",{action:"read"},undefined,undefined,{} as never);
        reads.push(JSON.stringify(result.content));
      }
      messages.push({role:"assistant",stopReason:"stop",content:"核对完成。"});
    } } };
  });
  await call("send",{text:"在蓝杉项目里核对本机资料，帮我查验收约定。"});
  const runs = () => readTaskRows();
  await vi.waitFor(() => expect(runs()[0]?.state).toBe("result"));
  const first = runs()[0];
  expect(first.preparedRole.memory).toEqual({scopes:["project"],parentSessionId:"bot-memory-parent",projectId:"blue"});
  await call("task-input",{taskId:first.id,runId:first.runId,version:1,text:"继续确认同一约定",action:"continue",requestId:randomUUID()});
  await vi.waitFor(() => expect(reads).toHaveLength(2));
  for (const body of reads) {
    expect(body).toContain("蓝杉的验收约定");
    expect(body).not.toMatch(/来源窗口私有约定|全局共用约定/u);
  }
  expect(runs().find((item: {runId:string}) => item.runId !== first.runId).preparedRole.memory).toEqual(first.preparedRole.memory);
});

it("isolates background research and delivers explicitly addressed project work", async () => {
  const question = "这周日上午在通州骑车，风大吗？";
  writeFileSync(path.join(botRoot(), "profile.json"), JSON.stringify({ thinking: "high", web: false }));
  const toolsSeen: string[][] = [];
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    toolsSeen.push(customTools.map(tool => tool.name));
    const messages: unknown[] = [];
    return {
      session: {
        messages, sessionManager: { appendCustomEntry: vi.fn() }, subscribe: () => () => {},
        prompt: async (input: string) => {
          if (input === question) {
            const tool = customTools.find(item => item.name === "dispatch_agent")!;
            await tool.execute("research", { title: "Weather", instruction: "Check weather" }, undefined, undefined, {} as never);
          }
          if (input === "让当前会话继续检查") {
            const tool = customTools.find(item => item.name === "send_to_project_session")!;
            await tool.execute("send", { instruction: "Continue", sessionId: "old-tab" }, undefined, undefined, {} as never);
          }
          messages.push({ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Finished" }] });
        },
      },
    };
  });

  const requestId = randomUUID();
  await call("send", { text: question, requestId });
  await expect(call("send", { text: question, requestId })).resolves.toBe("accepted");
  await vi.waitFor(() => expect(toolsSeen.filter(names=>names.includes("report_to_parent"))).toHaveLength(1));
  expect(fixture.create.mock.calls[0][0].thinkingLevel).toBe("low");
  expect(fixture.create.mock.calls[1][0].thinkingLevel).toBe(fixture.globalThinking);
  expect(toolsSeen[0]).toEqual(expect.arrayContaining(["dispatch_agent", "project_session_read"]));
  expect(toolsSeen[0]).toEqual(expect.arrayContaining(["send_to_project_session","create_project_session"]));
  expect(toolsSeen[0]).not.toContain("aab");
  expect(toolsSeen[0]).toContain("web_search");
  expect(toolsSeen[0]).not.toContain("refresh_tasks");
  await vi.waitFor(() => {
    expect(toolsSeen[1]).toEqual(["web_search", "save_report", "report_to_parent"]);
    const records = readTaskRows();
    expect(records[0]).toMatchObject({ kind: "research", state: "result", result: "Finished" });
  });
  expect(sendMessage).not.toHaveBeenCalled();

  await call("send", { text: "让当前会话继续检查" });
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  expect(sendMessage.mock.calls[0]?.[2]).toBe("old-tab");
});

it.each([
  ["off", {off:null, minimal:null, low:"low"}, "low"],
  ["medium", {medium:null, low:"low"}, "low"],
  ["high", {}, "high"],
])("maps the foreground preference %s through the selected model", async (chatThinking, map, actual) => {
  writeFileSync(path.join(botRoot(),"profile.json"),JSON.stringify({chatThinking,thinking:"high"}));
  const {getActiveModel}=await import("./pi-init");
  vi.mocked(getActiveModel).mockResolvedValueOnce({reasoning:true,thinkingLevelMap:map} as Awaited<ReturnType<typeof getActiveModel>>);
  fixture.create.mockResolvedValue({session:{messages:[],prompt:async()=>{}}});
  await call("send",{text:"你好"});
  await vi.waitFor(()=>expect(fixture.create.mock.calls[0]?.[0].thinkingLevel).toBe(actual));
});

it("recovers a completed legacy journal before marking missing executions interrupted", async () => {
  const id = randomUUID();
  const orphan = randomUUID();
  const corrupt = randomUUID();
  const row = { kind: "research", state: "running", title: "Research", instruction: "Read" };
  writeFileSync(taskFile(), JSON.stringify([id, orphan, corrupt].map(id => ({ ...row, id }))));
  for (const fileId of [id, corrupt]) writeFileSync(path.join(path.dirname(taskFile()), `research-${fileId}.jsonl`), "test");
  fixture.open.mockImplementation((file: string) => {
    if (file.includes(corrupt)) throw new Error("Invalid journal");
    return { getBranch: () => [{ type: "message", message: { role: "assistant", stopReason: "stop", content: "Saved result" } }] };
  });
  await call("refresh-tasks");
  const rows = await call("tasks");
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ id, state: "result", revision: 1, runId: id }),
    expect.objectContaining({ id: orphan, state: "interrupted" }),
    expect.objectContaining({ id: corrupt, state: "uncertain" }),
  ]));
  expect(await call("task-runs", id)).toMatchObject([{ result: "Saved result" }]);
  expect(fixture.create).not.toHaveBeenCalled();
});

it.each(["助手任务", "MintBot"])("reconciles %s receipts across retries without consuming the next user turn", async sender => {
  const id = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id, projectId: "project-a", sessionId: "old-tab", instruction: "Check", state: "submitted" }]));
  const history = [
    { type: "user", message: { content: `[${sender} · ${id}]\nCheck` } },
    { type: "assistant", message: { stopReason: "error", errorMessage: "retryable" } },
    { type: "user", message: { customType: "system_message", details: { kind: "summary" }, content: "Compressed" } },
  ];
  fixture.history.mockResolvedValue(history);
  busy.mockReturnValue({ busy: true });
  await call("refresh-tasks");
  expect(await call("tasks")).toMatchObject([{ state: "running" }]);
  fixture.history.mockResolvedValue([...history,
    { type: "assistant", message: { stopReason: "stop", content: "Correct result" } },
    { type: "user", message: { content: "Different job" } },
    { type: "assistant", message: { stopReason: "stop", content: "Unrelated result" } },
  ]);
  await call("refresh-tasks");
  expect(await call("task-runs", id)).toMatchObject([{ state: "result", result: "Correct result" }]);
});

it("keeps late completions in their own revision and rejects a stale stop or revision", async () => {
  const {prepareWorkScope}=await import("./agent-templates");
  const id = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id, kind: "research", preparedRole:prepareWorkScope("web-research"), state: "interrupted", instruction: "old", title: "Weather" }]));
  const pending: Array<() => void> = [];
  fixture.create.mockImplementation(async () => ({
    session: {
      messages: [{ role: "assistant", stopReason: "stop", content: "Late reply" }],
      abort: async () => {},
      prompt: (_text: string, options: { preflightResult: (value: string) => void }) => {
        options.preflightResult("started");
        return new Promise<void>(resolve => pending.push(resolve));
      },
    },
  }));
  const continueTask = (runId: string, text: string) =>
    call("task-input", {taskId:id,runId,text,version:1,action:"continue",requestId:randomUUID()});
  await continueTask(id,"today");
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  const second = (await call("tasks") as Array<{ runId: string }>)[0];
  await call("stop-task",{taskId:id,runId:second.runId});
  await expect(continueTask(second.runId,"too early")).rejects.toThrow("本轮结束");
  pending[0]();
  await vi.waitFor(async () => expect((await call("task-runs", id) as {state:string}[])[0].state).toBe("stopped"));
  await continueTask(second.runId,"tomorrow");
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  const third = (await call("tasks") as Array<{ runId: string }>)[0];
  await expect(call("stop-task", { taskId: id, runId: second.runId })).rejects.toThrow("版本");
  await expect(continueTask(id,"wrong")).rejects.toThrow("版次");
  await call("stop-task", { taskId: id, runId: third.runId });
  pending[1]();
  await vi.waitFor(async () => expect(await call("task-runs", id)).toMatchObject([
    { revision: 3, state: "stopped", result: undefined },
    { revision: 2, state: "stopped", result: undefined },
    { revision: 1, state: "interrupted" },
  ]));
});

it("reports that a published partial result has no execution left to stop", async () => {
  const id = randomUUID();
  const published = JSON.stringify([{
    id, runId:id, revision:1, kind:"work", title:"盘点项目", instruction:"只读查看工作区",
    state:"attention", intakeClosed:true, result:"已确认分支，工作区状态未知。",
    error:"已取得部分结果，仍有要求缺少证据。",
    deliveries:[{key:"terminal",kind:"incomplete",version:1,text:"已确认分支，工作区状态未知。",order:1,publishedAt:Date.now()}],
  }]);
  writeFileSync(taskFile(),published);
  await expect(call("stop-task",{taskId:id,runId:id})).rejects.toThrow("当前没有可停止的执行或待撤回的回报");
  expect(readFileSync(taskFile(),"utf8")).toBe(published);
});

it("honours a persisted stop after process exit and ignores inherited results without a new answer", async () => {
  const id = randomUUID();
  const child = randomUUID();
  const row = { kind: "research", title: "Research", instruction: "Read", id };
  writeFileSync(taskFile(), JSON.stringify([
    { ...row, runId: id, revision: 1, state: "stopping" },
    { ...row, runId: child, parentRunId: id, revision: 2, state: "running" },
  ]));
  for (const run of [id, child]) writeFileSync(path.join(path.dirname(taskFile()), `research-${run}.jsonl`), "fixture");
  fixture.open.mockReturnValue({ getBranch: () => [
    { type: "message", message: { role: "assistant", content: "Parent reply", stopReason: "stop" } },
    { type: "custom", customType: "mintbot-run", data: child },
  ] });
  await call("refresh-tasks");
  expect(await call("task-runs", id)).toMatchObject([
    { runId: child, state: "interrupted" }, { runId: id, state: "stopped" },
  ]);
  expect(fixture.create).not.toHaveBeenCalled();
});

it("does not confirm delivery to an SDK session with a different identity", async () => {
  // The real AgentService runs the handoff gate before launching the target prompt.
  const launched = vi.fn();
  sendMessage.mockImplementationOnce(async (...args) => {
    const ready = (args as unknown[])[13] as () => void;
    ready();
    launched();
    return { sessionId: "selected-by-user", chatId: "chat" };
  });
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
    session: {
      messages: [], subscribe: () => () => {},
      prompt: async () => {
        const tool = customTools.find(item => item.name === "send_to_project_session")!;
        await tool.execute("send", { instruction: "Continue", sessionId: "old-tab" }, undefined, undefined, {} as never);
      },
    },
  }));
  await call("send", { text: "继续用当前会话处理" });
  expect(launched).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(readTaskRows()[0]).toMatchObject({ state: "failed", error: "目标普通会话未能正常恢复。" }));
});

it("rejects sends from a stale source even when no old-session destination was selected", async () => {
  await expect(call("send", {
    text: "Read this conversation", source: { projectId: "project-a", sessionId: "other-tab" },
  })).rejects.toThrow("来源窗口已切换");
  expect(fixture.create).not.toHaveBeenCalled();
});

it("serializes related research on one agent and starts unrelated research independently", async () => {
  const entered: string[] = [];
  const release = new Map<string, () => void>();
  let original = "";
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
    const messages: unknown[] = [];
    return { session: {
      sessionManager: { appendCustomEntry: vi.fn() }, messages,
      prompt: async (input: string) => {
        if (dispatch) {
          const args = { title: input, instruction: input, contextScope: "public",
            ...(input === "Sunday weather" ? { reuseTaskId: original } : {}) };
          const receipt = await dispatch.execute("dispatch", args, undefined, undefined, {} as never);
          if (receipt.content[0]?.type !== "text") throw new Error("Expected a dispatch receipt");
          if (input === "Saturday weather") original = JSON.parse(receipt.content[0].text).id;
        } else {
          entered.push(input);
          await new Promise<void>(resolve => release.set(input, resolve));
        }
        messages.push({ role: "assistant", stopReason: "stop", content: input });
      },
    } };
  });
  await call("send", { text: "Saturday weather" });
  await call("send", { text: "Sunday weather" });
  await call("send", { text: "Music" });
  await vi.waitFor(() => expect(entered).toEqual(["Saturday weather", "Music"]));
  const rows = readTaskRows();
  expect(rows[0].agentId).toBe(rows[1].agentId);
  expect(rows[0].id).not.toBe(rows[1].id);
  expect(rows[2].agentId).not.toBe(rows[0].agentId);
  expect(rows[1].state).toBe("queued");
  release.get("Saturday weather")!();
  release.get("Music")!();
  await vi.waitFor(() => expect(entered).toContain("Sunday weather"));
  release.get("Sunday weather")!();
  await vi.waitFor(() => expect(readTaskRows().map((row: { state: string }) => row.state)).toEqual(["result", "result", "result"]));
});

it("restores a public research journal after a window change and isolates an independent verification", async () => {
  const {prepareWorkScope}=await import("./agent-templates");
  const oldPublic = randomUUID(), oldPrivate = randomUUID();
  const rows = [oldPublic, oldPrivate].map(id => ({
    id, runId: id, agentId: id, projectId: "other-project", kind: "research", preparedRole:prepareWorkScope("web-research"), revision: 1,
    researchScope: id === oldPublic ? "public" : "project", title: id === oldPublic ? "通州天气" : "项目设计",
    instruction: "old investigation", result: "earlier answer", state: "result",
  }));
  writeFileSync(taskFile(), JSON.stringify(rows));
  const publicFile = path.join(path.dirname(taskFile()), `research-${oldPublic}.jsonl`);
  writeFileSync(publicFile, "fixture");
  fixture.open.mockReturnValue({ getBranch: () => [], appendCustomEntry: vi.fn() });
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const tool = customTools.find(t => t.name === "dispatch_agent");
    const messages: unknown[] = [];
    return { session: { messages, sessionManager: { appendCustomEntry: vi.fn() }, prompt: async (text: string) => {
      if (tool) {
        const args = { title: "周日风况", instruction: text, contextScope: "public" };
        if (!text.includes("独立")) {
          const append = customTools.find(t => t.name === "update_task")!;
          const closed = await append.execute("append", { taskId: oldPublic, action: "note", text }, undefined, undefined, {} as never);
          const status = closed.content[0];
          expect(status.type === "text" && JSON.parse(status.text)).toMatchObject({ status: "intake_closed", received: false });
          await expect(tool.execute("invalid", { ...args, reuseTaskId: oldPrivate }, undefined, undefined, {} as never)).rejects.toThrow("可用范围");
        }
        await tool.execute("continue", { ...args, ...(text.includes("独立") ? {} : { reuseTaskId: oldPublic }) }, undefined, undefined, {} as never);
      }
      messages.push({ role: "assistant", stopReason: "stop", content: "fixture result" });
    } } };
  });
  await call("send", { text: "接着查周日上午的风况。新建会话的事晚点说。" });
  await call("send", { text: "用另一份原始资料独立核对" });
  await vi.waitFor(() => {
    const recorded = readTaskRows();
    expect(recorded).toHaveLength(4);
    expect(recorded[2]).toMatchObject({ agentId: oldPublic, state: "result" });
    expect(recorded[2].projectId).toBeUndefined();
    expect(recorded[3]).toMatchObject({ agentId: recorded[3].id, state: "result" });
    expect(recorded[3].agentId).not.toEqual(oldPublic);
  });
  expect(fixture.open.mock.calls.some(([file]) => file === publicFile)).toBe(true);
});

it("recovers just the requested turn of a reused agent and returns only final text in the Bot window", async () => {
  const id = randomUUID(), next = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id, agentId: id, kind: "research", state: "running" }]));
  const botDir = path.dirname(taskFile());
  writeFileSync(path.join(botDir, `research-${id}.jsonl`), "fixture");
  const answer = (text: string, stopReason: AssistantMessage["stopReason"] = "stop") => ({ type: "message",
    message: fauxAssistantMessage([{ type: "thinking", thinking: "private" }, { type: "text", text }], { stopReason }) });
  const journal = createTestJournal();
  for (const entry of [answer("process", "toolUse"), answer("partial", "aborted"), answer("conclusion")]) journal.appendMessage(entry.message);
  fixture.open.mockImplementation(() => ({ getBranch: () => [{ type: "custom", customType: "mintbot-run", data: id }, answer("first result"),
       { type: "custom", customType: "mintbot-run", data: next }, answer("different task")] }));
  await call("refresh-tasks");
  expect(await call("task-runs", id)).toMatchObject([{ result: "first result" }]);
  expect(await call("view")).toMatchObject({ messages: [{ role: "assistant", text: "conclusion" }] });
});

it("creates an empty ordinary session in a closed registered project and sends exact text there on demand",async()=>{
  const target=path.join(fixture.directory,"closed-b");
  mkdirSync(target);fixture.extraProjects.push({id:"project-b",name:"B",path:target,exists:true});
  let sessionId="",duplicate="",wrongRejected=false;
  const delegated="  原话：请读上一轮材料。  ";
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
    session:{messages:[],prompt:async (text:string)=>{
      const create=customTools.find(t=>t.name==="create_project_session")!;
      const send=customTools.find(t=>t.name==="send_to_project_session")!;
      const invoke=async(tool:ToolDefinition,id:string,args:object)=>{
        const result=await tool.execute(id,args,undefined,undefined,{} as never);
        return JSON.parse((result.content[0] as {text:string}).text);
      };
      if(text==="在 B 开一条普通会话") {
        const args={projectId:"project-b",title:"验收记录",userAuthorization:"在 B 开一条普通会话"};
        sessionId=(await invoke(create,"create",args)).sessionId;
        duplicate=(await invoke(create,"create",args)).sessionId;
      }else if(text==="代我转过去") {
        try{await invoke(send,"bad",{projectId:"project-a",sessionId,instruction:delegated});}
        catch{wrongRejected=true;}
        const args={projectId:"project-b",sessionId,instruction:delegated};
        await invoke(send,"send",args);
        await invoke(send,"send",args);
      }
    }},
  }));
  await call("send",{text:"在 B 开一条普通会话"});
  await vi.waitFor(()=>expect(duplicate).toBeTruthy());
  expect(duplicate).toBe(sessionId);
  expect(await SessionManager.list(target)).toEqual([]);
  const { findProjectSessionDraft } = await import("./project-session-drafts");
  expect(findProjectSessionDraft(sessionId,target,fixture.directory)).toMatchObject({id:sessionId,title:"验收记录"});
  expect(sendMessage).not.toHaveBeenCalled();
  await call("send",{text:"代我转过去"});
  await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledOnce());
  expect(wrongRejected).toBe(true);
  expect(sendMessage.mock.calls[0]?.slice(0,3)).toEqual([target,delegated,sessionId]);
  const tasks = readTaskRows();
  expect(tasks).toMatchObject([{kind:"session",trackedSession:true,sessionId,projectId:"project-b"}]);
});

it("uses the same ordinary-session port for a selected device without passing a desktop window or filesystem path",async()=>{
  const projectId="target-device-project", sessionId=randomUUID();
  const create=vi.fn(async(input:{title:string})=>({projectId,sessionId,title:input.title}));
  const send=vi.fn(async(input:{operationId:string})=>({projectId,sessionId,taskId:input.operationId,execution:1,state:"recorded" as const,title:"校验"}));
  await new Promise<void>(resolve=>setImmediate(resolve));
  await startHost({projectHistory:{read:vi.fn()},projectSessions:{create,send}});
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async()=>{
    const tool=customTools.find(t=>t.name==="create_project_session")!;
    await tool.execute("dispatch",{projectId,title:"校验",instruction:"读回样本",userAuthorization:"请在选定设备的新会话读回样本"},undefined,undefined,{} as never);
  }}}));
  const requestId=randomUUID();
  await call("send",{text:"请在选定设备的新会话读回样本",requestId});
  await vi.waitFor(async()=>{if(!send.mock.calls.length){const view=await call("view") as {messages:{issue?:string}[]};const issue=view.messages.find(m=>m.issue)?.issue;if(issue)throw new Error(issue);}expect(send).toHaveBeenCalledOnce();});
  expect(create.mock.calls[0]?.[0]).toEqual({projectId,title:"校验",requestId,operationId:expect.any(String)});
  expect(send.mock.calls[0]?.[0]).toEqual({projectId,sessionId,instruction:"读回样本",title:"校验",requestId,
    operationId:expect.any(String),finalOnly:false});
  expect(sendMessage).not.toHaveBeenCalled();
});

it("serializes messages to one ordinary session and cancels a queued submission without stopping its current work", async () => {
  let release!:()=>void;
  const wait=new Promise<void>(resolve=>{release=resolve;});
  sendMessage.mockImplementationOnce(async()=>{await wait;return{sessionId:"old-tab",chatId:"one"};});
  const tasks = () => readTaskRows();
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({
    session:{messages:[],prompt:async(text:string)=>{
      const send=customTools.find(t=>t.name==="send_to_project_session")!;
      await send.execute("send",{sessionId:"old-tab",instruction:text},undefined,undefined,{} as never);
    }},
  }));
  await call("send",{text:"先发第一条"});await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledOnce());
  await call("send",{text:"再发第二条"});await vi.waitFor(()=>expect(tasks()[1]?.state).toBe("queued"));
  await call("stop-task",{taskId:tasks()[1].id,runId:tasks()[1].runId});
  release();await vi.waitFor(()=>expect(tasks()[1]?.state).toBe("stopped"));
  expect(sendMessage).toHaveBeenCalledTimes(1);
  await call("send",{text:"接着发第三条"});await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledTimes(2));
  expect(sendMessage.mock.calls[1]?.[2]).toBe("old-tab");
});

it("creates a new ordinary session and can deliver its first instruction without reusing prior work",async()=>{
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({
    session:{messages:[],prompt:async()=>{
      const create=customTools.find(t=>t.name==="create_project_session")!;
      await create.execute("fresh",{title:"新项目会话",instruction:"核对样本。",userAuthorization:"新开一条普通会话核对样本"},undefined,undefined,{} as never);
    }},
  }));
  await call("send",{text:"新开一条普通会话核对样本"});await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledOnce());
  const { listProjectSessionDrafts } = await import("./project-session-drafts");
  const created=listProjectSessionDrafts(path.join(fixture.directory,"project-a"),fixture.directory).find(item=>item.title==="新项目会话")!;
  expect(created.id).not.toBe("old-tab");expect(sendMessage.mock.calls[0]?.[2]).toBe(created.id);
});

it("accepts a direct paraphrase for an authorized project session without requiring a create keyword", async () => {
  let created = "";
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => ({
    session:{messages:[],prompt:async()=>{
      const create = customTools.find(tool=>tool.name==="create_project_session")!;
      const result=await create.execute("ordinary",{title:"单独核对导出",userAuthorization:"这个问题另起一页，留在项目的对话列表里。"},undefined,undefined,{} as never);
      created=JSON.parse((result.content[0] as {text:string}).text).sessionId;
    }},
  }));
  await call("send",{text:"这个问题另起一页，留在项目的对话列表里。"});
  await vi.waitFor(() => expect(created).toBeTruthy());
  expect(created).not.toBe("old-tab");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("keeps task panel reads pure and returns minimal views rather than host execution records", async () => {
  const id = randomUUID();
  const stored = JSON.stringify([{ id, runId: id, revision: 1, kind: "research", state: "running",
    title: "Example", instruction: "specific instruction", agentId: randomUUID(), requestId: "private-request" }]);
  writeFileSync(taskFile(), stored);
  const list = await call("tasks") as Record<string, unknown>[];
  const details = await call("task-runs", id) as Record<string, unknown>[];
  expect(readFileSync(taskFile(), "utf8")).toBe(stored);
  for (const row of [...list, ...details]) {
    expect(row).not.toHaveProperty("agentId");
    expect(row).not.toHaveProperty("requestId");
  }
  expect(details[0].state).toBe("running");
  await call("refresh-tasks");
  expect(await call("task-runs", id)).toMatchObject([{ state: "interrupted" }]);
});

it("recovers the host terminal receipt if the process exited before Pi appended the final JSONL entry", async () => {
  const id = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id, kind: "research", state: "running", title: "T", instruction: "A",
    intakeClosed: true, events: [{ key: "terminal", kind: "final", version: 1, text: "Host-saved result" }] }]));
  await call("refresh-tasks");
  expect(await call("task-runs", id)).toMatchObject([{ state: "result", result: "Host-saved result" }]);
  expect(fixture.create).not.toHaveBeenCalled();
});

it("accepts concurrent input and snapshots attachments before the active response finishes", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const actual: string[] = [];
  fixture.create.mockImplementation(async () => ({
    session: { messages: [], prompt: async (input: string) => {
      actual.push(input);
      if (input === "first") await gate;
    } },
  }));
  await expect(call("send", { text: "first" })).resolves.toBe("accepted");
  await vi.waitFor(() => expect(actual).toEqual(["first"]));
  const file = path.join(fixture.directory, "note.md");
  writeFileSync(file, "original bytes");
  fixture.pick.mockResolvedValue({ canceled: false, filePaths: [file] });
  await expect(call("pick-attachments", "image")).rejects.toThrow("图片文件");
  expect(fixture.pick.mock.lastCall?.[1].filters[0].extensions).toContain("png");
  expect(fixture.pick.mock.lastCall?.[1].filters[0].extensions).not.toContain("md");
  const [attachment] = await call("pick-attachments", "file") as { id: string }[];
  expect(fixture.pick.mock.lastCall?.[1].filters[0].extensions).toContain("md");
  expect(fixture.pick.mock.lastCall?.[1].filters[0].extensions).not.toContain("png");
  const second = { text: "second", requestId: randomUUID(), attachmentIds: [attachment.id] };
  await expect(call("send", second)).resolves.toBe("accepted");
  await expect(call("send", second)).resolves.toBe("accepted");
  await expect(call("send", { text: "third" })).resolves.toBe("accepted");
  writeFileSync(file, "new bytes");
  expect(actual).toEqual(["first"]);
  expect(await call("view")).toMatchObject({ busy: true, draftAttachments: [], messages: [
    { text: "first" }, { text: "second", attachments: "note.md" }, { text: "third" },
  ] });
  release();
  await vi.waitFor(() => expect(actual).toHaveLength(3));
  expect(actual[1]).toContain("original bytes");
  expect(actual[1]).not.toContain("new bytes");
  expect(actual[2]).toBe("third");
});

it("tracks only visible incoming replies across restarts and acknowledges only the focused snapshot", async () => {
  const {MintBotHandoff} = await import("./mintbot-handoff");
  const inputs = botInputs();
  const ledger = new MintBotHandoff(taskFile(), () => {});
  expect(await call("unread")).toBe(0);

  function finishTask(text: string, muted = false) {
    const id = randomUUID();
    ledger.record({id,runId:id,kind:"research",revision:1,title:text,instruction:"查资料",state:"running",muted});
    ledger.transition({runId:id,result:text,state:"result"},1);
    adoptPendingReports(ledger);
  }
  const journal = createTestJournal();
  journal.appendMessage({ role: "user", content: "提问", timestamp: Date.now() });
  journal.appendMessage(fauxAssistantMessage("已展示的答复"));
  finishTask("第一份回报");
  finishTask("静音结果",true);
  expect(await call("unread")).toBe(2);
  const visible = await call("view",1) as {generation:string;replyCount:number;messages:{text:string}[]};
  expect(visible.replyCount).toBe(2);
  expect(visible.messages).toHaveLength(1);

  fixture.focused = false;
  await expect(call("mark-read",{generation:visible.generation,replyCount:visible.replyCount})).resolves.toBe(false);
  fixture.focused = true;
  finishTask("在查看之后才到达的回报");
  await expect(call("mark-read",{generation:visible.generation,replyCount:3})).resolves.toBe(false);
  await expect(call("mark-read",{generation:"retired",replyCount:visible.replyCount})).resolves.toBe(false);
  await expect(call("mark-read",{generation:visible.generation,replyCount:visible.replyCount})).resolves.toBe(true);
  expect(await call("unread")).toBe(1);
  expect(inputs.repliesRead()).toBe(2);
  await startHost();
  expect(await call("unread")).toBe(1);
});

it("recovers unstarted input and reconciles completed and interrupted requests without replay", async () => {
  // Let the empty host finish its initial scan before staging a stopped process.
  await new Promise<void>(resolve => setImmediate(resolve));
  const inputs = botInputs();
  const [completed, interrupted, queued] = [randomUUID(), randomUUID(), randomUUID()];
  for (const [id, text] of [[completed, "finished"], [interrupted, "unknown"]]) {
    inputs.accept({ id, text, files: [] });
    expect(inputs.claimNext()?.id).toBe(id);
  }
  inputs.accept({ id: queued, text: "unstarted", files: [{
    id: randomUUID(), fingerprint: "snapshot", name: "data.txt", text: "original file",
  }] });
  const journal = createTestJournal();
  journal.appendCustomEntry("mintbot-input", completed);
  journal.appendMessage({ role: "user", content: "finished", timestamp: Date.now() });
  journal.appendCustomEntry("mintbot-input-end", completed);
  fixture.open.mockReturnValue({ getBranch: () => journal.getBranch() });
  const prompts: string[] = [];
  fixture.create.mockImplementation(async () => ({ session: {
    messages: [], prompt: async (text: string) => { prompts.push(text); },
  } }));
  await startHost();
  await vi.waitFor(() => expect(prompts).toHaveLength(1));
  expect(prompts[0]).toContain("unstarted");
  expect(prompts[0]).toContain("original file");
  expect(await call("view")).toMatchObject({ messages: [
    { text: "finished", issue: undefined }, { text: "unknown", issue: expect.stringContaining("中断") }, { text: "unstarted" },
  ] });
  await expect(call("send", { text: "unknown", requestId: interrupted })).resolves.toBe("accepted");
  expect(prompts).toHaveLength(1);
});

it("recalls a delivered passage outside the recent-notice window by task and pages its full text", async () => {
  const { MintBotHandoff } = await import("./mintbot-handoff");
  const handoff = new MintBotHandoff(taskFile(), () => {});
  const fullText = "原始值 10.75，限制条件保留。".repeat(1100);
  const ids = Array.from({ length: 7 }, () => randomUUID());
  for (const [index, id] of ids.entries()) {
    handoff.record({ id, runId: id, agentId: id, kind: "research", state: "running", revision: 1, title: "调查", instruction: "核对" });
    handoff.transition({ runId: id, state: "result", result: index === 0 ? fullText : String(index) }, 1);
  }
  adoptPendingReports(handoff);
  const early = handoff.notices()[0];
  expect(handoff.notices({ limit: 5 }).some(notice => notice.id === early.id)).toBe(false);
  let recovered: string | undefined;
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
    session: { messages: [], prompt: async () => {
      const tool = customTools.find(t => t.name === "read_mintbot_tasks")!;
      const read = async (args: object) => {
        const result = await tool.execute("lookup", args, undefined, undefined, {} as never);
        const block = result.content[0];
        if (block.type !== "text") throw new Error("expected a text tool result");
        return JSON.parse(block.text);
      };
      const record = await read({ taskId: ids[0] });
      const first = await read({ noticeId: record.notices[0].noticeId });
      const rest = await read({ noticeId: record.notices[0].noticeId, resultOffset: 14000 });
      expect(rest.result).toBe(fullText.slice(14000));
      recovered = first.result;
    } },
  }));
  await call("send", { text: "之前第一份调查的限制是什么？" });
  await vi.waitFor(() => expect(recovered).toBe(fullText));
});

it("returns a dispatch receipt without taking over the user's reply", async () => {
  const old = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id: old, agentId: old, runId: old, revision: 1, kind: "research",
    researchScope: "public", state: "result", title: "周末骑车", instruction: "核对风况", result: "风力很小" }]));
  const delivered = vi.fn();
  const receipts: boolean[] = [];
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const dispatch = customTools.find(t => t.name === "dispatch_agent");
    const messages: unknown[] = [];
    return { session: { messages, sendCustomMessage: delivered, prompt: async () => {
      if (dispatch) {
        const args = { title: "家庭共享", instruction: "查家庭共享支持哪些设备", contextScope: "public" };
        messages.push({ role: "assistant", content: [{ type: "toolCall", id: "route", name: dispatch.name, arguments: args }] });
        const receipt = await dispatch.execute("route", args, undefined, undefined, {} as never);
        receipts.push(!!receipt.terminate);
        messages.push({ role: "toolResult", toolCallId: "route", isError: false, content: receipt.content });
        messages.push(fauxAssistantMessage("我看看家庭共享对设备有什么要求。"));
      } else messages.push({ role: "assistant", stopReason: "stop", content: "支持两台设备。" });
    } } };
  });
  const id = randomUUID();
  await call("send", { requestId: id, text: "使用“家庭共享”有哪些条件？" });
  await vi.waitFor(() => expect(receipts).toEqual([false]));
  expect(delivered.mock.calls.filter(([message]) => message.customType === "mintbot-ack")).toEqual([]);
  expect(readTaskRows()).toHaveLength(2);
});

it("applies a queued scope change to the same research before releasing its old result", async () => {
  const gate = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
  };
  const releaseFirst = gate(), releaseOther = gate();
  const firstStarted = gate(), otherStarted = gate();
  const updated = gate();
  const rows = () => readTaskRows();
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const dispatch = customTools.find(t => t.name === "dispatch_agent");
    const messages: unknown[] = [];
    return { session: { messages, prompt: async (text: string) => {
      let answer = "好。";
      if (dispatch && text === "早上的报价是多少") {
        await dispatch.execute("a", {title:"报价",instruction:"查上午",contextScope:"public"}, undefined,undefined,{} as never);
      } else if (text === "说说别的") {
        otherStarted.resolve(); await releaseOther.promise;
      } else if (dispatch && text === "上午的可以略过，给我下午收盘前的报价") {
        const tool = customTools.find(t=>t.name==="update_task")!;
        await tool.execute("edit",{taskId:rows()[0].id,action:"scope",text:"查下午"},undefined,undefined,{} as never);
      } else if (!dispatch && text === "查上午") {
        firstStarted.resolve(); await releaseFirst.promise; answer = "上午旧价";
      } else if (!dispatch && text === "查下午") {
        updated.resolve(); answer = "下午新价";
      }
      messages.push({role:"assistant", stopReason:"stop", content:answer});
    }, setActiveToolsByName:vi.fn() } };
  });
  try {
    await call("send",{text:"早上的报价是多少"}); await firstStarted.promise;
    await call("send",{text:"说说别的"}); await otherStarted.promise;
    await call("send",{text:"上午的可以略过，给我下午收盘前的报价"});
    releaseFirst.resolve();
    await vi.waitFor(()=>expect(rows()[0].state).toBe("result"));
    releaseOther.resolve();
    await updated.promise;
    await vi.waitFor(async()=>expect((await call("view") as {messages:{text:string}[]}).messages.map(m=>m.text)).toContain("下午新价"));
    const texts = (await call("view") as {messages:{text:string}[]}).messages.map(m=>m.text);
    expect(texts).not.toContain("上午旧价");
    expect(rows()[1]).toMatchObject({id:rows()[0].id, agentId:rows()[0].agentId, revision:2, noWeb:false});
  } finally {releaseFirst.resolve(); releaseOther.resolve();}
});

it("answers a contextual follow-up and accepts a named stop before a dispatched worker returns", async () => {
  let resolveWorkerEntered!: () => void;
  const workerEntered = new Promise<void>(resolve => { resolveWorkerEntered = resolve; });
  let resolveReleaseWorker!: () => void;
  const releaseWorker = new Promise<void>(resolve => { resolveReleaseWorker = resolve; });
  const progressReply = "展板报价还在核对，暂时没有最终报价。";
  const stopReply = "已收到停止回执。";
  const lateResult = "旧任务的迟到结论，不应进入聊天";
  let workerReleased = false;
  const progress = vi.fn(), stopped = vi.fn();
  const journal = createTestJournal();
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const tools = new Map(customTools.map(tool => [tool.name, tool]));
    const dispatch = tools.get("dispatch_agent");
    const messages: unknown[] = [];
    return { session: { messages, ...(dispatch ? {sessionManager: journal} : {}), abort: vi.fn(async () => {}), setActiveToolsByName: vi.fn(), prompt: async (raw: string, options: {preflightResult?: (d: "started") => void}) => {
      options?.preflightResult?.("started");
      const text = raw.trim();
      if (dispatch) journal.appendMessage({ role: "user", content: text, timestamp: Date.now() });
      let reply = "报价已交给后台核对。";
      if (!dispatch) {
        resolveWorkerEntered();
        await releaseWorker;
        reply = lateResult;
      } else if (text === "核对展板的报价") {
        await dispatch.execute("dispatch-panel", { title: "展板报价", instruction: "核对报价" }, undefined, undefined, {} as never);
      } else if (text === "刚才的任务进展呢？") {
        const task = readTaskRows().find(row => row.title === "展板报价")!;
        expect(task.state).toBe("running");
        expect(workerReleased).toBe(false);
        const receipt = await tools.get("read_mintbot_tasks")!.execute("read-panel", { taskId: task.id }, undefined, undefined, {} as never);
        expect(receipt.isError).not.toBe(true);
        progress();
        reply = progressReply;
      } else if (text === "停掉展板报价任务") {
        const task = readTaskRows().find(row => row.title === "展板报价")!;
        expect(workerReleased).toBe(false);
        const receipt = await tools.get("update_task")!.execute("stop-panel", { taskId: task.id, action: "stop" }, undefined, undefined, {} as never);
        expect(receipt.isError).not.toBe(true);
        stopped();
        reply = stopReply;
      }
      const response = fauxAssistantMessage(reply);
      messages.push(response);
      if (dispatch) journal.appendMessage(response);
    } } };
  });
  const view = async () => (await call("view") as {messages:{text:string}[]}).messages.map(message => message.text);
  try {
    await call("send", { text: "核对展板的报价" });
    await workerEntered;
    await call("send", { text: "刚才的任务进展呢？" });
    await vi.waitFor(async () => expect(await view()).toContain(progressReply));
    expect(progress).toHaveBeenCalledOnce();
    await call("send", { text: "停掉展板报价任务" });
    await vi.waitFor(async () => expect(await view()).toContain(stopReply));
    expect(stopped).toHaveBeenCalledOnce();
    workerReleased = true;
    resolveReleaseWorker();
    await vi.waitFor(() => expect(readTaskRows().find(row => row.title === "展板报价")?.state).toBe("stopped"));
    expect(await view()).not.toContain(lateResult);
  } finally {
    resolveReleaseWorker();
  }
});

it("keeps the date of a queued question when research starts on another day", async () => {
  const asked = new Date(2026, 11, 31, 23, 58);
  const id=randomUUID();
  const question="明天上午适合骑车吗？";
  const inputs=botInputs();
  const clock=vi.spyOn(Date,"now").mockReturnValue(asked.getTime());
  try { inputs.accept({id,text:question,files:[]}); } finally { clock.mockRestore(); }
  const seen: string[]=[];
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const dispatch=customTools.find(t=>t.name==="dispatch_agent");
    const messages:unknown[]=[];
    return {session:{messages,prompt:async(text:string)=>{
      if (dispatch) await dispatch.execute("time",{title:"骑行风况",instruction:"核对明天上午的阵风",contextScope:"public"},undefined,undefined,{} as never);
      else seen.push(text);
      messages.push({role:"assistant",stopReason:"stop",content:"好了"});
    }}};
  });
  await startHost();
  await vi.waitFor(()=>expect(seen).toEqual(["核对明天上午的阵风"]));
  expect(readTaskRows()[0]).toMatchObject({requestId:id,instruction:"核对明天上午的阵风",receivedDay:"2026-12-31"});
});

it("keeps a live investigation running through quoted stop instructions and an explicit quiet request", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let lookedUp: string | undefined;
  const records = () => readTaskRows();
  fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
    const dispatch = customTools.find(t => t.name === "dispatch_agent");
    const manage = customTools.find(t => t.name === "update_task");
    const messages: unknown[] = [];
    return {session:{messages, prompt:async (text: string, options?: {preflightResult?: (value:string)=>void}) => {
      if (!dispatch) {
        options?.preflightResult?.("started");
        await gate;
      }
      else if (text === "看看风况") {
        await dispatch.execute("work", {title:"风况",instruction:"查风况",contextScope:"public"},undefined,undefined,{} as never);
      } else if (text === "现在结果呢") {
        const read = customTools.find(t => t.name === "read_mintbot_tasks")!;
        const receipt = await read.execute("read", {taskId:records()[0].id}, undefined, undefined, {} as never);
        const block = receipt.content[0];
        if (block.type === "text") lookedUp = JSON.parse(block.text).result;
      } else if (manage && text === "这次先别报，等我问") {
        await manage.execute("control", { action: "mute", taskId: records()[0].id }, undefined, undefined, {} as never);
      }
      messages.push({role:"assistant",stopReason:"stop",content:dispatch?"好。":"风况完整记录"});
    }}};
  });
  try {
    await call("send",{text:"看看风况"});
    await vi.waitFor(()=>expect(records()[0].kind).toBe("research"));
    await call("send",{text:"仅供参考：把测试停掉"});
    await call("send",{text:"聊点别的"});
    await call("send",{text:"这次先别报，等我问"});
    await vi.waitFor(()=>expect(records()[0].muted).toBe(true));
    expect(records()[0].state).toBe("running");
    release();
    await vi.waitFor(()=>expect(records()[0]).toMatchObject({state:"result",result:"风况完整记录"}));
    const visible = await call("view") as {messages:{text:string}[]};
    expect(visible.messages.map(m=>m.text)).not.toContain("风况完整记录");
    await call("send",{text:"现在结果呢"});
    await vi.waitFor(()=>expect(lookedUp).toBe("风况完整记录"));
    expect(records()[0].muted).toBe(true);
  } finally { release(); }
});

it("uses the selected live session for user-directed controls, not a phrase list or an unrelated run", async () => {
  const start = "让当前会话继续检查";
  const task = () => readTaskRows()[0] as {
    id: string; state: string; entries?: { text: string; version: number; disableWeb: boolean }[];
  };
  const updates = [
    {user:"Windows 那个也算进去呗", text:"Windows 那个也算进去呗", action:"scope", version:2},
    {user:"对，再带上版本号", text:"记录版本号", action:"note", version:3},
    {user:"暂时给我一点清静",text:"",action:"mute",version:-1},
    {user:"好了，有动静叫我",text:"",action:"unmute",version:-1},
    {user:"这项由别处的任务负责",text:"指向其他运行",action:"scope",version:0},
    {user:"停掉那个无关的",text:"",action:"stop",version:0},
  ];
  const otherTaskId=randomUUID();
  const results = new Map<string, unknown>();
  let releaseWorker!: () => void;
  const worker = new Promise<void>(resolve => { releaseWorker = resolve; });
  let releaseSession: ReturnType<SessionTurnAttachment> | undefined;
  sendMessage.mockImplementationOnce(async (...args) => {
    const attach = (args as unknown[])[16] as SessionTurnAttachment;
    const session = { sessionId: "old-tab", agent: {},
      sessionManager: { appendCustomEntry: vi.fn(), getBranch: () => [] }, subscribe: () => () => {},
    };
    releaseSession = attach(session as unknown as Parameters<SessionTurnAttachment>[0], {
      live: () => true, owns: () => true, stop: async () => ({}),
    });
    return {sessionId: "old-tab", chatId: "tracked"};
  });
  fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
    const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
    const manage = customTools.find(tool => tool.name === "update_task");
    const messages: unknown[] = [];
    return {session:{messages, setActiveToolsByName: vi.fn(), prompt: async (user: string, options?: {preflightResult?: (value: string) => void}) => {
      if (!dispatch) {
        options?.preflightResult?.("started");
        await worker;
      } else if (user === start) {
        const send = customTools.find(tool => tool.name === "send_to_project_session")!;
        await send.execute("dispatch", {instruction:"检查版本", sessionId:"old-tab"}, undefined, undefined, {} as never);
      } else {
        const update = updates.find(item => item.user === user)!;
        try {
          const result = await manage!.execute("edit", {taskId:update.version ? task().id : otherTaskId, action:update.action, ...(update.text ? {text:update.text} : {})}, undefined, undefined, {} as never);
          results.set(user, JSON.parse((result.content[0] as {text:string}).text));
        } catch (error) { results.set(user, error); }
      }
      messages.push({role:"assistant", stopReason:"stop", content:"已记录。"});
    }}};
  });
  try {
    await call("send", {text:start});
    await vi.waitFor(() => expect(task().state).toBe("running"));
    const {MintBotHandoff} = await import("./mintbot-handoff");
    new MintBotHandoff(taskFile(),()=>{}).record({id:otherTaskId,runId:otherTaskId,kind:"session",trackedSession:true,
      projectId:"project-b",sessionId:"other-tab",state:"running",revision:1,title:"别处的执行",instruction:"其他工作"});
    for (const update of updates) {
      await call("send", {text:update.user});
      await vi.waitFor(() => expect(results.has(update.user)).toBe(true));
      if (update.version > 0) expect(results.get(update.user)).toMatchObject({version:update.version, status:"pending"});
      else if (update.version < 0) expect(readTaskRows()[0].muted).toBe(update.action === "mute");
      else expect(results.get(update.user)).toMatchObject({message:expect.stringContaining("从对应会话或任务回报发起")});
    }
    expect(task().entries?.map(({text, version, disableWeb}) => ({text, version, disableWeb}))).toEqual([
      {text:"Windows 那个也算进去呗", version:2, disableWeb:false},
      {text:"记录版本号", version:3, disableWeb:false},
    ]);
  } finally {
    releaseWorker();
    releaseSession?.(true);
    await vi.waitFor(() => expect(task().state).not.toBe("running"));
  }
});

it("keeps an unrelated greeting free of automatic historical report injections",async()=>{
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{});const id=randomUUID();
  ledger.record({id,runId:id,agentId:id,kind:"research",state:"running",revision:1,title:"旧测试",instruction:"检查"});
  ledger.transition({runId:id,state:"result",result:"历史报告"},1);adoptPendingReports(ledger);
  const custom=vi.fn(),prompt=vi.fn();
  fixture.create.mockResolvedValue({session:{messages:[],sendCustomMessage:custom,prompt}});
  await call("send",{text:"中午好"});
  await vi.waitFor(()=>expect(prompt).toHaveBeenCalledOnce());
  expect(custom.mock.calls.some(([message])=>message.customType==="mintbot-reports")).toBe(false);
  expect(ledger.notices().map(n=>n.text)).toEqual(["历史报告"]);
});

it("ignores retired profile settings without writing during a read, and preserves Bot thinking on a name-only save", async () => {
  const file = path.join(botRoot(), "profile.json");
  const original = JSON.stringify({ name: "Mint", thinking: "high", web: false, avatar: "existing-avatar" });
  writeFileSync(file, original);
  expect(await call("profile")).toEqual({ name: "Mint", style: "maid", chatThinking: "low", contextCompactionThresholdTokens: 500_000 });
  expect(readFileSync(file, "utf8")).toBe(original);
  await call("save-profile", { name: "Mint", preferences: { model: null, chatThinking: "medium" } });
  // An older renderer may still send the retired fields.
  await call("save-profile", { name: "新名称", web: false, preferences: { thinking: "high" } });
  await call("save-profile", { name: "MintBot" });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ name: "MintBot", style: "maid", chatThinking: "medium", contextCompactionThresholdTokens: 500_000 });
  await expect(call("save-profile", { name: "Mint", preferences: { chatThinking: "max" } })).rejects.toThrow();
});

it("pins a provider/model pair independently of global changes, then resumes following the global default", async () => {
  const { getActiveModel } = await import("./pi-init");
  const model = (provider: string, id: string) => ({ provider, id, name: id, reasoning: false }) as NonNullable<Awaited<ReturnType<typeof getActiveModel>>>;
  const a = model("provider-a","shared"), b = model("provider-b","shared"), next = model("provider-a","next");
  let active = a, catalog = [a,b,next];
  vi.mocked(getActiveModel).mockImplementation(async () => active);
  fixture.available.mockImplementation(async (provider?: string) => catalog.filter(item => !provider || item.provider === provider));
  fixture.create.mockResolvedValue({ session: { messages: [], prompt: async () => {} } });
  const ask = async (expected: typeof a) => {
    const index = fixture.create.mock.calls.length;
    await call("send", { text: "你好" });
    await vi.waitFor(() => expect(fixture.create.mock.calls[index]?.[0].model).toBe(expected));
  };
  const pick = (selection: typeof a | null) => call("save-profile", { preferences: {
    model: selection && { provider:selection.provider, id:selection.id },
  } });
  expect(await call("models")).toMatchObject([{provider:a.provider,isDefault:true},{provider:b.provider,isDefault:false},{id:next.id}]);
  await ask(a);
  await pick(b);
  active = next;
  await ask(b);
  await expect(call("save-appearance",{style:"teacher"})).resolves.toBe("teacher");
  await expect(call("save-appearance",{style:"catgirl",name:"not allowed"})).rejects.toThrow();
  await expect(call("save-appearance",{style:"invalid"})).rejects.toThrow();
  expect(await call("profile")).toMatchObject({style:"teacher",model:{provider:b.provider,id:"shared"}});
  await call("save-profile",{preferences:{style:"catgirl"}});
  expect(await call("profile")).toMatchObject({style:"catgirl",model:{provider:b.provider,id:"shared"}});
  await expect(call("save-profile",{preferences:{style:"data:image/png;base64,fake"}})).rejects.toThrow();
  catalog = [a,next];
  await expect(pick(b)).rejects.toThrow("不可用");
  const {resolveMintBotModel} = await import("./mintbot-model");
  await expect(resolveMintBotModel({} as never,b)).rejects.toThrow("provider-b/shared");
  await pick(null);
  await ask(next);
});

it("runs the Bot on its pin, research on the launching chat, and a new round without a source on the global model", async () => {
  const { getActiveModel } = await import("./pi-init");
  const ref = (provider:string) => ({provider,id:"same",name:provider,reasoning:true});
  const global = ref("global"), pinned = ref("mibo"), development = ref("development");
  vi.mocked(getActiveModel).mockResolvedValue(global as NonNullable<Awaited<ReturnType<typeof getActiveModel>>>);
  fixture.available.mockImplementation(async (id?:string) => [global,pinned,development].filter(m => !id || m.provider===id));
  fixture.development.set("old-tab",{model:development,thinkingLevel:"high"});
  await call("save-profile",{preferences:{model:{provider:pinned.provider,id:pinned.id},chatThinking:"off"}});
  const requests: {provider:string;thinking:string}[] = [];
  fixture.create.mockImplementation(async opts => {
    const dispatch = (opts.customTools as ToolDefinition[]).find(t => t.name==="dispatch_agent");
    const messages: unknown[] = [];
    return {session:{ messages, model:{provider:"sdk-resolved",id:opts.model.provider,name:"实际模型"},thinkingLevel:"low",
      prompt: async (_text:string,options?:{preflightResult?:(state:string)=>void}) => {
      options?.preflightResult?.("started");
      requests.push({provider:opts.model.provider,thinking:opts.thinkingLevel});
      if (dispatch) await dispatch.execute("ask",{title:"查询天气",instruction:"查询近期天气"},undefined,undefined,{} as never);
      messages.push({role:"assistant",stopReason:"stop",content:[{type:"text",text:"本地验证完成"}]});
    }}};
  });
  await call("send",{text:"帮我查近期天气"});
  const runs = () => readTaskRows();
  await vi.waitFor(() => expect(runs()[0]?.state).toBe("result"));
  expect(requests).toEqual([{provider:"mibo",thinking:"off"},{provider:"development",thinking:"high"}]);
  expect(runs()[0].workerSettings).toEqual({model:{provider:"development",id:"same"},thinking:"high"});
  const first=runs()[0];
  const firstSnapshot={executedModel:{provider:"sdk-resolved",id:"development",name:"实际模型"},executedThinking:"low"};
  expect(await call("tasks")).toMatchObject([firstSnapshot]);
  expect(await call("task-runs",first.id)).toMatchObject([firstSnapshot]);
  await call("open",undefined,{id:1,owner});
  await call("task-input",{taskId:first.id,runId:first.runId,version:1,text:"继续补查天气",action:"continue",requestId:randomUUID()});
  await vi.waitFor(() => expect(requests[2]).toEqual({provider:"global",thinking:"medium"}));
  await vi.waitFor(()=>expect(runs().at(-1).state).toBe("result"));
  await startHost();
  expect(await call("tasks")).toMatchObject([{executedModel:{provider:"sdk-resolved",id:"global"},executedThinking:"low"}]);
  expect(await call("task-runs",first.id)).toMatchObject([{executedModel:{id:"global"}},firstSnapshot]);
});

it("uses the original MiBo model and thinking setting to dispose a ready group, including a recovered group", async () => {
  const { MintBotHandoff } = await import("./mintbot-handoff");
  const { getActiveModel } = await import("./pi-init");
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  writeFileSync(path.join(botRoot(),"profile.json"),JSON.stringify({chatThinking:"off"}));
  vi.mocked(getActiveModel).mockResolvedValue({reasoning:true,thinkingLevelMap:{medium:null}} as NonNullable<Awaited<ReturnType<typeof getActiveModel>>>);
  fixture.globalThinking="high";
  const id=randomUUID(),req=randomUUID();
  const saved=botInputs();
  saved.accept({id:req,text:"齐了再汇总",files:[]});
  saved.claimNext();saved.finish(req,"done");
  ledger.record({id,runId:id,revision:1,kind:"research",state:"running",title:"资料",instruction:"查资料",requestId:req});
  const parent=ledger.waitFor([id],"results","齐了再汇总",undefined,req,true);
  ledger.transition({runId:id,state:"result",result:"证据"},1);
  await call("refresh-tasks");
  await vi.waitFor(()=>expect(ledger.details(parent.id)[0].state).toBe("result"));
  expect(fixture.reviewSession.mock.calls[0]?.[0].thinkingLevel).toBe("off");
  expect(fixture.review.mock.calls[0]?.[0]).toMatchObject({instruction:"齐了再汇总",evidence:[{title:"资料",text:"证据"}]});
});

it("recovers an interrupted project operation without launching another worker", async () => {
  const id = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id, runId: id, revision: 1, kind: "work", state: "running", title: "导出",
    instruction: "运行导出", deliveries: [], events: [{ kind: "operation", key: "performed:write", version: 1, text: "已写入文件" }] }]));
  await call("refresh-tasks");
  await call("refresh-tasks");
  expect(await call("task-runs", id)).toMatchObject([{ state: "interrupted", reports: [{ text: "已写入文件" }] }]);
  expect(fixture.create).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
});

it("reconciles settled Builder replies against persisted validation exits before publication", async () => {
  const { MintBotHandoff } = await import("./mintbot-handoff");
  const ledger = new MintBotHandoff(taskFile(), () => {});
  const first = randomUUID(), second = randomUUID();
  for (const [id, exitCode] of [[first, 3], [second, 0]] as const) {
    ledger.record({
      id, runId: id, revision: 1, kind: "work", title: "本地验证", instruction: "运行测试",
      requiresCommand: true, state: "running",
    });
    ledger.report(id, 1, "command-exit:actual", "command_exit", "退出码 " + exitCode, undefined,
      { attemptId: "actual", startedOrder: 1, verificationId: "verification", exitCode });
    ledger.report(id, 1, "terminal", "final", "模型声称顺利通过");
  }
  await call("refresh-tasks");
  expect(await call("task-runs", first)).toMatchObject([{
    state: "attention", error: expect.stringContaining("退出码 3"), result: undefined,
  }]);
  expect(await call("task-runs", second)).toMatchObject([{ state: "result", result: "模型声称顺利通过" }]);
  expect(fixture.create).not.toHaveBeenCalled();
});

it("dispatches materials without a template and rejects unrelated legacy IDs", async () => {
  const attempts: string[] = [];
  const records = () => readTaskRows();
  fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
    const messages: unknown[] = [];
    return {session:{messages, getActiveToolNames:()=>customTools.map(t=>t.name), prompt: async (text: string) => {
      const dispatch=customTools.find(t=>t.name==="dispatch_agent");
      if (dispatch) {
        expect(customTools.map(t=>t.name)).not.toContain("create_agent_template");
        expect(dispatch.parameters).not.toHaveProperty("properties.role");
        try { await dispatch.execute("fixture",{title:"版本",instruction:"sources",...(text==="错路由"?{role:"builtin:web-research"}:text==="再查资料"?{role:"default-builder"}:{}),contextScope:"public"},undefined,undefined,{} as never); }
        catch(error){attempts.push(String(error));}
      }
      messages.push({role:"assistant",stopReason:"stop",content:"OK"});
    }}};
  });
  await call("send",{text:"查资料"});
  await vi.waitFor(()=>expect(records()[0].state).toBe("result"));
  expect(records()[0].preparedRole).toMatchObject({template:null,prompt:"",profile:"web-research"});
  const [detail]=await call("task-runs",records()[0].id) as Array<Record<string,unknown>>;
  expect(detail.executionRole).toMatchObject({profile:"web-research"});
  expect(detail).not.toHaveProperty("preparedRole");
  expect(detail.executionTools).toEqual(["web_search","save_report","report_to_parent"]);
  await call("send",{text:"错路由"});
  await vi.waitFor(()=>expect(attempts[0]).toContain("role"));
  await call("send",{text:"再查资料"});
  await vi.waitFor(()=>expect(attempts[1]).toContain("role"));
  expect(records()).toHaveLength(1);
});

it("rejects old role-bound runs at both continuation entries without rewriting their saved history", async () => {
  const { MintBotHandoff } = await import("./mintbot-handoff");
  const { prepareWorkScope } = await import("./agent-templates");
  const ledger = new MintBotHandoff(taskFile(), () => {}), id = randomUUID();
  ledger.record({id, runId: id, agentId: id, revision: 1, kind: "research", title: "旧调查", instruction: "旧请求",
    state: "running", researchScope:"public",
    preparedRole:{...prepareWorkScope("web-research"), template:{id:"builtin:web-research",revision:"old"}, prompt:"旧身份"}});
  ledger.transition({ runId: id, state: "result", result: "旧结果" }, 1);
  let rejected = "";
  let workers = 0;
  fixture.create.mockImplementation(async ({customTools}: {customTools:ToolDefinition[]}) => {
    const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
    if (!dispatch) workers++;
    const messages: unknown[] = [];
    return {session: {messages, async prompt() {
      if (dispatch) try {
        await dispatch.execute("follow-old", {title:"续查",instruction:"再查一个来源",reuseTaskId:id,contextScope:"public"}, undefined, undefined, {} as never);
      } catch (error) { rejected = String(error); }
      messages.push({role:"assistant",stopReason:"stop",content:"已核对"});
    }}};
  });
  const before = readTaskRows().find(row => row.runId === id);
  await expect(call("task-input",{taskId:id,runId:id,version:1,action:"continue",text:"继续旧任务",requestId:randomUUID()}))
    .rejects.toThrow("已停用的执行类型");
  await call("send",{text:"再查一个来源"});
  await vi.waitFor(() => expect(rejected).toContain("已停用的执行类型"));
  expect(workers).toBe(0);
  const rows = readTaskRows().filter(row => row.id === id);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({runId:id, revision:1, state:"result", preparedRole:before.preparedRole, result:"旧结果"});
});

it("carries a runtime offline restriction into an explicit reuseTaskId follow-up", async () => {
  const { MintBotHandoff }=await import("./mintbot-handoff");
  const { prepareWorkScope }=await import("./agent-templates");
  const ledger=new MintBotHandoff(taskFile(),()=>{}), id=randomUUID();
  const role=prepareWorkScope("web-research");
  ledger.record({id,runId:id,agentId:id,revision:1,kind:"research",title:"release",instruction:"v1",state:"running",researchScope:"public",preparedRole:role});
  ledger.append(id,1,"amend","只用给定材料","scope",true,undefined,1);
  ledger.report(id,2,"terminal","final","first");ledger.transition({runId:id,state:"result",result:"first"},2);
  let childTools:string[]|undefined;
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
    const dispatch=customTools.find(t=>t.name==="dispatch_agent");
    const messages:unknown[]=[];
    return {session:{messages,setActiveToolsByName:vi.fn(),prompt:async()=>{
      if(dispatch)await dispatch.execute("follow",{title:"release",instruction:"再核对已有材料",reuseTaskId:id,contextScope:"public"},undefined,undefined,{} as never);
      else childTools=customTools.map(t=>t.name);
      messages.push({role:"assistant",stopReason:"stop",content:"result"});
    }}};
  });
  await call("send",{text:"接着核对刚才的资料"});await vi.waitFor(()=>expect(childTools).toEqual(["save_report","report_to_parent"]));
  const next=ledger.all().find(row=>row.id!==id)!;
  expect(next.agentId).toBe(id);expect(ledger.scope(next.runId).web).toBe(false);
});

it("registers a naturally phrased comparison after both dispatches and delivers it to the original chat", async () => {
  const accepted: unknown[] = [];
  const delivered = vi.fn();
  const combined = "两份资料都有记录，第二份明确包含 ARM。";
  fixture.review.mockImplementation(event=>({outcome:"delivered",text:event.kind==="wait-results" ? combined : event.evidence[0]?.text}));
  fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
    const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
    const wait = customTools.find(tool => tool.name === "wait_for_task_reports");
    const messages: unknown[] = [];
    return {session:{messages, sendCustomMessage:delivered, prompt:async (input: string) => {
      if (!dispatch) {
        messages.push({role:"assistant",stopReason:"stop",content:input.startsWith("{") ? combined : input + "已核对。"});
        return;
      }
      const taskIds: string[] = [];
      const execute = async (tool: ToolDefinition, args: Record<string, unknown>) => {
        const id = randomUUID();
        messages.push({role:"assistant",content:[{type:"toolCall",id,name:tool.name,arguments:args}]});
        const receipt = await tool.execute(id,args,undefined,undefined,{} as never);
        messages.push({role:"toolResult",toolCallId:id,isError:false,content:receipt.content});
        accepted.push(receipt.terminate ?? false);
        return JSON.parse((receipt.content[0] as {text:string}).text);
      };
      for (const title of ["甲资料", "乙资料"]) {
        const receipt = await execute(dispatch, {title,instruction:title,delivery:"final"});
        taskIds.push(receipt.id);
      }
      await execute(wait!, {taskIds, when:"results", instruction:"对比两份资料的结论", delivery:"final"});
      messages.push(fauxAssistantMessage([]));
    }}};
  });
  await call("send", {text:"分别查甲资料和乙资料。两份都完成了就放一起说，给我一个结论。"});
  await vi.waitFor(async () => {
    const view = await call("view") as {messages: {text: string}[]};
    expect(view.messages.map(message => message.text)).toContain(combined);
  });
  expect(accepted).toEqual([false, false, false]);
  expect(delivered.mock.calls.filter(([message]) => message.customType === "mintbot-ack")).toEqual([]);
});

it("reads a worker without waking it and only asks the selected worker when the main model chooses to",async()=>{
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const {prepareWorkScope}=await import("./agent-templates");
  const generation=botConfiguration(botRoot())!.generation;
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  const ownerId=randomUUID();
  const inputs=botInputs();
  inputs.accept({id:ownerId,text:"核对两个现有任务",files:[]});
  inputs.claimNext();inputs.finish(ownerId,"done");
  const target=randomUUID(), other=randomUUID();
  const makeJournal=(id:string)=>{
    const file=botChildSessionFile(botRoot(),generation,"research",id);
    mkdirSync(path.dirname(file),{recursive:true});
    const manager=SessionManager.create(botRoot(),path.dirname(file));
    manager.setSessionFile(file);
    manager.appendCustomEntry("mintbot-run",id);
    manager.appendMessage({role:"user",content:"核对执行结果",timestamp:Date.now()});
    manager.appendMessage(fauxAssistantMessage(id===target?"已有结论，但没有报错原文。":"另一个任务的不相关记录"));
    ledger.record({id,runId:id,agentId:id,requestId:ownerId,revision:1,kind:"research",state:"running",title:"执行记录",
      instruction:"核对执行结果",researchScope:"public",preparedRole:prepareWorkScope("web-research"),finalOnly:true});
    ledger.transition({runId:id,state:"result",result:"已有结论"},1);
    return manager;
  };
  const worker=makeJournal(target);makeJournal(other);
  const question="请只根据这次记录，说实际失败的是哪一步、报错原文是什么。";
  const evidence="第二步读取输入失败：E_READ。";
  const merged="核对后确认第二步读取输入失败。";
  const workerPrompts:string[]=[];
  const readBodies:string[]=[];
  let reviewSawEvidence=false;
  fixture.review.mockImplementation(event=>{
    if(event.kind==="wait-results"){
      reviewSawEvidence=event.evidence.some(item=>item.text.includes(evidence));
      return {outcome:"delivered",text:merged};
    }
    return {outcome:"noted"};
  });
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>{
    const update=customTools.find(tool=>tool.name==="update_task");
    const messages:unknown[]=[];
    const finish=(text:string)=>messages.push(fauxAssistantMessage(text));
    if(!update)return {session:{messages,sessionManager:worker,prompt:async(input:string)=>{
      workerPrompts.push(input);
      finish(evidence);
    }}};
    return {session:{messages,prompt:async(input:string)=>{
      const read=customTools.find(tool=>tool.name==="project_session_read")!;
      const page=await read.execute("view-existing",{action:"read_conversation",kind:"worker",taskId:target,runId:target},undefined,undefined,{} as never);
      readBodies.push((page.content[0] as {text:string}).text);
      if(input==="只看看已有的会话"){
        finish("已读原文。");
        return;
      }
      const receipt=await update.execute("ask-existing",{taskId:target,action:"continue",text:question},undefined,undefined,{} as never);
      expect(JSON.parse((receipt.content[0] as {text:string}).text)).toMatchObject({version:2,status:"recorded"});
      const wait=customTools.find(tool=>tool.name==="wait_for_task_reports")!;
      await wait.execute("await-answer",{taskIds:[target],when:"results",instruction:"收到这一个问题的答复后整合原报错。",delivery:"final"},undefined,undefined,{} as never);
      finish("");
    }}};
  });
  await call("send",{text:"只看看已有的会话"});
  await vi.waitFor(()=>expect(readBodies).toHaveLength(1));
  expect(readBodies[0]).toContain("已有结论，但没有报错原文。");
  expect(readBodies[0]).not.toContain("不相关记录");
  expect(workerPrompts).toEqual([]);
  expect(ledger.details(target)).toHaveLength(1);
  await call("send",{text:"这次缺关键信息，请向原任务问一下。"});
  await vi.waitFor(async()=>expect(JSON.stringify(await call("view"))).toContain(merged));
  expect(workerPrompts).toHaveLength(1);
  expect(workerPrompts[0]).toContain(question);
  expect(ledger.all().filter(row=>row.id===target).map(row=>row.agentId)).toEqual([target,target]);
  expect(ledger.details(other)).toHaveLength(1);
  expect(reviewSawEvidence).toBe(true);
});

it("does not launch a queued legacy continuation that has no capability snapshot", async () => {
  const id=randomUUID(), first=randomUUID(), next=randomUUID();
  const row={id,agentId:id,kind:"research",title:"旧调查",instruction:"核对已交接的资料",projectId:"project-a",researchScope:"project"};
  writeFileSync(taskFile(),JSON.stringify([
    {...row,revision:1,runId:first,state:"result",result:"old"},
    {...row,revision:2,runId:next,state:"queued",pendingContinuation:true,noWeb:true,deliveries:[]},
  ]));
  await call("refresh-tasks");
  await vi.waitFor(()=>expect(readTaskRows().find((r: {runId:string})=>r.runId===next)).toMatchObject({
    state:"failed",error:expect.stringContaining("已停用的执行类型"),
  }));
  expect(fixture.create).not.toHaveBeenCalled();
  expect(readTaskRows().find((r: {runId:string})=>r.runId===first)).toMatchObject({state:"result",result:"old"});
});

it("assigns ordinary repairs to the resolved project without a preset identity", async () => {
  const target = path.join(fixture.directory, "export-project");
  mkdirSync(target);
  fixture.extraProjects.push({ id: "export", name: "导出项目", path: target, exists: true });
  const work = await import("./mintbot-project-work");
  const worker = vi.spyOn(work, "openProjectWorker").mockImplementation(async ({task, ledger}) => {
    const messages: unknown[] = [];
    const session = {
      messages, sessionManager: { appendCustomEntry: vi.fn() },
      prompt: async (_input: string, options: {preflightResult: (value: string) => void}) => {
        options.preflightResult("started");
        ledger.report(task.runId, 1, "performed:edit", "operation", "edit exporter.ts");
        messages.push({role:"assistant", stopReason:"stop", content:"导出已修好。"});
      },
    } as unknown as Awaited<ReturnType<typeof work.openProjectWorker>>["session"];
    return {session, mode: () => "standard", waitForShells: async () => {}, close: async () => {}};
  });
  try {
    fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
      const dispatch = customTools.find(tool => tool.name === "dispatch_agent")!;
      const messages: unknown[] = [];
      return {session:{messages,prompt:async () => {
        const args = {project:"export",title:"导出问题",instruction:"定位导出回归并做最小修正"};
        await expect(dispatch.execute("wrong-project", {...args,project:"unregistered-project"}, undefined, undefined, {} as never)).rejects.toThrow("登记项目");
        await dispatch.execute("repair", args, undefined, undefined, {} as never);
        messages.push({role:"assistant", stopReason:"stop", content:"我看看导出哪里出了问题。"});
      }}};
    });
    await call("send", {text:"在导出项目里把导出问题修好，不用跑导出项目的全套测试。"});
    await vi.waitFor(async () => {
      const view = await call("view") as {messages: {text: string}[]};
      expect(view.messages.map(message => message.text)).toContain("导出已修好。");
    });
    expect(worker).toHaveBeenCalledOnce();
    expect(worker.mock.calls[0][0].task).toMatchObject({projectId:"export",workspace:{cwd:realpathSync.native(target)}});
  } finally { worker.mockRestore(); }
});

it("delivers a local project report to the original Bot chat using the research role's actual file tools", async () => {
  const directory = mkdtempSync(path.join(tmpdir(),"em-bound-research-"));
  fixture.extraProjects.push({id:"bound-project",name:"蓝杉",path:directory,exists:true});
  writeFileSync(path.join(directory,"source.txt"),"only-in-the-bound-project");
  const text = "就按刚才讨论的做，弄好告诉我。";
  try {
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
      const tools = new Map(customTools.map(tool=>[tool.name,tool]));
      const messages:unknown[] = [];
      return {session:{messages,prompt:async () => {
        const dispatch=tools.get("dispatch_agent");
        if (dispatch) {
          const args={project:"bound-project",title:"核对资料",instruction:"核对文件并留档",reportPath:"report.md"};
          messages.push({role:"assistant",content:[{type:"toolCall",id:"job",name:dispatch.name,arguments:args}]});
          const result=await dispatch.execute("job",args,undefined,undefined,{} as never);
          messages.push({role:"toolResult",toolCallId:"job",isError:false,content:result.content});
          return;
        }
        expect(tools.has("bash")).toBe(false);
        expect(tools.has("write")).toBe(false);
        expect(tools.has("project_session_read")).toBe(true);
        const evidence=await tools.get("read_material")!.execute("read",{action:"read",path:"source.txt"},undefined,undefined,{} as never);
        const content = JSON.parse((evidence.content[0] as {text:string}).text).text;
        await tools.get("save_report")!.execute("save",{name:"report.md",content:"source.txt — "+content},undefined,undefined,{} as never);
        messages.push({role:"assistant",stopReason:"stop",content:"蓝杉资料已核对。"});
      }}};
    });
    await call("send",{text});
    await vi.waitFor(async () => {
      const view = await call("view") as {messages:{text:string;files?:{path:string}[]}[]};
      expect(view.messages.find(line=>line.text==="蓝杉资料已核对。")?.files).toMatchObject([{path:path.join(realpathSync.native(directory),"report.md")}]);
    });
    expect(readFileSync(path.join(directory,"report.md"),"utf8")).toBe("source.txt — only-in-the-bound-project");
    const [record] = readTaskRows();
    expect(record).toMatchObject({kind:"research",projectId:"bound-project",researchScope:"project",state:"result",requiresReport:true});
  } finally { rmSync(directory,{recursive:true,force:true}); }
});

it("keeps report requirements and notifications on their own research tasks", async () => {
  const user = "查 Alpha 接口，写一份报告，做完再告诉我。另查 Beta 版本，有变化就报。";
  fixture.create.mockImplementation(async ({customTools}: {customTools:ToolDefinition[]}) => {
    const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
    const messages:unknown[] = [];
    return {session:{sessionId:"fixture",messages,setActiveToolsByName:vi.fn(),prompt:async(input:string)=>{
      if (dispatch && input === user) {
        await dispatch.execute("alpha",{title:"Alpha",instruction:"查 Alpha 接口并保存成报告",
          requiresReport:true,delivery:"final"},undefined,undefined,{} as never);
        await dispatch.execute("beta",{title:"Beta",instruction:"查 Beta 版本，有变化就汇报"},undefined,undefined,{} as never);
        messages.push({role:"assistant",stopReason:"stop",content:"已安排两项调查。"});
      } else {
        messages.push({role:"assistant",stopReason:"stop",content:input.includes("Beta") ? "Beta 版本是 2.5.0。" : "Alpha 接口已核对。"});
      }
    }}};
  });
  await call("send",{text:user});
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  await vi.waitFor(()=>{
    const tasks=ledger.all();
    expect(tasks.find(task=>task.title==="Alpha")).toMatchObject({
      requiresReport:true,finalOnly:true,state:"attention",error:"本轮尚未取得所需调查文档的保存回执。",
    });
    expect(tasks.find(task=>task.title==="Beta")).toMatchObject({finalOnly:false,state:"result",result:"Beta 版本是 2.5.0。"});
    expect(tasks.find(task=>task.title==="Beta")?.requiresReport).toBeUndefined();
  });
});

it("queries a registered project by ID even if the request also declines tests", async () => {
  const directory=mkdtempSync(path.join(tmpdir(),"mibo-environment-project-"));
  writeFileSync(path.join(directory,"package.json"),JSON.stringify({engines:{node:">=20"}}));
  fixture.extraProjects.push({id:"blue",name:"蓝杉",path:directory,exists:true});

  const environment=await import("./mintbot-environment");
  const createEnvironment=environment.createMintBotEnvironmentTool;
  const probe=vi.fn(async ()=>({tools:[],sampledAt:0,cached:false,limited:false}));
  const mock=vi.spyOn(environment,"createMintBotEnvironmentTool").mockImplementationOnce(options=>createEnvironment({...options,runtime:probe}));
  const observed=vi.fn();
  try {
    fixture.create.mockImplementation(async ({customTools}: {customTools:ToolDefinition[]}) => {
      const query=customTools.find(tool=>tool.name==="local_environment")!;
      const messages:unknown[]=[];
      return {session:{messages,prompt:async()=>{
        const result=await query.execute("environment",{action:"query",project:"blue"},undefined,undefined,{} as never);
        observed(JSON.parse((result.content[0] as {text:string}).text));
        messages.push({role:"assistant",stopReason:"stop",content:"蓝杉项目的 Node 版本声明是 >=20。"});
      }}};
    });
    await call("send",{text:"在蓝杉项目核对 Node 版本不用跑测试"});
    await vi.waitFor(()=>expect(observed).toHaveBeenCalledWith(expect.objectContaining({
      scope:"project_runtime_and_em_path",project:expect.objectContaining({id:"blue"}),
      declarations:[{tool:"node",constraint:">=20",source:"package.json#engines.node"}],
    })));
  } finally {
    mock.mockRestore();
    rmSync(directory,{recursive:true,force:true});
  }
});

it("arbitrates task-page and main-window scope changes and continues the same finished task only once", async()=>{
  const text="对照两份材料核对天气";
  let workerReady: (()=>void)|undefined, taskId="", fromMain:ToolDefinition|undefined;
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>{
    const dispatch=customTools.find(t=>t.name==="dispatch_agent");
    const messages:unknown[]=[];
    return {session:{messages,setActiveToolsByName:vi.fn(),prompt:async(input:string)=>{
      if(dispatch && input===text){
        const result=await dispatch.execute("dispatch",{title:"weather",instruction:"check sources"},undefined,undefined,{} as never);
        taskId=JSON.parse((result.content[0] as {text:string}).text).id;
        fromMain=customTools.find(t=>t.name==="update_task");
      } else if(!dispatch && input==="check sources")await new Promise<void>(resolve=>{workerReady=resolve;});
      messages.push({role:"assistant",stopReason:"stop",content:"worker result"});
    }}};
  });
  await call("send",{text});await vi.waitFor(()=>expect(workerReady).toBeTypeOf("function"));
  const first=(await call("tasks") as {id:string;runId:string}[])[0];expect(taskId).toBe(first.id);
  const input={taskId,runId:first.runId,version:1,text:"只用已有资料核对",action:"scope",requestId:randomUUID()};
  await expect(call("task-input",input)).resolves.toMatchObject({status:"pending",version:2});
  expect(await call("task-runs",taskId)).toMatchObject([{assignment:{sender:"mibo"},inbox:[{sender:"user",kind:"scope",status:"pending"}]}]);
  const {MintBotHandoff}=await import("./mintbot-handoff");
  expect(new MintBotHandoff(taskFile(),()=>{}).scope(first.runId).web).toBe(true);
  await expect(fromMain!.execute("other",{taskId,text:"other scope",action:"scope"},undefined,undefined,{} as never)).rejects.toThrow("范围");
  expect(await call("task-input",input)).toMatchObject({version:2}); // lost IPC reply
  workerReady!();
  await vi.waitFor(async()=>expect(await call("task-runs",taskId)).toMatchObject([{state:"result",revision:2},{state:"attention",revision:1}]));
  const [resumed] = await call("task-runs",taskId) as {runId:string}[];
  expect(await call("task-input",input)).toMatchObject({version:2,status:"unused"});
  const next={...input,runId:resumed.runId,version:1,text:"follow up",action:"continue",requestId:randomUUID()};
  const receipt=await call("task-input",next) as {version:number;runId:string};
  expect(receipt.version).toBe(3);expect(receipt.runId).not.toBe(resumed.runId);
  expect(await call("task-input",next)).toEqual(receipt);
  await vi.waitFor(async()=>expect(await call("task-runs",taskId)).toMatchObject([
    {id:taskId,runId:receipt.runId,state:"result",assignment:{sender:"user"}},
    {runId:resumed.runId,assignment:{sender:"host"}},
    {runId:first.runId},
  ]));
});

it.each(["chat","task page"] as const)("passes the user's follow-up through from the %s with the existing tools", async entry => {
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const {prepareWorkScope}=await import("./agent-templates");
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  const taskId=randomUUID();
  const role=prepareWorkScope("web-research");
  ledger.record({id:taskId,runId:taskId,agentId:taskId,revision:1,kind:"research",state:"running",title:"资料核对",
    instruction:"核对第一份资料",researchScope:"public",preparedRole:role});
  ledger.transition({runId:taskId,state:"result",result:"旧版结果"},1);
  const user="把 ARM 那一项也补上。";
  let foreground: string[] | undefined, worker: string[] | undefined;
  let workerPrompt: string | undefined;
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
    const update=customTools.find(tool=>tool.name==="update_task");
    if(update)foreground=customTools.map(tool=>tool.name);
    else worker=customTools.map(tool=>tool.name);
    return {session:{messages:[{role:"assistant",content:"已核对",stopReason:"stop"}],setActiveToolsByName:vi.fn(),prompt:async(input:string)=>{
      if(update)await update.execute("continue",{taskId,action:"continue",text:user},undefined,undefined,{} as never);
      else workerPrompt=input;
    }}};
  });
  const requestId=randomUUID();
  if(entry==="chat")await call("send",{text:user,requestId});
  else {
    await call("task-input",{taskId,runId:taskId,version:1,action:"continue",text:user,requestId});
    const recovered=botInputs();
    expect(recovered.originalRequest(requestId)).toMatchObject({text:user,origin:"task"});
    expect(recovered.inputBoundary(requestId)).toBeUndefined();
  }
  await vi.waitFor(()=>expect(workerPrompt).toContain(user));
  if(entry==="chat")expect(foreground).toContain("web_search");
  expect(worker).toContain("web_search");
  const run = ledger.details(taskId)[0];
  expect(run.revision).toBe(2);
  expect(ledger.scope(run.runId).web).toBe(true);
});

it("does not record a continuation when the foreground reply stops during target validation", async () => {
  const { MintBotHandoff } = await import("./mintbot-handoff");
  const { bindProjectDirectory } = await import("./project-directory");
  const sessionService = await import("./session-service");
  const ledger = new MintBotHandoff(taskFile(), () => {});
  const project = path.join(fixture.directory, "continuation-project");
  mkdirSync(project);
  fixture.extraProjects = [{id:"continued-project",name:"Another project",path:project,exists:true}];
  const taskId = randomUUID(), requestId = randomUUID();
  ledger.record({id:taskId,runId:taskId,agentId:taskId,revision:1,kind:"work",state:"running",muted:true,title:"原任务",instruction:"核对版本",
    projectId:"continued-project",workspace:{...bindProjectDirectory(project),permissionSessionId:"target-session",permissionMode:"standard"}});
  ledger.report(taskId,1,"performed:write","operation","原步骤写入回执");
  ledger.transition({runId:taskId,state:"result",result:"原回执"},1);

  let checking = false, returned = false;
  let releaseLookup!: () => void;
  const lookup = new Promise<void>(resolve => { releaseLookup = resolve; });
  const info = vi.spyOn(sessionService, "getSessionInfo").mockImplementationOnce(async sessionId => {
    expect(sessionId).toBe("target-session");
    checking = true;
    await lookup;
    return {} as NonNullable<Awaited<ReturnType<typeof sessionService.getSessionInfo>>>;
  });
  const user = "继续原来的任务";
  fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
    const manage = customTools.find(tool => tool.name === "update_task");
    const messages: unknown[] = [];
    return {session:{messages, abort:async () => {}, prompt:async () => {
      if (manage) {
        try {
          await manage.execute("continue",{action:"continue",taskId,text:user},undefined,undefined,{} as never);
        } finally { returned = true; }
      }
      messages.push({role:"assistant",stopReason:"stop",content:"完成。"});
    }}};
  });
  try {
    await call("send", {text:user,requestId});
    await vi.waitFor(() => expect(checking).toBe(true));
    await call("stop-reply", requestId);
    releaseLookup();
    await vi.waitFor(() => expect(returned).toBe(true));
    await vi.waitFor(async () => expect((await call("view") as {busy:boolean}).busy).toBe(false));
    expect(ledger.details(taskId)).toMatchObject([{revision:1,state:"result",result:"原回执"}]);
    expect(fixture.create).toHaveBeenCalledOnce();
  } finally {
    releaseLookup();
    info.mockRestore();
  }
});

it("reads the selected task interval only and falls back to receipts for legacy unmarked tasks",async()=>{
  const id=randomUUID(), agentId=randomUUID();
  writeFileSync(taskFile(),JSON.stringify([{id,runId:id,agentId,revision:1,title:"own",instruction:"public input",kind:"research",state:"result",result:"answer"}]));
  writeFileSync(path.join(path.dirname(taskFile()),"research-"+agentId+".jsonl"),"fixture");
  const marker=(data:string)=>({type:"custom",customType:"mintbot-run",data});
  const msg=(role:string,content:string)=>({type:"message",message:{role,content}});
  fixture.open.mockReturnValue({getBranch:()=>[msg("assistant","earlier"),marker(id),msg("user","internal instruction"),
    msg("assistant","answer"),marker(randomUUID()),msg("assistant","another task")]});
  expect(await call("task-conversation",{taskId:id,runId:id})).toEqual([{role:"user",text:"public input"},{role:"assistant",text:"answer"}]);
  fixture.open.mockReturnValue({getBranch:()=>[msg("assistant","ambiguous history")]});
  expect(await call("task-conversation",{taskId:id,runId:id})).toEqual([]);
  expect(await call("task-conversation",{taskId:randomUUID(),runId:id})).toEqual([]);
  expect((await call("tasks") as {executedModel?:unknown;executedThinking?:string}[])[0]?.executedModel).toBeUndefined();
  expect((await call("tasks") as {executedThinking?:string}[])[0]?.executedThinking).toBeUndefined();
  expect(await call("task-runs",id)).toMatchObject([{result:"answer"}]);
});

it("carries the original project scope when read_mintbot_tasks retrieves a superseded notice",async()=>{
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{}),id=randomUUID();
  const original={id,runId:id,agentId:id,revision:1,kind:"research" as const,title:"旧项目资料",instruction:"核对资料",state:"running" as const,
    researchScope:"project" as const,projectId:"original-project"};
  ledger.record(original);ledger.transition({...original,state:"result",result:"ORIGINAL_PROJECT_EVIDENCE"},1);
  expect(adoptPendingReports(ledger)).toBe(1);
  const notice=ledger.notices()[0]!;
  const replacement=randomUUID();
  ledger.record({...original,runId:replacement,agentId:replacement,revision:2,state:"stopped",researchScope:"public",projectId:undefined});
  let observed:string|undefined;
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>{
    const dispatch=customTools.find(tool=>tool.name==="dispatch_agent");
    const read=customTools.find(tool=>tool.name==="read_mintbot_tasks");
    const messages:unknown[]=[];
    return {session:{messages,prompt:async()=>{
      if(read && dispatch){
        const receipt=await read.execute("read-origin",{noticeId:notice.id},undefined,undefined,{} as never);
        expect(receipt.details).toMatchObject({mintbotTaskRead:{generation:botGeneration(),refs:[{id,runId:id,version:1}],projects:["original-project"]}});
        observed=JSON.parse((receipt.content[0] as {text:string}).text).result;
        await dispatch.execute("follow",{title:"核对新来源",instruction:"按原报告核对一个新来源",
          contextScope:"public",materialRefs:["read-origin"]},undefined,undefined,{} as never);
      }
      messages.push({role:"assistant",content:"工作已完成",stopReason:"stop"});
    }}};
  });
  // A newer visible notice is selected by default. The explicit read must retain the older source.
  const other=randomUUID();
  ledger.record({...original,id:other,runId:other,agentId:other,projectId:undefined,researchScope:"public",title:"新来源"});
  ledger.transition({runId:other,state:"result",result:"NEWER_PUBLIC_REPORT"},1);
  adoptPendingReports(ledger);
  await call("send",{text:"请读这份旧结论并核对另一个来源",boundary:{generation:botGeneration(),sequence:2}});
  await vi.waitFor(()=>expect(ledger.all().filter(row=>row.id!==id && row.id!==other)).toMatchObject([{state:"result",researchScope:"project",projectId:"original-project"}]));
  expect(observed).toBe("ORIGINAL_PROJECT_EVIDENCE");
});

it("reuses a research journal after multiple reads when only its own evidence is handed off", async () => {
  const {prepareWorkScope}=await import("./agent-templates");
  const { MintBotHandoff } = await import("./mintbot-handoff");
  const ledger = new MintBotHandoff(taskFile(), () => {});
  const a = randomUUID(), b = randomUUID();
  for (const [id, projectId, result] of [[a, "project-a", "SOURCE_FROM_A"], [b, "project-b", "SOURCE_FROM_B"]]) {
    ledger.record({ id, runId:id, agentId:id, kind:"research", preparedRole:prepareWorkScope("web-research"), revision:1, state:"running",
      researchScope:"project", projectId, instruction:"核对项目", title:projectId });
    ledger.transition({ runId:id, state:"result", result }, 1);
  }
  expect(adoptPendingReports(ledger)).toBe(2);
  const [first, second] = ledger.notices();
  let workerInput: string | undefined;
  const rejected: string[] = [];
  fixture.create.mockImplementation(async ({customTools}: {customTools:ToolDefinition[]}) => {
    const read = customTools.find(tool => tool.name === "read_mintbot_tasks");
    const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
    const messages: unknown[] = [];
    return {session:{messages,prompt:async (input:string)=>{
      if (read && dispatch) {
        const args = { title:"补核来源", instruction:"核对第一份结果的新证据",
          reuseTaskId:a, contextScope:"project" };
        for (const [ref, notice] of [["read-a", first], ["read-b", second]] as const) {
          const result = await read.execute(ref, {noticeId:notice.id}, undefined, undefined, {} as never);
          expect(result.content[1]).toMatchObject({type:"text", text:"资料引用 " + ref});
        }
        for (const materialRefs of [["invented-ref"], ["read-a", "read-b"]]) {
          try { await dispatch.execute("rejected", {...args,materialRefs},undefined,undefined,{} as never); }
          catch (error) { rejected.push(String(error)); }
        }
        const refs=Array.from({length:9},(_,i)=>"verified-read-"+i);
        for (const ref of refs) await read.execute(ref,{noticeId:first.id},undefined,undefined,{} as never);
        await dispatch.execute("reuse", {...args,materialRefs:refs},undefined,undefined,{} as never);
      } else workerInput = input;
      messages.push({role:"assistant", content:"已经核对。", stopReason:"stop"});
    }}};
  });
  await call("send", {text:"看一下两份已有报告。第一项用它自己的资料再核对一次。"});
  await vi.waitFor(() => expect(workerInput).toContain("SOURCE_FROM_A"));
  expect(workerInput).not.toContain("SOURCE_FROM_B");
  expect(rejected).toEqual([expect.stringContaining("不在本轮读取结果"), expect.stringContaining("不属于本次可用范围")]);
  await vi.waitFor(() => expect(ledger.all().find(row => row.id !== a && row.agentId === a)).toMatchObject({state:"result",projectId:"project-a"}));
});

it("retains a project read across real journal rounds and still permits a user-worded public question and same-project reuse",async()=>{
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{}),dir=botRoot();
  const sessionFile=botSessionFile(dir,botGeneration());
  let journal=SessionManager.create(dir,dir);
  journal.setSessionFile(sessionFile);
  const privateText="PRIVATE_PREVIOUS_PROJECT_EVIDENCE";
  const readText="请读当前项目最近的会话";
  const derivedText="请核对刚才的证据";
  const publicText="请调查公开的蒸汽机历史";
  const publicFollowUp="继续核对公开的蒸汽机历史";
  const resumeText="继续核对原来的资料";
  const observed:unknown[]=[];
  let previousTask:string|undefined,publicTask:string|undefined,reusedPublicTask:string|undefined,resumedTask:string|undefined;
  fixture.history.mockResolvedValue([{type:"user",message:{content:privateText}}]);
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>{
    const dispatch=customTools.find(tool=>tool.name==="dispatch_agent");
    const read=customTools.find(tool=>tool.name==="project_session_read");
    const messages:unknown[]=[];
    return {session:{messages,...(dispatch?{sessionManager:journal}:{}),prompt:async(input:string)=>{
      if(dispatch){
        const timestamp=Date.now();
        journal.appendMessage({role:"user",content:input,timestamp});
        if(input===readText){
          const receipt=await read!.execute("read-local",{action:"read_recent"},undefined,undefined,{} as never);
          observed.push(receipt.details);
          expect(JSON.stringify(receipt.content)).toContain(privateText);
          type ToolResult = Extract<Parameters<typeof journal.appendMessage>[0],{role:"toolResult"}>;
          journal.appendMessage({role:"toolResult",toolName:"project_session_read",toolCallId:"read-local",isError:false,content:receipt.content,
            details:receipt.details as ToolResult["details"],timestamp});
        }else{
          const resumeProject=input===resumeText,publicQuestion=input===publicText||input===publicFollowUp;
          const reuseTaskId=resumeProject?previousTask:input===publicFollowUp?publicTask:undefined;
          const result=await dispatch.execute("dispatch",{contextScope:publicQuestion?"public":"project",
            title:publicQuestion?"蒸汽机历史":resumeProject?"原来的资料":"后续核对",instruction:publicQuestion||resumeProject?input:`核对 ${privateText}`,
            ...(reuseTaskId?{reuseTaskId}:{})},undefined,undefined,{} as never);
          const id=JSON.parse((result.content[0] as {text:string}).text).id;
          if(resumeProject)resumedTask=id;else if(input===publicFollowUp)reusedPublicTask=id;else if(publicQuestion)publicTask=id;else previousTask=id;
        }
        journal.appendMessage(fauxAssistantMessage("收到"));
      }
      messages.push({role:"assistant",content:"已完成",stopReason:"stop"});
    }}};
  });
  const send=async(text:string)=>{
    await call("send",{text,boundary:{generation:botGeneration(),sequence:0}});
    await vi.waitFor(()=>expect(botInputs().pending()).toBe(false));
  };
  await send(readText);
  expect(journal.getBranch().some(entry=>entry.type==="message"&&entry.message.role==="toolResult")).toBe(true);
  const anchor=journal.appendMessage({role:"user",content:"保留最近一问",timestamp:Date.now()});
  journal.appendCompaction("压缩摘要保留了原会话证据",anchor,100);
  journal=SessionManager.open(sessionFile,dir);
  expect(JSON.stringify(journal.buildSessionProjection().messages)).not.toContain(privateText);
  await send(derivedText);
  await vi.waitFor(()=>expect(ledger.all().find(row=>row.id===previousTask)).toMatchObject({researchScope:"project",projectId:"project-a",state:"result"}));
  expect(observed).toMatchObject([{mintbotTaskRead:{generation:botGeneration(),local:true,projects:["project-a"]}}]);
  await send(publicText);
  await vi.waitFor(()=>expect(ledger.all().find(row=>row.id===publicTask)).toMatchObject({researchScope:"public",state:"result"}));
  await send(publicFollowUp);
  await vi.waitFor(()=>expect(ledger.all().find(row=>row.id===reusedPublicTask)).toMatchObject({researchScope:"public",agentId:publicTask,state:"result"}));
  journal.appendMessage({role:"toolResult",toolName:"local_environment",toolCallId:"legacy-local",isError:false,
    content:[{type:"text",text:"旧版机器回执"}],details:{},timestamp:Date.now()});
  await send(resumeText);
  await vi.waitFor(()=>expect(ledger.all().find(row=>row.id===resumedTask)).toMatchObject({researchScope:"project",agentId:previousTask,state:"result"}));
});

it("uses the admitted notice reference on retry and rejects a report published beyond the input cutoff", async () => {
  const { MintBotHandoff } = await import("./mintbot-handoff");
  const ledger = new MintBotHandoff(taskFile(),()=>{});
  for (const title of ["CSV","PDF"]) {
    const id=randomUUID();
    ledger.record({id,runId:id,revision:1,kind:"research",state:"running",title,instruction:title});
    ledger.transition({runId:id,state:"result",result:title},1);
    adoptPendingReports(ledger);
  }
  const [csv,pdf] = ledger.notices();
  await expect(call("send",{text:"第二点？",boundary:{generation:botGeneration(),sequence:1,replyToNotice:pdf.id}})).rejects.toThrow("引用");
  const requestId=randomUUID();
  fixture.create.mockImplementation(async()=>({session:{messages:[],prompt:async()=>{}}}));
  const input={text:"第二点？",requestId,boundary:{generation:botGeneration(),sequence:2,replyToNotice:csv.id}};
  expect(await call("send",input)).toBe("accepted");
  expect(await call("send",input)).toBe("accepted");
  expect((await call("view") as {messages:{text:string;noticeId?:string}[]}).messages.filter(row=>row.text==="CSV"))
    .toMatchObject([{noticeId:csv.id}]);
});

it("reports a missing model reply without repeating the successful session creation", async () => {
  const requestId=randomUUID();
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
    const create=customTools.find(tool=>tool.name==="create_project_session")!;
    const messages:unknown[]=[];
    return {session:{messages,prompt:async()=>{
      await create.execute("new",{title:"新开发会话",userAuthorization:"开一条开发会话。"},undefined,undefined,{} as never);
      messages.push(fauxAssistantMessage([]));
    }}};
  });
  await call("send",{text:"开一条开发会话。",requestId});
  await vi.waitFor(async()=>expect(await call("view")).toMatchObject({messages:[{
    role:"user",issue:expect.stringContaining("未生成聊天答复"),
  }]}));
  expect(await call("send",{text:"开一条开发会话。",requestId})).toBe("accepted");
  const { listProjectSessionDrafts } = await import("./project-session-drafts");
  expect(listProjectSessionDrafts(path.join(fixture.directory,"project-a"),fixture.directory).filter(item=>item.title==="新开发会话")).toHaveLength(1);
});

it("keeps pasted images in the Bot draft and supplies the original image to an image-only turn", async () => {
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pG0AAAAASUVORK5CYII=", "base64"));
  const upload = {name:"截图", type:"image/png", data:png.buffer};
  await expect(call("add-attachments",[upload],{id:1,owner})).rejects.toThrow("MintBot 窗口");
  await expect(call("add-attachments",[upload,{...upload,data:new ArrayBuffer(3)}])).rejects.toThrow("图片内容");
  expect(await call("view")).toMatchObject({draftAttachments:[]});
  const [file] = await call("add-attachments",[upload]) as {id:string;isImage:boolean}[];
  expect(file).toMatchObject({name:"截图",isImage:true});
  expect(await call("view")).toMatchObject({draftAttachments:[file]});
  expect(file).not.toHaveProperty("data");
  await expect(call("attachment-image",file!.id,{id:1,owner})).rejects.toThrow("MintBot 窗口");
  const encoded=Buffer.from(png).toString("base64");
  expect(await call("attachment-image",file!.id)).toBe("data:image/png;base64,"+encoded);
  await expect(call("add-attachments",Array(6).fill(upload))).rejects.toThrow("6 个附件");
  expect(await call("view")).toMatchObject({draftAttachments:[file]});
  expect(fixture.create).not.toHaveBeenCalled();
  const prompt=vi.fn(async()=>{});
  fixture.create.mockResolvedValue({session:{model:{input:["image"]},messages:[],prompt}});
  await expect(call("send",{text:"",attachmentIds:[file!.id]})).resolves.toBe("accepted");
  await vi.waitFor(()=>expect(prompt).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({
    images:[{type:"image",mimeType:"image/png",data:encoded}],
  })));
  expect(await call("attachment-image",file!.id)).toBeUndefined();
  expect(await call("view")).toMatchObject({draftAttachments:[]});
});

it("delivers a paste-only MiBo request as a file reference that its read tool can open", async () => {
  const pasted = await import("./pasted-text");
  const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
  const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
  const original = "请分析以下内容：" + "中文内容".repeat(1_500);
  let modelPrompt = "", readText = "";
  try {
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
      const read = customTools.find(tool => tool.name === "read_pasted_text_attachment")!;
      const messages: unknown[] = [];
      return {session:{messages,prompt:async (text:string) => {
        modelPrompt = text;
        const {pastedTextReferences} = await import("./mintbot-attachments");
        const id = pastedTextReferences(text)[0]!;
        const result = await read.execute("read", {id}, undefined, undefined, {} as never);
        readText = JSON.parse((result.content[0] as {text:string}).text).text;
        expect(result.content[1]).toMatchObject({type:"text",text:"资料引用 read"});
        messages.push(fauxAssistantMessage("已收到粘贴的请求。"));
      }}};
    });
    const [file] = await call("add-attachments", [{name:"pasted-text.txt",type:"text/plain",
      data:new TextEncoder().encode(original).buffer,pastedText:true}]) as {id:string;name:string}[];
    await expect(call("send", {text:"",attachmentIds:[file!.id]})).resolves.toBe("accepted");
    await vi.waitFor(() => expect(readText).toBe(original));
    expect(modelPrompt).not.toContain(original);
    expect(modelPrompt).toContain("read_pasted_text_attachment");
  } finally { store.mockRestore(); }
});

it("restores a pasted MiBo draft after the runtime is recreated and removes it on request", async () => {
  const pasted = await import("./pasted-text");
  const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
  const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
  try {
    const original = "待发送的内容".repeat(1_000);
    const [file] = await call("add-attachments", [{name:"pasted-text.txt",type:"text/plain",
      data:new TextEncoder().encode(original).buffer,pastedText:true}]) as {id:string;name:string}[];
    expect((await call("view") as MintBotView).draftAttachments).toMatchObject([{id:file!.id}]);
    await startHost();
    expect((await call("view") as MintBotView).draftAttachments).toMatchObject([{id:file!.id}]);
    await call("remove-attachment", file!.id);
    await startHost();
    expect((await call("view") as MintBotView).draftAttachments).toEqual([]);
    await expect(local.preview(file!.id)).rejects.toMatchObject({code:"ENOENT"});
  } finally { store.mockRestore(); }
});

it("keeps an authenticated paste when its window closes before the file is ready", async () => {
  const pasted = await import("./pasted-text");
  const attachments = await import("./mintbot-attachments");
  const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
  const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
  const realUpload = attachments.uploadedPastedAttachment;
  let finish!:()=>void;
  const gate = new Promise<void>(resolve=>{finish=resolve;});
  const upload = vi.spyOn(attachments, "uploadedPastedAttachment").mockImplementation(async (...args) => {
    await gate;
    return realUpload(...args);
  });
  try {
    const text = "等待保存的粘贴内容".repeat(600);
    const item = {name:"pasted-text.txt",type:"text/plain",data:new TextEncoder().encode(text).buffer,pastedText:true};
    const frame = {url:"http://localhost:5173/#/mintbot"};
    const sender = {id:2,mainFrame:frame};
    const pending = fixture.handlers.get("mintbot:add-attachments")!({sender,senderFrame:frame},[item]);
    await vi.waitFor(()=>expect(upload).toHaveBeenCalledOnce());
    await expect(call("add-attachments",Array(6).fill(item))).rejects.toThrow("6 个附件");
    sender.id = 999; // The original renderer is no longer the active Bot window.
    finish();
    const [file] = await pending as {id:string}[];
    await startHost();
    expect((await call("view") as MintBotView).draftAttachments).toMatchObject([{id:file!.id}]);
    expect(await local.preview(file!.id)).toBe(text);
  } finally { finish();upload.mockRestore();store.mockRestore(); }
});

it.each(["请按粘贴的要求执行。", "这里面说的，就这么办。"])("lets the model interpret the paste while retaining its real preface: %s", async preface => {
  const pasted = await import("./pasted-text");
  const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
  const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
  let outcome = "";
  try {
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
      const read = customTools.find(tool => tool.name === "read_pasted_text_attachment")!;
      const create = customTools.find(tool => tool.name === "create_project_session")!;
      const messages:unknown[]=[];
      return {session:{messages,prompt:async (text:string) => {
        const {pastedTextReferences} = await import("./mintbot-attachments");
        await read.execute("read",{id:pastedTextReferences(text)[0]},undefined,undefined,{} as never);
        try { await create.execute("create",{title:"新开发会话",userAuthorization:preface},undefined,undefined,{} as never); outcome="allowed"; }
        catch (error) { outcome = error instanceof Error ? error.message : String(error); }
        messages.push(fauxAssistantMessage("已处理。"));
      }}};
    });
    const text = "在当前项目新建一个会话。" + "补充资料".repeat(1_300);
    const [file] = await call("add-attachments", [{name:"pasted-text.txt",type:"text/plain",
      data:new TextEncoder().encode(text).buffer,pastedText:true}]) as {id:string}[];
    const requestId = randomUUID();
    const request = {text:preface,requestId,attachmentIds:[file!.id]};
    await expect(call("send",request)).resolves.toBe("accepted");
    await vi.waitFor(()=>expect(outcome).not.toBe(""));
    expect(outcome).toBe("allowed");
    await expect(call("send",request)).resolves.toBe("accepted");
    await expect(call("send",{...request,text:"另一条消息"})).rejects.toThrow("已绑定另一条消息");
  } finally { store.mockRestore(); }
});

it("reads a prior pasted attachment after MiBo compacts its visible context", async () => {
  const pasted = await import("./pasted-text");
  const {attachmentPrompt,uploadedPastedAttachment} = await import("./mintbot-attachments");
  const local = pasted.createPastedTextStore(path.join(fixture.directory, "pasted-fixture"));
  const store = vi.spyOn(pasted, "pastedTextStore").mockReturnValue(local);
  let received = "";
  try {
    const original = "以前的粘贴内容".repeat(800);
    const file = await uploadedPastedAttachment({name:"pasted-text.txt",type:"text/plain",
      data:new TextEncoder().encode(original).buffer,pastedText:true},local);
    const old = randomUUID();
    const inputs = botInputs();
    inputs.accept({id:old,text:"",files:[file]});
    expect(inputs.claimNext()?.id).toBe(old);
    inputs.finish(old,"done");
    const manager = SessionManager.inMemory(fixture.directory);
    manager.appendCustomEntry("mintbot-input",old);
    manager.appendMessage({role:"user",content:attachmentPrompt("",[file]).text,timestamp:Date.now()-10});
    const kept = manager.appendMessage({role:"user",content:"新近消息",timestamp:Date.now()-5});
    manager.appendCompaction("旧消息已压缩",kept,10);
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
      const read = customTools.find(tool=>tool.name === "read_pasted_text_attachment")!;
      const messages:unknown[] = [...manager.buildSessionProjection().messages];
      return {session:{messages,sessionManager:manager,getContextUsage:()=>undefined,prompt:async()=>{
        const result = await read.execute("read",{id:file.name},undefined,undefined,{} as never);
        received = JSON.parse((result.content[0] as {text:string}).text).text;
        messages.push(fauxAssistantMessage("已读取。"));
      }}};
    });
    await expect(call("send",{text:"请读取刚才的附件。"})).resolves.toBe("accepted");
    await vi.waitFor(()=>expect(received).toBe(original));
  } finally { store.mockRestore(); }
});

it("binds journal reuse from a task report to its actual source, even within the same project", async () => {
  const {prepareWorkScope}=await import("./agent-templates");
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  const requestId=randomUUID(), source=randomUUID(), unrelated=randomUUID();
  const stored=botInputs();
  stored.accept({id:requestId,text:"核对资料，必要时继续。目标路径：report.md。",files:[],source:{projectId:"project-a"}});
  stored.claimNext();stored.finish(requestId,"done");
  for (const id of [source,unrelated]) ledger.record({id,runId:id,requestId,revision:1,agentId:id,
    kind:"research",preparedRole:prepareWorkScope("web-research"),title:"公开资料",instruction:"核对",researchScope:"public",projectId:"project-a",state:id===source?"running":"result",muted:id===unrelated});
  let reused = "";
  fixture.reviewSession.mockImplementation(async (options:{customTools:ToolDefinition[]},finish:ToolDefinition)=>{
    const messages:unknown[]=[];
    const sessionManager=SessionManager.inMemory(fixture.directory);
    const dispatch=options.customTools.find(tool=>tool.name==="dispatch_agent")!;
    return {session:{messages,sessionManager,sendCustomMessage:async()=>{
      const args={title:"补充核对",instruction:"再查一处",contextScope:"public",delivery:"quiet"};
      await expect(dispatch.execute("unsolicited-file",{...args,project:"project-a",reportPath:"report.md"},undefined,undefined,{} as never))
        .rejects.toThrow("报告位置");
      await expect(dispatch.execute("wrong",{...args,reuseTaskId:unrelated},undefined,undefined,{} as never))
        .rejects.toThrow("本次任务回报关联");
      const receipt=await dispatch.execute("own",{...args,reuseTaskId:source},undefined,undefined,{} as never);
      reused=JSON.parse((receipt.content[0] as {text:string}).text).id;
      const disposition={outcome:"continued"};
      messages.push({role:"assistant",content:[{type:"toolCall",id:"continued",name:finish.name,arguments:disposition}]});
      await finish.execute("continued",disposition,undefined,undefined,{} as never);
      sessionManager.appendMessage(fauxAssistantMessage("正在继续核对。"));
    }}};
  });
  ledger.transition({runId:source,state:"result",result:"初查完成。"},1);
  await call("refresh-tasks");
  await vi.waitFor(()=>expect(ledger.details(source)[0]?.mainReview?.outcome).toBe("continued"));
  expect(ledger.all().find(task=>task.id===reused)?.agentId).toBe(source);
  expect(ledger.all().filter(task=>task.agentId===unrelated)).toHaveLength(1);
});

it("keeps a task-triggered ordinary-session action bound to the original project directory", async () => {
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const {bindProjectDirectory}=await import("./project-directory");
  const projectPath=path.join(fixture.directory,"early-workspace");
  mkdirSync(projectPath);
  const project={id:"project-b",name:"B",path:projectPath,exists:true};
  fixture.extraProjects=[project];
  const workspace={...bindProjectDirectory(projectPath),permissionMode:"standard" as const};
  const create=vi.fn(),send=vi.fn();
  await startHost({projectHistory:{read:vi.fn()},projectSessions:{create,send}});
  const requestId=randomUUID(),taskId=randomUUID();
  const stored=botInputs();
  stored.accept({id:requestId,text:"资料核对后在 B 项目新建会话。",files:[],source:{projectId:project.id}});
  stored.claimNext();stored.finish(requestId,"done");
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  ledger.record({id:taskId,runId:taskId,requestId,revision:1,kind:"research",title:"核对 B",instruction:"核对资料",
    researchScope:"project",projectId:project.id,workspace,state:"running"});
  renameSync(projectPath,projectPath+"-original");
  mkdirSync(projectPath);

  fixture.reviewSession.mockImplementation(async (options:{customTools:ToolDefinition[]},finish:ToolDefinition)=>{
    const messages:unknown[]=[];
    const sessionManager=SessionManager.inMemory(fixture.directory);
    const createTool=options.customTools.find(tool=>tool.name==="create_project_session")!;
    return {session:{messages,sessionManager,sendCustomMessage:async()=>{
      await expect(createTool.execute("new",{projectId:project.id,title:"新会话"},undefined,undefined,{} as never))
        .rejects.toThrow("工作目录已变化");
      const disposition={outcome:"partial"};
      messages.push({role:"assistant",content:[{type:"toolCall",id:"partial",name:finish.name,arguments:disposition}]});
      await finish.execute("partial",disposition,undefined,undefined,{} as never);
      sessionManager.appendMessage(fauxAssistantMessage("资料已核对。需要先确认 B 的工作目录。"));
    }}};
  });
  ledger.transition({runId:taskId,state:"result",result:"资料已核对。"},1);
  await call("refresh-tasks");
  await vi.waitFor(()=>expect(ledger.details(taskId)[0]?.mainReview?.outcome).toBe("partial"));
  expect(create).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each(["send_to_project_session","create_project_session"] as const)("honors per-task quiet delivery through %s", async name => {
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  let outcome:PromiseSettledResult<unknown> | undefined;
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
    session:{messages:[],prompt:async()=>{
      const tool=customTools.find(candidate=>candidate.name===name)!;
      const target=name==="send_to_project_session" ? {sessionId:"old-tab"} : {title:"Quiet project session",userAuthorization:"请新建普通会话核对这份资料"};
      [outcome]=await Promise.allSettled([tool.execute("quiet",
        {...target,instruction:"核对这份资料。",delivery:"quiet"},undefined,undefined,{} as never)]);
    }},
  }));
  await call("send",{text:name==="create_project_session"?"请新建普通会话核对这份资料，先别汇报。":"请用普通会话核对这份资料，先别汇报。"});
  await vi.waitFor(()=>expect(outcome).toBeDefined());
  expect(outcome).toMatchObject({status:"fulfilled"});
  await vi.waitFor(()=>expect(sendMessage).toHaveBeenCalledOnce());
  const task=ledger.all()[0]!;
  expect(ledger.details(task.id)[0]).toMatchObject({muted:true});
  ledger.transition({runId:task.runId,state:"result",result:"核对结果"},1);
  expect(ledger.details(task.id)[0]?.result).toBe("核对结果");
  expect(ledger.claimMainEvent()).toBeUndefined();
  expect(ledger.publishPending()).toBe(0);
});

it("gives an accepted user message a turn after one ready review instead of draining every event first", async () => {
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const inputs=botInputs();
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  let release!:()=>void;
  const active=new Promise<void>(resolve=>{release=resolve;});
  const user1="第一条普通聊天", user2="第二条普通聊天";
  const order:string[]=[];
  fixture.review.mockImplementation(event=>{
    order.push(event.title);
    return {outcome:"delivered"};
  });
  fixture.create.mockResolvedValue({session:{messages:[],prompt:async(text:string)=>{
    order.push(text);
    if(text===user1) await active;
  }}});
  try{
    await call("send",{text:user1});
    await vi.waitFor(()=>expect(order).toEqual([user1]));
    const titles=["已完成的任务 A","已完成的任务 B","已完成的任务 C"];
    for(const title of titles){
      const id=randomUUID();
      ledger.record({id,runId:id,revision:1,kind:"research",state:"running",title,instruction:title});
      ledger.transition({runId:id,state:"result",result:title},1);
    }
    expect(ledger.claimMainEvent(inputs.frontier())).toBeUndefined();
    await call("send",{text:user2});
    release();
    await vi.waitFor(()=>expect(ledger.notices()).toHaveLength(3));
    expect(order).toEqual([user1,titles[0],user2,titles[1],titles[2]]);
  }finally{release();}
});

it("checks revoked project access for both archived downloads and the legacy fallback",async()=>{
  const client={id:randomUUID(),label:"reader",online:true,access:{manage:false,projects:true}};
  const originalHome=fixture.directory;
  fixture.directory=path.join(originalHome,"file-download-host");
  mkdirSync(botRoot(),{recursive:true});
  try {
    await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
    const inputs=botInputs(),requestId=randomUUID(),id=randomUUID();
    inputs.accept({id:requestId,text:"send fixture",files:[],clientId:client.id});
    const {MiBoFileStore}=await import("./mibo-file-store");
    const stored=await new MiBoFileStore(path.join(botRoot(),"delivered-files")).receive({id,owner:requestId,name:"fixture.pdf"},(async function*(){yield Buffer.from("fixture");})());
    inputs.registerFile(stored);
    expect(await call("delivery-info",id,undefined,client.id)).toMatchObject({id,name:"fixture.pdf",size:7});
    client.access.projects=false;
    await expect(call("delivery-info",id,undefined,client.id)).rejects.toThrow("权限");
    await expect(call("open-delivery",id,undefined,client.id)).rejects.toThrow("权限");
    // An old ID must hit the same guard before any old path/base64 read.
    await expect(call("open-delivery",randomUUID(),undefined,client.id)).rejects.toThrow("权限");
  }finally{fixture.directory=originalHome;}
});

it("serves a paired chat-only client's private attachment without allowing host/project files or legacy receipts",async()=>{
  const {MiBoLink,rpcRequest}=await import("./mibo-link");
  const temp=mkdtempSync(path.join(tmpdir(),"em-private-delivery-")),previous=fixture.documents;
  const originalHome=fixture.directory; fixture.directory=path.join(temp,"host"); mkdirSync(fixture.directory);
  fixture.documents=path.join(temp,"Documents"); mkdirSync(fixture.documents);
  const gateway=new MiBoLink(temp,undefined,(method,args,id)=>call(method,args[0],undefined,id),async()=>({}),()=>{});
  const pairing=gateway.pair("Phone");
  const device={id:pairing.deviceId,label:"Phone",online:true,access:{manage:false,projects:false}};
  let paired=true, archived="",local="",file="",resultIssue:unknown;
  try {
    const url="http://127.0.0.1:"+await gateway.listen("127.0.0.1",0);
    await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>false,emit:()=>{},devices:{
      list:()=>paired?[device]:[],get:id=>paired&&id===device.id?device:undefined,
    }});
    const forbidden=path.join(fixture.documents,"existing.md");
    writeFileSync(forbidden,"not the model's file");
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
      session:{messages:[],async prompt(){
        try {
          const run=async(name:string,args:Record<string,unknown>)=>{
            const tool=customTools.find(t=>t.name===name)!;
            const res=await tool.execute(randomUUID(),args,undefined,undefined,{} as never);
            return JSON.parse((res.content[0] as {text:string}).text);
          };
          await expect(run("save_file",{action:"append",path:forbidden,content:"no"})).rejects.toThrow();
          await expect(run("send_file",{project:"project-a",path:"file.txt"})).rejects.toThrow("权限");
          const saved=await run("save_file",{action:"create",destination:"host",path:"notes/file.txt",content:"hi"});
          const changed=await run("save_file",{action:"append",destination:"host",path:"notes/file.txt",content:"!"});
          await expect(run("send_file",{fileId:saved.id})).rejects.toThrow("内容已变化");
          local=changed.id;file=changed.path;
          archived=(await run("send_file",{fileId:local})).id;
        } catch(error){resultIssue=error;}
      }},
    }));
    await rpcRequest(url,"/chat",pairing.credential,{method:"send",args:[{text:"把刚才的发我"}]});
    await vi.waitFor(()=>{if(resultIssue)throw resultIssue;expect(archived).toBeTruthy();});
    const rpc=(method:string,id:string)=>rpcRequest(url,"/chat",pairing.credential,{method,args:[id]});
    const download=()=>fetch(url+"/files/"+archived,{headers:{authorization:"Bearer "+pairing.credential}});
    expect(await rpc("delivery-info",archived)).toMatchObject({id:archived,size:3});
    const dl=await download(); expect(dl.status).toBe(200); expect(await dl.text()).toBe("hi!");
    expect(await rpc("open-delivery",local)).toMatchObject({base64:Buffer.from("hi!").toString("base64")});
    const db=botInputs(),owner=db.deliveredFile(local)!.owner;
    const legacy=db.saveFile(owner,1,forbidden,"create","not the model's file",()=>({identity:"old"}),()=>false);
    await expect(rpc("open-delivery",legacy.id)).rejects.toThrow("权限");
    writeFileSync(file,"changed");
    await expect(rpc("open-delivery",local)).rejects.toThrow("内容已变化");
    paired=false;
    expect((await download()).status).toBeGreaterThanOrEqual(400);
  } finally {await gateway.close();fixture.directory=originalHome;fixture.documents=previous;rmSync(temp,{recursive:true,force:true});}
});

it("routes a phone's remote project to the registered device and binds a follow-up stop to its actual send receipt",async()=>{
  const phone=randomUUID(), other=randomUUID(), win=randomUUID(), project=win+"/"+randomUUID();
  const direct="把 Windows 桌面上的 sample.txt 发到聊天";
  const denied="把 Windows 下载目录里的 sample.txt 发到聊天";
  const create=vi.fn(async(input:{projectId:string;operationId:string;title:string})=>({
    projectId:input.projectId,sessionId:input.operationId,title:input.title,
  }));
  const exportOrdinaryFile=vi.fn(async(deviceId:string,file:{location:string;relative:string},id:string,owner:string,signal?:AbortSignal)=>{
    expect(deviceId).toBe(win);
    if(file.location==="downloads")throw new Error("目标电脑未开启「读取本机文件」");
    const {MiBoFileStore}=await import("./mibo-file-store");
    return new MiBoFileStore(path.join(botRoot(),"delivered-files")).receive({id,owner,name:"sample.txt"},(async function*(){yield Buffer.from("x")})(),signal);
  });
  let directResult:unknown;
  const started="请在 Windows 项目新建会话，找 temp 里最小的文件";
  const stop=vi.fn(async()=>{}), guide=vi.fn(async()=>{});
  const later="另外一件事先不操作。", named="查文件那个旧任务补一句：先收集临时目录。", deniedNamed="把查文件那个执行停掉。", namedStop="把查文件那个较早开的任务停掉。";
  let run:string|undefined; let published:unknown; const errors=new Map<string,string>();
  const devices=[phone,other,win].map(id=>({id,label:id===phone?"Android phone":id===win?"Windows":"Other client",online:true,executionOnline:id===win}));
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const inputDir=fixture.directory; fixture.directory=path.join(inputDir,"remote-host");mkdirSync(botRoot(),{recursive:true});
  try {
    await startHost({projectHistory:{read:vi.fn()},stop,guide,receipt:async()=>({state:"running"}),exportOrdinaryFile,
      exportFile:async(task,relative,id,owner,signal)=>{
        expect(task.runId).toBe(run); expect(task.projectId).toBe(project);expect(relative).toBe("temp/tiny.txt");
        const {MiBoFileStore}=await import("./mibo-file-store");
        return new MiBoFileStore(path.join(botRoot(),"delivered-files")).receive({id,owner,name:"tiny.txt"},(async function*(){yield Buffer.from("x")})(),signal);
      },projectSessions:{
      create,
      send:async input=>{
        expect(input.projectId).toBe(project); expect(input.instruction).toBe(started);
        run=input.operationId;
        new MintBotHandoff(taskFile(),()=>{}).record({kind:"session",id:run,runId:run,revision:1,trackedSession:true,
          state:"running",title:"查文件",instruction:input.instruction,requestId:input.requestId,projectId:project,sessionId:input.sessionId});
        return {taskId:run,execution:1,state:"running",projectId:project,sessionId:input.sessionId,title:"查文件"};
      },
    }},undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
      devices:{list:()=>devices,get:id=>devices.find(d=>d.id===id),requestProjectAccess:vi.fn()}});
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async(text:string)=>{
      const invoke=(name:string,args:unknown)=>customTools.find(t=>t.name===name)!.execute(name,args,undefined,undefined,{} as never);
      if(text===direct) {
        expect(customTools.some(t=>t.name==="device_files")).toBe(false);
        const found=await invoke("send_file",{deviceId:win,path:"sample.txt",location:"desktop"});
        directResult=JSON.parse((found.content[0] as {text:string}).text);
      } else if(text===denied) {
        await expect(invoke("send_file",{deviceId:win,path:"sample.txt",location:"downloads"})).rejects.toThrow("读取本机文件");
        await expect(invoke("create_project_session",{projectId:project,instruction:text})).rejects.toThrow("本条用户消息中明确授权");
        await expect(invoke("create_project_session",{projectId:project,instruction:text,userAuthorization:started})).rejects.toThrow("本条用户消息中明确授权");
        errors.set("ordinary-file-fallback","blocked");
      } else if(text===started) {
        try { await invoke("dispatch_agent",{title:"查文件",instruction:text,project}); }
        catch(err){errors.set("dispatch",String(err));}
        const receipt=await invoke("create_project_session",{projectId:project,instruction:text,userAuthorization:started});
        const {taskId}=JSON.parse((receipt.content[0] as {text:string}).text);
        const result=await invoke("send_file",{taskId,path:"temp/tiny.txt"});
        published=JSON.parse((result.content[0] as {text:string}).text);
      } else if(text!==later) {
        const namedArgs=text===named||text===deniedNamed||text===namedStop?{runId:run,userAuthorization:text}:{};
        try {
          await invoke("update_task",{taskId:run,action:text===named?"note":"stop",
            ...(text===named?{text:"先收集临时目录。"}:{}),...namedArgs});
        }catch(err){errors.set(text,String(err));}
      }
    }}}));
    await call("send",{text:direct},undefined,phone);
    await vi.waitFor(()=>expect(directResult).toMatchObject({stored:true,name:"sample.txt",size:1}));
    await call("send",{text:denied},undefined,phone);
    await vi.waitFor(()=>expect(errors.get("ordinary-file-fallback")).toBe("blocked"));
    expect(exportOrdinaryFile).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
    await call("send",{text:started},undefined,phone);
    await vi.waitFor(()=>expect(published).toMatchObject({stored:true,name:"tiny.txt",size:1}));
    expect(create).toHaveBeenCalledOnce();
    expect(errors.get("dispatch")).toContain("查找、读取远程普通文件用 device_exec");
    await call("send",{text:"停止别台设备的执行"},undefined,other);
    await vi.waitFor(()=>expect(errors.get("停止别台设备的执行")).toContain("从对应会话"));
    expect(stop).not.toHaveBeenCalled();
    await call("send",{text:"算了，停下吧"},undefined,phone);
    await vi.waitFor(()=>expect(stop).toHaveBeenCalledWith(expect.objectContaining({runId:run,projectId:project})));
    await call("send",{text:later},undefined,phone);
    await call("send",{text:deniedNamed},undefined,other);
    await vi.waitFor(()=>expect(errors.get(deniedNamed)).toContain("自己任务"));
    expect(stop).toHaveBeenCalledTimes(1);
    await call("send",{text:named},undefined,phone);
    await vi.waitFor(()=>expect(guide).toHaveBeenCalledWith(expect.objectContaining({runId:run,projectId:project}),
      "先收集临时目录。","note",expect.any(String),1,expect.any(AbortSignal)));
    await call("send",{text:namedStop},undefined,phone);
    await vi.waitFor(()=>expect(stop).toHaveBeenCalledTimes(2));
  } finally {fixture.directory=inputDir;}
});

it.each(["检查 Windows 上的 Node 版本","帮我看看 Windows 的 node 是哪一版","再看看这台电脑的 npm 版本"])("routes paired shell directly without project handoff: %s",async question=>{
  const phone={id:randomUUID(),label:"Phone",online:true,executionOnline:false,access:{manage:false,projects:true}};
  const win={id:randomUUID(),label:"Windows PC",platform:"win32" as const,online:true,executionOnline:true};
  const devices=[phone,win];
  const receipt={platform:"win32",cwd:"D:/fixture",code:0,stdout:"v22.0",stderr:"",timedOut:false,truncated:false};
  const runCommand=vi.fn(async()=>receipt),create=vi.fn(),send=vi.fn();
  let error:unknown,done=false;
  const home=fixture.directory;
  fixture.directory=path.join(home,"command-"+randomUUID());mkdirSync(botRoot(),{recursive:true});
  try{
    await startHost({projectHistory:{read:vi.fn()},projectSessions:{create,send},runCommand},undefined,{
      hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
      devices:{list:()=>devices,get:id=>devices.find(d=>d.id===id)},
    });
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async(text:string)=>{
      if(text!==question)return;
      try {
        const tool=customTools.find(t=>t.name==="device_exec")!;
        const invoke=(args:object)=>tool.execute(randomUUID(),{deviceId:win.id,command:"node -v",...args},undefined,undefined,{} as never);
        await expect(invoke({deviceId:randomUUID()})).rejects.toThrow("未找到已配对");
        await expect(invoke({project:phone.id+"/wrong"})).rejects.toThrow("项目");
        await expect(invoke({cwd:"/"})).rejects.toThrow();
        const response=await invoke({});
        expect(JSON.parse((response.content[0] as {text:string}).text)).toEqual({...receipt,deviceId:win.id,device:win.label});
        phone.access.projects=false;
        await expect(invoke({})).rejects.toThrow("未获设备操作权限");
      }catch(e){error=e;}finally{done=true;}
    }}}));
    await call("send",{text:question},undefined,phone.id);
    await vi.waitFor(()=>{if(error)throw error;expect(done).toBe(true);});
    expect(runCommand).toHaveBeenCalledExactlyOnceWith(win.id,{command:"node -v",timeoutMs:60000,project:undefined},expect.any(AbortSignal));
    expect(create).not.toHaveBeenCalled();expect(send).not.toHaveBeenCalled();
  }finally{fixture.directory=home;}
});

it("reads paired Windows performance directly without starting or messaging a project session",async()=>{
  const phone={id:randomUUID(),label:"Phone",online:true,executionOnline:false,access:{manage:false,projects:true}};
  const win={id:randomUUID(),label:"Windows PC",platform:"win32" as const,online:true,executionOnline:true};
  const offline={...win,id:randomUUID(),online:false,executionOnline:false};
  const devices=[phone,win,offline];
  const snapshot={platform:"win32",cwd:"D:/fixture",code:0,stdout:"CPU 21%",stderr:"",timedOut:false,truncated:false};
  const readStatus=vi.fn(),runCommand=vi.fn(async()=>snapshot),create=vi.fn(),send=vi.fn();
  let result:unknown,error:unknown,done=false;
  const originalHome=fixture.directory,question="查下 Windows 的 CPU 内存";
  fixture.directory=path.join(originalHome,"device-status-host");mkdirSync(botRoot(),{recursive:true});
  try{
    await startHost({projectHistory:{read:vi.fn()},projectSessions:{create,send},readStatus,runCommand},undefined,{
      hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
      devices:{list:()=>devices,get:id=>devices.find(d=>d.id===id)},
    });
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async(text:string)=>{
      if(text!==question)return;
      try {
        expect(customTools.some(t=>t.name==="device_status")).toBe(false);
        const status=customTools.find(t=>t.name==="device_exec");
        expect(status).toBeDefined();
        if(!status)return;
        const invoke=(args:object)=>status.execute(randomUUID(),{command:"Get-CimInstance Win32_Processor",...args},undefined,undefined,{} as never);
        await expect(invoke({deviceId:offline.id})).rejects.toThrow("离线");
        await expect(invoke({deviceId:randomUUID()})).rejects.toThrow("未找到已配对");
        const response=await invoke({deviceId:win.id});
        result=JSON.parse((response.content[0] as {text:string}).text);
        runCommand.mockImplementationOnce(async()=>{phone.access.projects=false;return snapshot;});
        await expect(invoke({deviceId:win.id})).rejects.toThrow("未获设备操作权限");
        await expect(invoke({deviceId:win.id})).rejects.toThrow("未获设备操作权限");
      }catch(e){error=e;}finally{done=true;}
    }}}));
    await call("send",{text:question},undefined,phone.id);
    await vi.waitFor(()=>{if(error)throw error;expect(done).toBe(true);});
    expect(result).toEqual({...snapshot,deviceId:win.id,device:win.label});
    expect(readStatus).not.toHaveBeenCalled();expect(runCommand).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  }finally{fixture.directory=originalHome;}
});

it("makes retention guidance part of the normal MiBo prompt without pinning a casual answer",async()=>{
  const {conversationArtifactGuidance}=await import("./conversation-artifact-guidance");
  let prompt="";
  fixture.create.mockImplementation(async options=>({session:{messages:[],async prompt(){
    prompt=options.resourceLoader.systemPrompt;
  }}}));
  await call("send",{text:"晚上好"});
  await vi.waitFor(()=>expect(prompt).toContain(conversationArtifactGuidance));
  expect(prompt).toContain("只要求创建就留下空会话");
  expect(prompt).toContain("已提交、已排队还是提交失败");
  expect(botInputs().pinRefs()).toEqual([]);
  expect(botInputs().pinChecklists()).toEqual([]);
});

it.each([false,true])("stages autonomous research artifacts only on the published report (muted: %s)",async silent=>{
  const {conversationArtifactGuidance}=await import("./conversation-artifact-guidance");
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{}),id=randomUUID();
  const report="资料对照和待确认结论。",items=["核对兼容范围","确认上线窗口"];
  let reviewed=false;
  fixture.reviewSession.mockImplementation(async(options,finish:ToolDefinition)=>{
    expect(options.resourceLoader.systemPrompt).toContain(conversationArtifactGuidance);
    const tools=new Map<string,ToolDefinition>(options.customTools.map((t:ToolDefinition)=>[t.name,t]));
    const pin=tools.get("pin_chat_reply")!,check=tools.get("chat_confirmation_checklist")!;
    const messages:unknown[]=[],manager=SessionManager.inMemory(fixture.directory);
    return {session:{messages,sessionManager:manager,sendCustomMessage:async()=>{
      await expect(tools.get("dispatch_agent")!.execute("denied",{contextScope:"public",title:"Unauthorized",instruction:"Do not run"},undefined,undefined,{} as never)).rejects.toThrow();
      await expect(pin.execute("other",{ref:"some-old-reply"},undefined,undefined,{} as never)).rejects.toThrow("自己的最终回复");
      await expect(check.execute("old",{action:"remove",id:randomUUID()},undefined,undefined,{} as never)).rejects.toThrow("自己的最终回复");
      await pin.execute("retain",{},undefined,undefined,{} as never);
      await check.execute("review",{action:"create",items},undefined,undefined,{} as never);
      expect(botInputs().pinRefs()).toEqual([]);
      expect(botInputs().pinChecklists()).toEqual([]);
      const outcome="delivered";
      await finish.execute("finish",{outcome},undefined,undefined,{} as never);
      if(!silent){const m=fauxAssistantMessage(report);messages.push(m);manager.appendMessage(m);}
      reviewed=true;
    }}};
  });
  ledger.record({id,runId:id,agentId:id,kind:"research",revision:1,title:"专项调查",instruction:"核对兼容范围",state:"running",muted:silent});
  ledger.transition({runId:id,state:"result",result:"已核实资料。"},1);
  await call("refresh-tasks");
  if(silent){
    expect(reviewed).toBe(false);
    expect(botInputs().pinRefs()).toEqual([]);expect(botInputs().pinChecklists()).toEqual([]);
    expect(ledger.notices()).toHaveLength(0);
  } else {
    await vi.waitFor(()=>expect(reviewed).toBe(true));
    await vi.waitFor(()=>expect(botInputs().pinRefs()).toHaveLength(1));
    const notice=ledger.notices()[0]!;
    const ref=botGeneration()+":delivery/"+notice.id;
    expect(notice.text).toBe(report);
    expect(botInputs().pinRefs()).toEqual([ref]);
    expect(botInputs().pinChecklists()).toMatchObject([{ref,items:items.map(text=>({text,checked:false}))}]);
  }
});

it("requires current pairing to list dispatches or open a transcript, including after a remote read",async()=>{
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const paired=randomUUID(),stranger=randomUUID(),task=randomUUID(),project=randomUUID()+"/"+randomUUID(),session=randomUUID();
  const entry={id:paired,label:"PC",online:true};
  let allowed=true;
  const remote=vi.fn(async()=>{allowed=false;return [{role:"assistant" as const,text:"这项执行的私有回复"}];});
  await startHost({projectHistory:{read:vi.fn()},conversation:remote},undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
    enabled:()=>true,emit:()=>{},devices:{get:id=>allowed&&id===paired?entry:undefined,list:()=>allowed?[entry]:[],requestProjectAccess:vi.fn()}});
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  ledger.record({id:task,runId:task,revision:1,trackedSession:true,kind:"session",state:"result",projectId:project,sessionId:session,title:"执行",instruction:"查询文件"});
  const query={taskId:task,runId:task};
  await expect(call("tasks",undefined,undefined,stranger)).rejects.toThrow("配对");
  await expect(call("task-conversation",query,undefined,stranger)).rejects.toThrow("配对");
  await expect(call("task-conversation",{taskId:randomUUID(),runId:task},undefined,paired)).resolves.toEqual([]);
  expect(remote).not.toHaveBeenCalled();
  await expect(call("task-conversation",query,undefined,paired)).rejects.toThrow("配对");
  await expect(call("tasks",undefined,undefined,paired)).rejects.toThrow("配对");
});

it("returns two different XLSX results to a paired chat-only phone over the existing attachment and download routes",async()=>{
  const {MiBoLink,rpcRequest,miboSocket,watchMiBoDevice}=await import("./mibo-link");
  const {once}=await import("node:events");
  const {decodeMiBoUploads}=await import("./mintbot-attachments");
  const Excel=(await import("exceljs")).default;
  const source=new Excel.Workbook();
  source.addWorksheet("销售").addRows([["小组","状态","金额"],["乙","完成",5],["甲","待办",9],["乙","完成",2],["甲","完成",3]]);
  const data=Buffer.from(await source.xlsx.writeBuffer()).toString("base64");
  const gateway=new MiBoLink(fixture.directory,undefined,(method,args,id)=>
    method==="pet-throw-check"?Reflect.apply(fixture.handlers.get("mintbot:pet-throw-check")!,null,[{miboClientId:id},...args]):
    call(method,method==="add-attachments"?decodeMiBoUploads(args[0]):args[0],undefined,id),async()=>({}),()=>{});
  const pairing=gateway.pair("Phone");
  const device={id:pairing.deviceId,label:"Phone",online:true,access:{manage:false,projects:false}};
  const desktop=gateway.pair("Desktop","darwin");
  const manager={id:desktop.deviceId,label:"Desktop",online:true,access:{manage:true,projects:true}};
  let sender:ReturnType<typeof watchMiBoDevice>|undefined;
  let phone:ReturnType<typeof miboSocket>|undefined;
  let active=true;
  try {
    const url="http://127.0.0.1:"+await gateway.listen("127.0.0.1",0);
    await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>false,emit:()=>{},devices:{
      list:()=>active?[device,manager]:[],get:id=>!active?undefined:id===device.id?device:id===manager.id?manager:undefined,
    }});
    const rpc=(method:string,input:unknown)=>rpcRequest(url,"/chat",pairing.credential,{method,args:[input]});
    let lastId="";
    for(const scenario of [
      {text:"把完成的订单按小组汇总金额，发我 Excel",job:{filters:[{column:2,op:"eq",value:"完成"}],aggregate:{op:"sum",by:[1],column:3,label:"合计"}},expected:[["小组","合计"],["乙",7],["甲",3]]},
      {text:"挑出大于 3 的，按金额倒排，只留金额和小组",job:{filters:[{column:3,op:"gt",value:3}],sort:{column:3,descending:true},select:[3,1]},expected:[["金额","小组"],[9,"甲"],[5,"乙"]]},
    ]) {
      const [file]=await rpc("add-attachments",[{name:"示例.xlsx",type:"application/octet-stream",data}]) as {id:string}[];
      expect(file).not.toHaveProperty("workbook");
      const requestId=randomUUID();
      let error:unknown,id="";
      fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>({
        session:{messages:[],async prompt(text:string){
          try {
            expect(text).toContain(file.id);expect(text).not.toContain(data);
            const tool=customTools.find(t=>t.name==="office_workbook")!;
            expect(tool.parameters).toHaveProperty("properties.aggregate");
            const run=async (args:Record<string,unknown>)=>{
              const reply=await tool.execute(randomUUID(),args,undefined,undefined,{} as never);
              return JSON.parse((reply.content[0] as {text:string}).text);
            };
            const read=await run({action:"read",workbookId:file.id,limit:2});
            expect(read.rows).toEqual([["小组","状态","金额"],["乙","完成",5]]);
            if(lastId) expect((await run({action:"read",workbookId:lastId})).rows[1]).toEqual(["乙",7]);
            await expect(run({action:"read",workbookId:randomUUID()})).rejects.toThrow("本次上传");
            const args={action:"export",workbookId:file.id,name:"结果.xlsx",...scenario.job};
            const receipt=await run(args);
            expect(receipt).not.toHaveProperty("path");
            expect(await run(args)).toMatchObject({id:receipt.id,reused:true});
            id=receipt.id;
          } catch(e){error=e;}
        }},
      }));
      await rpc("send",{text:scenario.text,requestId,attachmentIds:[file.id]});
      await vi.waitFor(()=>{if(error)throw error;expect(id).toBeTruthy();},{timeout:10000});
      expect(botInputs().deliveredFiles(requestId,1)).toHaveLength(1);
      const page=await rpc("view",50) as MintBotView;
      expect(page.messages.flatMap(m=>m.files??[]).filter(f=>f.id===id)).toMatchObject([{path:"结果.xlsx"}]);
      expect(JSON.stringify(page)).not.toContain(data);
      expect(await rpc("delivery-info",id)).toMatchObject({name:"结果.xlsx",id});
      if(!lastId){
        sender=watchMiBoDevice({...desktop,url},async()=>{throw new Error("no work requested");});
        phone=miboSocket({...pairing,url},"/events?after=99999","desktop");
        await once(phone,"open");
        const subscriptionId=randomUUID();
        phone.send(JSON.stringify({channel:"mintbot:pet-throw-subscribe",value:{active:true,generation:page.generation,subscriptionId}}));
        phone.ping();await once(phone,"pong");
        await expect.poll(()=>sender?.online()).toBe(true);
        const messageRef=page.messages.find(m=>m.files?.some(f=>f.id===id))!.ref;
        const signal={id:randomUUID(),fileId:id,messageRef,generation:page.generation,instanceId:gateway.instanceId};
        const check=fixture.handlers.get("mintbot:pet-throw-check")!;
        const checkCard=(change:object)=>Reflect.apply(check,null,[{miboClientId:desktop.deviceId},{...signal,...change},device.id]);
        expect(await checkCard({messageRef:page.generation+":input/"+randomUUID()})).toBe(false);
        expect(await checkCard({generation:randomUUID()})).toBe(false);
        expect(await checkCard({fileId:randomUUID()})).toBe(false);
        const request={method:"pet-throw",args:[signal]};
        await expect(rpcRequest(url,"/chat",pairing.credential,request)).rejects.toThrow("管理桌面");
        const frames:unknown[]=[];
        phone.on("message",data=>frames.push(JSON.parse(data.toString())));
        await expect(rpcRequest(url,"/chat",desktop.credential,request)).resolves.toBe("queued");
        await expect(rpcRequest(url,"/chat",desktop.credential,request)).resolves.toBe("duplicate");
        await expect.poll(()=>frames).toEqual([{channel:"mintbot:pet-throw",value:{
          id:signal.id,fileId:id,generation:page.generation,instanceId:gateway.instanceId,subscriptionId}}]);
        expect((await rpc("view",50) as MintBotView).messages.flatMap(m=>m.files??[]).filter(f=>f.id===id)).toHaveLength(1);
      }
      const dl=await fetch(url+"/files/"+id,{headers:{authorization:"Bearer "+pairing.credential}});
      expect(dl.status).toBe(200);
      const out=new Excel.Workbook();await out.xlsx.load(await dl.arrayBuffer());
      expect(out.worksheets[0].getSheetValues().slice(1).map(row=>(row as unknown[]).slice(1))).toEqual(scenario.expected);
      lastId=id;
    }
    expect(sendMessage).not.toHaveBeenCalled();
    active=false;
    expect((await fetch(url+"/files/"+lastId,{headers:{authorization:"Bearer "+pairing.credential}})).status).toBeGreaterThanOrEqual(400);
  } finally {sender?.close();phone?.close();await gateway.close();}
},30000);

it.each(["live","typed","wrong-call","subscriber-only","revoked","ended","phone","phone-wrong-call","phone-stale-generation","phone-typed","phone-ended"])("scopes voice performance to the active device handoff: %s",async mode=>{
  const original=fixture.directory;
  const phone=mode.startsWith("phone");
  const client={id:randomUUID(),label:phone?"Phone":"Desktop",online:true,executionOnline:!phone&&mode!=="subscriber-only",access:{manage:!phone,projects:true}};
  const ticket={id:randomUUID(),persona:"free",protocol:2},sendPet=vi.fn(async()=>true);
  const id=randomUUID(),requestId=randomUUID(),text="打个招呼吧";
  const ipc=(name:string,input:unknown)=>call(name,input,undefined,client.id);
  fixture.directory=path.join(original,"voice-pet-host");
  mkdirSync(path.join(fixture.directory,"mintbot"),{recursive:true});
  try{
    await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
      enabled:()=>false,emit:()=>{},sendPet,devices:{list:()=>[client],get:key=>key===client.id?client:undefined}});
    const generation=botGeneration(),record={generation,id,completed:false,fragments:[]};
    await ipc("voice-alpha-history",{kind:"store",record});
    await ipc("voice-alpha-mode",{generation,id,event:"started"});
    if(mode!=="typed"&&mode!=="phone-typed")await ipc("voice-alpha-history",{kind:"store",record:{...record,mediaStarted:Date.now()-1000,
      fragments:[{id:"talk",role:"user",text,start:2,end:10}],handoffs:[{requestId,fragments:["talk"],delivery:"voice"}]}});
    const observed:boolean[]=[];
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],async prompt(){
      const tool=customTools.find(t=>t.name==="mibo_perform");
      if(mode==="revoked")client.access.manage=false;
      if(mode==="ended"||mode==="phone-ended")await ipc("voice-alpha-mode",{generation,id,event:"ended"});
      try{await tool?.execute("gesture",{steps:[{action:"wave"}]},undefined,undefined,{} as never);}
      finally{observed.push(!!tool);}
    }}}));
    const phoneTicket={...ticket,id:requestId,phone:{generation:mode==="phone-stale-generation"?randomUUID():generation,subscriptionId:randomUUID()}};
    await ipc("send",phone?{requestId,text,petTicket:phoneTicket,mobileVoicePetCallId:mode==="phone-wrong-call"?randomUUID():id}
      :{requestId,text,voicePetTicket:{callId:mode==="wrong-call"?randomUUID():id,ticket}});
    await vi.waitFor(()=>expect(observed).toEqual([["live","revoked","ended","phone","phone-ended"].includes(mode)]));
    if(mode==="live"||mode==="phone")expect(sendPet).toHaveBeenCalledExactlyOnceWith(client.id,{ticket:phone?phoneTicket:ticket,performance:{steps:[{action:"wave"}]}},expect.any(AbortSignal));
    else expect(sendPet).not.toHaveBeenCalled();
    await vi.waitFor(async()=>expect((await ipc("view",undefined) as MintBotView).busy).toBe(false));
  }finally{fixture.directory=original;}
});

it("offers mibo_perform only to an opted-in desktop chat turn and binds it to that device",async()=>{
  const original=fixture.directory;
  const client={id:randomUUID(),label:"Desktop",platform:"darwin" as const,online:true};
  const ticket={id:randomUUID(),persona:"cool"};
  const sendPet=vi.fn(async()=>true);
  const observed:{text:string;tool:boolean;prompt:string}[]=[];
  fixture.create.mockImplementation(async({customTools,resourceLoader}:{customTools:ToolDefinition[];resourceLoader:{turnPrompt:string}})=>({
    session:{messages:[],async prompt(text:string){
      const tool=customTools.find(t=>t.name==="mibo_perform");
      if(tool)await tool.execute("gesture",{steps:[{action:"look_away"},{action:"look_back"}]},undefined,undefined,{} as never);
      observed.push({text,tool:!!tool,prompt:resourceLoader.turnPrompt});
    }},
  }));
  fixture.directory=path.join(original,"pet-host");
  mkdirSync(path.join(fixture.directory,"mintbot"),{recursive:true});
  try{
    await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
      enabled:()=>false,emit:()=>{},sendPet,devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
    await call("send",{text:"先装没看见，再偷偷瞄我一眼",petTicket:ticket,clientId:randomUUID()},undefined,client.id);
    // The current avatar, not an untrusted persona hint on the ticket, owns the desktop stage.
    await vi.waitFor(()=>expect(observed[0]).toMatchObject({tool:true,prompt:expect.stringContaining("当前形象：maid")}));
    expect(observed[0]!.prompt).toContain("动作轻柔舒展");
    expect(observed[0]!.prompt).not.toContain("克制");
    expect(sendPet).toHaveBeenCalledWith(client.id,{ticket,performance:{steps:[{action:"look_away"},{action:"look_back"}]}},expect.any(AbortSignal));
    await call("send",{text:"今天去哪里"},undefined,client.id);
    await vi.waitFor(()=>expect(observed[1]).toMatchObject({tool:false}));
    expect(observed[1].prompt).not.toContain("桌宠已开启");
    await vi.waitFor(async()=>expect((await call("view",undefined,undefined,client.id) as MintBotView).busy).toBe(false));
  }finally{fixture.directory=original;}
});


it("exposes a direct chat performance on each capable turn, including a changed request",async()=>{
  const original=fixture.directory;
  const client={id:randomUUID(),label:"Desktop",platform:"darwin" as const,online:true};
  const sendPet=vi.fn(async()=>true);
  // Script the model's choices, not a text matcher. Exercise the real turn loader and MCP dispatch.
  const turns=[
    {text:"送我一枝玫瑰吧",action:"offer_rose"},
    {text:"想看你递过来一朵玫瑰",action:"offer_rose"},
    {text:"改成一整束好了",action:"offer_bouquet"},
    {text:"假装生气给我看看",action:"angry"},
  ];
  const observed:{text:string;prompt:string;description:string;accepted:unknown}[]=[];
  fixture.create.mockImplementation(async({customTools,resourceLoader}:{customTools:ToolDefinition[];resourceLoader:{turnPrompt:string}})=>({
    session:{messages:[],async prompt(text:string){
      const tool=customTools.find(t=>t.name==="mibo_perform")!;
      const result=await tool.execute("show",{steps:[{action:turns[observed.length].action}]},undefined,undefined,{} as never);
      observed.push({text,prompt:resourceLoader.turnPrompt,description:tool.description,accepted:result.details});
    }},
  }));
  fixture.directory=path.join(original,"pet-props-host");
  mkdirSync(botRoot(),{recursive:true});
  try{
    await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
      enabled:()=>false,emit:()=>{},sendPet,devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
    for(const [i,{text,action}] of turns.entries()){
      const ticket={id:randomUUID(),persona:"free",protocol:2,emotions:true,props:true};
      await call("send",{text,petTicket:ticket},undefined,client.id);
      await vi.waitFor(()=>expect(observed).toHaveLength(i+1));
      expect(observed[i]).toMatchObject({text:expect.stringContaining(text),prompt:expect.not.stringContaining("直接用 mibo_perform"),
        description:expect.stringContaining(action),accepted:{accepted:true}});
      expect(sendPet).toHaveBeenNthCalledWith(i+1,client.id,{ticket,performance:{steps:[{action}]}},expect.any(AbortSignal));
      await vi.waitFor(async()=>expect((await call("view",undefined,undefined,client.id) as MintBotView).busy).toBe(false));
    }
    expect(sendPet).toHaveBeenCalledTimes(turns.length);
  }finally{fixture.directory=original;}
});

it("discovers a local clip through an opted-in host turn and dispatches only its portable timeline",async()=>{
  const original=fixture.directory;
  const client={id:randomUUID(),label:"Desktop",platform:"darwin" as const,online:true,access:{manage:false,projects:true}};
  const ticket={id:randomUUID(),persona:"free",protocol:2};
  const sendPet=vi.fn(async()=>true);
  const steps=[{action:"wave",side:"right",durationMs:760,parallel:[{action:"blink",side:"left"}]}];
  let catalog="",receipt="";
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({
    session:{messages:[],async prompt(){
      const list=customTools.find(t=>t.name==="mibo_pet_capabilities")!;
      const perform=customTools.find(t=>t.name==="mibo_perform")!;
      catalog=JSON.stringify((await list.execute("list",{},undefined,undefined,{} as never)).content);
      const result=await perform.execute("action",{steps:[{action:"clip",clipId:"wink"}]},undefined,undefined,{} as never);
      receipt=JSON.stringify(result.content);
    }},
  }));
  fixture.directory=path.join(original,"pet-clip-host");
  mkdirSync(botRoot(),{recursive:true});
  writeFileSync(path.join(botRoot(),"mibo-pet-clips.json"),JSON.stringify({version:1,clips:[{id:"legacy",steps}]}));
  try{
    await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
      enabled:()=>false,emit:()=>{},sendPet,devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
    const pack={version:1,id:"demo",release:1,clips:[{id:"wink",steps}]};
    const change={kind:"install",revision:"empty",pack};
    await expect(call("pet-packs",change,undefined,client.id)).rejects.toThrow("管理设备");
    client.access.manage=true;
    expect(await call("pet-packs",change,undefined,client.id)).toMatchObject({active:[pack],legacy:["legacy"]});
    await call("send",{text:"做一下 wink",petTicket:ticket},undefined,client.id);
    await vi.waitFor(()=>expect(receipt).toContain("不代表播放完成"));
    expect(catalog).toContain("wink");
    expect(catalog).toContain("legacy");
    expect(sendPet).toHaveBeenCalledExactlyOnceWith(client.id,{ticket,performance:{steps}},expect.any(AbortSignal));
    await vi.waitFor(async()=>expect((await call("view",undefined,undefined,client.id) as MintBotView).busy).toBe(false));
  }finally{fixture.directory=original;}
});

it("routes device_exec and rejects silent save_file redirection using the authenticated computer, explicit selection and persisted topic",async()=>{
  const previous=fixture.directory, previousDocs=fixture.documents;
  fixture.directory=path.join(previous,"cloud-route");
  fixture.documents=path.join(fixture.directory,"Documents");
  mkdirSync(fixture.documents,{recursive:true});
  const mac={id:randomUUID(),label:"Mac",platform:"darwin" as const,online:true,executionOnline:true,writeDocuments:true};
  const win={...mac,id:randomUUID(),label:"PC",platform:"win32" as const};
  const phone={id:randomUUID(),label:"Phone",online:true,executionOnline:false};
  const devices=[mac,win,phone];
  const results=new Map<string,string>();
  const writeDocument=vi.fn(async(id:string,{content,name}:{content:string;name:string})=>({
    stored:true,name,size:Buffer.byteLength(content),sha256:createHash("sha256").update(content).digest("hex"),
  }));
  const runCommand=vi.fn(async(id:string)=>({platform:id===win.id?"win32":"darwin",cwd:"/fixture",code:0,stdout:"",stderr:"",timedOut:false,truncated:false}));
  const readDeviceText=vi.fn(async()=>({name:"Temp.txt",text:"first",truncated:true}));
  const topicId=randomUUID(), originId=randomUUID();
  try {
    await startHost({projectHistory:{read:vi.fn()},writeDocument,runCommand,readDeviceText},undefined,
      {hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},enabled:()=>true,emit:()=>{},
        devices:{list:()=>devices,get:id=>devices.find(d=>d.id===id)}});
    fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>({session:{messages:[],prompt:async(text:string)=>{
      const invoke=(name:string,args:object)=>customTools.find(t=>t.name===name)!.execute(randomUUID(),args,undefined,undefined,{} as never);
      try {
        await expect(invoke("save_file",{action:"create",path:"笔记.md",content:"示例"})).rejects.toThrow("device_exec");
        if(text==="读桌面第一行"){
          const readText={location:"desktop",relative:"Temp.txt",lines:1};
          const got=await invoke("device_exec",{deviceId:win.id,readText});
          expect(JSON.parse((got.content[0] as {text:string}).text)).toMatchObject({deviceId:win.id,operation:"readText",text:"first"});
          for(const extra of [{command:"echo example"},{cwd:"C:\\temp"},{project:"mixed"},{timeoutMs:1000}])
            await expect(invoke("device_exec",{deviceId:win.id,readText,...extra})).rejects.toThrow();
          results.set(text,win.id);return;
        }
        const saved=await invoke("device_exec",{command:"echo example",...(text==="存到 PC" ? {deviceId:win.id} : {})});
        results.set(text,JSON.parse((saved.content[0] as {text:string}).text).deviceId);
      } catch(error){results.set(text,String(error));}
    }}}));
    const send=async(text:string,id:string,more:object={})=>{
      const {generation,sequence}=await call("view",undefined,undefined,id) as MintBotView;
      await call("send",{text,clientId:phone.id,boundary:{generation,sequence,...more},...(text==="存到 PC"?{requestId:originId}:{})},undefined,id);
      await vi.waitFor(()=>expect(results.has(text)).toBe(true));
      return results.get(text);
    };
    expect(await send("保存一份笔记",mac.id)).toBe(mac.id);
    expect(await send("把会议记录写下来",win.id)).toBe(win.id);
    expect(await send("存到 PC",mac.id)).toBe(win.id);
    botInputs().topics.record(topicId,{id:randomUUID(),title:"测试记录"},[{kind:"request",ref:originId}]);
    expect(await send("接着刚才的工作",mac.id,{topicId})).toBe(win.id);
    expect(await send("引用原请求",mac.id,{replyToRef:botGeneration()+":input/"+originId})).toBe(win.id);
    const beforeRead=runCommand.mock.calls.length;
    expect(await send("读桌面第一行",mac.id)).toBe(win.id);
    expect(readDeviceText).toHaveBeenCalledExactlyOnceWith(win.id,{location:"desktop",relative:"Temp.txt",lines:1},expect.any(AbortSignal));
    expect(runCommand.mock.calls.length).toBe(beforeRead);
    win.executionOnline=false;
    expect(await send("保存补充",mac.id,{topicId})).toContain("离线");
    expect(await send("存到那台电脑",phone.id)).toContain("只有聊天连接");
    expect(writeDocument).not.toHaveBeenCalled();
    expect(readdirSync(fixture.documents)).toEqual([]);
    expect(sendMessage).not.toHaveBeenCalled();
  } finally {fixture.directory=previous;fixture.documents=previousDocs;}
});

it("offers MiBo image generation on the private turn and withdraws access independently of project tools", async () => {
  const client = { id: randomUUID(), label:"image test", online:true };
  const imageStore = {getSettings:()=>({nativeAi:{imageModel:{provider:"image",model:"image"}}})} as unknown as import("./store").Store;
  let available = true;
  const seen: ToolDefinition[][] = [];
  const prompts:string[]=[];
  fixture.create.mockImplementation(async ({ customTools,resourceLoader }: {customTools:ToolDefinition[];resourceLoader:{turnPrompt:string}}) => ({
    session:{messages:[], async prompt(){seen.push(customTools);prompts.push(resourceLoader.turnPrompt);}},
  }));
  const home=fixture.directory;
  fixture.directory=path.join(home,"image-host");
  mkdirSync(botRoot(),{recursive:true});
  try{
    await startHost(undefined,undefined,{hostRuntime:{hosting:"standalone",listenScope:"network",platform:"linux"},
      enabled:()=>false, emit:()=>{}, imageStore:()=>available?imageStore:undefined,
      devices:{list:()=>[client],get:id=>id===client.id?client:undefined}});
    await call("send",{text:"画一张夜景"},undefined,client.id);
    await vi.waitFor(()=>expect(seen).toHaveLength(1));
    expect(prompts[0]).not.toContain("generate_image");
    const tool=seen[0]!.find(t=>t.name==="generate_image")!;
    expect(tool.parameters).toHaveProperty("properties.reference_ids");
    expect(tool.parameters).not.toHaveProperty("properties.reference_paths");
    expect(seen[0]!.some(t=>t.name==="list_image_models")).toBe(true);
    available=false;
    await expect(tool.execute("late",{prompt:"夜景"},undefined,undefined,{} as never)).rejects.toThrow();
    await call("send",{text:"换成日出"},undefined,client.id);
    await vi.waitFor(()=>expect(seen).toHaveLength(2));
    expect(prompts[1]).not.toContain("generate_image");
    expect(seen[1]!.some(t=>t.name==="generate_image"||t.name==="list_image_models")).toBe(false);
  }finally{fixture.directory=home;}
});
