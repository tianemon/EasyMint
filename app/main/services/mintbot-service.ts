import { getPromptDefaults } from "./system-prompt-manager";
import { setTimeout as delay } from "node:timers/promises";
import { addressedSession, sessionDirections, wantsExistingResearch, requestsFreshSession, independentResearch, researchCandidates, researchJournalAllowed, researchChoices, hasRelatedCandidate, MintBotAgentPool } from "./mintbot-agent-pool";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, shell } from "electron";
import { z } from "zod";
import { MINTBOT_STYLES, MINTBOT_THINKING } from "../../shared/mintbot";
import type { MintBotProfile, MintBotSource, MintBotTaskRun } from "../../shared/mintbot";
import { emHome } from "../utils/paths";
import type { AgentService } from "./agent-service";
import { appEventBus } from "./app-event-bus";
import { createMintBotHistoryTools, projectResearchHistory } from "./mintbot-history-mcp";
import { createWebTools } from "./builtin-mcp";
import { RESEARCH_TEMPLATE_ID, type PreparedRole } from "../../shared/agent-templates";
import { assertBundledRole, legacyResearchRole, legacyWebRole, callableTemplates, prepareTemplate, sameTemplateHistory, templateCatalogHint } from "./agent-templates";
import { materialTools, reportLocation, checkedFile, sameDeliveredFile, noteExtensions } from "./agent-materials";
import { createBotFileTool, explicitlyNamesFile, requestsDocument, saveDelivery } from "./mintbot-files";
import { bindProjectDirectory, type ProjectDirectory } from "./project-directory";
import { canonicalPolicyPath, isWithin } from "./permission/access-policy";
import { workerLoadout } from "./tool-registry";
import { broadcast } from "./ipc-broadcast";
import { MintBotHandoff, ownedTask, taskLabel, authorizedWait, authorizedContinuation, authorizedResearchControl, projectExpectedExit, projectNeedsCommand, requiresPassingTests, requiresTestRuns } from "./mintbot-handoff";
import { registerBotHost, type BotHost } from "./mintbot-lifecycle";
import { botDirectory } from "./mintbot-generation";
import { botSessionFactory, researchJournal } from "./mintbot-session";
import { indexDeliveryEvidence } from "./mintbot-evidence";
import { deliveredContext, selectReport, localReadScope, taskReadScope } from "./mintbot-delivery-context";
import { MintBotTimeline, acceptanceMessage } from "./mintbot-timeline";
import { authorizesTaskAmendment, isDirectTaskQuote, permitsProjectExecution, requestsContinuation } from "./mintbot-tasks";
import { MintBotInputs, type AcceptedInput } from "./mintbot-inputs";
import { bindWorkProject, effectiveWorkMode, openProjectWorker, planProjectVerification, refersToProjectFiles, refersToProjectWrite, refersToPreviousWork, sameWorkDirectory, workMode } from "./mintbot-project-work";
import { attachProjectTurn, ownedConversation, trackedConversation, projectOutcome, type ProjectTurnControl } from "./mintbot-task-chat";
import { ResearchInbox } from "./mintbot-inbox";
import { dateBoundInstruction, latestTaskRuns, messageText, unquotedUserText, finalDeliveryOnly, promptWithStop, terminalReply } from "./mintbot-tasks";
import type { AgentSession } from "./pi-sdk";
import { botMemoryIntent, createMintBotMemoryTools, type MintBotMemoryContext } from "./mintbot-memory";
import { createProjectMemoryReadTool } from "./mintbot-project-memory";
import { sourceWorkerSettings } from "./mintbot-model";
import { mintBotProfileStore } from "./mintbot-profile";
import { bindWorkerMemory, workerMemoryParameter, workerMemoryScopes, workerMemoryTools } from "./memory/worker-read";
import { createMintBotEnvironmentTool } from "./mintbot-environment";
import { mintbotResearchDelivery } from "./mintbot";
import { attachmentInfo, attachmentPrompt, readMintBotAttachment, uploadedAttachment } from "./mintbot-attachments";
import { attachmentCount, checkAttachmentCount, imageExtensions, textExtensions } from "../../shared/mintbot-attachments";
import { mintBotSummaryInstructions, mintBotBudgetSample, MintBotIdle } from "./mintbot-compaction";
import type { ThinkingLevelValue } from "../../shared/thinking-levels";
import { supportedThinkingLevelsOfSpec } from "./pi-init-static";
import { getActiveModel, getModelRuntime } from "./pi-init";
import { disposePiSession } from "./pi-session";
import { getDefineToolFn, getSessionManagerClass, type ToolDefinition } from "./pi-sdk";
import { bindPiExtensionWindow } from "./pi-extension-ui";
import { getWindowProjectId } from "./window-manager";
import { getSessionInfo, getSessionMessages } from "./session-service";
import { readProjectSessionBranch } from "./project-session-read";
import type { SessionCoordinator } from "./session-coordinator";
import { releaseCreationOwnership, type ProjectService } from "./project-service";
import type { Store } from "./store";

interface Source {
  window: BrowserWindow;
  projectId: string;
  sessionId?: string;
}

function toolResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} };
}

