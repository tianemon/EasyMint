import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionTurnAttachment } from "./agent-service";
import type { ToolDefinition } from "./pi-sdk";
import { MintBotInputs } from "./mintbot-inputs";
import { memoryFile } from "./memory/markdown";
import { writeDocument } from "./memory/document-store";
type Register = typeof import("./mintbot-service").registerMintBot;

const fixture = {
  directory: "",
  extraProjects: [] as {id:string;name:string;path:string;exists:boolean}[],
  handlers: new Map<string, (event: { sender: { id: number }; senderFrame?: unknown }, input?: unknown) => Promise<unknown>>(),
  create: vi.fn(),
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
      id: 2, isDestroyed: () => false, send: vi.fn(), setWindowOpenHandler: vi.fn(),
    });
    isDestroyed = () => false;
    isFocused = () => fixture.focused;
    isMinimized = () => false;
    show = () => {};
    focus = () => {};
    loadURL = vi.fn();
    setTitle = vi.fn();
    static getAllWindows = () => [];
    static fromWebContents = (sender: { owner: unknown }) => sender.owner;
  }
  return { app: { once: vi.fn() }, BrowserWindow: Window, dialog: { showOpenDialog: (...args: unknown[]) => fixture.pick(...args) }, ipcMain: { handle: (name: string, handler: never) => fixture.handlers.set(name, handler) } };
});
vi.mock("../utils/paths", async (original) => ({ ...await original<typeof import("../utils/paths")>(), emHome: () => fixture.directory }));
vi.mock("./api-clients", () => ({ isToolEnabled: () => true }));
vi.mock("./app-event-bus", () => ({ appEventBus: { subscribe: (listener: () => void) => fixture.events.on("event", listener) } }));
vi.mock("./builtin-mcp", () => ({ createWebTools: async () => [{ name: "web_search" }] }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
vi.mock("./pi-init", () => ({ getActiveModel: vi.fn(async () => ({})), getModelRuntime: async () => ({ getAvailable: fixture.available, getProvider: (id: string) => ({name:id}) }) }));
vi.mock("./pi-session", () => ({ disposePiSession: async () => {} }));
vi.mock("./pi-extension-ui", () => ({ bindPiExtensionWindow: vi.fn() }));
vi.mock("./window-manager", () => ({ getWindowProjectId: () => "project-a" }));
vi.mock("./session-service", () => ({ getSessionInfo: async () => ({}), getSessionMessages: (...args: unknown[]) => fixture.history(...args) }));
vi.mock("./pi-sdk", () => ({
  createAgentSession: async (options: unknown) => {
    const result = await fixture.create(options);
    result.session.sessionManager ??= {};
    result.session.sessionManager.appendCustomEntry ??= vi.fn();
    result.session.sessionManager.getBranch ??= () => [];
    result.session.sendCustomMessage ??= vi.fn();
    result.session.bindExtensions ??= async () => {};
    return result;
  },
  getDefineToolFn: async () => (tool: ToolDefinition) => tool,
  getSessionManagerClass: async () => ({
    inMemory: SessionManager.inMemory,
    open: (...args: unknown[]) => ({ buildSessionProjection: () => ({ messages: [] }), ...fixture.open(...args) }),
    create: () => ({ setSessionFile: vi.fn(), buildSessionProjection: () => ({ messages: [] }) }),
  }),
  getPiTokenEstimator: async () => () => 1,
  getSettingsManagerClass: async () => ({ inMemory: vi.fn() }),
  getDefaultResourceLoaderClass: async () => class { reload = vi.fn(); },
}));

const owner = Object.assign(new EventEmitter(), {
  id: 1, isDestroyed: () => false,
  webContents: Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false }),
});
const call = async (name: string, input?: unknown, sender = { id: 2, owner }) => {
  const frame = {url:"http://localhost:5173/#/project/project-a"};
  return fixture.handlers.get("mintbot:" + name)!({sender:Object.assign({mainFrame:frame},sender),senderFrame:frame}, input);
};
const sendMessage = vi.fn(async (_project: string, _message: string, sessionId: string) => ({
  sessionId, chatId: "chat",
}));
const busy = vi.fn(() => ({ busy: false }));
const taskFile = () => path.join(fixture.directory, "mintbot", "tasks.json");

function writeTestConversation(directory:string,entries:object[]) {
  const timestamp=new Date().toISOString();
  const header={type:"session",version:3,id:"conversation",cwd:directory,timestamp};
  const rows=entries.map((entry,i)=>({id:"entry-"+i,parentId:i?"entry-"+(i-1):null,timestamp,...entry}));
  writeFileSync(path.join(directory,"conversation.jsonl"),[header,...rows].map(row=>JSON.stringify(row)).join("\n")+"\n");
}

