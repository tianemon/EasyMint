import { setTimeout as delay } from "node:timers/promises";
import { addressedSession, requestsFreshSession, MintBotAgentPool } from "./mintbot-agent-pool";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BrowserWindow, dialog, ipcMain, nativeImage, shell } from "electron";
import { z } from "zod";
import type { MintBotMessage, MintBotProfile, MintBotTaskRun } from "../../shared/mintbot";
import { emHome } from "../utils/paths";
import type { AgentService } from "./agent-service";
import { appEventBus } from "./app-event-bus";
import { createProductTools } from "./builtin-mcp";
import { broadcast } from "./ipc-broadcast";
import { latestTaskRuns, messageText, MintBotTaskStore, promptWithStop, taskSummary, terminalReply } from "./mintbot-tasks";
import { mintbot, mintbotResearchPrompt } from "./mintbot";
import { getActiveModel, getModelRuntime } from "./pi-init";
import { disposePiSession } from "./pi-session";
import { createAgentSession, getDefaultResourceLoaderClass, getDefineToolFn, getSessionManagerClass, getSettingsManagerClass, type ToolDefinition } from "./pi-sdk";
import { bindPiExtensionWindow } from "./pi-extension-ui";
import { getWindowProjectId } from "./window-manager";
import { getSessionInfo, getSessionMessages } from "./session-service";
import type { SessionCoordinator } from "./session-coordinator";
import { releaseCreationOwnership, type ProjectService } from "./project-service";
import type { Store } from "./store";

interface Source {
  window: BrowserWindow;
  projectId: string;
  sessionId?: string;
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
const taskMessage = (task: MintBotTaskRun) => `[MintBot · ${task.id}]\n${task.instruction}`;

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
  let turn: { id: string; text: string; controller: AbortController } | undefined;
  const pool = new MintBotAgentPool();
  const sendingSessions = new Map<string, AbortController>();
  const runningResearch = new Map<string, AbortController>();
  let releaseSourceListeners: (() => void) | undefined;

  const profile = (): MintBotProfile => ({ ...mintbot.defaults, ...readJson(profileFile, {}) });
  const ledger = new MintBotTaskStore(taskFile, () => {
    if (botWindow && !botWindow.isDestroyed()) botWindow.webContents.send("mintbot:tasks-changed");
  });
  const currentTasks = () => latestTaskRuns(ledger.all());
  const latest = (taskId: string) => currentTasks().find(task => task.id === taskId);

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

  async function inspectRun(task: MintBotTaskRun): Promise<MintBotTaskRun> {
    if (!["queued", "recorded", "submitted", "received", "running", "stopping", "uncertain"].includes(task.state)) return task;
    let update: Partial<MintBotTaskRun> | undefined;
    if (task.kind === "research") {
      if (runningResearch.has(task.runId)) return task;
      if (task.state === "stopping") {
        const stopped: MintBotTaskRun = { ...task, state: "stopped" };
        ledger.save(stopped);
        return stopped;
      }
      const file = researchFile(task.agentId ?? task.runId);
      if (existsSync(file)) {
        const SM = await getSessionManagerClass();
        const branch = SM.open(file, directory).getBranch();
        const boundary = branch.findIndex(entry => entry.type === "custom" && entry.customType === "mintbot-run" && entry.data === task.runId);
        const afterMarker = branch.slice(boundary + 1);
        const next = afterMarker.findIndex(entry => entry.type === "custom" && entry.customType === "mintbot-run");
        const ownEntries = (task.agentId || task.parentRunId) && boundary < 0 ? []
          : next < 0 ? afterMarker : afterMarker.slice(0, next);
        const last = ownEntries.filter(entry => entry.type === "message").at(-1);
        if (last?.type === "message" && last.message.role === "assistant") update = terminalReply(last.message);
      }
      update ??= { state: "interrupted" };
    } else {
      if (sendingSessions.has(task.runId)) return task;
      if (task.state === "queued") {
        const stopped: MintBotTaskRun = { ...task, state: "interrupted" };
        ledger.save(stopped);
        return stopped;
      }
      if (!task.projectId || !task.sessionId) return { ...task, state: "uncertain", error: "旧任务缺少目标会话记录。" };
      const project = projects.get(task.projectId);
      if (!project?.exists || !await getSessionInfo(task.sessionId, project.path)) {
        return { ...task, state: "uncertain", error: "暂时无法在原项目核对目标会话。" };
      }
      const history = await getSessionMessages(task.sessionId, project.path);
      const index = history.findIndex(entry => entry.type === "user"
        && messageText((entry.message as { content?: unknown }).content) === taskMessage(task));
      const busy = agents.getBusyState(task.sessionId).busy;
      if (index < 0) {
        if (sendingSessions.has(task.runId) || busy) return task;
        update = { state: "uncertain" };
      } else {
        let evidence: Partial<MintBotTaskRun> = { state: "received" };
        let nextUser = false;
        for (const entry of history.slice(index + 1)) {
          const msg = entry.message as { customType?: string; details?: { kind?: string }; content?: unknown; stopReason?: string };
          if (entry.type === "user") {
            if (msg.customType === "system_message" && msg.details?.kind === "summary") continue;
            nextUser = true;
            break;
          }
          if (entry.type === "assistant") evidence = terminalReply(msg) ?? { state: "running" };
        }
        // Pi may save an error before an automatic retry within the same turn.
        if (!nextUser && busy && evidence.state === "failed") evidence = { state: "running" };
        if ((nextUser || !busy) && ["running", "received"].includes(evidence.state!)) evidence = { state: "uncertain" };
        update = evidence;
      }
    }
    // Another reader, stop request or revision may have advanced this run during disk lookup.
    const current = ledger.all().find(row => row.runId === task.runId);
    if (!current || current.state !== task.state) return current ?? task;
    if (current.state === update.state) return current;
    const reconciled = { ...current, ...update };
    ledger.save(reconciled);
    return reconciled;
  }