function localDay(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const taskMessage = (task: MintBotTaskRun) => `[助手任务 · ${task.id}]\n${task.instruction}`;

export function registerMintBot(
  store: Store,
  coordinator: SessionCoordinator,
  projects: ProjectService,
  agents: AgentService,
  rendererUrl: string,
  preload: string,
): void {
  registerBotHost(path.join(emHome(),"mintbot"),host=>createBotRuntime(host,store,coordinator,projects,agents,rendererUrl,preload));
}

function createBotRuntime(host:BotHost, store:Store, coordinator:SessionCoordinator, projects:ProjectService, agents:AgentService, rendererUrl:string, preload:string) {
  const ipcMain = host;
  const {generation}=host;
  const directory=botDirectory(host.base,generation);
  const sessionFile = path.join(directory, "conversation.jsonl");
  const profiles = mintBotProfileStore(host.base);
  const profile = profiles.profile;
  const taskFile = path.join(directory, "tasks.json");
  const inputs = new MintBotInputs(host.base,generation);
  const acceptedSources = new Map<string, Source>();
  let source: Source | undefined;
  let botWindow: BrowserWindow | undefined;
  let turn: { id: string; controller: AbortController; source?: MintBotSource } | undefined;
  const attachments = new Map<string, Awaited<ReturnType<typeof readMintBotAttachment>>>();
  let picking = false;
  let latestStartedInputId: string | undefined;
  const pool = new MintBotAgentPool();
  const sessionTurns = new Map<string,ProjectTurnControl>();
  const sendingSessions = new Map<string, AbortController>();
  const runningWorkers = new Map<string, AbortController>();
  let releaseSourceListeners: (() => void) | undefined;

  let quitting = false;
  const onQuit = () => {
    quitting = true;
    idle.cancel();
    turn?.controller.abort();
    for (const control of runningWorkers.values()) control.abort(new Error("EasyMint 已退出，请先核对本次执行的回执。"));
  };
  app.once("before-quit",onQuit);

  const inboxes = new Map<string, ResearchInbox>();
  const projectModes = new Map<string, () => string>();
  const launchingContinuations = new Set<string>();
  let wakeScheduled = false;
  let waking = false;
  let parentRunId: string | undefined;
  let parentControl: AbortController | undefined;
  let recovering = false;
  let deliveryScheduled = false;
  let coveredReply: Parameters<MintBotHandoff["publishPending"]>[0];
  const ledger = new MintBotHandoff(taskFile, () => {
    if(!host.active())return;
    scheduleWake();
    scheduleDelivery();
    if (botWindow && !botWindow.isDestroyed()) botWindow.webContents.send("mintbot:tasks-changed");
  });
  const timeline = new MintBotTimeline(sessionFile, directory, generation, inputs, ledger);
  let repliesRead = 0;
  let displayedReplyCount = 0;
  const unreadReady = (async () => {
    const saved = inputs.repliesRead();
    if (saved !== undefined) {
      repliesRead = saved;
      return;
    }
    // Seed existing installations before the first new reply or recovered report becomes visible.
    repliesRead = await timeline.replyCount();
    inputs.markRepliesRead(repliesRead);
  })().catch(error => console.warn("[mintbot] Unread state could not be initialized", error));
  const currentTasks = () => latestTaskRuns(ledger.all());
  const latest = (taskId: string) => currentTasks().find(task => task.id === taskId);

  function notify(allWindows = false): void {
    const windows = allWindows ? BrowserWindow.getAllWindows() : botWindow ? [botWindow] : [];
    for (const window of windows) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("mintbot:changed");
    }
  }

  function saveProfile(patch: Partial<MintBotProfile>): MintBotProfile {
    const next = profiles.updateProfile(patch);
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
    if (!host.active() || !activeSource(current)) throw new Error("来源项目窗口已关闭或切换。");
    return { ...resolved, current, sessionId };
  }

  async function inspectRun(task: MintBotTaskRun): Promise<MintBotTaskRun> {
    if (!["queued", "recorded", "submitted", "received", "running", "stopping", "uncertain"].includes(task.state)) return task;
    let update: Partial<MintBotTaskRun> | undefined;
    if (task.kind === "parent") {
      if (parentRunId === task.runId) return task;
      const file = parentFile(task.runId);
      if (existsSync(file)) {
        const SM = await getSessionManagerClass();
        const last = SM.open(file, directory).getBranch().filter(e => e.type === "message").at(-1);
        if (last?.type === "message" && last.message.role === "assistant" && last.message.stopReason === "stop") {
          ledger.finishParent(task.runId, messageText(last.message.content));
          return latest(task.id)!;
        }
      }
      update = { state: "interrupted" };
    } else if (ownedTask(task)) {
      if (ledger.pendingContinuation(task.runId) || launchingContinuations.has(task.runId) || runningWorkers.has(task.runId)) return task;
      if (task.state === "recorded" && ledger.recoverUnstartedContinuation(task.runId)) return task;
      if (task.state === "stopping") {
        const stopped: MintBotTaskRun = { ...task, state: "stopped" };
        ledger.transition(stopped);
        return stopped;
      }
      const terminal = ledger.finalReport(task.runId);
      if (terminal) {
        ledger.transition({ ...task, state: "result", result: terminal.text }, terminal.version);
        return latest(task.id)!;
      }
      // Managed runs require settled evidence. A stop in the transcript can be
      // followed by another Pi turn, so only legacy journals use the fallback.
      if (ledger.needsSettlement(task.runId)) {
        ledger.transition({ ...task, state: "interrupted", error: task.kind === "work" ? "项目执行中断，已有操作请按回执核对。" : undefined });
        return latest(task.id)!;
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
    } else if (task.trackedSession) {
      if (sessionTurns.has(task.runId) || sendingSessions.has(task.runId)) return task;
      const project = task.projectId && projects.get(task.projectId);
      const proof = task.sessionId && project && project.exists
        ? projectOutcome(await readProjectSessionBranch(task.sessionId, project.path), task.runId) : undefined;
      const outcome = proof?.outcome ?? {state:"interrupted" as const, error:"原执行已断开，未取得其正式交付。"};
      ledger.transition({...task,...outcome},proof?.basis);
      return latest(task.id) ?? task;
    } else {
      if (sendingSessions.has(task.runId)) return task;
      if (task.state === "queued") {
        const stopped: MintBotTaskRun = { ...task, state: "interrupted" };
        ledger.transition(stopped);
        return stopped;
      }
      if (!task.projectId || !task.sessionId) return { ...task, state: "uncertain", error: "旧任务缺少目标会话记录。" };
      const project = projects.get(task.projectId);
      if (!project?.exists || !await getSessionInfo(task.sessionId, project.path)) {
        return { ...task, state: "uncertain", error: "暂时无法在原项目核对目标会话。" };
      }
      const history = await getSessionMessages(task.sessionId, project.path);
      // The receipt identifies the task across nickname changes and older session histories.
      const receipts = [taskMessage(task), `[MintBot · ${task.id}]\n${task.instruction}`];
      const index = history.findIndex(entry => entry.type === "user"
        && receipts.includes(messageText((entry.message as { content?: unknown }).content)));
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
    if (current.kind === "research" && update.state === "result" && current.requiresReport) {
      const basis = ledger.scope(task.runId).version;
      for (const file of inputs.deliveredFiles(task.runId,basis)) ledger.report(task.runId,basis,"report-file:" + file.id,"operation",file.path);
    }
    const reconciled = { ...current, ...update };
    ledger.transition(reconciled);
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
  const unsubscribe = appEventBus.subscribe(event => {
    if (event.channel === "agent:chat-session") {
      // AgentService publishes the identity before starting the new turn.
      const { tabId, sessionId } = event.data as { tabId?: string; sessionId?: string };
      if (typeof tabId === "string" && tabId.startsWith("mintbot-") && sessionId) {
        const id = tabId.slice("mintbot-".length);
        if (sendingSessions.has(id)) {
          const task = latest(id);
          if (task?.kind === "session" && !task.sessionId) ledger.transition({ ...task, sessionId });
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

  const selectedModelSchema = z.object({ provider: z.string().min(1).max(128), id: z.string().min(1).max(256) });

  async function currentBotModels() {
    const [runtime, defaultModel] = await Promise.all([getModelRuntime(store), getActiveModel(store)]);
    const models = await runtime.getAvailable();
    return { runtime, defaultModel, models };
  }

  const openAgent=botSessionFactory(host,store,directory,sessionFile,profile,canCompactNow);
  const researchFile=(runId:string)=>researchJournal(directory,runId);

  function cancelParent(task: MintBotTaskRun) {
    if (task.kind !== "parent" || !["waiting", "running"].includes(task.state)) throw new Error("后续安排已经结束。");
    ledger.transition({ runId: task.runId, state: "stopped" });
    if (parentRunId === task.runId) parentControl?.abort();
  }

  function parentFile(runId: string) {
    return path.join(directory, `parent-${z.uuid().parse(runId)}.jsonl`);
  }

  function canCompactNow() {
    return host.active() && !quitting && !turn && !recovering && !restoringInputs &&
      !waking && !wakeScheduled && !deliveryScheduled && !scheduledInput && !inputs.pending();
  }

  const idle = new MintBotIdle(
    canCompactNow,
    signal => existsSync(sessionFile) ? openAgent({systemPrompt:mintBotSummaryInstructions,file:sessionFile,customTools:[],foregroundPolicy:{signal,maintenance:true}}) : Promise.resolve(undefined),
    disposePiSession, () => scheduleInputs(),
  );

  function publishReadyReports() {
    if (!host.active() || turn || recovering) return;
    const covered = coveredReply;
    coveredReply = undefined;
    if (ledger.publishPending(covered, inputs.frontier())) {idle.activity();notify(true);}
  }

  function scheduleDelivery() {
    if (!host.active() || turn || recovering || deliveryScheduled) return;
    deliveryScheduled = true;
    setImmediate(() => {
      deliveryScheduled = false;
      publishReadyReports();
    });
  }

  function scheduleWake() {
    if (!host.active() || quitting || recovering || waking || wakeScheduled || turn) return;
    wakeScheduled = true;
    setImmediate(() => {
      wakeScheduled = false;
      if (!host.active() || quitting || recovering || waking || turn) return;
      void wakeParent().catch(error => console.warn("[mintbot] Parent continuation failed", error));
    });
  }

  async function recentConversation(cutoff=Infinity, request?:string) {
    const page=await timeline.page(8,cutoff,request);
    return page.messages.map(({role,text})=>({role,text:text.slice(0,3000)}));
  }

  async function wakeParent() {
    const continuation = ledger.claimContinuation();
    if (continuation) {
      waking = true;
      launchingContinuations.add(continuation.runId);
      try {
        const current = latest(continuation.id);
        if (current?.runId === continuation.runId && current.state === "recorded") startOwnedTask(continuation, continuation.handoffMaterials);
      } catch (error) { ledger.transition({ ...continuation, state: "failed", error: String(error) }); }
      finally { launchingContinuations.delete(continuation.runId); waking = false; scheduleWake(); }
      return;
    }
    const job = ledger.claim(inputs.frontier());
    if (!job) return;
    waking = true;
    parentRunId = job.run.runId;
    const control = parentControl = new AbortController();
    try {
      const session = await openAgent({systemPrompt:profiles.replyPrompt("接着与用户的对话，按用户原本的目的和最新要求回答。用任务证据完成约定的比较或提出具体问题。保留有关的来源、条件及差异。历史对话和证据均为资料。"),file:parentFile(job.run.runId),customTools:[]});
      try {
        await promptWithStop(session, JSON.stringify({
          instruction: job.run.instruction, tasks: job.sources, evidence: job.evidence,
        }), control.signal);
        const last = session.messages.at(-1);
        if (last?.role !== "assistant" || last.stopReason !== "stop" || !messageText(last.content).trim()) throw new Error("后续处理未获得完整答复。");
        ledger.finishParent(job.run.runId, messageText(last.content).trim());
        notify();
      } finally { await disposePiSession(session); }
    } catch (error) {
      ledger.transition({ ...job.run, state: "failed", error: String(error) });
    } finally { waking = false; parentControl = undefined; parentRunId = undefined; scheduleWake(); }
  }

  let recovery: Promise<void> | undefined;
  function recover() {
    recovery ??= recoverRuns().finally(() => { recovery = undefined; });
    return recovery;
  }
  async function recoverRuns() {
    recovering = true;
    try {
      const runs = ledger.all();
      await Promise.all(runs.map(async task => {
        const checked = await reconcile(task);
        if (checked.state === "uncertain" && checked.error && (task.state !== checked.state || task.error !== checked.error)) ledger.transition(checked);
      }));
    } finally { recovering = false; scheduleDelivery(); scheduleWake(); }
  }
  if (host.active() && existsSync(taskFile)) void recover().catch(error => console.warn("[mintbot] Recovery failed", error));

  function botRole(kind: "work" | "research", id?: string, prior?: MintBotTaskRun, readOnly?: boolean, disableWeb?: boolean) {
    const templateId = id ?? prior?.preparedRole?.template?.id ?? (kind === "research" ? RESEARCH_TEMPLATE_ID : undefined);
    const offline = disableWeb || prior?.preparedRole?.disableWeb || (prior?.kind === "research" && ledger.inheritedScope(prior.runId).noWeb);
    if (kind === "research" && !id && prior?.kind === "research" && (!prior.preparedRole || legacyWebRole(prior.preparedRole))) {
      return legacyResearchRole(!!(offline || prior.noWeb), !!(readOnly || prior.preparedRole?.readOnly));
    }
    const role = prepareTemplate(callableTemplates("mintbot", kind === "research" ? "materials" : "project"), templateId,
      { readOnly: readOnly || prior?.preparedRole?.readOnly, disableWeb: offline });
    return prior?.preparedRole?.memory ? { ...role, memory: prior.preparedRole.memory } : role;
  }

  function compatibleRole(task: MintBotTaskRun, role: PreparedRole) {
    if (task.preparedRole) return sameTemplateHistory(task.preparedRole, role);
    return task.kind === "research" ? role.template?.id === RESEARCH_TEMPLATE_ID && (legacyWebRole(role) || role.prompt === getPromptDefaults().templates.find(row => row.id === RESEARCH_TEMPLATE_ID)?.prompt)
      : role.template === null && !role.readOnly;
  }

  function startOwnedTask(task: MintBotTaskRun, handoff?: string) {
    const role = task.preparedRole ?? botRole(task.kind === "work" ? "work" : "research", undefined, task);
    if ((task.kind === "research") !== (role.profile === "web-research")) throw new Error("执行快照与任务类型不符。");
    if (role.memory && (legacyWebRole(role) || task.researchScope === "public" ||
        role.memory.scopes.includes("project") && (!task.workspace || role.memory.projectId !== task.projectId))) {
      throw new Error("本次任务的记忆范围与执行目标不符。");
    }
    task.preparedRole = role;
    if (!task.workerSettings) {
      const origin = task.requestId && task.requestId === turn?.id ? turn?.source
        : task.requestId ? activeSource(source) : undefined;
      task.workerSettings = sourceWorkerSettings(origin?.sessionId, agents, store);
    }
    assertBundledRole(role);
    const controller = new AbortController();
    if (role.disableWeb && task.kind === "research") Object.assign(task, { noWeb: true });
    if (task.agentId && pool.busy(task.agentId)) task.state = "queued";
    const originInput = task.requestId ?? latestStartedInputId;
    const inbox = new ResearchInbox(ledger, task.runId, () =>
      originInput && latestStartedInputId && latestStartedInputId !== originInput ? task.title : undefined, task.kind === "work");
    ledger.record(task);
    inboxes.set(task.runId, inbox);
    runningWorkers.set(task.runId, controller);
    void pool.run(task.agentId ?? task.runId, execute).catch(error => console.warn("[mintbot] Failed to save research receipt", error));

    function stoppedOutcome() {
      const reason = controller.signal.reason;
      return reason instanceof Error && reason.name !== "AbortError"
        ? { state: "interrupted" as const, error: reason.message } : { state: "stopped" as const };
    }
    async function execute() {
      try {
        await host.waitEnabled(controller.signal);
        const cycle = host.cycle();
        const checkActive=()=>{if (!host.active() || host.cycle()!==cycle) throw new Error("本次执行的启用周期已结束。");};
        controller.signal.throwIfAborted();
        const defineTool = await getDefineToolFn();
        const report = defineTool({
          name: "report_to_parent", label: "报告发现或阻塞",
          description: "finding 提交阶段发现，decision 提交用户需要决定的问题。resolved 在实际核实答复已解除阻塞后确认 decisionIds。必做项缺证据时，用 incomplete 提交可直接给用户的完整部分结果和缺口，并结束本次调查。普通完成直接回复。",
          parameters: { type: "object", properties: { kind: { type: "string", enum: ["finding", "decision", "incomplete", "resolved"] }, text: { type: "string" }, decisionIds: { type:"array", items:{ type:"string" } } }, required: ["kind"] },
          async execute(key: string, raw: unknown) {
            controller.signal.throwIfAborted();
            const resolution = z.object({kind:z.literal("resolved"),decisionIds:z.array(z.string().min(1)).min(1).max(32)}).safeParse(raw);
            if (resolution.success) {
              inbox.resolve(resolution.data.decisionIds);
              return toolResult({resolved:resolution.data.decisionIds});
            }
            const input = z.object({ kind: z.enum(["finding", "decision", "incomplete"]), text: z.string().min(1) }).parse(raw);
            if (!input.text.trim()) throw new Error("请提供有效的报告正文。");
            if (input.kind !== "incomplete" && input.text.length > 8000) throw new Error("阶段回报最多 8000 字，完整结论可以在收口时提交。");
            controller.signal.throwIfAborted();
            inbox.report(key, input.kind, input.text);
            return { ...toolResult({ recorded: true, ...(input.kind === "decision" ? {decisionId:"tool:" + key} : {}) }), terminate: input.kind === "incomplete" };
          },
        });
        // A preceding turn may have received private material while this work was queued.
        if (task.kind === "research" && !researchJournalAllowed(task,ledger.all())) {
          throw new Error("资料会话的可用范围已变化，请重新选择执行会话。");
        }
        const webTools = role.disableWeb ? [] : await createWebTools({ cancellableWeb: true, publicSourcesOnly: task.kind === "research" });
        controller.signal.throwIfAborted();
        const { names } = workerLoadout("mintbot", role);
        const researchTools = webTools.filter(tool => names.has(tool.name));
        const checkMaterials = (write: boolean) => {
          checkActive();
          controller.signal.throwIfAborted();
          const workspace = task.workspace;
          if (workspace && (!projects.get(task.projectId!)?.exists || !sameWorkDirectory(workspace,bindProjectDirectory(projects.get(task.projectId!)!.path)))) throw new Error("调查项目位置已变化。");
          if (write && (role.readOnly || workspace?.permissionMode === "readonly" || workMode(store,workspace?.permissionSessionId) === "readonly")) throw new Error("当前权限只允许读取资料。");
          const live = latest(task.id);
          if (live?.runId !== task.runId) throw new Error("调查执行已经变化。");
          if (write && live.requiresReport === false) throw new Error("本次调查仅交付答复。");
          if (ledger.scope(task.runId).entries.some(e => e.kind === "scope" && e.version > inbox.requestVersion)) throw new Error("请先核对当前调查范围。");
        };
        const memoryTools = await workerMemoryTools(store, role.memory, task.workspace, () => checkMaterials(false));
        const worker = task.kind === "work" ? await openProjectWorker({
          store, projects, task, file: path.join(directory, "work-" + z.uuid().parse(task.agentId) + ".jsonl"),
          inbox, ledger, tools: [report, ...webTools, ...memoryTools], control: controller,checkActive,
        }) : undefined;
        const local = !worker && !legacyWebRole(role) ? await materialTools({
          directory:task.workspace, check:checkMaterials,
          save: !names.has("save_report") ? undefined : (name,body) => {
            const outputPath = latest(task.id)?.reportPath;
            const location = outputPath && task.workspace ? {root:task.workspace,relative:outputPath} : reportLocation(path.join(task.runId,"v" + inbox.requestVersion),name);
            if (!/\.(?:md|txt)$/iu.test(location.relative)) throw new Error("报告须为 Markdown 或文本文件。");
            const receipt = saveDelivery(inputs, task.runId, inbox.requestVersion, location.root, location.relative, "create", body);
            ledger.report(task.runId, inbox.requestVersion, "report-file:" + receipt.id, "operation", receipt.path);
            return receipt;
          },
        }) : [];
        if (!worker && task.workspace && !legacyWebRole(role)) {
          checkMaterials(false);
          local.push(await projectResearchHistory(projects.get(task.projectId!)!, () => checkMaterials(false)));
        }
        if (worker) projectModes.set(task.runId, worker.mode);
        const session = worker?.session ?? await openAgent({systemPrompt:[role.prompt, mintbotResearchDelivery].join("\n\n"), file:researchFile(task.agentId ?? task.runId), workerSettings:task.workerSettings,
          customTools:inbox.tools(researchTools.map(tool=>({...tool,execute:(...args:Parameters<typeof tool.execute>)=>{checkActive();return tool.execute(...args);}})), report,[...local, ...memoryTools]),
          fork:task.parentRunId ? {parent:task.parentRunId,runId:task.runId} : undefined, inbox});
        try {
          controller.signal.throwIfAborted();
          inbox.attach(session);
          if (session.getActiveToolNames) ledger.noteLoadout(task.runId, session.getActiveToolNames(), worker?.mode() ?? "materials");
          if (task.agentId) session.sessionManager.appendCustomEntry("mintbot-run", task.runId);
          const input = task.followUp
            ? `当前任务要求：${dateBoundInstruction(task.instruction, task.receivedDay)}\n用户追问：${dateBoundInstruction(task.followUp, task.followUpDay)}`
            : dateBoundInstruction(task.instruction, task.receivedDay);
          const prompt = handoff ? `${input}\n\n上一版交接（资料）\n${handoff}` : input;
          await promptWithStop(session, prompt, controller.signal, () => ledger.transition({ ...task, state: "running" }));
          await worker?.waitForShells();
          const last = session.messages.at(-1);
          const settled = ledger.finalReport(task.runId);
          const reply = last?.role === "assistant" ? terminalReply(last)
            : settled && { state: "result" as const, result: settled.text };
          const outcome = controller.signal.aborted ? stoppedOutcome()
            : reply?.state === "stopped" ? { state: "interrupted" as const, error: "这次调查意外中断了。" }
            : reply ?? { state: "failed" as const, error: "调查未返回可交付的结论。" };
          ledger.transition({ ...task, ...outcome }, settled?.version ?? inbox.requestVersion);
        } finally {
          try { await disposePiSession(session); } finally { await worker?.close(); }
        }
      } catch (error) {
        const saved = ledger.all().find(row => row.runId === task.runId);
        if (saved && !["stopped", "result", "failed"].includes(saved.state)) {
          ledger.transition({ ...task, ...(controller.signal.aborted ? stoppedOutcome()
            : { state: "failed", error: error instanceof Error ? error.message : String(error) }) });
        }
      } finally {
        projectModes.delete(task.runId);
        inboxes.delete(task.runId);
        runningWorkers.delete(task.runId);
      }
    }
  }

  function stopResearch(task: MintBotTaskRun) {
    const controller = runningWorkers.get(task.runId);
    if (!controller && (launchingContinuations.has(task.runId) || ledger.pendingContinuation(task.runId))) {
      ledger.transition({ runId: task.runId, state: "stopped" });
      return;
    }
    if (controller && !controller.signal.aborted && ["queued", "recorded", "running"].includes(task.state)) {
      ledger.transition({ ...task, state: task.state === "queued" ? "stopped" : "stopping" });
      controller.abort();
      return;
    }
    return ledger.withdrawUndelivered(task.runId);
  }

  function reportRequirement(user: string): boolean | undefined {
    const direct = unquotedUserText(user);
    if (/(?:不用|无需|不必|不要|别).{0,6}(?:写|保存|生成|交付).{0,8}(?:报告|文档|文件)|只(?:要|用)(?:口头|文字答复)|no (?:report|file) needed/iu.test(direct)) return false;
    if (requestsDocument(user) && /报告|文档|文件|report|document|\.md\b|\.txt\b/iu.test(direct)) return true;
  }

  async function projectControl(task: MintBotTaskRun, origin: Source | undefined) {
    const current = activeSource(origin);
    const matchesSource = () => host.active() && !!current && !!activeSource(current) && source?.window === current.window
      && source.projectId === current.projectId && source.sessionId === current.sessionId;
    if (!task.trackedSession || !task.sessionId || !current || !matchesSource() || current.projectId !== task.projectId) {
      throw new Error("请在原项目核对任务所属的会话。");
    }
    await targetSession(current, task.sessionId);
    const control = sessionTurns.get(task.runId);
    if (!matchesSource() || latest(task.id)?.runId !== task.runId || !control?.live()) {
      throw new Error("原执行已经结束或来源已切换，请重新核对。");
    }
    return {
      live: () => matchesSource() && sessionTurns.get(task.runId) === control && control.live(),
      stop: () => {
        if (!matchesSource() || sessionTurns.get(task.runId) !== control) throw new Error("来源或原执行已变化。");
        return control.stop();
      },
    };
  }

  function continueOwned(task: MintBotTaskRun, text: string, requestId: string, expected: number,
    { userText = text, replace = false, day = localDay(), materials, answerTo, verificationTargets }: {
      userText?: string; replace?: boolean; day?: string; materials?: string; answerTo?: string; verificationTargets?: MintBotTaskRun["verificationTargets"];
    } = {}) {
    if (!host.active() || !ownedTask(task) || latest(task.id)?.runId !== task.runId || ledger.scope(task.runId).version !== expected) {
      throw new Error("任务执行或范围已变化，请重新核对。");
    }
    const closing = (replace || !!answerTo) && task.state === "running" && !!ledger.finalReport(task.runId);
    if (!closing && !["result", "failed", "stopped", "interrupted", "attention"].includes(task.state)) {
      throw new Error("请在本轮结束后再续做。");
    }
    const inherited = ledger.inheritedScope(task.runId);
    const preparedRole = task.preparedRole ?? botRole(task.kind === "work" ? "work" : "research", undefined, task);
    const checks = ledger.verification(task.runId,expected);
    const workspace = task.workspace && {...task.workspace, permissionMode:effectiveWorkMode(store,task.workspace)};
    const next: MintBotTaskRun = {
      id:task.id, runId:randomUUID(), revision:task.revision+1, requestId, agentId:task.agentId ?? task.runId,
      kind:task.kind, state:"recorded", title:task.title, projectId:task.projectId, projectName:task.projectName,
      researchScope:task.researchScope, preparedRole, workspace, receivedDay:replace ? day : inherited.day ?? task.receivedDay,
      instruction:replace ? text : inherited.instruction ?? task.instruction, followUp:replace ? undefined : text, followUpDay:replace ? undefined : day,
      finalOnly:task.finalOnly, requiresReport:reportRequirement(userText) ?? reportRequirement(text) ?? task.requiresReport,
      reportPath:task.reportPath, noWeb:inherited.noWeb,
      carryDecisions:!replace, decisionAnswer:answerTo ? {id:answerTo,text} : undefined,
      requiresCommand:verificationTargets === undefined ? checks.required : !!verificationTargets.length,
      verificationTargets:verificationTargets ?? checks.targets, expectedVerificationExit:verificationTargets === undefined ? checks.expectedExit : undefined,
    };
    startOwnedTask(next,[task.agentId ? undefined : JSON.stringify({instruction:task.instruction,result:task.result}),materials].filter(Boolean).join("\n") || undefined);
    return {version:next.revision,runId:next.runId,status:"recorded"};
  }

  function reviseUnpublishedResearch(old: MintBotTaskRun, instruction: string, requestId: string, receivedDay: string, options: {
    sourceProjectId?: string; publicOnly: boolean; disableWeb: boolean; isolated: boolean;
    hasProjectMaterial: boolean; requiresReport?: boolean; reportPath?: string;
  }) {
    const inherited = ledger.inheritedScope(old.runId);
    const role = botRole("research", undefined, old, undefined, inherited.noWeb || options.disableWeb);
    const crossesSource = old.projectId !== options.sourceProjectId;
    const isolated = options.isolated || (crossesSource && (old.workspace
      ? options.hasProjectMaterial
      : !options.publicOnly || indexDeliveryEvidence(ledger.all()).forRun(old).length > 0));
    const requiresReport = options.requiresReport ?? reportRequirement(instruction) ?? old.requiresReport;
    const compatible = !isolated && compatibleRole(old, role);
    const next: MintBotTaskRun = {
      id:old.id, runId: randomUUID(), revision: old.revision + 1, kind: "research",
      preparedRole: role, agentId: compatible || !old.agentId ? old.agentId : randomUUID(), projectId: isolated && !old.workspace ? options.sourceProjectId : old.projectId, projectName:old.projectName,
      researchScope: isolated || old.researchScope === "isolated" ? "isolated"
        : options.publicOnly && old.researchScope === "public" ? "public" : "project",
      title: old.title, instruction, receivedDay, state: "recorded", requestId, noWeb: inherited.noWeb || options.disableWeb,
      workspace:old.workspace, finalOnly:old.finalOnly, requiresReport, reportPath: requiresReport === false ? undefined : options.reportPath ?? old.reportPath,
      ...(compatible && !old.agentId && old.state === "result" && existsSync(researchFile(old.runId)) ? { parentRunId: old.runId } : {}),
    };
    const needsHandoff = !isolated && (!compatible || (!next.agentId && !next.parentRunId));
    startOwnedTask(next, needsHandoff ? JSON.stringify({ instruction: old.instruction, result: old.result?.slice(0, 12000), state: old.state }) : undefined);
    return taskLabel(next);
  }

  async function run(text: string, origin: Source | undefined, requestId: string, signal: AbortSignal, files: Awaited<ReturnType<typeof readMintBotAttachment>>[], receivedAt: Date, capturedSource?: MintBotSource, cutoff = 0, replyToNotice?:string): Promise<void> {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const [defineTool, webTools] = await Promise.all([
      getDefineToolFn(),
      createWebTools({ cancellableWeb: true, publicSourcesOnly: true }),
    ]);
    const dispatched = new Map<string, MintBotTaskRun>();
    const readScopes = new Map<string, number>();
    const readFinalThrough = new Map<string,number>();
    const readFiles = new Map<string,number>();
    const {sequence:reportSequence,choices:reportChoices} = selectReport(ledger,ledger.all(),cutoff,text,replyToNotice);
    const resultOnly = finalDeliveryOnly(text);
    let directReply: { callId: string; text: string } | undefined;
    let hasProjectMaterial = files.length > 0;
    let crossProjectHistory = false;
    let materialSourceBound = hasProjectMaterial;
    let retainedMaterial = false;
    const currentReadProjects = new Set<string|null>();
    let researchProject = capturedSource?.projectId ?? origin?.projectId;
    const current = activeSource(origin);
    const selectedTitle = current
      ? await targetSession(current).then(item => item.session.title).catch(() => undefined)
      : undefined;
    // Put a bounded shortlist in the first request. Only public journals may
    // contribute free text here, regardless of which project opened the Bot.
    const history = ledger.all();
    const publicCandidates = researchCandidates(history, "public", researchProject);
    const shortlist = researchChoices(publicCandidates, text, 0).candidates.slice(0, 5)
      .map(({ taskId, title }) => ({ taskId, title }));
    const userDay = localDay(receivedAt);
    const context = JSON.stringify({
      reportChoices,
      userLocalDate: userDay,
      projectId: capturedSource?.projectId, sessionId: capturedSource?.sessionId, sourceWindowAvailable: !!current, sessionTitle: selectedTitle,
      executionTemplates: templateCatalogHint("mintbot"), researchWebAvailable: webTools.length > 0, researchCandidates: shortlist,

    });
    let namedLookup: Promise<string | undefined> | undefined;
    const fresh = requestsFreshSession(text);
    const directions = sessionDirections(text);
    function namedSession() {
      if (!current || fresh || !directions.length) return undefined;
      namedLookup ??= coordinator.listProjectSessions(current.projectId).then(list => addressedSession(text, list, current.sessionId, directions));
      return namedLookup;
    }

    const grouped = authorizedWait(text,text,"results") || authorizedWait(text,text,"decision");

    function soleToolCall(callId:string) {
      const message = session.messages.at(-1);
      const calls = message?.role === "assistant" && Array.isArray(message.content) ? message.content.filter(block => block.type === "toolCall") : [];
      return calls.length === 1 && calls[0].id === callId;
    }

    function finishOnAcceptance(receipt: ReturnType<typeof toolResult>, callId: string, reply?: string) {
      if (reply !== undefined && (reply || resultOnly)) {
        if (soleToolCall(callId)) {
          directReply = {callId,text:resultOnly ? "" : reply};
          return {...receipt,terminate:true};
        }
      }
      return receipt;
    }

    function acceptTask(task: MintBotTaskRun, callId: string, reply?: string) {
      const receipt = toolResult(taskLabel(task));
      return grouped ? receipt : finishOnAcceptance(receipt,callId,reply);
    }

    function reusableProjectTask(id: string | undefined) {
      if (!id || fresh) return undefined;
      const task = latest(id);
      if (!task?.agentId || task.kind !== "session" || task.projectId !== current?.projectId) {
        throw new Error("该任务没有此项目中可复用的同类型代理。请新建后台会话。");
      }
      return task;
    }

    function rememberMaterialSource(id?: string, retained = false) {
      if (!retained) currentReadProjects.add(id ?? null);
      if (!id || (materialSourceBound && researchProject !== id)) crossProjectHistory = true;
      else researchProject = id;
      materialSourceBound = true;
      hasProjectMaterial = true;
    }

    function localReadDetails(projectId?: string | string[], hasEvidence = true) {
      const receipt = localReadScope(generation, projectId, hasEvidence);
      for (const id of receipt.projects) rememberMaterialSource(id ?? undefined);
      return { mintbotTaskRead: receipt };
    }

    function deliveryEvidenceResult(value:unknown,sources?:unknown,notice?:ReturnType<typeof ledger.notices>[number]) {
      const receipt=taskReadScope(generation,ledger.all(),sources,notice);
      for(const project of receipt.projects)rememberMaterialSource(project ?? undefined);
      return {...toolResult(value),details:{mintbotTaskRead:receipt}};
    }

    const sourceId = capturedSource?.projectId ?? current?.projectId;
    const sourceSession = capturedSource?.sessionId ?? current?.sessionId;
    const initialWriteMode = workMode(store, sourceSession);
    const initialDefaultMode = workMode(store);
    async function projectTarget(requested?: string, prior?: MintBotTaskRun) {
      const preceding = !prior && (refersToPreviousWork(text) || (requested && requested !== sourceId))
        ? (await recentConversation(cutoff,requestId)).filter(message => message.role === "user" && message.text !== text).at(-1)?.text : undefined;
      const bound = bindWorkProject(projects, requested, sourceId, text, preceding, prior?.projectId);
      const permissionSessionId = bound.project.id === sourceId ? sourceSession : prior?.projectId === bound.project.id ? prior.workspace?.permissionSessionId : undefined;
      if (permissionSessionId && !await getSessionInfo(permissionSessionId, bound.project.path)) throw new Error("无法在目标项目核对原会话的权限，请重新选择工作位置。");
      return { ...bound, permissionSessionId, permissionMode:workMode(store,permissionSessionId) };
    }

    function checkForegroundWrite(bound: ProjectDirectory | undefined, target: string) {
      signal.throwIfAborted();
      if (initialWriteMode === "readonly" || workMode(store, sourceSession) === "readonly") throw new Error("当前会话为只读，无法写入文件。");
      const destinations = projects.list().filter(p => p.exists && isWithin(canonicalPolicyPath(p.path,p.path),target));
      if (bound && !destinations.some(p => sameWorkDirectory(bound,bindProjectDirectory(p.path)))) throw new Error("目标项目在写入前已变化。");
      if (destinations.some(p => p.id !== sourceId) && (initialDefaultMode === "readonly" || workMode(store) === "readonly")) throw new Error("目标项目的权限为只读。");
    }

    const customTools: ToolDefinition[] = [
      await timeline.tool(requestId,receivedAt.getTime(),cutoff, hasEvidence => localReadDetails(undefined,hasEvidence)),
      await createMintBotEnvironmentTool({user:text,signal,defaultProjectDir:()=>store.getSettings().defaultProjectDir,projects:()=>projects.list(),
        project:projectTarget,noteLocalEvidence:localReadDetails }),
      await createBotFileTool({
        user:text, owner:requestId, inputs,
        project: projectTarget,
        projectRequested: file => refersToProjectWrite(projects,text,file),
        writable: checkForegroundWrite,
      }),
      ...createMintBotHistoryTools(defineTool, projects, (_source,id,hasEvidence) => localReadDetails(id,hasEvidence), receivedAt, {
        source: () => activeSource(origin),
        status: id => agents.getChatStatus(id),
        async recent(sessionId) {
          const target = await targetSession(origin, sessionId);
          const messages = await getSessionMessages(target.sessionId, target.project.path);
          if (!activeSource(target.current)) throw new Error("来源项目窗口已关闭或切换。");
          return {
            status: agents.getChatStatus(target.sessionId),
            messages: messages.filter(entry => entry.type !== "toolResult").slice(-12).map(entry => ({
              role: entry.type,
              text: messageText((entry.message as { content?: unknown }).content).slice(0, 4_000),
            })),
          };
        },
      }),
      defineTool({
        name: "read_mintbot_tasks", label: "查看本对话安排的任务",
        description: "查任务、进度或结果。taskId 查任务，noticeId 查已发给用户的回报。省略 ID 列任务，可用 offset 或 resultOffset 翻页。reportedResult 是仍待核对的原报告。要把待发的完整终稿作为本轮答复，用 presentFinal 指定刚读到的 runId 和版本，宿主一次交付正文和文件。可选 text 仅用于完整改述。部分引用或进度只读即可。",
        parameters: { type: "object", properties: { presentFinal: {type:"object",properties:{runId:{type:"string"},version:{type:"integer",minimum:1},text:{type:"string"}},required:["runId","version"]}, noticeId: { type: "string" }, taskId: { type: "string" }, offset: { type: "integer", minimum: 0 }, resultOffset: { type: "integer", minimum: 0 } } },
        async execute(callId: string, input: { noticeId?: string; taskId?: string; offset?: number; resultOffset?: number; presentFinal?: {runId:string; version:number; text?:string} }) {
          if (input.presentFinal) {
            signal.throwIfAborted();
            const output = z.object({runId:z.string(),version:z.number().int().positive(),text:z.string().trim().min(1).optional()}).parse(input.presentFinal);
            if (!input.taskId || input.noticeId) throw new Error("完整交付需要指定任务。");
            const record = latest(input.taskId);
            const result = record?.result;
            if (!record || record.runId !== output.runId || readScopes.get(output.runId) !== output.version ||
              (output.text && (!result || (readFinalThrough.get(output.runId) ?? 0) < result.length))) {
              throw new Error("请先核对当前任务和版本。完整改述前需读完本版正文。");
            }
            if (!soleToolCall(callId)) throw new Error("请在其他操作完成后，单独交付完整终稿。");
            if (!ledger.presentFinal(record.runId,output.version,requestId,output.text)) {
              return toolResult({presented:false, reason:"没有可单独投递的当前终稿。请按任务记录回答。"});
            }
            directReply = { callId, text:"" };
            return {...toolResult({presented:true}),terminate:true};
          }
          if (input.noticeId) {
            const notice = ledger.notices().find(item => item.id === input.noticeId && item.sequence <= cutoff);
            if (!notice) return deliveryEvidenceResult({ error: "找不到这条回报。" });
            const offset = input.resultOffset ?? 0;
            const end = offset + 14000;
            const files = notice.withFiles ? notice.sources.flatMap(ref => {
              const delivered = inputs.deliveredFiles(ref.runId,ref.version);
              if (delivered.length) readFiles.set(ref.runId,ref.version);
              return delivered;
            }) : [];
            return deliveryEvidenceResult({ tasks: notice.refs, files, result: notice.text.slice(offset, end),
              nextResultOffset: notice.text.length > end ? end : undefined },undefined,notice);
          }
          if (!input.taskId) {
            const offset = input.offset ?? 0;
            const records = currentTasks();
            const page = records.slice(offset, offset + 20);
            const recordTitles = new Map(records.map(record => [record.id,record.title]));
            const recentReports = ledger.notices().filter(notice => notice.sequence <= cutoff).slice(-5).reverse().map(notice => ({
              noticeId:notice.id, timestamp:notice.timestamp, topics:notice.refs.map(id => recordTitles.get(id)).filter(Boolean),
            }));
            return deliveryEvidenceResult({ total: records.length, recentReports, tasks: page.map(task => ({
              ...taskLabel(task), project: task.projectName ?? task.projectId,
            })) });
          }
          const task = latest(input.taskId);
          if (!task) return deliveryEvidenceResult({ error: "找不到该任务。" });
          const record = ledger.details(task.id)[0];
          if (!record) return deliveryEvidenceResult({error:"找不到该任务。"});
          const delivered = ledger.notices({ taskIds: new Set([task.id]) }).filter(item => item.sequence <= cutoff).reverse();
          const noticeOffset = input.offset ?? 0;
          const notices = delivered.slice(noticeOffset, noticeOffset + 20).map(n => ({ noticeId: n.id, timestamp: n.timestamp }));
          if (ownedTask(record)) readScopes.set(record.runId, record.scopeVersion ?? 1);
          const offset = input.resultOffset ?? 0;
          const end = offset + 14000;
          const files = inputs.deliveredFiles(task.runId, record.scopeVersion ?? 1);
          if (files.length) readFiles.set(task.runId,record.scopeVersion ?? 1);
          if (record.result && offset >= 0 && offset <= (readFinalThrough.get(record.runId) ?? 0)) readFinalThrough.set(record.runId,Math.max(readFinalThrough.get(record.runId) ?? 0,Math.min(end,record.result.length)));
          return deliveryEvidenceResult({ ...taskLabel(record), runId:record.runId,pendingFinal:ledger.hasUnpublishedFinal(record.runId),notices, nextNoticeOffset: delivered.length > noticeOffset + 20 ? noticeOffset + 20 : undefined, files, executionRole: record.executionRole, executionMode: record.executionMode, executionTools: record.executionTools,
            instruction: record.effectiveInstruction ?? record.instruction, receivedDay: record.effectiveDay ?? record.receivedDay, condition: record.condition, muted: !!record.muted, error: record.error, scopeVersion: record.scopeVersion, inbox: record.inbox,
            reports: record.reports?.filter(r => r.version !== record.scopeVersion || (r.kind !== "final" && r.kind !== "incomplete")).slice(-12).map(r => ({ ...r, text: r.text.slice(0, 2000) })), result: record.result?.slice(offset, end),
            nextResultOffset: (record.result?.length ?? 0) > end ? end : undefined },[{id:record.id,runId:record.runId,version:record.scopeVersion ?? 1}]);
        },
      }),
    ];
    if (current && (directions.length || fresh || wantsExistingResearch(text))) {
      customTools.push(defineTool({
        name: "send_to_window_session", label: "派发项目任务",
        description: "用户明确指定普通 EasyMint 会话或要打开独立窗口时使用。相关任务可用 reuseTaskId 续用该项目的已有代理。仅用户在本条消息明确指名旧会话时传 sessionId。",
        parameters: { type: "object", properties: {
          instruction: { type: "string" }, title: { type: "string" }, reuseTaskId: { type: "string" }, sessionId: { type: "string" },
        }, required: ["instruction"] },
        async execute(_id: string, raw: unknown) {
          const input = z.object({ instruction: z.string().trim().min(1).max(12000), title: z.string().trim().max(120).optional(),
            reuseTaskId: z.uuid().optional(), sessionId: z.string().max(200).optional() }).parse(raw);
          if (!activeSource(current)) throw new Error("来源窗口已关闭或切换。");
          const explicitId = await namedSession();
          if (input.sessionId && input.sessionId !== explicitId) throw new Error("用户本轮没有明确指派给这个旧会话。普通项目任务应新建会话。");
          const prior = explicitId ? undefined : reusableProjectTask(input.reuseTaskId);
          const selectedTitle = explicitId ? (await targetSession(current, explicitId)).session.title : undefined;
          if (!explicitId && !prior && !fresh) throw new Error("本轮未指定普通 EM 会话，项目工作请使用 dispatch_agent。");
          const project = coordinator.getOpenProject(current.projectId);
          const key = JSON.stringify([explicitId, prior?.agentId, input.instruction]);
          const previous = dispatched.get(key);
          if (previous) return toolResult(taskLabel(previous));
          signal.throwIfAborted();
          const id = randomUUID();
          const owner = explicitId ? ledger.all().find(row => row.kind === "session" && row.projectId === project.id && row.sessionId === explicitId && row.agentId) : undefined;
          const agentId = explicitId ? owner?.agentId || undefined : prior?.agentId ?? id;
          const slot = agentId ?? explicitId!;
          const task: MintBotTaskRun = {
            id, runId: id, revision: 1, requestId, kind: "session", trackedSession:true, muted:authorizedResearchControl(text,"mute"), finalOnly:resultOnly, projectId: project.id, projectName: project.name,
            sessionId: explicitId, agentId, title: input.title || selectedTitle || input.instruction.slice(0, 60),
            instruction: input.instruction, state: pool.busy(slot) ? "queued" : "recorded",
          };
          ledger.record(task);
          dispatched.set(key, task);
          const submission = new AbortController();
          sendingSessions.set(task.runId, submission);
          const deliver = async () => {
            let handedOff = false;
            try {
              await host.waitEnabled(submission.signal);
              submission.signal.throwIfAborted();
              const sessionId = explicitId ?? (prior && ledger.all().find(row => row.agentId === prior.agentId && row.sessionId)?.sessionId);
              if (prior && !sessionId) throw new Error("待复用的会话未能建立。");
              if (sessionId) {
                while (agents.getBusyState(sessionId).busy) {
                  if (task.state !== "queued") { task.state = "queued"; ledger.transition(task); }
                  if (!host.active() || !activeSource(current)) throw new Error("来源项目窗口已关闭或切换。");
                  await delay(300, undefined, { signal: submission.signal });
                }
                await targetSession(current, sessionId);
              }
              if (!host.active() || !activeSource(current)) throw new Error("来源项目窗口已关闭或切换。");
              submission.signal.throwIfAborted();
              task.sessionId = sessionId;
              task.state = "recorded";
              ledger.transition(task);
              bindPiExtensionWindow(project.path, current.window.webContents.id);
              const result = await agents.sendMessage(project.path, taskMessage(task), sessionId ?? null,
                sessionId ? undefined : workMode(store, current.sessionId ? (await targetSession(current)).sessionId : undefined), current.window,
                undefined, undefined, undefined, undefined, undefined, `mintbot-${id}`, undefined, undefined, () => {
                  if (!host.active() || !activeSource(current)) throw new Error("来源项目窗口已关闭或切换。");
                  if (sessionId && agents.findActiveChat(sessionId)?.session?.sessionId !== sessionId) throw new Error("目标会话未能恢复。");
                  if (sessionId && agents.getBusyState(sessionId).busy) throw new Error("目标会话已开始另一项工作。");
                  releaseCreationOwnership(store, project.path);
                  handedOff = true;
                }, undefined, undefined, attachProjectTurn(task,ledger,sessionTurns,notify));
              if (sessionId && result.sessionId !== sessionId) throw new Error("目标会话已变化。");
              task.sessionId = result.sessionId;
              if (latest(task.id)?.state === "recorded") {
                task.state = "submitted";
                ledger.transition(task);
              }
              broadcast("agent:stream", { type: "user_message", sessionId: result.sessionId, chatId: result.chatId,
                text: taskMessage(task), timestamp: Date.now(), details: { messageId: task.id } });
            } catch (error) {
              task.sessionId ??= latest(task.id)?.sessionId;
              task.state = submission.signal.aborted ? "stopped" : handedOff ? "uncertain" : "failed";
              task.error = (error as Error).message;
              ledger.transition(task);
            } finally {
              sendingSessions.delete(task.runId);
            }
          };
          void pool.run(slot, deliver).catch(error => console.warn("[mintbot] Project delivery failed", error));
          return toolResult(taskLabel(task));
        },
      }));
    }
    const verificationChecks = z.array(z.object({
      quote:z.string().min(1), label:z.string().trim().min(1).max(80), command:z.string().trim().min(1).max(2000), expectedExitCode:z.number().int().min(0).optional(),
    }).strict()).max(20);
    const verificationParameter = { type:"array" as const, items:{type:"object" as const, properties:{
      quote:{type:"string" as const},label:{type:"string" as const},command:{type:"string" as const},expectedExitCode:{type:"integer" as const}},
      required:["label","command","quote"]} };
    const dispatchSchema = z.object({
      memoryScopes: workerMemoryScopes.optional(),
      role: z.string().min(1), reportPath:z.string().trim().min(1).optional(), project: z.string().trim().min(1).optional(), title: z.string().trim().min(1).max(120),
      instruction: z.string().trim().min(1).max(12000), contextScope: z.enum(["public","project"]).optional(),
      readOnly: z.boolean().optional(), disableWeb: z.boolean().optional(), reuseTaskId: z.uuid().optional(),
      verificationChecks: z.array(z.object({ label: z.string().trim().min(1).max(80), command: z.string().trim().min(1).max(2000),
        quote: z.string().trim().min(2).max(2000), expectedExitCode: z.number().int().min(0).optional() }).strict()).min(1).max(20).optional(),
      newSessionReason: z.enum(["different_topic","independent"]).optional(), candidateOffset: z.number().int().nonnegative().default(0),
      replyOnAccept: z.string().trim().max(300).optional(), quietQuote: z.string().trim().min(1).max(2000).optional(),
    }).strict();
    type Dispatch = z.infer<typeof dispatchSchema>;
    function dispatchMemory(role: PreparedRole, input: Dispatch, projectId?: string, prior?: MintBotTaskRun) {
      return bindWorkerMemory(role, input.memoryScopes, session.sessionId, projectId, prior ? prior.preparedRole ?? null : undefined);
    }
    async function dispatchWork(callId: string, input: Dispatch) {
      if (await namedSession()) throw new Error("本次点名了已有会话，请向指定会话发送。");
      if (input.quietQuote && !authorizedResearchControl(text, "mute", input.quietQuote)) throw new Error("找不到本项暂缓回报的用户要求。");
      const mustReuse = wantsExistingResearch(text);
      const freshWork = !mustReuse && (independentResearch(text) || input.newSessionReason === "independent");
      const prior = input.reuseTaskId && !freshWork ? latest(input.reuseTaskId) : undefined;
      const bound = await projectTarget(input.project,prior);
      const {project,cwd,directoryId,permissionMode,permissionSessionId} = bound;
      const role = dispatchMemory(botRole("work", input.role, prior, input.readOnly, input.disableWeb), input, project.id, prior);
      if (input.reuseTaskId && !freshWork && (!prior || prior.kind !== "work" || !prior.workspace || prior.projectId !== project.id ||
          !sameWorkDirectory(prior.workspace, bound))) throw new Error("这次工作需要使用目标项目自己的执行会话。");
      const sameAuthority = (t: MintBotTaskRun) => t.workspace?.permissionMode === permissionMode && t.workspace.permissionSessionId === permissionSessionId;
      const reuseJournal = !!prior && compatibleRole(prior, role) && sameAuthority(prior);
      signal.throwIfAborted();
      if (prior && latest(prior.id)?.runId !== prior.runId) throw new Error("任务版次已经变化，请按当前执行追加。");
      if (role.profile === "project-work" && !role.readOnly && !permitsProjectExecution(text)) {
        if (prior && reuseJournal && requestsContinuation(text)) return toolResult({ ...taskLabel(prior), status:"use_current_task",
          instruction:"用户要求接着原任务做。用 update_task 及本轮用户原话续做原执行，进行中的范围调整用 scope。" });
        throw new Error("项目操作需要本轮用户的执行要求。");
      }
      const verificationTargets = planProjectVerification(text, input.verificationChecks);
      const expectedVerificationExit = verificationTargets ? undefined : projectExpectedExit(text);
      const key = JSON.stringify(["work", project.id, input.reuseTaskId, role.template?.id, role.readOnly, role.disableWeb, input.instruction, verificationTargets, expectedVerificationExit, role.memory?.scopes ?? []]);
      const duplicate = dispatched.get(key);
      if (duplicate) return toolResult(taskLabel(duplicate));
      if (!prior && !freshWork && (!input.newSessionReason || mustReuse)) {
        const candidates = currentTasks().filter(t => t.kind === "work" && t.projectId === project.id && t.workspace && sameWorkDirectory(t.workspace, bound) && sameAuthority(t) && compatibleRole(t, role));
        if (candidates.length && (mustReuse || /^(?:那|再|还是|接着|继续)/u.test(text) || hasRelatedCandidate(candidates, input.title + " " + input.instruction))) return toolResult({ status: "choose_session", ...researchChoices(candidates, input.title + " " + input.instruction, input.candidateOffset),
          instruction: "同一工作传 reuseTaskId 续用。无关任务用 different_topic 开新会话，独立复核用 independent。" });
        if (mustReuse) throw new Error("找不到该项目可续用的执行会话。");
      }
      if (prior && ["queued", "recorded", "running", "stopping"].includes(prior.state)) {
        if (JSON.stringify(prior.preparedRole?.memory?.scopes ?? []) !== JSON.stringify(role.memory?.scopes ?? [])) throw new Error("原执行仍在进行，新记忆范围请在下一次执行时指定。");
        if (!reuseJournal) throw new Error("原执行的角色或能力不同，请按最新要求独立派单。");
        return toolResult({ ...taskLabel(prior), status: "still_running", instruction: "请向当前版次追加用户的新要求。" });
      }
      if (prior && mustReuse && !reuseJournal) throw new Error("角色或资料范围已变化，原会话无法安全续用。");
      const id = prior?.id ?? randomUUID(), runId = prior ? randomUUID() : id;
      const task: MintBotTaskRun = { id, runId, revision: (prior?.revision ?? 0) + 1, kind: "work", preparedRole: role, agentId: reuseJournal ? prior!.agentId ?? id : runId,
        projectId: project.id, projectName: project.name, requiresCommand: !!verificationTargets || expectedVerificationExit !== undefined || projectNeedsCommand(text) || projectNeedsCommand(input.instruction),
        verificationTargets, expectedVerificationExit,
        workspace: { cwd, directoryId, permissionSessionId, permissionMode },
        state: "recorded", title: input.title, instruction: input.instruction, requestId, receivedDay: userDay, finalOnly:resultOnly, muted: input.quietQuote ? true : undefined };
      startOwnedTask(task);
      dispatched.set(key, task);
      return acceptTask(task, callId, input.replyOnAccept);
    }

    async function dispatchResearch(callId: string, input: Dispatch) {
      if (await namedSession()) throw new Error("用户已点名项目会话，请使用项目派单。");
      signal.throwIfAborted();
      if (input.quietQuote && !authorizedResearchControl(text, "mute", input.quietQuote)) throw new Error("找不到本项暂缓回报的用户要求。");
      const title = input.title;
      const instruction = input.instruction;
      const mustReuse = wantsExistingResearch(text);
      const freshByIntent = !mustReuse && (independentResearch(text) || input.newSessionReason === "independent");
      const selected = !freshByIntent && input.reuseTaskId ? latest(input.reuseTaskId) : undefined;
      const localFilesRequested = refersToProjectFiles(projects,text);
      const journalEvidence = indexDeliveryEvidence(ledger.all());
      // The child receives only these two user quotations and an independently verified journal, if chosen.
      const direct = retainedMaterial && input.role===RESEARCH_TEMPLATE_ID && !files.length && !input.reportPath &&
        isDirectTaskQuote(text,title) && isDirectTaskQuote(text,instruction);
      const continuing = mustReuse || requestsContinuation(text);
      const independentPublic = direct && input.contextScope==="public" && !input.project && !localFilesRequested && !currentReadProjects.size &&
        (selected ? selected.kind==="research" && !journalEvidence.forRun(selected).length
          : !continuing && !input.reuseTaskId);
      const sameProject = direct && continuing && selected?.kind==="research" && selected.researchScope==="project" && selected.projectId &&
        selected.projectId===sourceId && [...currentReadProjects].every(project=>project===selected.projectId) &&
        journalEvidence.forRun(selected).every(project=>project===selected.projectId);
      const usesOnlyBoundContext = independentPublic || sameProject;
      if (mustReuse && crossProjectHistory && !usesOnlyBoundContext) throw new Error("所用资料跨越多个项目，请单独核对。");
      const freshResearch = freshByIntent || (crossProjectHistory && !usesOnlyBoundContext);
      const requested = freshResearch ? undefined : selected;
      let workspace = requested?.workspace;
      let projectId = usesOnlyBoundContext ? sourceId : researchProject;
      const localIntent = (input.project || input.contextScope !== "public") && localFilesRequested;
      if (input.project && !workspace && !localIntent && !refersToPreviousWork(text)) {
        throw new Error("请按用户指定的本机资料定位项目，公开调查请省略 project。");
      }
      const localRequested = input.project || workspace || localIntent;
      if (localRequested) {
        const bound = await projectTarget(input.project,requested);
        if (workspace && (requested?.projectId !== bound.project.id || !sameWorkDirectory(workspace,bound) || workspace.permissionSessionId !== bound.permissionSessionId))
          throw new Error("原调查的项目或权限来源不同，请独立派单。");
        workspace = {cwd:bound.cwd, directoryId:bound.directoryId, permissionMode:bound.permissionMode, permissionSessionId:bound.permissionSessionId};
        projectId = bound.project.id;
      }
      const mixed = !usesOnlyBoundContext && (crossProjectHistory || (!!workspace && materialSourceBound && researchProject !== projectId));
      if (input.reportPath && (!workspace || !requestsDocument(text) || !explicitlyNamesFile(text,input.reportPath))) throw new Error("项目报告应写到用户指定的位置。");
      if (input.reportPath && workspace) {
        if (!/\.(?:md|txt)$/iu.test(input.reportPath)) throw new Error("项目报告须为 Markdown 或文本文件。");
        checkedFile(workspace,input.reportPath,true);
      }
      const role = dispatchMemory(botRole("research",input.role,requested,input.readOnly || (workspace?.permissionMode ?? workMode(store,sourceSession)) === "readonly",input.disableWeb),
        input, workspace ? projectId : undefined, requested);
      const scope = mixed ? "isolated" : sameProject || (!independentPublic && hasProjectMaterial) || workspace || role.memory ? "project" : input.contextScope ?? "project";
      const key = JSON.stringify(["research",projectId,instruction,scope,input.role,input.readOnly,input.disableWeb,input.reportPath,input.reuseTaskId,input.newSessionReason,role.memory?.scopes ?? []]);
      const previous = dispatched.get(key);
      if (previous) return toolResult(taskLabel(previous));
      const scoped = freshResearch || mixed ? [] : researchCandidates(ledger.all(),scope === "public" ? "public" : "project",projectId);
      const candidates = scoped.filter(task => compatibleRole(task, role) && (workspace ? !!task.workspace && sameWorkDirectory(workspace,task.workspace) && workspace.permissionMode === task.workspace.permissionMode && workspace.permissionSessionId === task.workspace.permissionSessionId : !task.workspace));
      const prior = candidates.find(r => r.id === input.reuseTaskId);
      if (input.reuseTaskId && !freshResearch && !scoped.some(r => r.id === input.reuseTaskId)) throw new Error("指定的资料会话不属于本次可用范围。请重新查看候选。");
      if (requested && mustReuse && !prior) throw new Error("模板或资料范围已变化，原会话无法安全续用。");
      if (mustReuse && !candidates.length) return toolResult({ status: "no_matching_session", instruction: "用户要求沿用，但没有可恢复的同类调查。请核对所指事项。" });
      const canChooseNew = !mustReuse && input.newSessionReason === "different_topic";
      if (!prior && !requested && candidates.length && !canChooseNew && (mustReuse || /^(?:那|再|还是|接着|继续)/u.test(text) || hasRelatedCandidate(candidates, title + " " + instruction))) {
        return toolResult({ status: "choose_session", ...researchChoices(candidates, title + " " + instruction, input.candidateOffset),
          instruction: "此次尚未派出任务。结合用户意图、候选和对话上下文，复用时再次调用并传 reuseTaskId。可通过 candidateOffset 查看后续页。没有相关会话则保留原派单参数并注明 different_topic。" });
      }
      const id = randomUUID();
      const task: MintBotTaskRun = { id, runId: id, preparedRole: role, agentId: prior?.agentId ?? id, projectId, workspace, reportPath:input.reportPath, requiresReport:input.reportPath ? true : reportRequirement(text) ?? requested?.requiresReport, researchScope: scope,
        revision: 1, requestId, title, instruction, receivedDay: userDay, finalOnly:resultOnly, muted: input.quietQuote ? true : undefined, kind: "research", state: "recorded" };
      startOwnedTask(task);
      dispatched.set(key, task);
      return acceptTask(task, callId, input.replyOnAccept);
    }

    customTools.push(defineTool({
      name: "dispatch_agent", label: "安排后台任务",
      description: "选择内置角色和交付目标。资料调查可选登记项目查本地材料；Builder 负责实施与运行，Evaluator 用于独立验收。相关工作传 reuseTaskId，新主题可传 different_topic。独立的公开查询或点名原项目的续做，如果本轮原话已足够，标题和说明直接选本轮原话，由宿主核对可用会话。需要引用旧资料时按资料所属范围派单。当前发言的最后一个动作才传 replyOnAccept；普通任务填自然接话，只要最终结果填空字符串；还有动作时省略此字段。quietQuote 只用于等用户询问才回报。",
      parameters: {type:"object", additionalProperties:false, properties:{
        role:{type:"string", enum:callableTemplates("mintbot").list().items.map(item => item.id)},
        memoryScopes: workerMemoryParameter,
        project:{type:"string",description:"用户要读取本机资料或操作的登记项目。公开调查请省略。"}, reportPath:{type:"string",description:"仅资料角色，可选本轮用户点名的项目内报告相对路径"}, title:{type:"string"}, instruction:{type:"string"},
        contextScope:{type:"string",enum:["public","project"]}, readOnly:{type:"boolean"}, disableWeb:{type:"boolean"},
        verificationChecks:{type:"array",description:"项目有多项必做验证时逐项提供。command 对应同一项的实际命令。quote 引用用户本轮要求。预期非零退出码须有用户原话。",items:{
          type:"object",properties:{label:{type:"string"},command:{type:"string"},quote:{type:"string"},expectedExitCode:{type:"integer"}},required:["label","command","quote"],
        }},
        reuseTaskId:{type:"string"}, newSessionReason:{type:"string",enum:["different_topic","independent"]},
        candidateOffset:{type:"integer",minimum:0}, replyOnAccept:{type:"string"}, quietQuote:{type:"string"},
      }, required:["role","title","instruction"]},
      async execute(callId, raw) {
        const input = dispatchSchema.parse(raw);
        const role = prepareTemplate(callableTemplates("mintbot"), input.role);
        if (input.reportPath && role.profile !== "web-research") throw new Error("reportPath 仅适用于资料调查。");
        if (input.verificationChecks && role.profile === "web-research") throw new Error("验证项仅适用于项目执行。");
        return role.profile === "web-research" ? dispatchResearch(callId, input) : dispatchWork(callId, input);
      },
    }));

    const updateSchema = z.object({
      taskId:z.uuid(), execution:z.number().int().positive(), action:z.enum(["note","scope","continue","stop","mute","unmute"]),
      text:z.string().trim().min(1).max(12000).optional(), scopeVersion:z.number().int().positive().optional(), answerTo:z.string().min(1).optional(),verificationChecks:verificationChecks.optional(),
      reportPath:z.string().min(1).optional(), publicOnly:z.boolean().optional(), disableWeb:z.boolean().optional(), requiredQuote:z.string().trim().min(2).max(1000).optional(),
    }).strict();
    async function appendTask(input: z.infer<typeof updateSchema> & {kind:"note"|"scope";text:string}) {
      signal.throwIfAborted();
      if (independentResearch(text)) throw new Error("独立验证需要新的调查会话。");
      const disableWeb = !!input.disableWeb;
      const authorize = () => {
        if (!authorizesTaskAmendment(text,input.text,input.kind,disableWeb)) {
          throw new Error("任务追加须来自用户本轮直接提出的补充或改口。");
        }
      };
      const task = latest(input.taskId);
      if (task?.kind === "session") {
        if (task.revision !== input.execution) throw new Error("任务执行版次已变化。");
        const control = await projectControl(task, origin);
        signal.throwIfAborted();
        if (!control.live()) throw new Error("原执行已经结束。");
        if (disableWeb || input.requiredQuote || input.reportPath) throw new Error("普通会话仅支持本轮文本引导。");
        if (input.kind === "scope" && input.scopeVersion === undefined) throw new Error("修改范围需要当前范围版本。");
        if (input.scopeVersion !== undefined && ledger.scope(task.runId).version !== input.scopeVersion) throw new Error("范围已变化，请核对后再追加。");
        authorize();
        const key = requestId + "/" + createHash("sha256").update(JSON.stringify(input)).digest("hex");
        return toolResult(ledger.append(task.id,task.revision,key,input.text,input.kind,false,undefined,input.scopeVersion));
      }
      if (!task || !ownedTask(task)) throw new Error("找不到该后台任务，请按任务编号重新定位。");
      if (task.revision !== input.execution) throw new Error("任务执行版次已变化，请重新核对。");
      if (input.answerTo && (input.kind !== "note" || !ledger.openDecisions(task.runId).some(q=>q.key===input.answerTo))) throw new Error("请选择当前任务待回答的问题。");
      if (input.verificationChecks && (task.kind!=="work" || input.kind!=="scope")) throw new Error("仅项目范围更新可修订验收项。");
      if (input.kind === "scope" && input.scopeVersion === undefined) throw new Error("更改范围需要先查看当前范围版本。");
      if (input.scopeVersion !== undefined && ledger.scope(task.runId).version !== input.scopeVersion) throw new Error("范围已变化，请核对后再追加。");
      if (input.reportPath) {
        if (!task.workspace || task.kind !== "research" || !requestsDocument(text) || !explicitlyNamesFile(text,input.reportPath) || !/\.(?:md|txt)$/iu.test(input.reportPath))
          throw new Error("请指定本轮调查的报告位置。");
        checkedFile(task.workspace,input.reportPath,true);
      }
      const requiresReport = input.reportPath ? true : reportRequirement(text);
      if (input.requiredQuote && !authorizedContinuation(text, input.requiredQuote)) throw new Error("续做需要用户明确的必做要求。");
      if (!inboxes.has(task.runId) || !["queued", "recorded", "running"].includes(task.state) || ledger.finalReport(task.runId)) {
        if(input.answerTo && (task.state==="attention" || ledger.finalReport(task.runId))) return toolResult(continueOwned(task,input.text,requestId,input.scopeVersion ?? task.scopeVersion ?? 1,{answerTo:input.answerTo}));
        // The correction was accepted before publication. Bind it to a new
        // revision of this same finished read-only task, invalidating its old delivery.
        if (task.kind === "research" && input.kind === "scope" && (["result","attention"].includes(task.state) || ledger.finalReport(task.runId))) {
          authorize();
          const receipt = reviseUnpublishedResearch(task, input.text, requestId, userDay, {
            sourceProjectId: researchProject, publicOnly: !!input.publicOnly && !hasProjectMaterial, disableWeb,
            isolated: crossProjectHistory, hasProjectMaterial, requiresReport, reportPath:input.reportPath,
          });
          return toolResult({ ...receipt, status: "revised" });
        }
        if (task.kind==="work" && input.kind==="scope" && (["result","attention"].includes(task.state) || ledger.finalReport(task.runId))) {
          authorize();
          await projectTarget(undefined,task);
          signal.throwIfAborted();
          return toolResult(continueOwned(task,input.text,requestId,input.scopeVersion!,{replace:true,day:userDay,
            verificationTargets:input.verificationChecks===undefined ? undefined : planProjectVerification(text,input.verificationChecks) ?? []}));
        }
        return toolResult({ ...taskLabel(task), status: "intake_closed", received: false,
          nextAction: task.kind === "work" ? "本轮已结束，只有用户明确要求续做时才用 dispatch_agent 和原 reuseTaskId 启动新一轮。" : "本次追加尚未执行。用户若在追问或要求原调查再核对，立即调用 dispatch_agent，传 reuseTaskId、这次的任务说明和资料范围。只问已有结果时可以读取原答复。",
          reuseTaskId: task.id });
      }
      authorize();
      const mode = projectModes.get(task.runId)?.() ?? (task.workspace && effectiveWorkMode(store,task.workspace));
      if (task.kind === "work" && disableWeb && task.preparedRole?.profile !== "project-read" && !task.preparedRole?.readOnly && task.workspace?.permissionMode !== "readonly" && mode !== "readonly") {
        stopResearch(task);
        return toolResult({ status: "stopping", instruction: "已要求停止原执行。通用命令不能保证离线，后续可使用禁网的只读调查。请核对已执行的操作。" });
      }
      const key = requestId + "/" + createHash("sha256").update(JSON.stringify(input)).digest("hex");
      const receipt = ledger.append(task.id, input.execution, key, input.text, input.kind, disableWeb, input.requiredQuote, input.scopeVersion,
        { projectId: hasProjectMaterial ? researchProject : task.workspace ? task.projectId : researchProject, publicOnly: !!input.publicOnly && !hasProjectMaterial, isolated: crossProjectHistory, day: userDay, requiresReport, reportPath:input.reportPath,answerTo:input.answerTo,verificationTargets:input.verificationChecks === undefined ? undefined : planProjectVerification(text,input.verificationChecks) ?? [] });
      if (input.kind === "scope" || disableWeb) inboxes.get(task.runId)?.restrict();
      return toolResult(receipt);
    }
    if (grouped) customTools.push(defineTool({
      name: "wait_for_task_reports", label: "登记后续处理条件",
      description: "仅在用户明确要求结果齐备后汇总，或遇到决策时询问，登记同一主会话已派任务的后续工作。quote 必须逐字引用用户本轮的后续授权。notifyQuote 仅在用户明确要求主动告知时提供。",
      parameters: { type: "object", properties: { taskIds: { type: "array", items: { type: "string" } }, when: { type: "string", enum: ["results", "decision"] },
        quote: { type: "string" }, replyOnAccept:{type:"string",description:"这是最后一个动作时填接话，只要最终结果填空字符串"}, notifyQuote: { type: "string" },
        evidenceRequired: { type: "string", enum: ["reports", "test_runs"], description: "要等实际执行测试完成才处理时选 test_runs；只需基于已有材料时选 reports。" } }, required: ["taskIds", "when", "quote"] },
      async execute(callId: string, raw: unknown) {
        signal.throwIfAborted();
        const input = z.object({ taskIds: z.array(z.uuid()).min(1).max(12), when: z.enum(["results", "decision"]),
          evidenceRequired: z.enum(["reports", "test_runs"]).optional(), quote: z.string().trim().min(2).max(2000), replyOnAccept:z.string().trim().max(300).optional(), notifyQuote: z.string().trim().min(2).max(2000).optional() }).parse(raw);
        if (!text.includes(input.quote) || (input.notifyQuote && !text.includes(input.notifyQuote))) throw new Error("找不到本轮用户的后续授权。");
        if (!authorizedWait(text, input.quote, input.when, input.notifyQuote)) throw new Error("本轮没有明确授权这个后续条件或主动通知。");
        const allOwned = input.taskIds.every(id => ownedTask(latest(id)));
        const quiet = authorizedResearchControl(text, "mute");
        const receipt = toolResult(ledger.waitFor(input.taskIds, input.when, input.quote, input.notifyQuote, requestId, allOwned && !quiet, allOwned && quiet,
          requiresTestRuns(text, input.evidenceRequired === "test_runs"), requiresPassingTests(text)));
        return finishOnAcceptance(receipt,callId,input.replyOnAccept);
      },
    }));
    customTools.push(defineTool({
      name: "update_task", label: "更新后台任务",
      description: "note 补资料，scope 改当前范围并传 scopeVersion，text 使用用户本轮直接提出的原话。stop 停止，mute 暂缓回报，unmute 恢复回报。用户直接要求原任务结束后续做时用 continue，传原执行、scopeVersion 和用户本轮原话。",
      parameters: {type:"object", additionalProperties:false, properties:{
        action:{type:"string",enum:["note","scope","continue","stop","mute","unmute"]},taskId:{type:"string"},execution:{type:"integer"},
        answerTo:{type:"string"},verificationChecks:verificationParameter,text:{type:"string"},scopeVersion:{type:"integer"},reportPath:{type:"string"},publicOnly:{type:"boolean"},disableWeb:{type:"boolean"},requiredQuote:{type:"string"},
      },required:["action","taskId","execution"]},
      async execute(_id, raw) {
        const input = updateSchema.parse(raw);
        if (input.action === "continue") {
          signal.throwIfAborted();
          const task = latest(input.taskId);
          if (!task || task.revision !== input.execution || input.scopeVersion === undefined || !input.text || !isDirectTaskQuote(text,input.text)) {
            throw new Error("续做须核对原执行和范围版本，并传入本轮用户直接提出的后续要求。");
          }
          if (!input.answerTo && !requestsContinuation(text)) throw new Error("本轮没有要求续做原任务。");
          if (task.workspace) await projectTarget(undefined,task);
          else if (task.kind === "research" && task.researchScope !== "public" && task.projectId !== researchProject) {
            const sameProject=task.projectId && task.projectId===sourceId && [...currentReadProjects].every(project=>project===task.projectId) &&
              indexDeliveryEvidence(ledger.all()).forRun(task).every(project=>project===task.projectId);
            if (!sameProject) throw new Error("请核对原项目后续做。");
          }
          signal.throwIfAborted();
          return toolResult(continueOwned(task,input.text,requestId,input.scopeVersion,{userText:text,answerTo:input.answerTo,verificationTargets:input.verificationChecks===undefined?undefined:planProjectVerification(text,input.verificationChecks)??[]}));
        }
        if (input.action === "note" || input.action === "scope") {
          return appendTask({...input,kind:input.action,text:z.string().min(1).parse(input.text)});
        }
        signal.throwIfAborted();
        if (!authorizedResearchControl(text, input.action)) throw new Error("本轮没有相应的直接要求，任务保持原状态。");
        const task = latest(input.taskId);
        if (task?.kind === "parent" && task.revision === input.execution && input.action === "stop") {
          cancelParent(task);
          return toolResult(taskLabel(latest(task.id)!));
        }
        if (task?.kind === "session" && task.revision === input.execution && input.action === "stop") {
          await stopSessionTask(task,origin);
          return toolResult(taskLabel(latest(task.id)!));
        }
        if (!task || (!ownedTask(task) && !task.trackedSession) || task.revision !== input.execution) throw new Error("目标执行已变化，请重新查询。");
        if (input.action === "mute" || input.action === "unmute") return toolResult(ledger.setMuted(task.id, task.runId, input.action === "mute"));
        await reconcile(task);
        signal.throwIfAborted();
        if (latest(task.id)?.runId !== task.runId) throw new Error("任务版次已变化。");
        const withdrawn = stopResearch(task);
        return toolResult({ ...taskLabel(latest(task.id)!), deliveryWithdrawn: !!withdrawn });
      },
    }));
    customTools.push(...webTools);
    const memory = agents.memory;
    const intent = botMemoryIntent(text);
    let session: AgentSession;
    const memoryContext = (): MintBotMemoryContext => {
      const usage = session.getContextUsage();
      return { sessionId: session.sessionId, projectPath: directory, entries: session.sessionManager.getBranch(),
        signal, readOnly: initialWriteMode === "readonly" || workMode(store, sourceSession) === "readonly",
        ...(usage ? { usage: { tokens: usage.tokens, contextWindow: usage.contextWindow } } : {}) };
    };
    const readMemory = memory ? async () => {
      try {
        const reference = await memory.reference(memoryContext(), text, "bot");
        if (!reference) return;
        retainedMaterial=true;
        rememberMaterialSource(undefined,true);
        return { customType: "easymint_memory", content: reference, display: false,
          details: { mintbotTaskRead: localReadScope(generation) } };
      }
      catch (error) { console.warn("[mintbot] Global memory unavailable:", (error as Error).message); return undefined; }
    } : undefined;
    if (memory?.settings().enabled) {
      customTools.push(...await createMintBotMemoryTools(memory, memoryContext, text, {
        readOnly: initialWriteMode === "readonly",
        readEvidence: hasEvidence => localReadDetails(undefined, hasEvidence),
      }), createProjectMemoryReadTool(defineTool, projects, () => store.getDataDir(),
        () => !signal.aborted && memory.canRead(session.sessionId), ids => localReadDetails(ids)));
    }
    const releaseMemory = memory?.holdForeground();
    try {
      session = await openAgent({systemPrompt:profiles.replyPrompt() + "\n本轮来源窗口（数据） " + context, file:sessionFile, customTools,
        memoryReference: readMemory, canUseMemory: () => !signal.aborted && (memory?.canRead(session.sessionId) ?? false),
        foregroundPolicy:{signal,cutoff,reportSequence}});
    } catch (error) {
      releaseMemory?.();
      throw error;
    }
    try {
      const materialSources = await deliveredContext(session, ledger, inputs, generation, cutoff, text, signal, reportSequence);
      retainedMaterial = materialSources.size > 0;
      for (const project of materialSources) rememberMaterialSource(project ?? undefined,true);
      const payload = attachmentPrompt(text, files);
      if (payload.images.length && !session.model?.input.includes("image")) throw new Error("当前助手模型不支持图片，请在设置中更换模型。");
      signal.throwIfAborted();
      session.sessionManager.appendCustomEntry("mintbot-input", requestId);
      await promptWithStop(session, payload.text, signal, undefined, payload.images);
      const last = session.messages.at(-1);
      if (directReply && !signal.aborted && last?.role === "toolResult" && !last.isError && last.toolCallId === directReply.callId) {
        // Persist the model's own acceptance sentence through Pi after tool settlement.
        // It is conversation history and must never become an instruction to the child.
        if (directReply.text) await session.sendCustomMessage({ customType: "mintbot-ack", display: false,
          content: "你此前已发给用户的回复（历史资料）：" + JSON.stringify(directReply.text),
          details: { requestId, text: directReply.text } }, { triggerTurn: false });
        session.sessionManager.appendCustomEntry("mintbot-input-end", requestId);
      }
      if (last?.role === "assistant" && last.stopReason === "length") throw new Error("回复达到输出上限，请缩小范围后再试。");
      if (last?.role === "assistant" && last.stopReason === "error") {
        throw new Error(last.errorMessage ?? "模型请求失败。");
      }
      if (last?.role === "assistant" && last.stopReason === "stop" && readScopes.size && !signal.aborted) {
        coveredReply = { requestId, refs: Array.from(readScopes, ([runId, version]) => ({ runId, version })), answer: messageText(last.content) };
      }
      if (!signal.aborted && last?.role === "assistant" && last.stopReason === "stop" && readFiles.size) {
        session.sessionManager.appendCustomEntry("mintbot-file-refs",{requestId,refs:Array.from(readFiles,([owner,version])=>({owner,version}))});
      }
      if (!signal.aborted && session.model?.contextWindow) {
        const sample = mintBotBudgetSample(session);
        if (sample) session.sessionManager.appendCustomEntry("mintbot-budget",sample);
      }
      if (!signal.aborted && last?.role === "assistant" && last.stopReason === "stop") session.sessionManager.appendCustomEntry("mintbot-input-end", requestId);
      if (intent === "decision" && last?.role === "assistant" && last.stopReason === "stop" && !files.length && !signal.aborted) {
        try {
          const context = memoryContext();
          if (!context.readOnly) await memory?.capture(context, sessionFile, true);
        }
        catch (error) { console.warn("[mintbot] Memory capture failed:", (error as Error).message); }
      }
    } finally {
      releaseMemory?.();
      await disposePiSession(session);
    }
  }

  ipcMain.handle("mintbot:profile", () => profile());
  ipcMain.handle("mintbot:role-settings", () => profiles.role());
  ipcMain.handle("mintbot:save-role-settings", (_event, input: unknown) => profiles.saveRole(input));
  ipcMain.handle("mintbot:unread", async () => {
    await unreadReady;
    return Math.max(0, await timeline.replyCount() - repliesRead);
  });
  ipcMain.handle("mintbot:save-profile", async (_event, input: unknown) => {
    const { name, preferences } = z.object({
      name: z.string().trim().min(1).max(60).optional(),
      preferences: z.object({ style: z.enum(MINTBOT_STYLES).optional(), model: selectedModelSchema.nullable().optional(), chatThinking: z.enum(MINTBOT_THINKING).optional() }).optional(),
    }).parse(input);
    const { style, model, chatThinking } = preferences ?? {};
    const cycle = host.cycle();
    if (model) {
      const { models } = await currentBotModels();
      if (!models.some(candidate => candidate.provider === model.provider && candidate.id === model.id)) {
        throw new Error("所选供应商的模型已不可用，请重新选择。");
      }
    }
    if (!host.active() || host.cycle() !== cycle) throw new Error("MiBo 设置已变化，请重新打开。");
    const next: Partial<MintBotProfile> = {};
    if (name !== undefined) next.name = name;
    if (style !== undefined) next.style = style;
    if (model !== undefined) next.model = model ?? undefined;
    if (chatThinking !== undefined) next.chatThinking = chatThinking;
    if (!Object.keys(next).length) return profile();
    const saved = saveProfile(next);
    idle.activity();
    return saved;
  });
  ipcMain.handle("mintbot:open", async (event, value: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner === botWindow) return;
    idle.activity();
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
      webPreferences: { preload, additionalArguments: ["--em-mintbot-window"], contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    host.registerBotWindow(window.webContents);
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
      displayedReplyCount = 0;
      attachments.clear();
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

  const botOnly = (event: Electron.IpcMainInvokeEvent) => {
    if (!host.active() || !botWindow || event.sender.id !== botWindow.webContents.id || event.senderFrame !== event.sender.mainFrame) throw new Error("请在 MintBot 窗口操作。");
  };

  ipcMain.handle("mintbot:activity",event=>{botOnly(event);idle.activity();});
  ipcMain.handle("mintbot:mark-read", async (event, value: unknown) => {
    botOnly(event);
    const { generation: requestedGeneration, replyCount } = z.object({
      generation: z.string(),
      replyCount: z.number().int().nonnegative(),
    }).strict().parse(value);
    await unreadReady;
    botOnly(event);
    // Only the focused Bot window can acknowledge a snapshot it has received.
    if (requestedGeneration !== generation || replyCount > displayedReplyCount || !botWindow?.isFocused()) return false;
    if (replyCount > repliesRead) {
      inputs.markRepliesRead(replyCount);
      repliesRead = replyCount;
      notify(true);
    }
    return true;
  });

  const runKey = z.object({ taskId: z.uuid(), runId: z.uuid() });
  ipcMain.handle("mintbot:models", async () => {
    const { runtime, defaultModel, models } = await currentBotModels();
    const configured = store.getSettings().apiProviders?.configs;
    return models.map(model => ({
      provider: model.provider, providerLabel: configured?.[model.provider]?.name || runtime.getProvider(model.provider)?.name || model.provider, id: model.id, label: model.name,
      thinking: (supportedThinkingLevelsOfSpec(model) ?? ["off"]) as ThinkingLevelValue[],
      isDefault: model.provider === defaultModel?.provider && model.id === defaultModel.id,
    }));
  });
  function addDraftFiles(files: Awaited<ReturnType<typeof readMintBotAttachment>>[]) {
    checkAttachmentCount(attachments.size + files.length);
    for (const file of files) attachments.set(file.id, file);
    return files.map(attachmentInfo);
  }

  ipcMain.handle("mintbot:add-attachments", (event, raw:unknown) => {
    botOnly(event);
    if (Array.isArray(raw)) checkAttachmentCount(attachments.size + raw.length);
    const files = z.array(z.object({
      name: z.string().max(1024), type: z.string().max(128), data: z.instanceof(ArrayBuffer),
    })).parse(raw);
    return addDraftFiles(files.map(uploadedAttachment));
  });
  ipcMain.handle("mintbot:attachment-image", (event, id:unknown) => {
    botOnly(event);
    const image = attachments.get(z.uuid().parse(id))?.image;
    return image && `data:${image.mimeType};base64,${image.data}`;
  });
  ipcMain.handle("mintbot:pick-attachments", async (event, value: unknown) => {
    botOnly(event);
    const kind = z.enum(["image", "file"]).parse(value);
    if (picking) return [];
    picking = true;
    try {
      checkAttachmentCount(attachments.size + 1);
      const filter = kind === "image" ? { name: "Images", extensions: imageExtensions }
        : { name: "Text files", extensions: textExtensions };
      const selected = await dialog.showOpenDialog(botWindow!, {
        properties: ["openFile", "multiSelections"],
        filters: [filter],
      });
      if (selected.canceled) return [];
      checkAttachmentCount(attachments.size + selected.filePaths.length);
      const files = await Promise.all(selected.filePaths.map(file => readMintBotAttachment(file, kind)));
      botOnly(event);
      return addDraftFiles(files);
    } finally { picking = false; }
  });
  ipcMain.handle("mintbot:remove-attachment", (event, id: unknown) => {
    botOnly(event);
    attachments.delete(z.uuid().parse(id));
  });
  ipcMain.handle("mintbot:refresh-tasks", async event => { botOnly(event); await recover(); });
  ipcMain.handle("mintbot:tasks", async event => {
    botOnly(event);
    return currentTasks().map(task => ({ id: task.id, runId: task.runId, revision: task.revision, kind: task.kind, title: task.title, state: task.state, instruction: task.instruction.slice(0, 120) }));
  });
  ipcMain.handle("mintbot:open-delivery", async (event,id:unknown) => {
    botOnly(event);
    const file = inputs.deliveredFile(z.uuid().parse(id));
    if (!file || (!inputs.current(file.owner) && !ledger.all().some(row=>row.runId===file.owner)) || !sameDeliveredFile(file.path,file.identity)) throw new Error("交付文件已经移动或替换。");
    if (noteExtensions.slice(0,2).includes(path.extname(file.path).toLowerCase())) {
      const error = await shell.openPath(file.path);
      if (error) throw new Error(error);
    } else shell.showItemInFolder(file.path);
  });
  ipcMain.handle("mintbot:task-conversation",async (event,raw:unknown) => {
    botOnly(event);
    const {taskId,runId} = runKey.parse(raw);
    const run = ledger.all().find(r => r.id === taskId && r.runId === runId);
    if (run?.trackedSession && run.projectId && run.sessionId) {
      const project=projects.get(run.projectId);
      if(!project?.exists)return [];
      const entries=await readProjectSessionBranch(run.sessionId,project.path);
      botOnly(event);
      return trackedConversation(entries,run.runId,run.instruction,sessionTurns.get(run.runId)?.live() ?? false);
    }
    if (!run || !ownedTask(run)) return [];
    const file = run.kind === "work" ? path.join(directory,"work-"+z.uuid().parse(run.agentId ?? runId)+".jsonl") : researchFile(run.agentId ?? runId);
    if (!existsSync(file)) return [];
    const SM = await getSessionManagerClass();
    botOnly(event);
    return ownedConversation(SM.open(file,directory).getBranch(),runId,run.followUp ?? run.instruction);
  });
  ipcMain.handle("mintbot:task-input",async (event,raw:unknown) => {
    botOnly(event);
    const input = runKey.extend({version:z.number().int().positive(),text:z.string().trim().min(1).max(12000),
      action:z.enum(["note","scope","continue"]),answerTo:z.string().min(1).optional(),requestId:z.uuid()}).parse(raw);
    const task = latest(input.taskId);
    if (!task) throw new Error("任务不存在。");
    if (input.action !== "continue") {
      const previous = ledger.inputReceipt(task.id,input.runId,input.requestId+"/task-dialog");
      if (previous) return previous;
    }
    if (input.action === "continue" && task.requestId === input.requestId) return {version:task.revision,runId:task.runId,status:"recorded"};
    if (task.runId !== input.runId) throw new Error("任务执行版次已变化。");
    if (input.action === "continue") return continueOwned(task,input.text,input.requestId,input.version,{answerTo:input.answerTo});
    if (task.kind === "session") { const control = await projectControl(task,source); botOnly(event); if (!control.live()) throw new Error("原执行已经结束。"); }
    else if (!ownedTask(task) || !inboxes.has(task.runId)) throw new Error("本轮已关闭收件。");
    const receipt = ledger.append(task.id,task.revision,input.requestId+"/task-dialog",input.text,input.action,false,undefined,input.version,
      {projectId:task.projectId,publicOnly:false,day:localDay(),requiresReport:reportRequirement(input.text),answerTo:input.answerTo});
    if (input.action === "scope") inboxes.get(task.runId)?.restrict();
    return receipt;
  });
  async function stopSessionTask(task: MintBotTaskRun,origin: Source | undefined) {
    if (!host.active()) throw new Error("原对话已停用。");
    if (task.state === "queued" && sendingSessions.has(task.runId)) {
      if (activeSource(origin)?.projectId !== task.projectId || origin?.window !== source?.window || origin?.sessionId !== source?.sessionId) throw new Error("请在原项目核对派单。");
      sendingSessions.get(task.runId)!.abort();
      ledger.transition({...task,state:"stopped"});
      return;
    }
    const control = await projectControl(task,origin);
    const stopped = await control.stop();
    if (stopped.stopTimedOut) throw new Error("停止已请求，原执行尚待确认。");
  }
  ipcMain.handle("mintbot:task-runs", async (event, id: unknown) => {
    botOnly(event);
    const taskId = z.uuid().parse(id);
    return ledger.details(taskId).map(run => ({...run,canGuide: run.kind === "session" && !!sessionTurns.get(run.runId)?.live() && activeSource(source)?.projectId === latest(taskId)?.projectId,files:inputs.deliveredFiles(run.runId,run.scopeVersion ?? 1)}));
  });
  ipcMain.handle("mintbot:stop-task", (event, value: unknown) => {
    botOnly(event);
    const { taskId, runId } = runKey.parse(value);
    const task = latest(taskId);
    if (!task || task.runId !== runId) throw new Error("任务版本已变化，请查看当前版本。");
    if (task.kind === "parent") return cancelParent(task);
    if (task.kind === "session") return stopSessionTask(task,source);
    if (!ownedTask(task)) throw new Error("无法停止此类任务。");
    return stopResearch(task);
  });
  ipcMain.handle("mintbot:stop-reply", (event, id: unknown) => {
    botOnly(event);
    if (turn && turn.id === z.uuid().parse(id)) turn.controller.abort();
  });
  ipcMain.handle("mintbot:view", async (event, limit: unknown) => {
    const historyLimit = z.number().int().positive().optional().parse(limit) ?? 80;
    botOnly(event);
    const {messages, hasOlder, sequence, replyCount} = await timeline.page(historyLimit);
    botOnly(event);
    displayedReplyCount = Math.max(displayedReplyCount,replyCount);
    const current = activeSource(source);
    return {
      profile:profile(), messages, hasOlder, sequence, generation, replyCount,
      inputError, busy: !!turn || inputs.pending(), turnId: turn?.id, draftAttachments: [...attachments.values()].map(attachmentInfo),
      target: current && projects.get(current.projectId) ? {
        projectId: current.projectId, sessionId: current.sessionId,
      } : null,
    };
  });
  ipcMain.handle("mintbot:send", async (event, value: unknown) => {
    botOnly(event);
    const { text, requestId = randomUUID(), source: expected, attachmentIds = [], boundary } = z.object({
      source: z.object({ projectId: z.string().nullable(), sessionId: z.string().optional() }).optional(),
      requestId: z.uuid().optional(),
      text: z.string().trim().max(24_000),
      attachmentIds: z.array(z.uuid()).max(attachmentCount).optional(),
      boundary:z.object({generation:z.string(),sequence:z.number().int().nonnegative(),replyToNotice:z.string().min(1).max(1024).optional()}).optional(),
      destination: z.never().optional(),
    }).parse(value);
    if ((boundary && boundary.generation !== generation) || (!boundary && generation !== "initial")) throw new Error("对话已更新，请在当前窗口重新发送。");
    if (inputs.has(requestId)) {
      if(!inputs.current(requestId))throw new Error("该消息属于已清空的对话。");
      for (const id of attachmentIds) attachments.delete(id);
      return "accepted";
    }
    if (restoringInputs && inputError) throw new Error(inputError);
    const origin = activeSource(source);
    if (expected && (expected.projectId !== (origin?.projectId ?? null) || expected.sessionId !== origin?.sessionId)) {
      throw new Error("来源窗口已切换，请核对当前会话后发送。");
    }
    if (ledger.requestRecorded(requestId)) {
      for (const id of attachmentIds) attachments.delete(id);
      return "recorded";
    }
    const files = [...new Set(attachmentIds)].map(id => {
      const file = attachments.get(id);
      if (!file) throw new Error("附件已失效，请重新选择。");
      return file;
    });
    if (!text && !files.length) throw new Error("请输入消息或添加附件。");
    const cutoff = Math.min(boundary?.sequence ?? Infinity,timeline.sequence());
    if (boundary?.replyToNotice && !ledger.notices().some(notice => notice.id === boundary.replyToNotice && notice.sequence <= cutoff)) throw new Error("引用的回报不在本条消息可见的对话中。");
    inputs.accept({ id: requestId, text, files, cutoff, replyToNotice:boundary?.replyToNotice, source: origin ? { projectId: origin.projectId, sessionId: origin.sessionId } : undefined });
    idle.cancel();
    if (origin) acceptedSources.set(requestId, origin);
    for (const file of files) attachments.delete(file.id);
    notify();
    scheduleInputs();
    return "accepted";
  });

  function resolveInputSource(input: AcceptedInput): Source | undefined {
    const remembered = acceptedSources.get(input.id);
    acceptedSources.delete(input.id);
    if (remembered) return activeSource(remembered);
    const original = input.source;
    if (!original?.projectId) return undefined;
    const window = BrowserWindow.getAllWindows().find(win => !win.isDestroyed() && getWindowProjectId(win.id) === original.projectId);
    return window ? { window, projectId: original.projectId, sessionId: original.sessionId } : undefined;
  }

  let processing: Promise<void> | undefined;
  async function processInput(input: AcceptedInput & {receivedAt: number}) {
    const controller = new AbortController();
    latestStartedInputId = input.id;
    turn = { id: input.id, controller, source: input.source };
    notify();
    try {
      await run(input.text, resolveInputSource(input), input.id, controller.signal, input.files, new Date(input.receivedAt), input.source, input.cutoff ?? timeline.legacyCutoff(input.receivedAt), input.replyToNotice);
      inputs.finish(input.id, controller.signal.aborted ? "stopped" : "done");
    } catch (error) {
      inputs.finish(input.id, controller.signal.aborted ? "stopped" : "failed",
        controller.signal.aborted ? undefined : error instanceof Error ? error.message : String(error));
    } finally {
      turn = undefined;
      idle.activity();
      publishReadyReports();
      scheduleWake();
      notify(true);
    }
  }

  let inputError: string | undefined;
  function queueError(error: unknown) {
    inputError = error instanceof Error ? error.message : String(error);
    console.error("[mintbot] Input queue unavailable", error);
    notify();
  }

  let scheduledInput = false;
  let restoringInputs = true;
  function scheduleInputs() {
    if (!host.active() || idle.busy || quitting || turn || restoringInputs || scheduledInput) return;
    scheduledInput = true;
    setImmediate(() => {
      scheduledInput = false;
      if (!host.active() || idle.busy || quitting || turn) return;
      try {
        const input = inputs.claimNext();
        inputError = undefined;
        if (input) processing=processInput(input).finally(()=>{processing=undefined;scheduleInputs();}).catch(queueError);
      } catch (error) { queueError(error); }
    });
  }

  async function restoreInputs() {
    const running = inputs.running();
    if (running.length) {
      const completed = new Set<unknown>();
      if (existsSync(sessionFile)) {
        try {
          const SM = await getSessionManagerClass();
          for (const entry of SM.open(sessionFile, directory).getBranch()) {
            if (entry.type === "custom" && entry.customType === "mintbot-input-end") completed.add(entry.data);
            if (entry.type === "custom_message" && entry.customType === "mintbot-ack") completed.add(acceptanceMessage(entry.details)?.requestId);
          }
        } catch (error) { console.warn("[mintbot] Cannot confirm interrupted input from transcript", error); }
      }
      for (const id of running) {
        if (completed.has(id) || ledger.hasPresentedReply(id)) inputs.finish(id, "done");
        else if (inputs.pendingFiles(id).length) inputs.finish(id,"interrupted","文件操作中断，请先核对这些文件：" + inputs.pendingFiles(id).join("、"));
        else if (inputs.deliveredFiles(id,1).length) inputs.finish(id,"interrupted","回复中断，已保存的文件附在这条消息中。");
        else inputs.finish(id, "interrupted", ledger.requestRecorded(id)
          ? "回复中断。已登记的任务可以在任务记录中查看。"
          : "回复中断，请根据已有结果决定是否继续。");
      }
    }
    restoringInputs = false;
    scheduleInputs();
  }
  const restored=restoreInputs().then(()=>idle.activity()).catch(queueError);
  return {
    async pause(retire:boolean) {
      const maintenance=idle.cancel();
      const window=botWindow;
      if(window && !window.isDestroyed())window.destroy();
      botWindow=undefined; source=undefined;
      attachments.clear(); acceptedSources.clear();
      releaseSourceListeners?.(); releaseSourceListeners=undefined;
      turn?.controller.abort(); parentControl?.abort();
      if(retire){
        quitting=true;
        unsubscribe();
        app.removeListener("before-quit",onQuit);
        for(const controller of sendingSessions.values())controller.abort();
        for(const controller of runningWorkers.values())controller.abort();
      }
      await Promise.all([restored,unreadReady]);
      await Promise.all([maintenance,processing]);
    },
    resume(){
      if(quitting)return;
      const ready=existsSync(taskFile)?recover():Promise.resolve();
      void ready.then(()=>{idle.activity();scheduleInputs();scheduleDelivery();scheduleWake();}).catch(queueError);
    },
  };
}