beforeEach(async () => {
  fixture.extraProjects = [];
  fixture.focused = true;
  fixture.directory = mkdtempSync(path.join(tmpdir(), "mintbot-test-"));
  mkdirSync(path.dirname(taskFile()));
  fixture.create.mockReset();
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
async function startHost() {
  const { registerMintBot } = await import("./mintbot-service");
  const project = { id: "project-a", path: "/project-a", name: "Project A" };
  const requireSession = async () => ({
    project: { id: "project-a", path: "/project-a", name: "Project A" }, session: { title: "Test chat" },
  });
  registerMintBot({ getSettings: () => ({ chatThinkingLevel: fixture.globalThinking }), getDataDir: () => fixture.directory,
    getProjects: () => [project,...fixture.extraProjects] } as unknown as Parameters<Register>[0], { requireSession, getOpenProject: () => project, listProjectSessions: async () => [] } as unknown as Parameters<Register>[1],
    { list: () => [{...project,exists:true},...fixture.extraProjects], get: (id:string) => fixture.extraProjects.find(p=>p.id===id) ?? ({...project,exists:true}) } as unknown as Parameters<Register>[2],
    { sendMessage, getBusyState: busy, getChatStatus: () => "idle", findActiveChat: (id:string) => ({ session: { sessionId:"another-sdk-session", ...fixture.development.get(id) } }) } as unknown as Parameters<Register>[3], "http://test", "/preload");
  await call("open", "old-tab", { id: 1, owner });
}
afterEach(() => {
  fixture.events.removeAllListeners();
  owner.removeAllListeners();
  owner.webContents.removeAllListeners();
  rmSync(fixture.directory, { recursive: true, force: true });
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
        const args = {role:"builtin:web-research",project:"blue",title:"蓝杉项目验收",instruction:"查询蓝杉项目验收约定",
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
  const runs = () => JSON.parse(readFileSync(taskFile(),"utf8"));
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
  writeFileSync(path.join(path.dirname(taskFile()), "profile.json"), JSON.stringify({ thinking: "high", web: false }));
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
            await tool.execute("research", { role:"builtin:web-research", title: "Weather", instruction: "Check weather" }, undefined, undefined, {} as never);
          }
          if (input === "让当前会话继续检查") {
            const tool = customTools.find(item => item.name === "send_to_window_session")!;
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
  await vi.waitFor(() => expect(toolsSeen).toHaveLength(2));
  expect(fixture.create.mock.calls[0][0].thinkingLevel).toBe("off");
  expect(fixture.create.mock.calls[1][0].thinkingLevel).toBe(fixture.globalThinking);
  expect(toolsSeen[0]).toEqual(expect.arrayContaining(["dispatch_agent", "project_session_read"]));
  expect(toolsSeen[0]).not.toContain("send_to_window_session");
  expect(toolsSeen[0]).not.toContain("aab");
  expect(toolsSeen[0]).toContain("web_search");
  expect(toolsSeen[0]).not.toContain("refresh_tasks");
  await vi.waitFor(() => {
    expect(toolsSeen[1]).toEqual(["web_search", "save_report", "report_to_parent"]);
    const records = JSON.parse(readFileSync(path.join(fixture.directory, "mintbot", "tasks.json"), "utf8"));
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
  writeFileSync(path.join(path.dirname(taskFile()),"profile.json"),JSON.stringify({chatThinking,thinking:"high"}));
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
  const id = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id, kind: "research", state: "interrupted", instruction: "old", title: "Weather" }]));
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
        const tool = customTools.find(item => item.name === "send_to_window_session")!;
        await tool.execute("send", { instruction: "Continue", sessionId: "old-tab" }, undefined, undefined, {} as never);
      },
    },
  }));
  await call("send", { text: "继续用当前会话处理" });
  expect(launched).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(JSON.parse(readFileSync(taskFile(), "utf8"))[0]).toMatchObject({ state: "failed", error: "目标会话未能恢复。" }));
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
          const args = { role: "builtin:web-research", title: input, instruction: input, contextScope: "public" };
          const receipt = await dispatch.execute("dispatch", args, undefined, undefined, {} as never);
          if (receipt.content[0]?.type !== "text") throw new Error("Expected a routing receipt");
          const route = JSON.parse(receipt.content[0].text);
          if (input === "Saturday weather") original = route.id;
          else if (input === "Sunday weather") {
            expect(route.status).toBe("choose_session");
            expect(route.candidates).toHaveLength(1);
            if (input === "Sunday weather") expect(route.candidates[0].taskId).toBe(original);
            await dispatch.execute("choose", { ...args, ...(input === "Sunday weather"
              ? { reuseTaskId: original } : { newSessionReason: "different_topic" }) }, undefined, undefined, {} as never);
          }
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
  const rows = JSON.parse(readFileSync(taskFile(), "utf8"));
  expect(rows[0].agentId).toBe(rows[1].agentId);
  expect(rows[0].id).not.toBe(rows[1].id);
  expect(rows[2].agentId).not.toBe(rows[0].agentId);
  expect(rows[1].state).toBe("queued");
  release.get("Saturday weather")!();
  release.get("Music")!();
  await vi.waitFor(() => expect(entered).toContain("Sunday weather"));
  release.get("Sunday weather")!();
  await vi.waitFor(() => expect(JSON.parse(readFileSync(taskFile(), "utf8")).map((row: { state: string }) => row.state)).toEqual(["result", "result", "result"]));
});

it("restores a public research journal after a window change and isolates an independent verification", async () => {
  const oldPublic = randomUUID(), oldPrivate = randomUUID();
  const rows = [oldPublic, oldPrivate].map(id => ({
    id, runId: id, agentId: id, projectId: "other-project", kind: "research", revision: 1,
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
        const args = { role: "builtin:web-research", title: "周日风况", instruction: text, contextScope: "public" };
        if (!text.includes("独立")) {
          const append = customTools.find(t => t.name === "update_task")!;
          const closed = await append.execute("append", { taskId: oldPublic, execution: 1, action: "note", text }, undefined, undefined, {} as never);
          const status = closed.content[0];
          expect(status.type === "text" && JSON.parse(status.text)).toMatchObject({ status: "intake_closed", received: false, reuseTaskId: oldPublic });
          const selection = await tool.execute("inspect", args, undefined, undefined, {} as never);
          const content = selection.content[0];
          expect(content.type === "text" && JSON.parse(content.text).candidates.map((r: { taskId: string }) => r.taskId)).toEqual([oldPublic]);
          await expect(tool.execute("invalid", { ...args, reuseTaskId: oldPrivate }, undefined, undefined, {} as never)).rejects.toThrow("可用范围");
        }
        await tool.execute("continue", { ...args, reuseTaskId: oldPublic }, undefined, undefined, {} as never);
      }
      messages.push({ role: "assistant", stopReason: "stop", content: "fixture result" });
    } } };
  });
  await call("send", { text: "那周日上午风大吗" });
  await call("send", { text: "用另一份原始资料独立核对" });
  await vi.waitFor(() => {
    const recorded = JSON.parse(readFileSync(taskFile(), "utf8"));
    expect(recorded).toHaveLength(4);
    expect(recorded[2]).toMatchObject({ agentId: oldPublic, projectId: "project-a", state: "result" });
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
  const answer = (text: string, stopReason = "stop") => ({ type: "message", message: { role: "assistant", stopReason,
    content: [{ type: "thinking", thinking: "private" }, { type: "text", text }] } });
  writeTestConversation(botDir,[answer("process","toolUse"),answer("partial","aborted"),answer("conclusion")]);
  fixture.open.mockImplementation(() => ({ getBranch: () => [{ type: "custom", customType: "mintbot-run", data: id }, answer("first result"),
       { type: "custom", customType: "mintbot-run", data: next }, answer("different task")] }));
  await call("refresh-tasks");
  expect(await call("task-runs", id)).toMatchObject([{ result: "first result" }]);
  expect(await call("view")).toMatchObject({ messages: [{ role: "assistant", text: "conclusion" }] });
});

it("starts a fresh project session by default and will not accept a model-picked unrelated old chat", async () => {
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
    session: { messages: [], prompt: async (text: string) => {
      const tool = customTools.find(t => t.name === "send_to_window_session")!;
      await tool.execute("project", { title: "Code check", instruction: "Review code",
        ...(text === "新开一个会话处理项目任务" ? {} : { sessionId: "old-tab" }) }, undefined, undefined, {} as never);
    } },
  }));
  await call("send", { text: "新开一个会话处理项目任务" });
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  expect(sendMessage.mock.calls[0]?.[2]).toBeNull();
  await expect(call("send", { text: "开一个新会话，不要用当前会话" })).resolves.toBe("accepted");
  await vi.waitFor(async () => expect(await call("view")).toMatchObject({messages: expect.arrayContaining([expect.objectContaining({issue: expect.stringContaining("旧会话")})])}));
  expect(sendMessage).toHaveBeenCalledOnce();
});

