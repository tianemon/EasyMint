import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BrowserWindow, dialog, ipcMain, nativeImage, shell } from "electron";
import { z } from "zod";
import type { MintBotDestination, MintBotMessage, MintBotProfile } from "../../shared/mintbot";
import { emHome } from "../utils/paths";
import type { AgentService } from "./agent-service";
import { isToolEnabled } from "./api-clients";
import { appEventBus } from "./app-event-bus";
import { createProductTools } from "./builtin-mcp";
import { broadcast } from "./ipc-broadcast";
import { mintbot, mintbotResearchPrompt } from "./mintbot";
import { getActiveModel, getModelRuntime } from "./pi-init";
import { disposePiSession } from "./pi-session";
import { createAgentSession, getDefaultResourceLoaderClass, getDefineToolFn, getSessionManagerClass, getSettingsManagerClass, type ToolDefinition } from "./pi-sdk";
import { bindPiExtensionWindow } from "./pi-extension-ui";
import { getWindowProjectId } from "./window-manager";
import { getSessionInfo, getSessionMessages } from "./session-service";
import type { SessionCoordinator } from "./session-coordinator";
import type { ProjectService } from "./project-service";
import type { Store } from "./store";

interface Source {
  window: BrowserWindow;
  projectId: string;
  sessionId?: string;
}

interface TaskRecord {
  id: string;
  title: string;
  instruction: string;
  result?: string;
}

interface SessionTask extends TaskRecord {
  kind?: "session";
  projectId: string;
  sessionId: string;
  state: "recorded" | "submitted" | "received" | "uncertain" | "result";
}

interface ResearchTask extends TaskRecord {
  kind: "research";
  state: "recorded" | "running" | "result" | "failed" | "interrupted";
  error?: string;
}

type TaskReceipt = SessionTask | ResearchTask;

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(block => block?.type === "text" && typeof block.text === "string")
    .map(block => block.text).join("\n");
}

function writeJson(file: string, value: unknown): void {
  const temporary = file + ".tmp";
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  renameSync(temporary, file);
}

function readJson<T>(file: string, fallback: T): T {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as T : fallback;
}

function toolResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} };
}

const sessionIdField = { type: "string", description: "目标会话 ID。省略时使用本轮选中的会话。" } as const;
const emptyParameters = { type: "object", properties: {} } as const;
const taskMessage = (task: TaskReceipt) => `[MintBot · ${task.id}]\n${task.instruction}`;