  const inspections = new Map<string, Promise<MintBotTaskRun>>();
  function reconcile(task: MintBotTaskRun): Promise<MintBotTaskRun> {
    const pending = inspections.get(task.runId);
    if (pending) return pending;
    const checking = inspectRun(task).catch(error => ({
      ...task, state: "uncertain" as const, error: `读取执行记录失败：${error instanceof Error ? error.message : String(error)}`,
    })).finally(() => inspections.delete(task.runId));
    inspections.set(task.runId, checking);
    return checking;
  }
  appEventBus.subscribe(event => {
    if (event.channel === "agent:chat-session") {
      // AgentService publishes the identity before starting the new turn.
      const { tabId, sessionId } = event.data as { tabId?: string; sessionId?: string };
      if (typeof tabId === "string" && tabId.startsWith("mintbot-") && sessionId) {
        const id = tabId.slice("mintbot-".length);
        if (sendingSessions.has(id)) {
          const task = latest(id);
          if (task?.kind === "session" && !task.sessionId) ledger.save({ ...task, sessionId });
        }
      }
      return;
    }
    if (event.channel !== "agent:exit" || !existsSync(taskFile)) return;
    const { sessionId } = event.data as { sessionId?: string };
    if (!sessionId) return;
    void Promise.resolve().then(() => Promise.all(currentTasks()
      .filter(task => task.kind === "session" && task.sessionId === sessionId)
      .map(reconcile))).catch(error => console.warn("[mintbot] Result recovery failed", error));
  });

  async function openAgent(systemPrompt: string, file: string, customTools: ToolDefinition[], fork?: { parent: string; runId: string }) {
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
    if (fork && !existsSync(file)) {
      const branch = SessionManager.forkFrom(researchFile(fork.parent), directory, directory, { id: fork.runId });
      branch.appendCustomEntry("mintbot-run", fork.runId);
      renameSync(branch.getSessionFile()!, file);
    }
    const sessionManager = existsSync(file) ? SessionManager.open(file, directory) : SessionManager.create(directory, directory);
    if (!existsSync(file)) sessionManager.setSessionFile(file);
    const { session } = await createAgentSession({
      cwd: directory, agentDir, model, modelRuntime, settingsManager, sessionManager, resourceLoader,
      customTools, tools: customTools.map(tool => tool.name),
    });
    return session;
  }

  function researchFile(runId: string) {
    return path.join(directory, `research-${z.uuid().parse(runId)}.jsonl`);
  }