it("binds a new EM session before send returns and queues work while the target is busy", async () => {
  const createdSession = randomUUID();
  let first = "";
  let accept!: () => void;
  sendMessage.mockImplementationOnce(async (...args) => {
    fixture.events.emit("event", { channel: "agent:chat-session", data: {
      tabId: (args as unknown[])[10], sessionId: createdSession,
    } });
    await new Promise<void>(resolve => { accept = resolve; });
    return { sessionId: createdSession, chatId: "one" };
  });
  const records = () => JSON.parse(readFileSync(taskFile(), "utf8"));
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => ({
    session: { messages: [], prompt: async (input: string) => {
      const tool = customTools.find(t => t.name === "send_to_window_session")!;
      const receipt = await tool.execute("project", { instruction: input, reuseTaskId: first || undefined },
        undefined, undefined, {} as never);
      if (!first && receipt.content[0]?.type === "text") first = JSON.parse(receipt.content[0].text).id;
    } },
  }));
  await call("send", { text: "新开一个会话处理 First job" });
  await vi.waitFor(() => expect(records()[0].sessionId).toBe(createdSession));
  busy.mockReturnValue({ busy: true });
  await call("send", { text: "发给原会话 Second job" });
  await vi.waitFor(() => expect(records()[1].state).toBe("queued"));
  accept();
  expect(sendMessage).toHaveBeenCalledTimes(1);
  // Cancel while the existing conversation is occupied. Its current run must continue.
  const queued = records()[1];
  await call("stop-task", { taskId: queued.id, runId: queued.runId });
  await vi.waitFor(() => expect(records()[1].state).toBe("stopped"));
  busy.mockReturnValue({ busy: false });
  await call("send", { text: "发给原会话 Third job" });
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  expect(sendMessage.mock.calls[1]?.[2]).toBe(createdSession);
});

it("honours a fresh-session request even if the model proposes a former research or project agent", async () => {
  const prior = { research: randomUUID(), session: randomUUID() };
  writeFileSync(taskFile(), JSON.stringify(Object.entries(prior).map(([kind, id]) => ({
    id, agentId: id, kind, state: "result", projectId: "project-a", title: "Previous", instruction: "Previous",
    ...(kind === "session" ? { sessionId: "previous-chat" } : {}),
  }))));
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const messages: unknown[] = [];
    return { session: { messages, sessionManager: { appendCustomEntry: vi.fn() }, prompt: async (text: string) => {
      const kind = text.includes("资料") ? "research" : "session";
      const tool = customTools.find(t => t.name === (kind === "research" ? "dispatch_agent" : "send_to_window_session"));
      if (tool) await tool.execute("dispatch", { ...(kind === "research" ? {role:"builtin:web-research"} : {}), reuseTaskId: prior[kind], title: "New", instruction: "New task" }, undefined, undefined, {} as never);
      messages.push({ role: "assistant", stopReason: "stop", content: "Done" });
    } } };
  });
  await call("send", { text: "新建会话调查资料" });
  await call("send", { text: "新开一个项目会话复核代码" });
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
  expect(sendMessage.mock.calls[0]?.[2]).toBeNull();
  const records = JSON.parse(readFileSync(taskFile(), "utf8"));
  expect(records.slice(2)).toHaveLength(2);
  for (const row of records.slice(2)) expect(Object.values(prior)).not.toContain(row.agentId);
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
  const directory = path.dirname(taskFile());
  const inputs = new MintBotInputs(directory);
  const ledger = new MintBotHandoff(taskFile(), () => {});
  expect(await call("unread")).toBe(0);

  function finishTask(text: string, muted = false) {
    const id = randomUUID();
    ledger.record({id,runId:id,kind:"research",revision:1,title:text,instruction:"查资料",state:"running",muted});
    ledger.transition({runId:id,result:text,state:"result"},1);
    ledger.publishPending();
  }
  const question = {type:"message",message:{role:"user",content:"提问"}};
  const reply = {type:"message",message:{role:"assistant",content:"已展示的答复",stopReason:"stop"}};
  writeTestConversation(directory,[question,reply]);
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
  const directory = path.dirname(taskFile());
  const inputs = new MintBotInputs(directory);
  const [completed, interrupted, queued] = [randomUUID(), randomUUID(), randomUUID()];
  for (const [id, text] of [[completed, "finished"], [interrupted, "unknown"]]) {
    inputs.accept({ id, text, files: [] });
    expect(inputs.claimNext()?.id).toBe(id);
  }
  inputs.accept({ id: queued, text: "unstarted", files: [{
    id: randomUUID(), fingerprint: "snapshot", name: "data.txt", text: "original file",
  }] });
  const content = [
    { type: "custom", customType: "mintbot-input", data: completed },
    { type: "message", timestamp: new Date().toISOString(), message: { role: "user", content: "finished" } },
    { type: "custom", customType: "mintbot-input-end", data: completed },
  ];
  writeTestConversation(directory,content);
  fixture.open.mockReturnValue({ getBranch: () => content });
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
  handoff.publishPending();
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
      const rest = await read({ noticeId: record.notices[0].noticeId, resultOffset: first.nextResultOffset });
      recovered = first.result + rest.result;
    } },
  }));
  await call("send", { text: "之前第一份调查的限制是什么？" });
  await vi.waitFor(() => expect(recovered).toBe(fullText));
});

