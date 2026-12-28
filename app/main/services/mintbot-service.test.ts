import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, afterEach, beforeEach, vi } from "vitest";
import type { MintBotView } from "../../shared/mintbot";
import type { ToolDefinition } from "./pi-sdk";
import { MintBotInputs } from "./mintbot-inputs";
import { decodeMintBotLedger } from "./mintbot-ledger-format";
import type { MintBotMainEvent, MintBotMainDisposition } from "./mintbot-handoff";
import { mintBotWakeText } from "./mintbot-event-journal";
import { ScheduledTasks, type RunScheduledChat } from "./schedule/service";
import { botConfiguration, botSessionFile, botTaskFile } from "./mintbot-generation";
import { registerAdmission } from "./mibo-tests/service-admission";
import { registerSchedules } from "./mibo-tests/service-schedules";
import { registerResearch } from "./mibo-tests/service-research";
import { registerSessions } from "./mibo-tests/service-sessions";
import { registerHandoffs } from "./mibo-tests/service-handoffs";
import { registerWorkers } from "./mibo-tests/service-workers";
import { registerProjectReads } from "./mibo-tests/service-project-reads";
import { registerFiles } from "./mibo-tests/service-files";
import { registerDevices } from "./mibo-tests/service-devices";
import { registerPerformance } from "./mibo-tests/service-performance";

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

const context = { fixture, call, botInputs, startHost, owner, botRoot, botGeneration, readTaskRows, scheduledFixture, sendMessage, busy, taskFile, createTestJournal };
export type ServiceFixture = typeof context;

describe("service/admission", () => registerAdmission(context));
describe("service/schedules", () => registerSchedules(context));
describe("service/research", () => registerResearch(context));
describe("service/sessions", () => registerSessions(context));
describe("service/handoffs", () => registerHandoffs(context));
describe("service/workers", () => registerWorkers(context));
describe("service/project-reads", () => registerProjectReads(context));
describe("service/files", () => registerFiles(context));
describe("service/devices", () => registerDevices(context));
describe("service/performance", () => registerPerformance(context));