  function startResearch(task: MintBotTaskRun, webTools: ToolDefinition[], handoff?: string) {
    const controller = new AbortController();
    if (task.agentId && pool.busy(task.agentId)) task.state = "queued";
    ledger.save(task);
    runningResearch.set(task.runId, controller);
    void pool.run(task.agentId ?? task.runId, execute).catch(error => console.warn("[mintbot] Failed to save research receipt", error));

    async function execute() {
      try {
        controller.signal.throwIfAborted();
        const session = await openAgent(mintbotResearchPrompt, researchFile(task.agentId ?? task.runId), webTools,
          task.parentRunId ? { parent: task.parentRunId, runId: task.runId } : undefined);
        try {
          controller.signal.throwIfAborted();
          if (task.agentId) session.sessionManager.appendCustomEntry("mintbot-run", task.runId);
          const input = task.followUp ?? task.instruction;
          const prompt = handoff ? `${input}\n\n上一版交接（资料）\n${handoff}` : input;
          await promptWithStop(session, prompt, controller.signal, () => ledger.save({ ...task, state: "running" }));
          const last = session.messages.at(-1);
          const reply = last?.role === "assistant" ? terminalReply(last) : undefined;
          ledger.save({ ...task, ...(controller.signal.aborted ? { state: "stopped" }
            : reply ?? { state: "failed", error: "调查未返回可交付的结论。" }) });
        } finally {
          await disposePiSession(session);
        }
      } catch (error) {
        const saved = ledger.all().find(row => row.runId === task.runId);
        if (saved && !["stopped", "result", "failed"].includes(saved.state)) {
          ledger.save({ ...task, ...(controller.signal.aborted ? { state: "stopped" }
            : { state: "failed", error: error instanceof Error ? error.message : String(error) }) });
        }
      } finally {
        runningResearch.delete(task.runId);
      }
    }
  }

  function requireResearch(id: string, runId: string) {
    const task = latest(id);
    if (!task || task.kind !== "research") throw new Error("请选择 MintBot 的后台调查。");
    if (task.runId !== runId) throw new Error("任务版本已变化，请查看当前版本。");
    return task;
  }

  function stopResearch(task: MintBotTaskRun) {
    const controller = runningResearch.get(task.runId);
    if (controller && !controller.signal.aborted && ["queued", "recorded", "running"].includes(task.state)) {
      ledger.save({ ...task, state: task.state === "queued" ? "stopped" : "stopping" });
      controller.abort();
    }
  }

  async function reviseResearch(id: string, runId: string, instruction: string, signal?: AbortSignal, requestId?: string, followUp = false) {
    const tools = (await createProductTools(undefined, { cancellableWeb: true })).filter(tool => ["web_search", "web_fetch"].includes(tool.name));
    await reconcile(requireResearch(id, runId));
    const old = requireResearch(id, runId);
    signal?.throwIfAborted();
    if (followUp && old.state !== "result") throw new Error("调查完成后可以在同一任务中追问；执行中可调整任务。");
    stopResearch(old);
    const next: MintBotTaskRun = {
      id, runId: randomUUID(), revision: old.revision + 1, kind: "research",
      agentId: old.agentId, projectId: old.projectId, projectName: old.projectName,
      title: old.title, instruction: followUp ? old.instruction : instruction, state: "recorded", requestId,
      ...(followUp ? { followUp: instruction } : {}),
      ...(!old.agentId && old.state === "result" && existsSync(researchFile(old.runId)) ? { parentRunId: old.runId } : {}),
    };
    startResearch(next, tools, next.agentId || next.parentRunId ? undefined : JSON.stringify({ instruction: old.instruction, result: old.result?.slice(0, 12000), state: old.state }));
    return taskSummary(next);
  }