it("accepts an unrelated single lookup with its natural reply in the first model request", async () => {
  const old = randomUUID();
  writeFileSync(taskFile(), JSON.stringify([{ id: old, agentId: old, runId: old, revision: 1, kind: "research",
    researchScope: "public", state: "result", title: "周末骑车", instruction: "核对风况", result: "风力很小" }]));
  const say = "我看看家庭共享对设备有什么要求。";
  const delivered = vi.fn();
  let terminated: boolean | undefined;
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const dispatch = customTools.find(t => t.name === "dispatch_agent");
    const messages: unknown[] = [];
    return { session: { messages, sendCustomMessage: delivered, prompt: async () => {
      if (dispatch) {
        const args = { role: "builtin:web-research", title: "家庭共享", instruction: "查家庭共享支持哪些设备", contextScope: "public",
          newSessionReason: "different_topic", replyOnAccept: say };
        messages.push({ role: "assistant", content: [{ type: "toolCall", id: "route", name: dispatch.name, arguments: args }] });
        const receipt = await dispatch.execute("route", args, undefined, undefined, {} as never);
        terminated = receipt.terminate;
        messages.push({ role: "toolResult", toolCallId: "route", isError: false, content: receipt.content });
      } else messages.push({ role: "assistant", stopReason: "stop", content: "支持两台设备。" });
    } } };
  });
  const id = randomUUID();
  await call("send", { requestId: id, text: "使用“家庭共享”有哪些条件？" });
  await vi.waitFor(() => expect(delivered).toHaveBeenCalledWith(expect.objectContaining({
    customType:"mintbot-ack", details:{requestId:id,text:say},
  }), { triggerTurn:false }));
  expect(terminated).toBe(true);
  expect(JSON.parse(readFileSync(taskFile(),"utf8"))).toHaveLength(2);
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
  const rows = () => JSON.parse(readFileSync(taskFile(), "utf8"));
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const dispatch = customTools.find(t => t.name === "dispatch_agent");
    const messages: unknown[] = [];
    return { session: { messages, prompt: async (text: string) => {
      let answer = "好。";
      if (dispatch && text === "早上的报价是多少") {
        await dispatch.execute("a", {role:"builtin:web-research",title:"报价",instruction:"查上午",contextScope:"public"}, undefined,undefined,{} as never);
      } else if (text === "说说别的") {
        otherStarted.resolve(); await releaseOther.promise;
      } else if (dispatch && text === "改查下午，上午的先别发，先不要联网") {
        const tool = customTools.find(t=>t.name==="update_task")!;
        await tool.execute("edit",{taskId:rows()[0].id,execution:1,scopeVersion:1,action:"scope",text:"查下午",disableWeb:true},undefined,undefined,{} as never);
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
    await call("send",{text:"改查下午，上午的先别发，先不要联网"});
    releaseFirst.resolve();
    await vi.waitFor(()=>expect(rows()[0].state).toBe("result"));
    releaseOther.resolve();
    await updated.promise;
    await vi.waitFor(async()=>expect((await call("view") as {messages:{text:string}[]}).messages.map(m=>m.text)).toContain("下午新价"));
    const texts = (await call("view") as {messages:{text:string}[]}).messages.map(m=>m.text);
    expect(texts).not.toContain("上午旧价");
    expect(rows()[1]).toMatchObject({id:rows()[0].id, agentId:rows()[0].agentId, revision:2, noWeb:true});
  } finally {releaseFirst.resolve(); releaseOther.resolve();}
});

it("keeps the date of a queued question when research starts on another day", async () => {
  const asked = new Date(2026, 11, 31, 23, 58);
  const id=randomUUID();
  const question="明天上午适合骑车吗？";
  const inputs=new MintBotInputs(path.dirname(taskFile()));
  const clock=vi.spyOn(Date,"now").mockReturnValue(asked.getTime());
  try { inputs.accept({id,text:question,files:[]}); } finally { clock.mockRestore(); }
  const seen: string[]=[];
  fixture.create.mockImplementation(async ({ customTools }: { customTools: ToolDefinition[] }) => {
    const dispatch=customTools.find(t=>t.name==="dispatch_agent");
    const messages:unknown[]=[];
    return {session:{messages,prompt:async(text:string)=>{
      if (dispatch) await dispatch.execute("time",{role:"builtin:web-research",title:"骑行风况",instruction:"核对明天上午的阵风",contextScope:"public"},undefined,undefined,{} as never);
      else seen.push(text);
      messages.push({role:"assistant",stopReason:"stop",content:"好了"});
    }}};
  });
  await startHost();
  await vi.waitFor(()=>expect(seen).toEqual([expect.stringContaining("明天 2027-01-01")]));
  expect(JSON.parse(readFileSync(taskFile(),"utf8"))[0]).toMatchObject({requestId:id,instruction:"核对明天上午的阵风",receivedDay:"2026-12-31"});
});

it("keeps a live investigation running through quoted stop instructions and an explicit quiet request", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const rejected: string[] = [];
  let lookedUp: string | undefined;
  const records = () => JSON.parse(readFileSync(taskFile(), "utf8"));
  fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
    const dispatch = customTools.find(t => t.name === "dispatch_agent");
    const manage = customTools.find(t => t.name === "update_task");
    const messages: unknown[] = [];
    return {session:{messages, prompt:async (text: string) => {
      if (!dispatch) await gate;
      else if (text === "看看风况") {
        await dispatch.execute("work", {role:"builtin:web-research",title:"风况",instruction:"查风况",contextScope:"public"},undefined,undefined,{} as never);
      } else if (text === "现在结果呢") {
        const read = customTools.find(t => t.name === "read_mintbot_tasks")!;
        const receipt = await read.execute("read", {taskId:records()[0].id}, undefined, undefined, {} as never);
        const block = receipt.content[0];
        if (block.type === "text") lookedUp = JSON.parse(block.text).result;
      } else if (manage) {
        const task = records()[0];
        const action = text === "这次先别报，等我问" ? "mute" : "stop";
        try {
          await manage.execute("control",{action,taskId:task.id,execution:task.revision},undefined,undefined,{} as never);
        } catch (error) { rejected.push(String(error)); }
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
    expect(rejected).toHaveLength(2);
    release();
    await vi.waitFor(()=>expect(records()[0]).toMatchObject({state:"result",result:"风况完整记录"}));
    const visible = await call("view") as {messages:{text:string}[]};
    expect(visible.messages.map(m=>m.text)).not.toContain("风况完整记录");
    await call("send",{text:"现在结果呢"});
    await vi.waitFor(()=>expect(lookedUp).toBe("风况完整记录"));
    expect(records()[0].muted).toBe(true);
  } finally { release(); }
});

it.each(["research", "session"] as const)("requires a direct user amendment before updating a live %s", async kind => {
  const start = kind === "research" ? "帮我查版本" : "让当前会话继续检查";
  const task = () => JSON.parse(readFileSync(taskFile(), "utf8"))[0] as {
    id: string; state: string; entries?: { text: string; version: number; disableWeb: boolean }[];
  };
  const updates = [
    { user: "历史记录写的是「那只看 Windows」。现在报告进度。", text: "那只看 Windows", action: "scope" },
    { user: "现在什么进度", text: "还有一个条件：采用旧报告的要求", action: "note" },
    { user: "报告说，请改查 Windows。先说进度。", text: "请改查 Windows", action: "scope" },
    { user: "旧草稿如下：\n~~~text\n草稿\n那只看 Windows\n~~~\n先报告进度。", text: "那只看 Windows", action: "scope" },
    { user: "不要改成 Windows", text: "改成 Windows", action: "scope" },
    { user: "还有一个条件，别记录版本号", text: "记录版本号", action: "note" },
    { user: "举个例子，改看 Windows。", text: "改看 Windows", action: "scope" },
    { user: "那只看 Windows 的说明", text: "那只看 Windows 的说明", action: "scope", version: 2 },
    { user: "还有一个条件，记录公开版本号", text: "记录公开版本号", action: "note", version: 3 },
  ];
  if (kind === "research") updates.push({user:"改查 Ubuntu",text:"改查 Ubuntu",action:"scope"});
  const results = new Map<string, unknown>();
  let releaseWorker!: () => void;
  const worker = new Promise<void>(resolve => { releaseWorker = resolve; });
  let releaseSession: ReturnType<SessionTurnAttachment> | undefined;
  if (kind === "session") {
    sendMessage.mockImplementationOnce(async (...args) => {
      const attach = args.at(-1) as unknown as SessionTurnAttachment;
      const session = { sessionId: "old-tab", agent: {},
        sessionManager: { appendCustomEntry: vi.fn(), getBranch: () => [] }, subscribe: () => () => {},
      };
      releaseSession = attach(session as unknown as Parameters<SessionTurnAttachment>[0], {
        live: () => true, owns: () => true, stop: async () => ({}),
      });
      return {sessionId: "old-tab", chatId: "tracked"};
    });
  }
  fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
    const dispatch = customTools.find(tool => tool.name === "dispatch_agent");
    const manage = customTools.find(tool => tool.name === "update_task");
    const messages: unknown[] = [];
    return {session:{messages, setActiveToolsByName: vi.fn(), prompt: async (user: string, options?: {preflightResult?: (value: string) => void}) => {
      if (!dispatch) {
        options?.preflightResult?.("started");
        await worker;
      } else if (user === start) {
        if (kind === "research") {
          await dispatch.execute("dispatch", {role:"builtin:web-research", title:"版本", instruction:"查版本", contextScope:"public"}, undefined, undefined, {} as never);
        } else {
          const send = customTools.find(tool => tool.name === "send_to_window_session")!;
          await send.execute("dispatch", {instruction:"检查版本", sessionId:"old-tab"}, undefined, undefined, {} as never);
        }
      } else {
        const update = updates.find(item => item.user === user)!;
        try {
          const result = await manage!.execute("edit", {taskId:task().id, execution:1, scopeVersion:task().entries?.at(-1)?.version ?? 1,
            action:update.action, text:update.text, disableWeb:user === "改查 Ubuntu"}, undefined, undefined, {} as never);
          results.set(user, JSON.parse((result.content[0] as {text:string}).text));
        } catch (error) { results.set(user, error); }
      }
      messages.push({role:"assistant", stopReason:"stop", content:"已记录。"});
    }}};
  });
  try {
    await call("send", {text:start});
    await vi.waitFor(() => expect(task().state).toBe("running"));
    for (const update of updates) {
      await call("send", {text:update.user});
      await vi.waitFor(() => expect(results.has(update.user)).toBe(true));
      if (update.version) expect(results.get(update.user)).toMatchObject({version:update.version, status:"pending"});
      else expect(results.get(update.user)).toMatchObject({message:"任务追加须来自用户本轮直接提出的补充或改口。"});
    }
    expect(task().entries?.map(({text, version, disableWeb}) => ({text, version, disableWeb}))).toEqual([
      {text:"那只看 Windows 的说明", version:2, disableWeb:false}, {text:"记录公开版本号", version:3, disableWeb:false},
    ]);
  } finally {
    releaseWorker();
    releaseSession?.(true);
    await vi.waitFor(() => expect(task().state).not.toBe("running"));
  }
});

it("carries the published report into the next model request without publishing a second chat message", async () => {
  const {MintBotHandoff} = await import("./mintbot-handoff");
  const ledger = new MintBotHandoff(taskFile(),()=>{});
  const id=randomUUID(), body="上次的授权测试尚未实测";
  ledger.record({id, runId:id, agentId:id, kind:"research", state:"running", revision:1, title:"旧测试", instruction:"检查", researchScope:"public"});
  ledger.transition({runId:id,state:"result",result:body},1);
  ledger.publishPending();
  const notes: string[] = [];
  fixture.create.mockImplementation(async()=>({
    session:{messages:[],sendCustomMessage:async(m:{content:string})=>{notes.push(m.content);},prompt:async()=>{}},
  }));
  await call("send",{text:"中午好"});
  await vi.waitFor(()=>expect(notes.length).toBe(1));
  expect(notes[0]).toContain("noticeId");
  expect(notes[0]).toContain(body);
  expect(ledger.notices()[0].text).toBe(body);
});

it("ignores retired profile settings without writing during a read, and preserves Bot thinking on a name-only save", async () => {
  const file = path.join(path.dirname(taskFile()), "profile.json");
  const original = JSON.stringify({ name: "Mint", thinking: "high", web: false, avatar: "existing-avatar" });
  writeFileSync(file, original);
  expect(await call("profile")).toEqual({ name: "Mint", style: "maid", chatThinking: "off" });
  expect(readFileSync(file, "utf8")).toBe(original);
  await call("save-profile", { name: "Mint", preferences: { model: null, chatThinking: "medium" } });
  // An older renderer may still send the retired fields.
  await call("save-profile", { name: "新名称", web: false, preferences: { thinking: "high" } });
  await call("save-profile", { name: "MintBot" });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ name: "MintBot", style: "maid", chatThinking: "medium" });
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
    return {session:{ messages, prompt: async () => {
      requests.push({provider:opts.model.provider,thinking:opts.thinkingLevel});
      if (dispatch) await dispatch.execute("ask",{role:"builtin:web-research",title:"查询天气",instruction:"查询近期天气"},undefined,undefined,{} as never);
      messages.push({role:"assistant",stopReason:"stop",content:[{type:"text",text:"本地验证完成"}]});
    }}};
  });
  await call("send",{text:"帮我查近期天气"});
  const runs = () => JSON.parse(readFileSync(taskFile(),"utf8"));
  await vi.waitFor(() => expect(runs()[0]?.state).toBe("result"));
  expect(requests).toEqual([{provider:"mibo",thinking:"off"},{provider:"development",thinking:"high"}]);
  expect(runs()[0].workerSettings).toEqual({model:{provider:"development",id:"same"},thinking:"high"});
  const first=runs()[0];
  await call("open",undefined,{id:1,owner});
  await call("task-input",{taskId:first.id,runId:first.runId,version:1,text:"继续补查天气",action:"continue",requestId:randomUUID()});
  await vi.waitFor(() => expect(requests[2]).toEqual({provider:"global",thinking:"medium"}));
});