export function registerMintBot(
  store: Store,
  coordinator: SessionCoordinator,
  projects: ProjectService,
  agents: AgentService,
  rendererUrl: string,
  preload: string,
): void {
  const directory = path.join(emHome(), mintbot.id);
  const sessionFile = path.join(directory, "conversation.jsonl");
  const profileFile = path.join(directory, "profile.json");
  const taskFile = path.join(directory, "tasks.json");
  let source: Source | undefined;
  let botWindow: BrowserWindow | undefined;
  let busy = false;
  let draft = "";
  const runningResearch = new Set<string>();
  let releaseSourceListeners: (() => void) | undefined;

  const profile = (): MintBotProfile => ({ ...mintbot.defaults, ...readJson(profileFile, {}) });
  const tasks = () => readJson<TaskReceipt[]>(taskFile, []);
  function saveTask(task: TaskReceipt): void {
    writeJson(taskFile, [...tasks().filter(item => item.id !== task.id), task]);
  }

  function notify(profileChanged = false): void {
    const windows = profileChanged ? BrowserWindow.getAllWindows() : botWindow ? [botWindow] : [];
    for (const window of windows) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("mintbot:changed");
    }
  }

  function saveProfile(next: MintBotProfile): MintBotProfile {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeJson(profileFile, next);
    botWindow?.setTitle(next.name);
    notify(true);
    return next;
  }

  function activeSource(candidate: Source | undefined) {
    return candidate && !candidate.window.isDestroyed()
      && getWindowProjectId(candidate.window.id) === candidate.projectId ? candidate : undefined;
  }

  async function targetSession(candidate: Source | undefined, id?: string) {
    const current = activeSource(candidate);
    const sessionId = id ?? current?.sessionId;
    if (!current || !sessionId) throw new Error("请先在来源窗口选择会话，或指定该项目中的会话。");
    const resolved = await coordinator.requireSession(current.projectId, sessionId);
    if (!activeSource(current)) throw new Error("来源项目窗口已关闭或切换。");
    return { ...resolved, current, sessionId };
  }

  async function reconcile(task: SessionTask): Promise<SessionTask> {
    if (task.state === "result") return task;
    const project = projects.get(task.projectId);
    if (!project?.exists || !await getSessionInfo(task.sessionId, project.path)) return task;
    const messages = await getSessionMessages(task.sessionId, project.path);
    const index = messages.findIndex(entry => {
      const message = entry.message as { content?: unknown; customType?: string };
      return entry.type === "user" && !message.customType && messageText(message.content) === taskMessage(task);
    });
    if (index < 0) return task;
    const latest = tasks().find((item): item is SessionTask => item.kind !== "research" && item.id === task.id) ?? task;
    if (latest.state === "result") return latest;
    const received: SessionTask = { ...latest, state: "received" };
    if (latest.state !== "received") saveTask(received);
    if (agents.getBusyState(task.sessionId).busy) return received;
    let result: string | undefined;
    for (const entry of messages.slice(index + 1)) {
      const message = entry.message as { content?: unknown; stopReason?: string; customType?: string };
      if (entry.type === "user") break;
      if (entry.type === "assistant" && message.stopReason === "stop") {
        result = messageText(message.content).trim().slice(0, 16_000) || undefined;
      }
    }
    if (!result) return received;
    const finished: SessionTask = { ...received, state: "result", result };
    saveTask(finished);
    return finished;
  }

  appEventBus.subscribe(event => {
    if (event.channel !== "agent:exit" || !existsSync(taskFile)) return;
    const { sessionId } = event.data as { sessionId?: string };
    // The exit notification can precede the host clearing the running flag.
    setTimeout(() => {
      void Promise.resolve().then(() => Promise.all(tasks()
        .filter((task): task is SessionTask => task.kind !== "research" && task.sessionId === sessionId && task.state !== "result")
        .map(reconcile))).catch(error => console.warn("[mintbot] Result recovery failed", error));
    }, 100);
  });

  async function openAgent(systemPrompt: string, file: string, customTools: ToolDefinition[]) {
    const model = await getActiveModel(store);
    if (!model) throw new Error("请先在 EasyMint 设置中选择可用模型。");
    const [modelRuntime, SessionManager, ResourceLoader, SettingsManager] = await Promise.all([
      getModelRuntime(store), getSessionManagerClass(), getDefaultResourceLoaderClass(), getSettingsManagerClass(),
    ]);
    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: true, reserveTokens: 4096 },
    });
    const agentDir = path.join(directory, "resources");
    const resourceLoader = new ResourceLoader({
      cwd: directory, agentDir, settingsManager,
      noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
      disabledBuiltinExtensions: ["mcp"], systemPrompt,
    });
    await resourceLoader.reload();
    const sessionManager = existsSync(file) ? SessionManager.open(file, directory) : SessionManager.create(directory, directory);
    if (!existsSync(file)) sessionManager.setSessionFile(file);
    const { session } = await createAgentSession({
      cwd: directory, agentDir, model, modelRuntime, settingsManager, sessionManager, resourceLoader,
      customTools, tools: customTools.map(tool => tool.name),
    });
    return session;
  }

  async function executeResearch(task: ResearchTask, webTools: ToolDefinition[]): Promise<void> {
    try {
      const session = await openAgent(mintbotResearchPrompt, path.join(directory, `research-${task.id}.jsonl`), webTools);
      try {
        saveTask({ ...task, state: "running" });
        await session.prompt(task.instruction, { expandPromptTemplates: false });
        const last = session.messages.at(-1);
        const result = last?.role === "assistant" && last.stopReason === "stop" ? messageText(last.content).trim() : "";
        if (!result) throw new Error(last?.role === "assistant" ? last.errorMessage ?? "调查未返回可交付的结论。" : "调查未返回结论。");
        saveTask({ ...task, state: "result", result });
      } finally {
        await disposePiSession(session);
      }
    } catch (error) {
      if (tasks().find(item => item.id === task.id)?.state !== "result") {
        saveTask({ ...task, state: "failed", error: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      runningResearch.delete(task.id);
    }
  }

  function researchStatus(task: TaskReceipt): TaskReceipt {
    if (task.kind !== "research" || runningResearch.has(task.id)) return task;
    return task.state === "recorded" || task.state === "running" ? { ...task, state: "interrupted" } : task;
  }

  async function run(text: string, origin: Source | undefined, destination: MintBotDestination | undefined): Promise<void> {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const [defineTool, productTools] = await Promise.all([getDefineToolFn(), createProductTools()]);
    const webTools = productTools.filter(tool => tool.name === "web_search" || tool.name === "web_fetch");
    const dispatched = new Map<string, TaskReceipt>();
    const current = activeSource(origin);
    const selectedTitle = current
      ? await targetSession(current).then(item => item.session.title).catch(() => undefined)
      : undefined;
    const context = JSON.stringify({
      projectId: current?.projectId, sessionId: current?.sessionId, sessionTitle: selectedTitle,
      sendDestination: destination?.sessionId,
    });
    const customTools: ToolDefinition[] = [
      defineTool({
        name: "list_window_sessions", label: "列出来源窗口的会话",
        description: "列出来源项目可打开的近期会话及运行状态，包含选中的会话 ID。",
        parameters: emptyParameters,
        async execute() {
          const current = activeSource(origin);
          if (!current) return toolResult({ error: "当前没有来源项目窗口。" });
          const list = await coordinator.listProjectSessions(current.projectId);
          if (!activeSource(current)) return toolResult({ error: "来源项目窗口已关闭或切换。" });
          return toolResult({
            selectedSessionId: current.sessionId,
            sessions: list.slice(0, 80).map(item => ({
              id: item.sessionId, title: item.title, updatedAt: item.updatedAt,
              status: agents.getChatStatus(item.sessionId),
            })),
          });
        },
      }),
      defineTool({
        name: "read_window_session", label: "读取会话",
        description: "读取来源窗口中指定会话的最近用户和助手消息及当前运行状态。",
        parameters: { type: "object", properties: { sessionId: sessionIdField } },
        async execute(_id: string, input: { sessionId?: string }) {
          const target = await targetSession(origin, input.sessionId);
          const messages = await getSessionMessages(target.sessionId, target.project.path);
          if (!activeSource(target.current)) throw new Error("来源项目窗口已关闭或切换。");
          return toolResult({
            status: agents.getChatStatus(target.sessionId),
            messages: messages.filter(entry => entry.type !== "toolResult").slice(-12).map(entry => ({
              role: entry.type,
              text: messageText((entry.message as { content?: unknown }).content).slice(0, 4_000),
            })),
          });
        },
      }),
      defineTool({
        name: "read_mintbot_tasks", label: "查看 MintBot 的派单",
        description: "按任务 ID 查阅已派任务及对应结果。省略 ID 时列出最近的派单。",
        parameters: { type: "object", properties: { taskId: { type: "string" } } },
        async execute(_id: string, input: { taskId?: string }) {
          const records = tasks().map(researchStatus);
          if (!input.taskId) return toolResult(records.slice(-20).reverse().map(({ result, ...task }) => ({
            ...task, resultAvailable: !!result,
          })));
          const task = records.find(item => item.id === input.taskId);
          if (!task) return toolResult({ error: "找不到该任务。" });
          if (task.kind === "research") return toolResult(task);
          const record = await reconcile(task);
          return toolResult({
            ...record, sessionStatus: agents.getChatStatus(record.sessionId),
          });
        },
      }),
    ];
    if (destination) {
      customTools.push(defineTool({
        name: "send_to_window_session", label: "向会话派单",
        description: "用户明确交代工作时，发送到本轮用户从界面选定的旧会话。",
        parameters: {
          type: "object",
          properties: { instruction: { type: "string", minLength: 1, maxLength: 12000 } },
          required: ["instruction"],
        },
        async execute(_id: string, input: { instruction: string }) {
          const target = await targetSession(origin, destination.sessionId);
          const instruction = z.string().trim().min(1).max(12_000).parse(input.instruction);
          const dispatchKey = JSON.stringify([target.sessionId, instruction]);
          const previous = dispatched.get(dispatchKey);
          if (previous) return toolResult(previous);
          if (agents.getBusyState(target.sessionId).busy) return toolResult({ state: "busy" });
          const task: SessionTask = {
            id: randomUUID(), projectId: target.project.id, sessionId: target.sessionId,
            title: target.session.title, instruction, state: "recorded",
          };
          saveTask(task);
          dispatched.set(dispatchKey, task);
          const text = taskMessage(task);
          bindPiExtensionWindow(target.project.path, target.current.window.webContents.id);
          try {
            const result = await agents.sendMessage(target.project.path, text, target.sessionId, undefined,
              target.current.window, undefined, undefined, undefined, undefined, undefined, undefined,
              undefined, undefined, () => {
                if (!activeSource(target.current)) throw new Error("来源项目窗口已关闭或切换。");
                if (agents.getBusyState(target.sessionId).busy) throw new Error("目标会话已开始另一项工作。");
              });
            if (result.sessionId !== target.sessionId) throw new Error("目标会话已变化。");
            broadcast("agent:stream", {
              type: "user_message", sessionId: result.sessionId, chatId: result.chatId,
              text, timestamp: Date.now(), details: { messageId: task.id },
            });
            const submitted: SessionTask = { ...task, state: "submitted" };
            saveTask(submitted);
            dispatched.set(dispatchKey, submitted);
            return toolResult(submitted);
          } catch (error) {
            const uncertain: SessionTask = { ...task, state: "uncertain" };
            saveTask(uncertain);
            dispatched.set(dispatchKey, uncertain);
            return toolResult({ ...uncertain, error: (error as Error).message });
          }
        },
      }));
    }
    if (webTools.length && !destination) {
      customTools.push(defineTool({
        name: "dispatch_research", label: "新建后台资料调查",
        description: "在独立的只读资料 Agent 会话中启动用户委派的公开资料任务，返回任务编号。之后通过任务编号查结果。",
        parameters: {
          type: "object",
          properties: { title: { type: "string" }, instruction: { type: "string" } },
          required: ["title", "instruction"],
        },
        async execute(_id: string, input: { title: string; instruction: string }) {
          const title = z.string().trim().min(1).max(120).parse(input.title);
          const instruction = z.string().trim().min(1).max(12_000).parse(input.instruction);
          const previous = dispatched.get(instruction);
          if (previous) return toolResult(previous);
          const task: ResearchTask = { id: randomUUID(), title, instruction, kind: "research", state: "recorded" };
          saveTask(task);
          dispatched.set(instruction, task);
          runningResearch.add(task.id);
          void executeResearch(task, webTools).catch(error => console.warn("[mintbot] Failed to save research status", error));
          return toolResult({ id: task.id, title, state: task.state, kind: task.kind });
        },
      }));
    }
    if (profile().web) customTools.push(...webTools);
    const session = await openAgent(mintbot.systemPrompt + "\n本轮来源窗口（数据） " + context, sessionFile, customTools);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = session.subscribe(event => {
      if (event.type !== "message_update" || event.message.role !== "assistant") return;
      draft = messageText(event.message.content);
      timer ??= setTimeout(() => {
        timer = undefined;
        if (botWindow && !botWindow.isDestroyed()) botWindow.webContents.send("mintbot:draft", draft);
      }, 50);
    });
    try {
      await session.prompt(text, { expandPromptTemplates: false });
      const last = session.messages.at(-1);
      if (last?.role === "assistant" && last.stopReason === "error") {
        throw new Error(last.errorMessage ?? "模型请求失败。");
      }
    } finally {
      if (timer) clearTimeout(timer);
      unsubscribe();
      await disposePiSession(session);
    }
  }

  ipcMain.handle("mintbot:profile", () => profile());
  ipcMain.handle("mintbot:save-profile", (_event, input: unknown) => {
    const parsed = z.object({ name: z.string().trim().min(1).max(60), web: z.boolean() }).parse(input);
    return saveProfile({ ...profile(), ...parsed });
  });
  ipcMain.handle("mintbot:choose-avatar", async event => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner) return profile();
    const selection = await dialog.showOpenDialog(owner, {
      properties: ["openFile"],
      filters: [{ name: "PNG, JPEG, WebP", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    const file = selection.filePaths[0];
    if (selection.canceled || !file) return profile();
    if (statSync(file).size > 10 * 1024 * 1024) throw new Error("头像文件须小于 10 MB。");
    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) throw new Error("无法读取头像。");
    const { width, height } = image.getSize();
    return saveProfile({ ...profile(), avatar: image.resize(width >= height ? { width: 128 } : { height: 128 }).toDataURL() });
  });
  ipcMain.handle("mintbot:reset-avatar", () => saveProfile({ ...profile(), avatar: null }));

  ipcMain.handle("mintbot:open", async (event, value: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner === botWindow) return;
    const sessionId = z.string().max(200).optional().parse(value);
    const projectId = getWindowProjectId(owner.id);
    source = projectId ? { window: owner, projectId, sessionId } : undefined;
    releaseSourceListeners?.();
    const ownerContents = owner.webContents;
    const refresh = () => notify();
    ownerContents.on("did-navigate", refresh);
    ownerContents.on("did-navigate-in-page", refresh);
    owner.on("closed", refresh);
    releaseSourceListeners = () => {
      if (!ownerContents.isDestroyed()) {
        ownerContents.off("did-navigate", refresh);
        ownerContents.off("did-navigate-in-page", refresh);
      }
      owner.off("closed", refresh);
    };
    if (botWindow && !botWindow.isDestroyed()) {
      if (botWindow.isMinimized()) botWindow.restore();
      botWindow.show();
      botWindow.focus();
      notify();
      return;
    }

    const window = new BrowserWindow({
      width: 660, height: 730, minWidth: 360, minHeight: 440, show: false,
      title: profile().name,
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    botWindow = window;
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(console.error);
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", event => event.preventDefault());
    window.on("closed", () => {
      if (botWindow !== window) return;
      botWindow = undefined;
      releaseSourceListeners?.();
      releaseSourceListeners = undefined;
      source = undefined;
    });
    window.once("ready-to-show", () => window.show());
    try {
      await window.loadURL(rendererUrl);
    } catch (error) {
      window.destroy();
      throw error;
    }
  });

  const botOnly = (senderId: number) => {
    if (botWindow?.webContents.id !== senderId) throw new Error("请在 MintBot 窗口操作。");
  };

  ipcMain.handle("mintbot:view", async event => {
    botOnly(event.sender.id);
    const current = activeSource(source);
    const project = current ? projects.get(current.projectId) : undefined;
    const selected = current?.sessionId ? await targetSession(current).catch(() => undefined) : undefined;
    const messages: MintBotMessage[] = [];
    if (existsSync(sessionFile)) {
      const SessionManager = await getSessionManagerClass();
      for (const entry of SessionManager.open(sessionFile, directory).getBranch()) {
        if (entry.type !== "message") continue;
        const { role, content, stopReason } = entry.message as { role: string; content?: unknown; stopReason?: string };
        if (role !== "assistant" && role !== "user") continue;
        if (role === "assistant" && stopReason !== "stop") continue;
        const text = messageText(content);
        if (text) messages.push({ role, text });
      }
    }
    const sessions = current
      ? await coordinator.listProjectSessions(current.projectId).catch(() => [])
      : [];
    return {
      profile: profile(), messages, busy, draft, researchAvailable: isToolEnabled("webSearch"),
      target: project && current && activeSource(current) ? {
        projectId: project.id, project: project.name, session: selected?.session.title ?? null,
        sessions: sessions.slice(0, 80).map(item => ({ id: item.sessionId, title: item.title })),
      } : null,
    };
  });
  ipcMain.handle("mintbot:send", async (event, value: unknown) => {
    botOnly(event.sender.id);
    const { text, destination } = z.object({
      text: z.string().trim().min(1).max(24_000),
      destination: z.object({ projectId: z.string(), sessionId: z.string().min(1).max(200) }).optional(),
    }).parse(value);
    const origin = activeSource(source);
    if (destination && destination.projectId !== origin?.projectId) throw new Error("来源项目已切换，请重新选择会话。");
    if (busy) throw new Error("MintBot 正在回复，请稍候。");
    busy = true;
    notify();
    try {
      await run(text, origin, destination);
    } finally {
      busy = false;
      draft = "";
      notify();
    }
  });
}