  async function run(text: string, origin: Source | undefined, requestId: string, signal: AbortSignal): Promise<void> {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const [defineTool, productTools] = await Promise.all([getDefineToolFn(), createProductTools(undefined, { cancellableWeb: true })]);
    const webTools = productTools.filter(tool => tool.name === "web_search" || tool.name === "web_fetch");
    const dispatched = new Map<string, MintBotTaskRun>();
    const current = activeSource(origin);
    const selectedTitle = current
      ? await targetSession(current).then(item => item.session.title).catch(() => undefined)
      : undefined;
    const context = JSON.stringify({
      projectId: current?.projectId, sessionId: current?.sessionId, sessionTitle: selectedTitle,
      researchWebAvailable: webTools.length > 0,
      recentTasks: currentTasks().slice(0, 8).map(({ id, runId, revision, kind, agentId, projectId, title, instruction }) =>
        ({ id, runId, revision, kind, reusable: !!agentId && projectId === current?.projectId, title, instruction: instruction.slice(0, 220) })),
    });
    let namedLookup: Promise<string | undefined> | undefined;
    const fresh = requestsFreshSession(text);
    function namedSession() {
      if (!current || fresh) return undefined;
      namedLookup ??= coordinator.listProjectSessions(current.projectId).then(list => addressedSession(text, list, current.sessionId));
      return namedLookup;
    }

    function reusableTask(id: string | undefined, kind: "session" | "research") {
      if (!id || fresh) return undefined;
      const task = latest(id);
      if (!task?.agentId || task.kind !== kind || task.projectId !== current?.projectId) {
        throw new Error("该任务没有此项目中可复用的同类型代理。请新建后台会话。");
      }
      return task;
    }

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
        description: "按任务 ID 查阅已派任务及对应结果。省略 ID 时按 offset 分页列出派单；按 ID 读取时 resultOffset 为结果正文字符位置。",
        parameters: { type: "object", properties: { taskId: { type: "string" }, offset: { type: "integer", minimum: 0 }, resultOffset: { type: "integer", minimum: 0 } } },
        async execute(_id: string, input: { taskId?: string; offset?: number; resultOffset?: number }) {
          if (!input.taskId) {
            const offset = input.offset ?? 0;
            const records = currentTasks();
            const page = await Promise.all(records.slice(offset, offset + 20).map(reconcile));
            return toolResult({ total: records.length, tasks: page.map(task => ({ ...taskSummary(task), instruction: task.instruction.slice(0, 240) })) });
          }
          const task = latest(input.taskId);
          if (!task) return toolResult({ error: "找不到该任务。" });
          const record = await reconcile(task);
          const offset = input.resultOffset ?? 0;
          const end = offset + 14000;
          return toolResult({ ...record, result: record.result?.slice(offset, end),
            nextResultOffset: (record.result?.length ?? 0) > end ? end : undefined });
        },
      }),
    ];
    if (current) {
      customTools.push(defineTool({
        name: "send_to_window_session", label: "派发项目任务",
        description: "项目操作默认在新 EasyMint 会话执行。相关任务可用 reuseTaskId 续用该项目的已有代理。仅用户在本条消息明确指名旧会话时传 sessionId。",
        parameters: { type: "object", properties: {
          instruction: { type: "string" }, title: { type: "string" }, reuseTaskId: { type: "string" }, sessionId: { type: "string" },
        }, required: ["instruction"] },
        async execute(_id: string, raw: unknown) {
          const input = z.object({ instruction: z.string().trim().min(1).max(12000), title: z.string().trim().max(120).optional(),
            reuseTaskId: z.uuid().optional(), sessionId: z.string().max(200).optional() }).parse(raw);
          if (!activeSource(current)) throw new Error("来源窗口已关闭或切换。");
          const explicitId = await namedSession();
          if (input.sessionId && input.sessionId !== explicitId) throw new Error("用户本轮没有明确指派给这个旧会话。普通项目任务应新建会话。");
          const prior = explicitId ? undefined : reusableTask(input.reuseTaskId, "session");
          const selectedTitle = explicitId ? (await targetSession(current, explicitId)).session.title : undefined;
          const project = coordinator.getOpenProject(current.projectId);
          const key = JSON.stringify([explicitId, prior?.agentId, input.instruction]);
          const previous = dispatched.get(key);
          if (previous) return toolResult(taskSummary(previous));
          signal.throwIfAborted();
          const id = randomUUID();
          const owner = explicitId ? ledger.all().find(row => row.kind === "session" && row.projectId === project.id && row.sessionId === explicitId && row.agentId) : undefined;
          const agentId = explicitId ? owner?.agentId || undefined : prior?.agentId ?? id;
          const slot = agentId ?? explicitId!;
          const task: MintBotTaskRun = {
            id, runId: id, revision: 1, requestId, kind: "session", projectId: project.id, projectName: project.name,
            sessionId: explicitId, agentId, title: input.title || selectedTitle || input.instruction.slice(0, 60),
            instruction: input.instruction, state: pool.busy(slot) ? "queued" : "recorded",
          };
          ledger.save(task);
          dispatched.set(key, task);
          const submission = new AbortController();
          sendingSessions.set(task.runId, submission);
          const deliver = async () => {
            let handedOff = false;
            try {
              submission.signal.throwIfAborted();
              const sessionId = explicitId ?? (prior && ledger.all().find(row => row.agentId === prior.agentId && row.sessionId)?.sessionId);
              if (prior && !sessionId) throw new Error("待复用的会话未能建立。");
              if (sessionId) {
                while (agents.getBusyState(sessionId).busy) {
                  if (task.state !== "queued") { task.state = "queued"; ledger.save(task); }
                  if (!activeSource(current)) throw new Error("来源项目窗口已关闭或切换。");
                  await delay(300, undefined, { signal: submission.signal });
                }
                await targetSession(current, sessionId);
              }
              if (!activeSource(current)) throw new Error("来源项目窗口已关闭或切换。");
              submission.signal.throwIfAborted();
              task.sessionId = sessionId;
              task.state = "recorded";
              ledger.save(task);
              bindPiExtensionWindow(project.path, current.window.webContents.id);
              const result = await agents.sendMessage(project.path, taskMessage(task), sessionId ?? null,
                sessionId ? undefined : store.getSettings().chatPermissionMode, current.window,
                undefined, undefined, undefined, undefined, undefined, `mintbot-${id}`, undefined, undefined, () => {
                  if (!activeSource(current)) throw new Error("来源项目窗口已关闭或切换。");
                  if (sessionId && agents.findActiveChat(sessionId)?.session?.sessionId !== sessionId) throw new Error("目标会话未能恢复。");
                  if (sessionId && agents.getBusyState(sessionId).busy) throw new Error("目标会话已开始另一项工作。");
                  releaseCreationOwnership(store, project.path);
                  handedOff = true;
                });
              if (sessionId && result.sessionId !== sessionId) throw new Error("目标会话已变化。");
              task.sessionId = result.sessionId;
              task.state = "submitted";
              ledger.save(task);
              broadcast("agent:stream", { type: "user_message", sessionId: result.sessionId, chatId: result.chatId,
                text: taskMessage(task), timestamp: Date.now(), details: { messageId: task.id } });
            } catch (error) {
              task.sessionId ??= latest(task.id)?.sessionId;
              task.state = submission.signal.aborted ? "stopped" : handedOff ? "uncertain" : "failed";
              task.error = (error as Error).message;
              ledger.save(task);
            } finally {
              sendingSessions.delete(task.runId);
            }
          };
          void pool.run(slot, deliver).catch(error => console.warn("[mintbot] Project delivery failed", error));
          return toolResult(taskSummary(task));
        },
      }));
    }
    customTools.push(defineTool({
      name: "dispatch_research", label: "派发后台资料调查",
      description: "在独立的只读资料 Agent 会话中启动用户委派的公开资料任务，返回任务编号。默认新建会话；同一主题的相关调查可传先前的 reuseTaskId，忙时排队、闲时继续。",
      parameters: {
        type: "object",
        properties: { title: { type: "string" }, instruction: { type: "string" }, reuseTaskId: { type: "string" } },
        required: ["title", "instruction"],
      },
      async execute(_id: string, input: { title: string; instruction: string; reuseTaskId?: string }) {
        const title = z.string().trim().min(1).max(120).parse(input.title);
        const instruction = z.string().trim().min(1).max(12_000).parse(input.instruction);
        if (await namedSession()) throw new Error("用户已点名项目会话，请使用项目派单。");
        const prior = reusableTask(input.reuseTaskId, "research");
        const key = JSON.stringify([instruction, prior?.agentId]);
        const previous = dispatched.get(key);
        if (previous) return toolResult(previous);
        signal.throwIfAborted();
        const id = randomUUID();
        const task: MintBotTaskRun = { id, runId: id, agentId: prior?.agentId ?? id, projectId: current?.projectId, revision: 1, requestId, title, instruction, kind: "research", state: "recorded" };
        startResearch(task, webTools);
        dispatched.set(key, task);
        return toolResult({ id: task.id, title, state: task.state, kind: task.kind });
      },
    }));
    customTools.push(defineTool({
      name: "manage_research", label: "停止或修订后台调查",
      description: "用户明确要求停止或改口时，按当前任务及执行编号操作。revise 的 instruction 是完整的新要求。查询进度请使用只读任务工具。",
      parameters: { type: "object", properties: {
        action: { type: "string", enum: ["stop", "revise"] }, taskId: { type: "string" },
        runId: { type: "string" }, instruction: { type: "string" },
      }, required: ["action", "taskId", "runId"] },
      async execute(_id: string, data: unknown) {
        const input = z.object({ action: z.enum(["stop", "revise"]), taskId: z.uuid(), runId: z.uuid(), instruction: z.string().optional() }).parse(data);
        signal.throwIfAborted();
        if (input.action === "revise" && (fresh || await namedSession())) throw new Error("请按用户要求新建或发给点名的会话。");
        const task = requireResearch(input.taskId, input.runId);
        if (input.action === "revise") return toolResult(await reviseResearch(task.id, task.runId,
          z.string().trim().min(1).max(12000).parse(input.instruction), signal, requestId));
        const checked = await reconcile(task);
        signal.throwIfAborted();
        const current = requireResearch(task.id, task.runId);
        if (!runningResearch.has(current.runId)) return toolResult(taskSummary(checked));
        stopResearch(current);
        return toolResult(taskSummary(latest(task.id)!));
      },
    }));
    if (profile().web) customTools.push(...webTools);
    const session = await openAgent(mintbot.systemPrompt + "\n本轮来源窗口（数据） " + context, sessionFile, customTools);
    try {
      await promptWithStop(session, text, signal);
      const last = session.messages.at(-1);
      if (last?.role === "assistant" && last.stopReason === "length") throw new Error("回复达到输出上限，请缩小范围后再试。");
      if (last?.role === "assistant" && last.stopReason === "error") {
        throw new Error(last.errorMessage ?? "模型请求失败。");
      }
    } finally {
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
      width: 960, height: 780, minWidth: 400, minHeight: 360, show: false, autoHideMenuBar: true,
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
      ...(process.platform === "linux" ? { frame: false } : {}),
      title: profile().name,
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    botWindow = window;
    if (process.platform !== "darwin") {
      window.removeMenu();
      window.on("maximize", () => window.webContents.send("win:maximized-changed", true));
      window.on("unmaximize", () => window.webContents.send("win:maximized-changed", false));
    }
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

  const runKey = z.object({ taskId: z.uuid(), runId: z.uuid() });
  ipcMain.handle("mintbot:tasks", async event => {
    botOnly(event.sender.id);
    return (await Promise.all(currentTasks().map(reconcile))).map(taskSummary);
  });
  ipcMain.handle("mintbot:task-runs", async (event, id: unknown) => {
    botOnly(event.sender.id);
    const taskId = z.uuid().parse(id);
    const versions = await Promise.all(ledger.all().filter(task => task.id === taskId).map(reconcile));
    return versions.sort((a, b) => b.revision - a.revision);
  });
  ipcMain.handle("mintbot:stop-task", (event, value: unknown) => {
    botOnly(event.sender.id);
    const { taskId, runId } = runKey.parse(value);
    const task = latest(taskId);
    if (task?.kind === "session" && task.state === "queued" && task.runId === runId) {
      sendingSessions.get(runId)?.abort();
      ledger.save({ ...task, state: "stopped" });
      return;
    }
    stopResearch(requireResearch(taskId, runId));
  });
  ipcMain.handle("mintbot:revise-task", async (event, value: unknown) => {
    botOnly(event.sender.id);
    const { taskId, runId, instruction, followUp } = runKey.extend({ instruction: z.string().trim().min(1).max(12000), followUp: z.boolean().optional() }).parse(value);
    await reviseResearch(taskId, runId, instruction, undefined, undefined, followUp);
  });
  ipcMain.handle("mintbot:stop-reply", (event, id: unknown) => {
    botOnly(event.sender.id);
    if (turn && turn.id === z.uuid().parse(id)) turn.controller.abort();
  });
  ipcMain.handle("mintbot:view", async (event, limit: unknown) => {
    const historyLimit = z.number().int().positive().optional().parse(limit) ?? 80;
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
    return {
      profile: profile(), messages: messages.slice(-historyLimit), hasOlder: messages.length > historyLimit,
      busy: !!turn, turnId: turn?.id, pending: turn?.text,
      target: project && current && activeSource(current) ? {
        projectId: project.id, project: project.name, session: selected?.session.title ?? null, sessionId: current.sessionId,
      } : null,
    };
  });
  ipcMain.handle("mintbot:send", async (event, value: unknown) => {
    botOnly(event.sender.id);
    const { text, requestId = randomUUID(), source: expected } = z.object({
      source: z.object({ projectId: z.string().nullable(), sessionId: z.string().optional() }).optional(),
      requestId: z.uuid().optional(),
      text: z.string().trim().min(1).max(24_000),
      destination: z.never().optional(),
    }).parse(value);
    const origin = activeSource(source);
    if (expected && (expected.projectId !== (origin?.projectId ?? null) || expected.sessionId !== origin?.sessionId)) {
      throw new Error("来源窗口已切换，请核对当前会话后发送。");
    }
    if (ledger.all().some(row => row.requestId === requestId)) return "recorded";
    if (turn) throw new Error("MintBot 正在回复，请稍候。");
    const controller = new AbortController();
    turn = { id: requestId, text, controller };
    notify();
    try {
      await run(text, origin, requestId, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      turn = undefined;
      notify();
    }
    return "sent";
  });
}