it("opens background synthesis at the current global thinking level even with old and foreground overrides", async () => {
  const { MintBotHandoff } = await import("./mintbot-handoff");
  const { getActiveModel } = await import("./pi-init");
  const ledger = new MintBotHandoff(taskFile(), () => {});
  writeFileSync(path.join(path.dirname(taskFile()), "profile.json"), JSON.stringify({ thinking: "high", chatThinking: "off" }));
  vi.mocked(getActiveModel).mockResolvedValue({ reasoning: true, thinkingLevelMap: { medium: null } } as NonNullable<Awaited<ReturnType<typeof getActiveModel>>>);
  const prompt = vi.fn(async (_request:string) => {});
  const inputs = new MintBotInputs(path.dirname(taskFile()));
  const unrelated = randomUUID();
  inputs.accept({id:unrelated,text:"这是另一个私有项目的内容",files:[]});
  expect(inputs.claimNext()?.id).toBe(unrelated);
  inputs.finish(unrelated,"done");
  fixture.create.mockResolvedValue({ session: { messages: [{ role: "assistant", stopReason: "stop", content: "已汇总" }], prompt } });
  for (const [globalLevel, effective] of [["medium", "low"], ["off", "off"]]) {
    fixture.globalThinking = globalLevel;
    const id = randomUUID();
    ledger.record({ id, runId: id, revision: 1, kind: "research", title: "资料", state: "running", instruction: "查资料" });
    ledger.transition({ runId: id, state: "result", result: "证据" });
    const parent = ledger.waitFor([id], "results", "齐了再汇总", undefined, randomUUID());
    const index = fixture.create.mock.calls.length;
    await call("refresh-tasks");
    await vi.waitFor(() => expect(ledger.details(parent.id)[0].state).toBe("result"));
    expect(fixture.create.mock.calls[index][0].thinkingLevel).toBe(effective);
    const request=JSON.parse(prompt.mock.lastCall![0]);
    expect(Object.keys(request).sort()).toEqual(["evidence","instruction","tasks"]);
    expect(request).toMatchObject({instruction:"齐了再汇总",evidence:[{title:"资料",text:"证据"}]});
    expect(prompt.mock.lastCall![0]).not.toContain("另一个私有项目");
  }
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

it("dispatches the packaged materials role, records its actual tools and rejects unrelated or retired roles", async () => {
  const { callableTemplates, prepareTemplate } = await import("./agent-templates");
  const shipped = prepareTemplate(callableTemplates("mintbot","materials"),"builtin:web-research");
  const role = shipped.template!;
  const attempts: string[] = [];
  const records = () => JSON.parse(readFileSync(taskFile(), "utf8"));
  fixture.create.mockImplementation(async ({customTools}: {customTools: ToolDefinition[]}) => {
    const messages: unknown[] = [];
    return {session:{messages, getActiveToolNames:()=>customTools.map(t=>t.name), prompt: async (text: string) => {
      const dispatch=customTools.find(t=>t.name==="dispatch_agent");
      if (dispatch) {
        expect(customTools.map(t=>t.name)).not.toContain("create_agent_template");
        try { await dispatch.execute("fixture",{title:"版本",instruction:"sources",role:text==="错路由"?"mint-designer":text==="再查资料"?"retired-user-role":role.id,contextScope:"public"},undefined,undefined,{} as never); }
        catch(error){attempts.push(String(error));}
      }
      messages.push({role:"assistant",stopReason:"stop",content:"OK"});
    }}};
  });
  await call("send",{text:"查资料"});
  await vi.waitFor(()=>expect(records()[0].state).toBe("result"));
  expect(records()[0].preparedRole).toMatchObject({template:{id:role.id,revision:role.revision},prompt:shipped.prompt});
  const [detail]=await call("task-runs",records()[0].id) as Array<Record<string,unknown>>;
  expect(detail.executionRole).toMatchObject({id:role.id,profile:"web-research"});
  expect(detail).not.toHaveProperty("preparedRole");
  expect(detail.executionTools).toEqual(["web_search","save_report","report_to_parent"]);
  await call("send",{text:"错路由"});
  await vi.waitFor(()=>expect(attempts[0]).toContain("内置目录"));
  await call("send",{text:"再查资料"});
  await vi.waitFor(()=>expect(attempts[1]).toContain("内置目录"));
  expect(records()).toHaveLength(1);
});

it("carries a runtime offline restriction into an explicit reuseTaskId follow-up", async () => {
  const { MintBotHandoff }=await import("./mintbot-handoff");
  const { prepareTemplate, callableTemplates }=await import("./agent-templates");
  const ledger=new MintBotHandoff(taskFile(),()=>{}), id=randomUUID();
  const role=prepareTemplate(callableTemplates("mintbot","materials"),"builtin:web-research");
  ledger.record({id,runId:id,agentId:id,revision:1,kind:"research",title:"release",instruction:"v1",state:"running",researchScope:"public",preparedRole:role});
  ledger.append(id,1,"amend","只用给定材料","scope",true,undefined,1);
  ledger.report(id,2,"terminal","final","first");ledger.transition({runId:id,state:"result",result:"first"},2);
  let childTools:string[]|undefined;
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
    const dispatch=customTools.find(t=>t.name==="dispatch_agent");
    const messages:unknown[]=[];
    return {session:{messages,setActiveToolsByName:vi.fn(),prompt:async()=>{
      if(dispatch)await dispatch.execute("follow",{role:"builtin:web-research",title:"release",instruction:"再核对已有材料",reuseTaskId:id,contextScope:"public"},undefined,undefined,{} as never);
      else childTools=customTools.map(t=>t.name);
      messages.push({role:"assistant",stopReason:"stop",content:"result"});
    }}};
  });
  await call("send",{text:"接着核对刚才的资料"});await vi.waitFor(()=>expect(childTools).toEqual(["save_report","report_to_parent"]));
  const next=ledger.all().find(row=>row.id!==id)!;
  expect(next.agentId).toBe(id);expect(ledger.scope(next.runId).web).toBe(false);
});

it("finishes all requested dispatches before silently accepting the final action", async () => {
  const accepted: unknown[] = [];
  const delivered = vi.fn();
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
    const dispatch=customTools.find(tool=>tool.name==="dispatch_agent"), messages:unknown[]=[];
    return {session:{messages, sendCustomMessage:delivered, prompt:async () => {
      if (!dispatch) {
        messages.push({role:"assistant",stopReason:"stop",content:"已核对。"});
        return;
      }
      for (const [i,title] of ["甲资料","乙资料"].entries()) {
        const id=randomUUID();
        const args={role:"builtin:web-research",title,instruction:title,contextScope:"public",newSessionReason:"different_topic",
          ...(i===1 ? {replyOnAccept:""} : {})};
        messages.push({role:"assistant",content:[{type:"toolCall",id,name:dispatch.name,arguments:args}]});
        const result=await dispatch.execute(id,args,undefined,undefined,{} as never);
        accepted.push(result.terminate ?? false);
        messages.push({role:"toolResult",toolCallId:id,isError:false,content:result.content});
        if (result.terminate) break;
      }
    }}};
  });
  await call("send",{text:"分别查甲资料和乙资料，只要最终结果。"});
  await vi.waitFor(()=>expect(accepted).toEqual([false,true]));
  await vi.waitFor(()=>expect(JSON.parse(readFileSync(taskFile(),"utf8")).map((r:{state:string})=>r.state)).toEqual(["result","result"]));
  expect(delivered.mock.calls.filter(([message])=>message.customType==="mintbot-ack")).toEqual([]);
});

it("recovers a pre-template continuation with its original web-only ceiling", async () => {
  const id=randomUUID(), first=randomUUID(), next=randomUUID();
  const row={id,agentId:id,kind:"research",title:"旧调查",instruction:"核对已交接的资料",projectId:"project-a",researchScope:"project"};
  writeFileSync(taskFile(),JSON.stringify([
    {...row,revision:1,runId:first,state:"result",result:"old"},
    {...row,revision:2,runId:next,state:"queued",pendingContinuation:true,noWeb:true,deliveries:[]},
  ]));
  let tools: string[] | undefined;
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
    tools=customTools.map(tool=>tool.name);
    return {session:{messages:[{role:"assistant",stopReason:"stop",content:"核对完毕"}],prompt:async()=>{},setActiveToolsByName:vi.fn()}};
  });
  await call("refresh-tasks");
  await vi.waitFor(()=>expect(tools).toEqual(["report_to_parent"]));
  const stored=JSON.parse(readFileSync(taskFile(),"utf8")).find((r:{runId:string})=>r.runId===next);
  expect(stored.preparedRole).toMatchObject({profile:"web-research",disableWeb:true});
});

it("delivers a local project report to the original Bot chat using the research role's actual file tools", async () => {
  const directory = mkdtempSync(path.join(tmpdir(),"em-bound-research-"));
  fixture.extraProjects.push({id:"bound-project",name:"蓝杉",path:directory,exists:true});
  writeFileSync(path.join(directory,"source.txt"),"only-in-the-bound-project");
  const text = "在蓝杉项目里核对本机资料，保存到 report.md，做完再告诉我。";
  try {
    fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]}) => {
      const tools = new Map(customTools.map(tool=>[tool.name,tool]));
      const messages:unknown[] = [];
      return {session:{messages,prompt:async () => {
        const dispatch=tools.get("dispatch_agent");
        if (dispatch) {
          const args={role:"builtin:web-research",title:"核对资料",instruction:"核对文件并留档",reportPath:"report.md",replyOnAccept:""};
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
    const [record] = JSON.parse(readFileSync(taskFile(),"utf8"));
    expect(record).toMatchObject({kind:"research",projectId:"bound-project",researchScope:"project",state:"result",requiresReport:true});
  } finally { rmSync(directory,{recursive:true,force:true}); }
});

it("arbitrates task-page and main-window scope changes and continues the same finished task only once", async()=>{
  const text="对照两份材料核对天气";
  let workerReady: (()=>void)|undefined, taskId="", fromMain:ToolDefinition|undefined;
  fixture.create.mockImplementation(async({customTools}:{customTools:ToolDefinition[]})=>{
    const dispatch=customTools.find(t=>t.name==="dispatch_agent");
    const messages:unknown[]=[];
    return {session:{messages,setActiveToolsByName:vi.fn(),prompt:async(input:string)=>{
      if(dispatch && input===text){
        const result=await dispatch.execute("dispatch",{role:"builtin:web-research",title:"weather",instruction:"check sources"},undefined,undefined,{} as never);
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
  const {MintBotHandoff}=await import("./mintbot-handoff");
  expect(new MintBotHandoff(taskFile(),()=>{}).scope(first.runId).web).toBe(true);
  await expect(fromMain!.execute("other",{taskId,execution:1,scopeVersion:1,text:"other scope",action:"scope"},undefined,undefined,{} as never)).rejects.toThrow("范围");
  expect(await call("task-input",input)).toMatchObject({version:2}); // lost IPC reply
  workerReady!();
  await vi.waitFor(async()=>expect(await call("task-runs",taskId)).toMatchObject([{state:"result",revision:2},{state:"attention",revision:1}]));
  const [resumed] = await call("task-runs",taskId) as {runId:string}[];
  expect(await call("task-input",input)).toMatchObject({version:2,status:"unused"});
  const next={...input,runId:resumed.runId,version:1,text:"follow up",action:"continue",requestId:randomUUID()};
  const receipt=await call("task-input",next) as {version:number;runId:string};
  expect(receipt.version).toBe(3);expect(receipt.runId).not.toBe(resumed.runId);
  expect(await call("task-input",next)).toEqual(receipt);
  await vi.waitFor(async()=>expect(await call("task-runs",taskId)).toMatchObject([{id:taskId,runId:receipt.runId,state:"result"},{runId:resumed.runId},{runId:first.runId}]));
});

it.each(["chat","task page"] as const)("passes the user's follow-up through from the %s with the existing tools", async entry => {
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const {callableTemplates,prepareTemplate}=await import("./agent-templates");
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  const taskId=randomUUID();
  const role=prepareTemplate(callableTemplates("mintbot","materials"),"builtin:web-research");
  ledger.record({id:taskId,runId:taskId,agentId:taskId,revision:1,kind:"research",state:"running",title:"资料核对",
    instruction:"核对第一份资料",researchScope:"public",preparedRole:role});
  ledger.transition({runId:taskId,state:"result",result:"旧版结果"},1);
  const user="请继续原来的资料核对，只用已有资料。";
  let foreground: string[] | undefined, worker: string[] | undefined;
  let workerPrompt: string | undefined;
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
    const update=customTools.find(tool=>tool.name==="update_task");
    if(update)foreground=customTools.map(tool=>tool.name);
    else worker=customTools.map(tool=>tool.name);
    return {session:{messages:[{role:"assistant",content:"已核对",stopReason:"stop"}],setActiveToolsByName:vi.fn(),prompt:async(input:string)=>{
      if(update)await update.execute("continue",{taskId,action:"continue",execution:1,scopeVersion:1,text:user},undefined,undefined,{} as never);
      else workerPrompt=input;
    }}};
  });
  if(entry==="chat")await call("send",{text:user});
  else await call("task-input",{taskId,runId:taskId,version:1,action:"continue",text:user,requestId:randomUUID()});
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
  ledger.record({id:taskId,runId:taskId,agentId:taskId,revision:1,kind:"work",state:"running",title:"原任务",instruction:"核对版本",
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
          await manage.execute("continue",{action:"continue",taskId,execution:1,scopeVersion:1,text:user},undefined,undefined,{} as never);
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
  expect(await call("task-runs",id)).toMatchObject([{result:"answer"}]);
});

it("carries the original project scope when read_mintbot_tasks retrieves a superseded notice",async()=>{
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{}),id=randomUUID();
  const original={id,runId:id,agentId:id,revision:1,kind:"research" as const,title:"旧项目资料",instruction:"核对资料",state:"running" as const,
    researchScope:"project" as const,projectId:"original-project"};
  ledger.record(original);ledger.transition({...original,state:"result",result:"ORIGINAL_PROJECT_EVIDENCE"},1);
  expect(ledger.publishPending()).toBe(1);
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
        expect(receipt.details).toMatchObject({mintbotTaskRead:{generation:"initial",refs:[{id,runId:id,version:1}],projects:["original-project"]}});
        observed=JSON.parse((receipt.content[0] as {text:string}).text).result;
        await dispatch.execute("follow",{role:"builtin:web-research",title:"核对新来源",instruction:"按原报告核对一个新来源",
          contextScope:"public",newSessionReason:"different_topic"},undefined,undefined,{} as never);
      }
      messages.push({role:"assistant",content:"工作已完成",stopReason:"stop"});
    }}};
  });
  // A newer visible notice is selected by default. The explicit read must retain the older source.
  const other=randomUUID();
  ledger.record({...original,id:other,runId:other,agentId:other,projectId:undefined,researchScope:"public",title:"新来源"});
  ledger.transition({runId:other,state:"result",result:"NEWER_PUBLIC_REPORT"},1);
  ledger.publishPending();
  await call("send",{text:"请读这份旧结论并核对另一个来源",boundary:{generation:"initial",sequence:2}});
  await vi.waitFor(()=>expect(ledger.all().filter(row=>row.id!==id && row.id!==other)).toMatchObject([{state:"result",researchScope:"project",projectId:"original-project"}]));
  expect(observed).toBe("ORIGINAL_PROJECT_EVIDENCE");
});

it("retains a project read across real journal rounds and still permits a user-worded public question and same-project reuse",async()=>{
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{}),dir=path.dirname(taskFile());
  const sessionFile=path.join(dir,"conversation.jsonl");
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
          const result=await dispatch.execute("dispatch",{role:"builtin:web-research",contextScope:resumeProject?"project":"public",
            title:publicQuestion?"蒸汽机历史":resumeProject?"原来的资料":"后续核对",instruction:publicQuestion||resumeProject?input:`核对 ${privateText}`,
            ...(reuseTaskId?{reuseTaskId}:{newSessionReason:"different_topic"})},undefined,undefined,{} as never);
          const id=JSON.parse((result.content[0] as {text:string}).text).id;
          if(resumeProject)resumedTask=id;else if(input===publicFollowUp)reusedPublicTask=id;else if(publicQuestion)publicTask=id;else previousTask=id;
        }
        journal.appendMessage(fauxAssistantMessage("收到"));
      }
      messages.push({role:"assistant",content:"已完成",stopReason:"stop"});
    }}};
  });
  const send=async(text:string)=>{
    await call("send",{text,boundary:{generation:"initial",sequence:0}});
    await vi.waitFor(()=>expect(new MintBotInputs(dir).pending()).toBe(false));
  };
  await send(readText);
  expect(journal.getBranch().some(entry=>entry.type==="message"&&entry.message.role==="toolResult")).toBe(true);
  const anchor=journal.appendMessage({role:"user",content:"保留最近一问",timestamp:Date.now()});
  journal.appendCompaction("压缩摘要保留了原会话证据",anchor,100);
  journal=SessionManager.open(sessionFile,dir);
  expect(JSON.stringify(journal.buildSessionProjection().messages)).not.toContain(privateText);
  await send(derivedText);
  await vi.waitFor(()=>expect(ledger.all().find(row=>row.id===previousTask)).toMatchObject({researchScope:"project",projectId:"project-a",state:"result"}));
  expect(observed).toMatchObject([{mintbotTaskRead:{generation:"initial",local:true,projects:["project-a"]}}]);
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
    ledger.publishPending();
  }
  const [csv,pdf] = ledger.notices();
  await expect(call("send",{text:"第二点？",boundary:{generation:"initial",sequence:1,replyToNotice:pdf.id}})).rejects.toThrow("引用");
  const requestId=randomUUID();
  fixture.create.mockImplementation(async()=>({session:{messages:[],prompt:async()=>{}}}));
  const input={text:"第二点？",requestId,boundary:{generation:"initial",sequence:2,replyToNotice:csv.id}};
  expect(await call("send",input)).toBe("accepted");
  expect(await call("send",input)).toBe("accepted");
  expect((await call("view") as {messages:{text:string;noticeId?:string}[]}).messages.filter(row=>row.text==="CSV"))
    .toMatchObject([{noticeId:csv.id}]);
});

it("delivers the agent's complete rendition through the existing notice and keeps it in the conversation after restarting", async () => {
  const {MintBotHandoff}=await import("./mintbot-handoff");
  const ledger=new MintBotHandoff(taskFile(),()=>{});
  const id=randomUUID(), requestId=randomUUID();
  const result="CSV 已读回，含 3 行。", wording="我重新打开了 CSV，里头有 3 行。";
  let delivered=false;
  fixture.create.mockImplementation(async ({customTools}:{customTools:ToolDefinition[]})=>{
    const read=customTools.find(tool=>tool.name==="read_mintbot_tasks")!;
    const messages:unknown[]=[];
    return {session:{messages,sessionManager:{appendCustomEntry:vi.fn()},prompt:async()=>{
      ledger.record({id,runId:id,revision:1,kind:"research",title:"CSV",instruction:"读回",state:"running"});
      ledger.transition({runId:id,state:"result",result},1);
      await read.execute("lookup",{taskId:id},undefined,undefined,{} as never);
      const args={taskId:id,presentFinal:{runId:id,version:1,text:wording}};
      messages.push({role:"assistant",content:[{type:"toolCall",id:"deliver",name:read.name,arguments:args}]});
      const receipt=await read.execute("deliver",args,undefined,undefined,{} as never);
      delivered=!!receipt.terminate;
      messages.push({role:"toolResult",toolCallId:"deliver",toolName:read.name,isError:false,content:receipt.content});
    }}};
  });
  await call("send",{text:"CSV 查到什么了？",requestId});
  await vi.waitFor(()=>expect(ledger.notices().map(notice=>notice.text)).toEqual([wording]));
  expect(delivered).toBe(true);
  await startHost();
  expect((await call("view") as {messages:{text:string}[]}).messages.map(message=>message.text)).toEqual(["CSV 查到什么了？",wording]);
  expect(ledger.details(id)[0].result).toBe(result);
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
