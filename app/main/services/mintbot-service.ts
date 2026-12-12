import { officeWorkbookTool, restoreOfficeFiles } from "./mibo-office";
import {MintBotTodos} from "./mintbot-todos";
import { conversationArtifactGuidance } from "./conversation-artifact-guidance";
import {miboTodoTool} from "./mibo-todo-tool";
import {pinChecklistItemInputSchema} from "../../shared/pin-checklist";
import { getPromptDefaults } from "./system-prompt-manager";
import { researchCandidates, researchJournalAllowed, rankTaskCandidates, MintBotAgentPool } from "./mintbot-agent-pool";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, powerMonitor, shell } from "electron";
import { z } from "zod";
import { MINTBOT_STYLES, MINTBOT_THINKING, MINTBOT_TOPIC_STATES } from "../../shared/mintbot";
import type { MintBotCompanionState, MintBotProfile, MintBotSource, MintBotTaskRun, MintBotTopicDetails } from "../../shared/mintbot";
import type { AgentService } from "./agent-service";
import { appEventBus } from "./app-event-bus";
import { createMintBotHistoryTools, projectResearchHistory, type MintBotProjectReader } from "./mintbot-history-mcp";
import { createWebTools } from "./builtin-mcp";
import { RESEARCH_TEMPLATE_ID, type PreparedRole } from "../../shared/agent-templates";
import { assertBundledRole, legacyResearchRole, legacyWebRole, callableTemplates, prepareTemplate, sameTemplateHistory, templateCatalogHint } from "./agent-templates";
import { materialTools, reportLocation, checkedFile, sameDeliveredFile, noteExtensions } from "./agent-materials";
import { createBotFileTool, explicitlyNamesFile, requestsDocument, saveDelivery } from "./mintbot-files";
import { bindProjectDirectory, type ProjectDirectory } from "./project-directory";
import { canonicalPolicyPath, isWithin } from "./permission/access-policy";
import { workerLoadout } from "./tool-registry";
import { MintBotHandoff, ownedTask, taskLabel, openRun, type MintBotMainEvent, type MintBotMainDisposition, type MintBotDeliveryReceipt } from "./mintbot-handoff";
import type { BotHost } from "./mintbot-lifecycle";
import { botDirectory, botChildSessionFile, botSessionFile, botTaskFile } from "./mintbot-generation";
import { mintBotSessionDirectory } from "./mintbot-session-directory";
import { botSessionFactory } from "./mintbot-session";
import { deliveredContext, selectReport, localReadScope, taskReadScope } from "./mintbot-delivery-context";
import { MintBotMainQueue, observedRead, verifiesRead, type MintBotReadCheck } from "./mintbot-main-turn";
import { backgroundPublications, beginMintBotEvent, endMintBotEvent, mintBotFollowUpEnd, mintBotFollowUpStart, mintBotReactionEmoji, mintBotReactionType, mintBotScheduleEnd, mintBotScheduleStart, mintBotTaskEventMessage, readMintBotReaction, recordMintBotEventDisposition, readMintBotEventDisposition, storedMainReply, taskReplyOutcome, type MintBotWakeContext } from "./mintbot-event-journal";
import { indexDeliveryEvidence } from "./mintbot-evidence";
import { MintBotTimeline, acceptanceMessage } from "./mintbot-timeline";
import { authorizesOrdinarySessionRequest } from "./mintbot-tasks";
import { MintBotInputs, type AcceptedInput } from "./mintbot-inputs";
import { createFollowUpTool, watchChange, type FollowUpNotice } from "./mintbot-follow-ups";
import { checkMintBotFollowUp, MintBotFollowUpClock } from "./mintbot-follow-up-worker";
import type { MintBotTopicReference } from "./mintbot-topics";
import { bindRegisteredWorkProject, effectiveWorkMode, openProjectWorker, planProjectVerification, sameWorkDirectory, workMode } from "./mintbot-project-work";
import { ownedConversation, trackedConversation, projectOutcome, type ProjectTurnControl } from "./mintbot-task-chat";
import { ResearchInbox } from "./mintbot-inbox";
import { assistantStageText, dateBoundInstruction, latestTaskRuns, messageText, promptWithStop, terminalReply } from "./mintbot-tasks";
import type { AgentSession } from "./pi-sdk";
import { createMintBotMemoryTools, type MintBotMemoryContext } from "./mintbot-memory";
import { createProjectMemoryReadTool } from "./mintbot-project-memory";
import { resolveMintBotModel, sourceWorkerSettings } from "./mintbot-model";
import { mintBotProfileStore,parseMiBoAppearance } from "./mintbot-profile";
import { bindWorkerMemory, workerMemoryParameter, workerMemoryScopes, workerMemoryTools } from "./memory/worker-read";
import { createMintBotEnvironmentTool } from "./mintbot-environment";
import { mintbotReactionPreference, mintbotResearchDelivery } from "./mintbot";
import { attachmentInfo, attachmentPrompt, pastedTextIsRequest, readMintBotAttachment, uploadedAttachment, uploadedPastedAttachment } from "./mintbot-attachments";
import { createMintBotPastedTextTool, pastedHistoryMessages } from "./mintbot-pasted-text";
import { createMintBotPastedDraftStore } from "./mintbot-pasted-drafts";
import { pastedTextStore } from "./pasted-text";
import { attachmentCount, checkAttachmentCount, imageExtensions, textExtensions } from "../../shared/mintbot-attachments";
import { mintBotBudgetSample, MintBotIdle } from "./mintbot-compaction";
import type { ThinkingLevelValue } from "../../shared/thinking-levels";
import { supportedThinkingLevelsOfSpec } from "./pi-init-static";
import { getActiveModel, getModelRuntime } from "./pi-init";
import { disposePiSession } from "./pi-session";
import { getDefineToolFn, getSessionManagerClass, type ToolDefinition } from "./pi-sdk";
import { checkLocalSessionTarget, localMintBotProjectSessions, localSessionOperationId, localSessionTarget, requireLocalProjectSession } from "./mintbot-local-sessions";
import type { MintBotProjectSessions } from "../../shared/mintbot-project-sessions";
import { getWindowProjectId } from "./window-manager";
import { getSessionInfo, getSessionMessages } from "./session-service";
import { historyTool, projectSessionReadCondition, readProjectSessionBranch } from "./project-session-read";
import type { SessionCoordinator } from "./session-coordinator";
import type { ProjectService } from "./project-service";
import type { Store } from "./store";
import type { ScheduledSessionOperation, ScheduledSessionTarget, ScheduledTask } from "../../shared/scheduled-tasks";
import { splitMiBoProject, type MiBoHostRuntime } from "../../shared/mibo-runtime";
import { activateMiBoTools, miBoModuleTools, type MiBoDeviceDirectory } from "./mibo-modules";
import { watchMiBoUsage, type MiBoUsageSink } from "./mibo-token-usage";
import type { ScheduledExecution, ScheduledExecutionResult, ScheduledTasks } from "./schedule/service";
import { createAssistantScheduleReadTool, createAssistantScheduleUpdateTool, createImportantUpdateTool, createScheduleTool } from "./schedule/tool";
import { scheduledTopic } from "./schedule/topics";
import { scheduledInstruction, scheduledReply } from "./schedule/conversation";
import { maskSecrets } from "../utils/secret-mask";
import { cancellable } from "./form-assist-service";
import { summarizeVoiceCall } from "./mibo-voice-summary";
import { voiceHistory,withVoiceReceipts } from "./mintbot-voice-history";
import { voiceRecord } from "../../shared/mibo-voice";
import {fragmentsBeforeVoiceRequest,spokenQuote,voiceLines} from "./mibo-voice-lines";
import {voiceCitation} from "../../shared/mibo-voice";
import {setTimeout as delay} from "node:timers/promises";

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

type DeviceReceipt = Partial<MintBotTaskRun> & {basis?:number};

import { MiBoFileStore, type MiBoFileReceipt } from "./mibo-file-store";
import { openMiBoFile, openMiBoReceiptFile, readMiBoReceiptBytes } from "./mibo-file-source";

import { ordinaryFileTool,type OrdinaryFilePort } from "./mibo-ordinary-file-tool";
export interface MintBotDevice {
  ordinaryFiles?:OrdinaryFilePort;
  exportFile?(task:MintBotTaskRun,relative:string,id:string,owner:string,signal?:AbortSignal):Promise<MiBoFileReceipt>;
  projectHistory: MintBotProjectReader;
  projectSessions?: MintBotProjectSessions;
  receipt?(run: MintBotTaskRun): Promise<DeviceReceipt | undefined>;
  stop?(run: MintBotTaskRun): Promise<void>;
  guide?(run: MintBotTaskRun, text: string, kind: "note" | "scope", key: string, version: number, signal?: AbortSignal): Promise<void>;
  hold?(run: MintBotTaskRun, paused: boolean): Promise<void>;
  conversation?(run: MintBotTaskRun): Promise<import("../../shared/mintbot").MintBotMessage[]>;
  scheduleTarget?(projectId: string, sessionId: string, signal: AbortSignal): Promise<Extract<ScheduledSessionTarget, {kind: "development"}>>;
}

interface ScheduledChatJob {
  task: ScheduledTask;
  run: ScheduledExecution;
  resolve(result: ScheduledExecutionResult): void;
  reject(error: unknown): void;
  release(): void;
  waitingForReports?: boolean;
}

export interface HeadlessMintBotPort {
  notifyMessage?(publication: string): void;
  emit(channel: string, value?: unknown): void;
  enabled(capability: string): boolean;
  hostRuntime: MiBoHostRuntime;
  usage?: MiBoUsageSink;
  devices?: MiBoDeviceDirectory;
}

function unavailable(tool:ToolDefinition):ToolDefinition {
  return {...tool, async execute(){throw new Error("当前回合没有此工具所需的授权或任务来源。");}};
}

function followUpNoteTool(mark:()=>void):ToolDefinition {
  return {
    name:"note_follow_up", label:"记下这条关注结果", executionMode:"sequential",
    description:"用户已知道这项进展，或这条进展对当前关注已无意义时，只记下结果。需要告诉用户时直接回复。",
    parameters:{ type:"object", additionalProperties:false, properties:{} },
    async execute(){mark();return {...toolResult({noted:true}),terminate:true};},
  };
}

export function createBotRuntime(host:BotHost, store:Store, coordinator:SessionCoordinator, projects:ProjectService, agents:AgentService, rendererUrl:string, preload:string, device:MintBotDevice, schedules?: ScheduledTasks, headless?: HeadlessMintBotPort) {
  const ipcMain = host;
  const {generation}=host;
  const sessionFile = botSessionFile(host.base, generation);
  const directory = path.dirname(sessionFile);
  const workerFile = (task: Pick<MintBotTaskRun, "kind" | "agentId" | "runId">) =>
    botChildSessionFile(host.base, generation, task.kind === "work" ? "work" : "research", task.agentId ?? task.runId);
  const profiles = mintBotProfileStore(host.base);
  const profile = profiles.profile;
  // The hostname stays behind the explicit host-info tool and authenticated status endpoint.
  const runtimeContext = headless ? "\nMiBo 主机状态（数据） " + JSON.stringify({
    hosting: headless.hostRuntime.hosting, listenScope: headless.hostRuntime.listenScope,
    platform: headless.hostRuntime.platform, deploymentMode: headless.hostRuntime.deploymentMode,
  }) : "";
  const mainSystemPrompt = () => profiles.replyPrompt() + "\n" + conversationArtifactGuidance +
    "\n用户要求找、读或发送配对电脑上的普通文件时，先用 list_mibo_devices 定位设备，再用 device_files 直接处理。目标离线、权限不足或无法直接读取时，说明实际障碍，不要借新建项目会话、派项目 Agent 或复制到项目目录绕行。新建客户端上的普通开发会话会写入项目历史，只有用户明确提出或明确同意新建时才做；仅要求完成任务或指明某台设备、某个项目，不是新建授权。授权不明确时先问；已有会话与 MiBo 主机临时任务是不同路径。" + runtimeContext;
  const enabled = (capability: string) => headless?.enabled(capability) ?? true;
  const automaticFollowUpsEnabled = () => enabled("automatic-discovery") && (headless !== undefined || profile().automaticFollowUps === true);
  const taskFile = botTaskFile(host.base, generation);
  const inputs = new MintBotInputs(host.base,generation);
  const todos=new MintBotTodos(host.base);
  const deliveredFiles=new MiBoFileStore(path.join(host.base,"delivered-files"));
  const canUseProjects = (clientId?: string) => {
    if (!clientId || !headless?.devices) return true;
    const device = headless.devices.get(clientId);
    return !!device && device.access?.projects !== false;
  };
  const noticeStoppedByUser = Symbol("notice-stopped-by-user");
  const acceptedSources = new Map<string, Source>();
  let source: Source | undefined;
  let botWindow: BrowserWindow | undefined;
  let turn: { id: string; controller: AbortController; source?: MintBotSource; event?: MintBotMainEvent; followUp?: FollowUpNotice } | undefined;
  let restoringInputs = true;
  type DraftAttachments = Map<string, Awaited<ReturnType<typeof readMintBotAttachment>>>;
  const desktopAttachments: DraftAttachments = new Map();
  const clientAttachments = new Map<string, DraftAttachments>();
  const pendingDraftCounts = new Map<string, number>();
  let desktopDraftLoaded = false;
  function draftOwner(event: Electron.IpcMainInvokeEvent): string {
    if (!headless) return "desktop";
    const scope = (event as Electron.IpcMainInvokeEvent & { miboClientId?: string }).miboClientId;
    if (!scope) throw new Error("MiBo 客户端身份不可用。");
    return scope;
  }
  function persistedDraft(event: Electron.IpcMainInvokeEvent) {
    return createMintBotPastedDraftStore(host.base, generation, draftOwner(event));
  }
  function drafts(event: Electron.IpcMainInvokeEvent, create = false): DraftAttachments {
    if (!headless) {
      if (!desktopDraftLoaded) {
        for (const file of persistedDraft(event).read()) desktopAttachments.set(file.id, file);
        desktopDraftLoaded = true;
      }
      return desktopAttachments;
    }
    const scope = draftOwner(event);
    const saved = clientAttachments.get(scope);
    if (saved) return saved;
    const fresh: DraftAttachments = new Map(persistedDraft(event).read().map(file => [file.id, file]));
    if (create || fresh.size) clientAttachments.set(scope, fresh);
    return fresh;
  }
  function removeDraftFiles(event: Electron.IpcMainInvokeEvent, ids: readonly string[]) {
    const attachments = drafts(event);
    const removed = new Set(ids);
    persistedDraft(event).save([...attachments.values()].filter(file => !removed.has(file.id)));
    for (const id of ids) attachments.delete(id);
  }
  let picking = false;
  let latestStartedInputId: string | undefined;
  let companionObserved = false;
  let companionActivity: ReturnType<MintBotHandoff["companionActivity"]> | undefined;
  let previousCompanionState: MintBotCompanionState | undefined;
  const pool = new MintBotAgentPool();
  const sessionTurns = new Map<string,ProjectTurnControl>();
  const sendingSessions = new Map<string, AbortController>();
  const runningWorkers = new Map<string, AbortController>();
  let releaseSourceListeners: (() => void) | undefined;
  const pendingSchedules = new Map<string, ScheduledChatJob>();
  const scheduledRequests = new Set<string>();

  function stopQueuedSchedules() {
    for (const job of pendingSchedules.values()) {
      job.release();
      job.resolve({ text: "MiBo 的当前对话已暂停或退出。", interrupted: true });
    }
    pendingSchedules.clear();
  }

  let quitting = false;
  const onQuit = () => {
    quitting = true;
    stopQueuedSchedules();
    stopFollowUpPower();
    disconnectResearch?.();
    void followUpClock.sleep();
    idle.cancel();
    turn?.controller.abort();
    for (const control of runningWorkers.values()) control.abort(new Error("EasyMint 已退出，请先核对本次执行的回执。"));
  };
  if (!headless) app.once("before-quit",onQuit);

  const inboxes = new Map<string, ResearchInbox>();
  const launchingContinuations = new Set<string>();
  let recovering = false;
  const ledger = new MintBotHandoff(taskFile, () => {
    companionActivity = undefined;
    if(!host.active())return;
    mainQueue.wake();
    headless?.emit("mintbot:tasks-changed");
    if (botWindow && !botWindow.isDestroyed()) botWindow.webContents.send("mintbot:tasks-changed");
    notifyCompanion();
  }, requestId => scheduledRequests.has(requestId));
  const projectSessions = device.projectSessions ?? localMintBotProjectSessions({
    projects,agents,store,ledger,inputs,pool,submissions:sendingSessions,turns:sessionTurns,
    active:host.active,waitEnabled:host.waitEnabled,changed:notify,
  });
  const timeline = new MintBotTimeline(sessionFile, directory, generation, inputs, ledger);
  const voice=voiceHistory(directory,generation);
  const readVoiceRows=(until:number)=>withVoiceReceipts(voice.rows(until,id=>!!inputs.originalRequest(id)),inputs.voicePublications(until));
  const publishedTopicEvents = () => new Set(ledger.notices().flatMap(notice=>notice.mainEventId ? [notice.mainEventId] : []));

  const projectSchedule = (entry: Parameters<typeof scheduledTopic>[0]) =>
    scheduledTopic(entry, inputs.originalRequest(schedules?.originRequest(entry.task.id, generation))?.receivedAt);
  function executionTopic(task: MintBotTaskRun, pendingDelivery: boolean): MintBotTopicDetails {
    const states = {
      recorded:"running", queued:"running", submitted:"running", received:"running",
      running:"running", stopping:"running", waiting:"waiting", attention:"waiting",
      uncertain:"waiting", interrupted:"waiting", stopped:"ended", failed:"ended", result:"completed",
    } as const;
    const executionStatus = task.paused && (openRun(task.state) || task.state==="waiting") ? "paused"
      : task.state==="result" && pendingDelivery ? "pendingDelivery" : task.state;
    const state=executionStatus==="paused"?"waiting":executionStatus==="pendingDelivery"?"running":states[task.state];
    return {id:task.id,title:task.title,state,summary:"",executionStatus,updatedAt:task.assignment?.recordedAt??0,progress:[]};
  }

  function activityExecutions() {
    const links=inputs.topics.activityReferences();
    const tasks=new Map<string,Set<string>>(), requests=new Map<string,Set<string>>();
    for (const {kind,ref,topicId} of links) {
      const index=kind==="task"?tasks:requests;
      const matches=index.get(ref)??new Set<string>();
      matches.add(topicId);index.set(ref,matches);
    }
    const groups=new Map<string,MintBotTaskRun[]>(), ungrouped:MintBotTaskRun[]=[];
    for (const task of currentTasks()) {
      const explicit=tasks.get(task.id);
      const implicit=task.requestId?requests.get(task.requestId):undefined;
      const choices=explicit?.size?explicit:implicit;
      if (choices?.size!==1) {ungrouped.push(task);continue;}
      const [id]=choices;
      if (!id) {ungrouped.push(task);continue;}
      const group=groups.get(id)??[];
      group.push(task);groups.set(id,group);
    }
    return {groups,ungrouped};
  }

  function topicWithExecution(topic: MintBotTopicDetails, runs: MintBotTaskRun[], pending: ReadonlySet<string>): MintBotTopicDetails {
    const projected=runs.map(run=>executionTopic(run,pending.has(run.runId)));
    // Keep authored waiting/closed progress once all linked work has settled.
    // An individual completed run need not settle the wider activity.
    const current=projected.find(row=>row.state==="waiting")
      ?? projected.find(row=>row.state==="running")
      ?? projected.find(row=>row.executionStatus==="failed")
      ?? projected.find(row=>row.executionStatus==="stopped")
      ?? projected[0];
    if (!current || current.state==="completed" && (topic.state==="waiting" || topic.state==="ended")) return topic;
    return {...topic,state:current.state,executionStatus:current.executionStatus};
  }

  function activityTopics(includeSchedules = false): MintBotTopicDetails[] {
    const topics = inputs.topics.list(publishedTopicEvents());
    const ids = new Set(topics.map(topic=>topic.id));
    const {groups,ungrouped}=activityExecutions();
    const planned = schedules?.list(generation, "status") ?? [];
    const plannedIds = new Set(planned.map(({task})=>task.id));
    const pending = ledger.unpublishedFinalRuns();
    const projected=topics.map(topic=>topicWithExecution(topic,groups.get(topic.id)??[],pending));
    for (const task of ungrouped) {
      if (ids.has(task.id) || plannedIds.has(task.id)) continue;
      projected.push(executionTopic(task,pending.has(task.runId)));
    }
    if (includeSchedules) for (const entry of planned) if (!ids.has(entry.task.id)) projected.push(projectSchedule(entry));
    return projected.sort((a,b)=>b.updatedAt-a.updatedAt || a.id.localeCompare(b.id));
  }

  function currentTopic(topicId: string) {
    const topic = inputs.topics.get(topicId, publishedTopicEvents());
    if (topic) return topicWithExecution(topic,activityExecutions().groups.get(topicId)??[],ledger.unpublishedFinalRuns());
    const entry = schedules?.read(topicId, generation, 15, "status");
    if (entry) return projectSchedule(entry);
    // A previously opened task link remains valid even once it belongs to a topic.
    const task = latest(topicId);
    return task && executionTopic(task,ledger.hasUnpublishedFinal(task.runId));
  }

  function topicReferences(topicId:string): MintBotTopicReference[] {
    const refs=inputs.topics.references(topicId);
    const run=latest(topicId);
    if (run && !refs.some(ref=>ref.kind==="task" && ref.ref===run.id)) refs.push({kind:"task",ref:run.id});
    if (run?.requestId && !refs.some(ref=>ref.kind==="request" && ref.ref===run.requestId)) refs.push({kind:"request",ref:run.requestId});
    const origin = schedules?.originRequest(topicId, generation);
    if (origin && !refs.some(ref => ref.kind === "request" && ref.ref === origin)) refs.push({ kind: "request", ref: origin });
    // The accepted request also identifies work if a separate task link was unavailable during dispatch.
    const requests=new Set(refs.filter(ref=>ref.kind==="request").map(ref=>ref.ref));
    return [...refs,...ledger.all().flatMap(task=>task.requestId && requests.has(task.requestId)
      ? [{kind:"task" as const,ref:task.id}] : [])];
  }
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
  const sessionDirectory = (signal?: AbortSignal) => mintBotSessionDirectory({
    sessionFile, childDirectory: botDirectory(host.base, generation), botName:profile().name,projects,tasks:currentTasks(),signal,
    running:id=>agents.isSessionRunning(id),followed:id=>sessionTurns.get(id)?.live() ?? false,
  });

  function companionState(): MintBotCompanionState {
    const {waiting,working,notice} = companionActivity ??= ledger.companionActivity();
    const event = turn?.event;
    let phase: MintBotCompanionState["phase"] = "idle";
    if (waiting) phase = "waiting";
    else if (event?.recheck || event?.kind === "final" || event?.kind === "wait-results") phase = "reviewing";
    else if (turn || working) phase = "working";
    return {generation,phase,notice};
  }

  function notifyCompanion(): void {
    if (!companionObserved || !host.active()) return;
    const next = companionState();
    if (next.generation === previousCompanionState?.generation && next.phase === previousCompanionState.phase && next.notice?.sequence === previousCompanionState?.notice?.sequence) return;
    previousCompanionState = next;
    if (headless) { headless.emit("mintbot:companion-changed",next); return; }
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("mintbot:companion-changed",next);
    }
  }

  function notify(allWindows = false): void {
    if (headless) { headless.emit("mintbot:changed"); notifyCompanion(); return; }
    const windows = allWindows ? BrowserWindow.getAllWindows() : botWindow ? [botWindow] : [];
    for (const window of windows) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("mintbot:changed");
    }
    notifyCompanion();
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
    if (task.kind === "session" && task.projectId && splitMiBoProject(task.projectId) && device.receipt) {
      const receipt = await device.receipt(task).catch(() => undefined);
      if (receipt) applyDeviceReceipt(task, receipt);
      return latest(task.id) ?? task;
    }
    let update: Partial<MintBotTaskRun> | undefined;
    if (task.kind === "parent") {
      if (!ledger.isLegacyParentRunning(task.runId) || turn?.event?.runId === task.runId) return task;
      const file = botChildSessionFile(host.base, generation, "parent", task.runId);
      if (existsSync(file)) {
        const SM = await getSessionManagerClass();
        const last = SM.open(file, path.dirname(file)).getBranch().filter(e => e.type === "message").at(-1);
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
      const file = workerFile(task);
      if (existsSync(file)) {
        const SM = await getSessionManagerClass();
        const branch = SM.open(file, path.dirname(file)).getBranch();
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
      const basis = ledger.finalReport(task.runId)?.version ?? ledger.scope(task.runId).version;
      for (const ref of ledger.fileRefs([{runId:task.runId,version:basis}])) {
        for (const file of inputs.deliveredFiles(ref.owner,ref.version)) {
          ledger.report(task.runId,ref.version,"report-file:" + file.id,"operation",file.path);
        }
      }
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

  const { openAgent, openCompaction } = botSessionFactory(host,store,directory,sessionFile,profile,canCompactNow,() => ledger.notices(),readVoiceRows);
  const followUpClock = new MintBotFollowUpClock(inputs.followUps, () => enabled("follow-up") && host.active() && !quitting && !restoringInputs,
    () => !turn && !inputs.pending(), automaticFollowUpsEnabled,
    (item, signal) => checkMintBotFollowUp(item, signal, async (...args) => {
      const session = await openAgent(...args);
      watchMiBoUsage(session,headless?.usage,"follow-up-check",item.id);
      return session;
    }), ready => { notify(); if (ready) mainQueue.wake(); });
  const disconnectResearch = agents.memory?.connectBotResearch(sessionFile, {
    notes: () => inputs.followUps.researchNotes(),
    apply(edits) {
      for (const id of inputs.followUps.applyResearch(edits)) followUpClock.change(id);
      followUpClock.wake();
    },
  }, () => host.active() && !quitting && automaticFollowUpsEnabled());
  const suspendFollowUps = () => { void followUpClock.sleep(); };
  const resumeFollowUps = () => { followUpClock.resume(); mainQueue.wake(); };
  const power = !headless && app.isReady?.() ? powerMonitor : undefined;
  power?.on("suspend", suspendFollowUps);
  power?.on("resume", resumeFollowUps);
  const stopFollowUpPower = () => {
    power?.removeListener("suspend", suspendFollowUps);
    power?.removeListener("resume", resumeFollowUps);
  };
  function cancelParent(task: MintBotTaskRun) {
    if (["waiting", "running"].includes(task.state)) {
      ledger.transition({runId:task.runId,state:"stopped"});
      if (turn?.event?.runId === task.runId) turn.controller.abort();
      return false;
    }
    if (ledger.withdrawUndelivered(task.runId)) return true;
    throw new Error("后续安排已经结束。");
  }

  function canCompactNow() {
    return host.active() && !quitting && !turn && !recovering && !restoringInputs && !mainQueue.busy && !inputs.pending();
  }

  const idle = new MintBotIdle(() => enabled("idle-compaction") && canCompactNow(), async signal => {
    const draft = await openCompaction(signal);
    if (!draft) return;
    return {session:draft.session, commit(result) {
      const model = draft.session.model;
      if (model && result.usage) headless?.usage?.({feature:"idle-compaction",reference:randomUUID(),provider:model.provider,model:model.id,usage:result.usage});
      draft.commit(result);
    }};
  }, disposePiSession);

  function publishReadyReports() {
    if (!host.active() || turn || recovering) return;
    const published = ledger.publishPending(inputs.frontier());
    if (published) {
      for (const item of ledger.notices({ limit: published })) {
        // Foreground adoptions already notify as the user's final chat answer.
        const ref=generation+":delivery/"+item.id;
        if(item.pinReply)inputs.setPin(ref,true);
        if(item.checklist)inputs.addPinChecklist(ref,item.checklist);
        if (!item.adoptedBy && item.mainEventId) headless?.notifyMessage?.(generation + "/task/" + item.id);
      }
      idle.activity(); notify(true);
    }
  }

  async function recentConversation(cutoff=Infinity, request?:string) {
    const page=await timeline.page(8,cutoff,request);
    return page.messages.map(({role,text})=>({role,text:text.slice(0,3000)}));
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
    } finally { recovering = false; mainQueue.wake(); }
  }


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

  function startOwnedTask(task: MintBotTaskRun, handoff?: string, sender: "mibo" | "user" = "mibo") {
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
    const originClient = inputs.requestClient(originInput);
    const inbox = new ResearchInbox(ledger, task.runId, () =>
      originInput && latestStartedInputId && latestStartedInputId !== originInput ? task.title : undefined, task.kind === "work");
    ledger.record(task,sender);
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
        await ledger.waitUntilResumed(task.runId,controller.signal);
        const cycle = host.cycle();
        const checkActive=()=>{
          if (!host.active() || host.cycle()!==cycle) throw new Error("本次执行的启用周期已结束。");
          if (!canUseProjects(originClient)) throw new Error("发起设备已解除配对或失去项目操作权限。");
        };
        checkActive();
        controller.signal.throwIfAborted();
        const defineTool = await getDefineToolFn();
        const reportKinds = z.enum(["progress", "finding", "decision", "incomplete"]);
        const report = defineTool({
          name: "report_to_parent", label: "向 MiBo 回报",
          description: "progress 只记任务进展，finding 提交会影响结论或下一步的重要发现，decision 提交用户需要决定的问题。resolved 在实际核实答复已解除阻塞后确认 decisionIds。必做项缺证据时，用 incomplete 提交完整的部分结果和缺口，并结束本轮。普通完成直接回复。",
          parameters: { type: "object", properties: { kind: { type: "string", enum: [...reportKinds.options, "resolved"] }, text: { type: "string" }, decisionIds: { type:"array", items:{ type:"string" } } }, required: ["kind"] },
          async execute(key: string, raw: unknown) {
            controller.signal.throwIfAborted();
            const resolution = z.object({kind:z.literal("resolved"),decisionIds:z.array(z.string().min(1)).min(1).max(32)}).safeParse(raw);
            if (resolution.success) {
              inbox.resolve(resolution.data.decisionIds);
              return toolResult({resolved:resolution.data.decisionIds});
            }
            const input = z.object({ kind: reportKinds, text: z.string().min(1) }).parse(raw);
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
        const webTools = role.disableWeb || !enabled("web") ? [] : await createWebTools({ cancellableWeb: true, publicSourcesOnly: task.kind === "research" });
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
          store, projects, task, workCwd: host.base, file: workerFile(task),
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
        const session = worker?.session ?? await openAgent({systemPrompt:[role.prompt, mintbotResearchDelivery].join("\n\n"), file:workerFile(task), workerSettings:task.workerSettings,
          customTools:inbox.tools(researchTools.map(tool=>({...tool,execute:(...args:Parameters<typeof tool.execute>)=>{checkActive();return tool.execute(...args);}})), report,[...local, ...memoryTools]),
          fork:task.parentRunId ? {parent:task.parentRunId,runId:task.runId} : undefined, inbox});
        watchMiBoUsage(session,headless?.usage,"worker",task.runId);
        try {
          controller.signal.throwIfAborted();
          inbox.attach(session);
          if (session.getActiveToolNames) ledger.noteLoadout(task.runId, session.getActiveToolNames(), worker?.mode() ?? "materials");
          if (task.agentId) session.sessionManager.appendCustomEntry("mintbot-run", task.runId);
          const input = task.followUp
            ? `当前任务要求：${dateBoundInstruction(task.instruction, task.receivedDay)}\n用户追问：${dateBoundInstruction(task.followUp, task.followUpDay)}`
            : dateBoundInstruction(task.instruction, task.receivedDay);
          const prompt = handoff ? `${input}\n\n任务交接资料（仅供核对）\n${handoff}` : input;
          await ledger.waitUntilResumed(task.runId,controller.signal);
          checkActive();
          await promptWithStop(session, prompt, controller.signal, () => {
            const model=session.model;
            ledger.transition({runId:task.runId,state:"running"},undefined,{
              ...(model?.provider && model.id ? {executedModel:{provider:model.provider,id:model.id,...(model.name ? {name:model.name} : {})}} : {}),
              ...(session.thinkingLevel ? {executedThinking:session.thinkingLevel} : {}),
            });
          });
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
    if (ledger.withdrawUndelivered(task.runId)) return true;
    if (task.state === "stopping" && controller?.signal.aborted) return;
    throw new Error("当前没有可停止的执行或待撤回的回报。");
  }

  async function projectControl(task: MintBotTaskRun) {
    if (!task.trackedSession || !task.projectId || !task.sessionId) throw new Error("没有可控制的普通会话任务。");
    const target = localSessionTarget(projects,task.projectId);
    if (task.workspace && !sameWorkDirectory(target,task.workspace)) throw new Error("原执行的项目目录已变化。");
    await requireLocalProjectSession(target,task.sessionId);
    const control = sessionTurns.get(task.runId);
    const live = () => host.active() && latest(task.id)?.runId === task.runId
      && !!control && sessionTurns.get(task.runId) === control && control.live();
    if (!live()) throw new Error("原执行已经结束或已切换，请重新核对。");
    return {live};
  }

  function continueOwned(task: MintBotTaskRun, text: string, requestId: string, expected: number,
    { replace = false, day = localDay(), materials, answerTo, verificationTargets, requiresReport, sender = "mibo" }: {
      replace?: boolean; day?: string; materials?: string; answerTo?: string; verificationTargets?: MintBotTaskRun["verificationTargets"];
      requiresReport?: boolean;
      sender?: "mibo" | "user";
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
      finalOnly:task.finalOnly, requiresReport:requiresReport ?? task.requiresReport,
      reportPath:requiresReport === false ? undefined : task.reportPath, noWeb:inherited.noWeb,
      carryDecisions:!replace, decisionAnswer:answerTo ? {id:answerTo,text} : undefined,
      requiresCommand:verificationTargets === undefined ? checks.required : !!verificationTargets.length,
      verificationTargets:verificationTargets ?? checks.targets, expectedVerificationExit:verificationTargets === undefined ? checks.expectedExit : undefined,
    };
    const handoff = [task.agentId ? undefined : JSON.stringify({instruction:task.instruction,result:task.result}),
      replace ? undefined : inherited.materials, materials].filter(Boolean).join("\n");
    startOwnedTask(next, handoff || undefined, sender);
    return {version:next.revision,runId:next.runId,status:"recorded"};
  }

  type MainTrigger =
    | {kind: "user"; input: AcceptedInput & {receivedAt: number}}
    | {kind: "task"; event: MintBotMainEvent; authority: ReturnType<MintBotInputs["originalRequest"]>}
    | {kind: "schedule"; task: ScheduledTask; run: ScheduledExecution; originalRequestId: string;
      authority: NonNullable<ReturnType<MintBotInputs["originalRequest"]>>; reports?: MintBotTaskRun[]};

  async function replyToScheduledPlan(session: AgentSession, scheduled: Extract<MainTrigger, { kind: "schedule" }>,
    signal: AbortSignal, completedReaction: () => ReturnType<typeof readMintBotReaction>,
    markedImportant: () => boolean, wake: MintBotWakeContext): Promise<(ScheduledExecutionResult & { textReplyId?: string }) | { waitingForReports: true }> {
    signal.throwIfAborted();
    if (!scheduled.reports) scheduled.run.started();
    const { task, run } = scheduled;
    const reminder = task.kind === "reminder";
    const manager = session.sessionManager;
    const previous = manager.getLeafId();
    const abort = () => { void session.abort().catch(queueError); };
    manager.appendCustomEntry(mintBotScheduleStart, run.id);
    signal.addEventListener("abort", abort, { once: true });
    let replyId: string | undefined;
    const hasNewReports = () => ledger.scheduledRuns(run.id).some(job => !scheduled.reports?.some(report => report.runId === job.runId));
    try {
      const earlier = run.previous;
      const prior = earlier ? `\n\n上一次同一计划的结果（资料，时间 ${new Date(earlier.at).toISOString()}）：\n${earlier.text.slice(0, 4_000)}` : "";
      const reports = scheduled.reports ? "\n\n本次已结束的后台执行回报（供核对）：\n" + JSON.stringify(scheduled.reports.map(report => ({
        taskId: report.id, runId: report.runId, title: report.title, state: report.state,
        result: report.result?.slice(0, 3_000), error: report.error,
      }))) : "";
      const instruction = scheduled.reports
        ? "本次定时计划的后台工作已结束。核对执行回报，按需读取完整报告后交付结果。"
        : reminder
          ? (run.late ? "补送用户登记的定时提醒，交代原定时间。" : "用户登记的定时提醒已触发。") +
            "按计划约定的方式提醒用户。需要文字时，简短自然地说明。"
          : "触发了用户登记的定时计划。按本次计划和原会话中的相关材料推进。派出后台工作后，计划会等待结果。";
      const delivery = reminder || task.notification === "all" ? ""
        : task.notification === "none" ? "本次只记录结果供以后查询。"
          : "例行检查无变化时留一条简短结论。重要的进展或阻塞，标记为重要更新并直接回复用户。";
      const operations=task.sessionTarget?.kind === "mintbot" ? task.sessionTarget.sessionOperations : undefined;
      const targets=operations?.length ? "本计划绑定的普通开发会话操作：" +
        JSON.stringify(operations.map(({action,projectId,sessionId}) => ({action,projectId,sessionId}))) : "";
      const content = "[系统消息]-[定时任务]\n" + [instruction, delivery, targets, scheduledInstruction(task, run)].filter(Boolean).join("\n\n");
      if (prior || reports) wake.evidence = { kind: "schedule", id: run.id, content: content + prior + reports };
      await session.sendCustomMessage({ customType: "mintbot-scheduled", display: false,
        details: { planId: task.id, runId: run.id, priorAt: earlier?.at, reports: scheduled.reports?.map(report => report.runId) },
        content,
      }, { triggerTurn: true });
      signal.throwIfAborted();
      if (hasNewReports()) return { waitingForReports: true };
      const reaction = completedReaction();
      if (reaction) {
        if (reminder || task.notification !== "none") replyId = manager.appendCustomEntry(mintBotReactionType, reaction);
        return { text: reaction.emoji, important: !!replyId, presentedInChat: !!replyId };
      }
      const result = scheduledReply(session, previous);
      const important = markedImportant();
      if (reminder || task.notification === "all" || important) replyId = result.replyId;
      return { text: result.text, failed: result.failed, important, presentedInChat: !!replyId, textReplyId: replyId };
    } catch (error) {
      if (!signal.aborted && hasNewReports()) return { waitingForReports: true };
      throw error;
    } finally {
      wake.evidence = undefined;
      signal.removeEventListener("abort", abort);
      manager.appendCustomEntry(mintBotScheduleEnd, { runId: run.id, replyId });
    }
  }

  async function runMainTurn(trigger: MainTrigger | {kind:"follow-up"; item:FollowUpNotice}, origin: Source | undefined, signal: AbortSignal, cutoff: number): Promise<void | ScheduledExecutionResult | { waitingForReports: true }> {
    const event = trigger.kind === "task" ? trigger.event : undefined;
    const scheduled = trigger.kind === "schedule" ? trigger : undefined;
    const user = trigger.kind === "user" ? trigger.input : trigger.kind === "follow-up" ? undefined : trigger.authority;
    // Only an actual accepted user message supplies the authority for tools. The event body stays evidence.
    const userText = user?.text ?? "";
    const capturedSource = user?.source;
    const clientId = trigger.kind === "user" ? trigger.input.clientId : undefined;
    const acceptedClient = user?.clientId;
    const connected = () => !acceptedClient || !headless?.devices || !!headless.devices.get(acceptedClient);
    if (!connected()) throw new Error("发起设备已解除配对。");
    const clientDevice = clientId ? headless?.devices?.get(clientId) ?? { id: clientId } : undefined;
    const receivedAt = new Date(user?.receivedAt ?? Date.now());
    const requestId = trigger.kind === "user" ? trigger.input.id : trigger.kind === "task" ? trigger.event.id : trigger.kind === "follow-up" ? trigger.item.notice.id : trigger.run.id;
    let pinFinal=false;
    let finalChecklist:string[]|undefined;
    const conversationRequestId = trigger.kind === "user" ? requestId : scheduled?.originalRequestId;
    const reactionTarget = scheduled && scheduled.authority.origin !== "chat" ? undefined : conversationRequestId;
    const files = trigger.kind === "user" ? trigger.input.files : [];
    // Preserve user authority for a direct paste or an explicit request to follow it;
    // ordinary reference attachments do not acquire instruction authority.
    const pastedRequests = pastedTextIsRequest(userText) ? files.flatMap(file => file.pastedTextId ? [file.pastedTextId] : []) : [];
    const text = [userText, ...await Promise.all(pastedRequests.map(id => pastedTextStore().readAll(id)))].filter(Boolean).join("\n\n");
    const replyToNotice = trigger.kind === "user" ? trigger.input.replyToNotice : undefined;
    const readReceipts = new Map<string, MintBotReadCheck>();
    let eventOutcome: MintBotMainDisposition["outcome"] | undefined;
    let reaction: { callId: string; emoji: string } | undefined;
    let importantScheduleUpdate = false;
    let scheduleChanged = false;
    let taskChanged = false;
    let followUpChanged = false;
    const needsTextReply = () => taskChanged || scheduleChanged || followUpChanged || ledger.requestRecorded(requestId) ||
      !!(inputs.sessionCreationRefs(requestId).length || inputs.deliveredFiles(requestId,1).length || inputs.pendingFiles(requestId).length);
    function rememberPlan(kind: "schedule" | "follow_up", id: string) {
      try { inputs.linkPlan(conversationRequestId ?? requestId, kind, id); }
      catch (error) { console.warn("[mintbot] 无法关联计划与原对话", error); }
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const [defineTool, webTools] = await Promise.all([
      getDefineToolFn(),
      enabled("web") ? createWebTools({ cancellableWeb: true, publicSourcesOnly: true }) : Promise.resolve([]),
    ]);
    const dispatched = new Map<string, MintBotTaskRun>();
    const readScopes = new Map<string, number>();
    const readFinalThrough = new Map<string,number>();
    const replyDeliveries = new Map<string,{version:number;length:number}>();
    const sourceId = capturedSource?.projectId ?? origin?.projectId;
    const materialReads = new Map<string, {projects: (string | null)[]; text: string}>();
    let retainedProjects = new Set<string | null>();
    const current = activeSource(origin);
    const history = ledger.all();
    const seen = new Map(latestTaskRuns(history).map(task => [task.id, task]));
    // Freeze user-selected targets before tools can add or change references. An old
    // delivery can identify its recorded run, never a newer run with the same task id.
    const lastSentRun = trigger.kind === "user" && !capturedSource && !replyToNotice && !trigger.input.topicId && !trigger.input.quote
      ? inputs.previousRemoteSubmission(requestId) : undefined;
    const userControlRuns = new Set(trigger.kind !== "user" ? [] : [
      ...(replyToNotice ? ledger.notices().find(n => n.id === replyToNotice && n.sequence <= cutoff)?.sources.map(r => r.runId) ?? [] : []),
      ...(trigger.input.topicId ? topicReferences(trigger.input.topicId)
        .flatMap(r => r.kind === "task" && seen.has(r.ref) ? [seen.get(r.ref)!.runId] : []) : []),
    ]);
    function isUserSessionTarget(task: MintBotTaskRun) {
      return trigger.kind === "user" && connected() && task.trackedSession && !!task.sessionId && !!task.projectId &&
        ((task.projectId === capturedSource?.projectId && task.sessionId === capturedSource?.sessionId) ||
          userControlRuns.has(task.runId) || task.requestId === requestId ||
          (lastSentRun?.runId === task.runId && lastSentRun.projectId === task.projectId && lastSentRun.sessionId === task.sessionId));
    }
    const sourceRuns = event ? event.sources.flatMap(reference => {
      const run = history.find(item => item.runId === reference.runId && item.id === reference.id);
      return run ? [run] : [];
    }) : [];
    let activeTopicId=trigger.kind==="user" ? trigger.input.topicId : undefined;
    let topicContext: {id:string; title:string} | undefined;
    try {
      if (event) {
        const reportTopics=inputs.topics.forTasks([event.taskId,...sourceRuns.map(run=>run.id)]);
        if (reportTopics.length===1) activeTopicId=reportTopics[0];
        if (!reportTopics.length && event.requestId) activeTopicId=inputs.topics.forRequest(event.requestId);
      } else activeTopicId ??= inputs.topics.forRequest(conversationRequestId ?? requestId);
      const activeTopic=activeTopicId ? currentTopic(activeTopicId) : undefined;
      if (activeTopic) topicContext={id:activeTopic.id,title:activeTopic.title};
    } catch (error) { console.warn("[mintbot] Could not load topic context",error); }
    function linkTopicTask(taskId:string) {
      if (!activeTopicId || !inputs.topics.get(activeTopicId,publishedTopicEvents())) return;
      try { inputs.topics.record(activeTopicId,{id:requestId},[{kind:"task",ref:taskId}]); }
      catch (error) { console.warn("[mintbot] Could not associate task with its topic",error); }
    }
    const createdSessions = new Map<string, string>();
    function assertEventTarget(projectId: string, sessionId?: string) {
      if (!event) return;
      const related = sourceRuns.filter(run => run.projectId === projectId);
      const knownSession = !sessionId || related.some(run => run.sessionId === sessionId) || createdSessions.get(sessionId) === projectId;
      if (!related.length || !knownSession) throw new Error("后续动作须在原任务绑定的项目或会话内进行。");
      const workspaces = related.flatMap(run => run.workspace ? [run.workspace] : []);
      if (!workspaces.length) return;
      const project = projects.get(projectId);
      if (!project?.exists || project.id !== projectId) throw new Error("原任务绑定的项目不可用。");
      const live = bindProjectDirectory(project.path);
      if (workspaces.some(workspace => !sameWorkDirectory(workspace,live))) throw new Error("原任务的工作目录已变化，请先核对。");
      return live.directoryId;
    }
    function rememberEventSession(projectId: string, sessionId: string) {
      if (event) createdSessions.set(sessionId, projectId);
    }
    function assertEventTask(task: MintBotTaskRun) {
      if (event && task.id !== event.taskId && task.requestId !== requestId && !event.sources.some(ref => ref.id === task.id)) {
        throw new Error("只能更新本次任务回报关联的工作。");
      }
    }
    function readProjectsForReply() {
      return [...new Set([...retainedProjects, ...[...materialReads.values()].flatMap(read => read.projects)])];
    }
    const selected = event ? undefined : selectReport(ledger, history, cutoff, text, replyToNotice);
    const reportSequence = selected?.sequence ?? null, reportChoices = selected?.choices;
    const selectedTitle = current
      ? await targetSession(current).then(item => item.session.title).catch(() => undefined)
      : undefined;
    const candidates = [...new Map([
      ...researchCandidates(history, "public"), ...researchCandidates(history, "project", sourceId),
      ...latestTaskRuns(history).reverse().filter(task => task.kind === "work" && task.projectId === sourceId),
    ].map(task => [task.id, task])).values()];
    const shortlist = rankTaskCandidates(candidates, text);
    const userDay = localDay(receivedAt);
    const context = JSON.stringify({
      reportChoices,
      userLocalDate: userDay,
      clientDevice,
      projectId: capturedSource?.projectId, sessionId: capturedSource?.sessionId, sourceWindowAvailable: !!current, sessionTitle: selectedTitle,
      roles: templateCatalogHint("mintbot"), relatedTasks: shortlist, topic:topicContext,
    });

    function reviewDisposition(outcome: MintBotMainDisposition["outcome"]): MintBotMainDisposition {
      if (!event) throw new Error("当前没有待核对的任务回报。");
      signal.throwIfAborted();
      if (outcome !== "continued" && !ledger.mainEventCurrent(event.id)) throw new Error("原任务或通知范围已经变化。");
      if (outcome === "noted" && event.kind !== "finding") throw new Error("只有阶段发现可以静默记为已阅。");
      if (outcome === "continued" && !ledger.requestRecorded(event.id)) throw new Error("先安排具体的后续工作并取得回执。");
      const recheck = event.recheck;
      if (outcome === "delivered" && recheck) {
        if (recheck.projectId && sourceRuns.some(run => run.projectId === recheck.projectId)) {
          assertEventTarget(recheck.projectId);
        }
        const observed = [...readReceipts.values()].find(item => verifiesRead(recheck,item));
        if (!observed) throw new Error("约定的事后核对尚未取得本轮对应工具和对象的回执。请先查询，或说明仍缺的部分。");
        return {outcome, observation:observed};
      }
      return {outcome};
    }

    function visibleDelivery(receipt?: MintBotDeliveryReceipt) {
      const {state,noticeId,replyEntryId} = receipt ?? {state:"none" as const};
      return {state,noticeId,...(replyEntryId ? {replyRef:generation+":pi/"+replyEntryId} : {})};
    }

    function observe(task: MintBotTaskRun) {
      seen.set(task.id, task);
    }

    function currentTask(id: string, expected = seen.get(id)) {
      const task = latest(id);
      if (!task || !expected || task.runId !== expected.runId || task.scopeVersion !== expected.scopeVersion) {
        throw new Error("任务执行或范围已变化，请重新查看任务。");
      }
      return task;
    }

    function acceptTask(task: MintBotTaskRun) {
      observe(latest(task.id)!);
      linkTopicTask(task.id);
      return toolResult(taskLabel(task));
    }

    function localReadDetails(projectId?: string | string[], hasEvidence = true) {
      return { mintbotTaskRead: localReadScope(generation, projectId, hasEvidence) };
    }

    function selectedMaterials(refs: readonly string[] = []) {
      const materials = [...new Set(refs)].map(ref => {
        const material = materialReads.get(ref);
        if (!material) throw new Error("资料引用不在本轮读取结果中，请先定位原文。");
        return material;
      });
      return {
        projects: new Set(materials.flatMap(material => material.projects)),
        text: materials.length ? JSON.stringify(materials.map(material => material.text)) : undefined,
      };
    }

    function readTaskFiles(sources: readonly {runId:string; version:number}[]) {
      const refs = ledger.fileRefs(sources);
      const index = inputs.deliveryIndex(refs);
      return refs.flatMap(ref => index.get(ref.owner + "/" + ref.version) ?? []);
    }

    function readPublishedNoticeFiles(notice: ReturnType<typeof ledger.notices>[number]) {
      const copies = notice.withFiles ? readTaskFiles(notice.sources) : [];
      for (const owner of new Set([notice.mainEventId, notice.adoptedBy])) {
        if (owner) copies.push(...inputs.deliveredFiles(owner,1));
      }
      return [...new Map(copies.map(file=>[file.id,file])).values()];
    }

    function deliveryEvidenceResult(value: unknown, sources?: unknown, notice?: ReturnType<typeof ledger.notices>[number]) {
      const receipt = taskReadScope(generation, ledger.all(), sources, notice);
      return { ...toolResult(value), details: { mintbotTaskRead: receipt } };
    }

    const sourceSession = capturedSource?.sessionId ?? current?.sessionId;
    const initialWriteMode = workMode(store, sourceSession);
    const initialDefaultMode = workMode(store);
    async function projectAuthority(bound: ReturnType<typeof bindRegisteredWorkProject>, prior?: MintBotTaskRun) {
      const permissionSessionId = bound.project.id === sourceId ? sourceSession : prior?.projectId === bound.project.id ? prior.workspace?.permissionSessionId : undefined;
      if (permissionSessionId && !await getSessionInfo(permissionSessionId, bound.project.path)) throw new Error("无法在目标项目核对原会话的权限，请重新选择工作位置。");
      return { ...bound, permissionSessionId, permissionMode:workMode(store,permissionSessionId) };
    }

    async function projectTarget(requested?: string) {
      return executionTarget(requested ?? sourceId);
    }

    function executionTarget(requested?: string, prior?: MintBotTaskRun) {
      const target = requested ?? prior?.projectId;
      if (target && splitMiBoProject(target) && !projects.list().some(project => project.id === target)) {
        throw new Error("临时项目 Agent 在 MiBo 主机执行，不能在远程设备打开这个目录。普通文件用 device_files；若用户指定已有项目会话，用 send_to_project_session。只有用户明确要求或同意新建普通会话时，才可用 create_project_session。");
      }
      return projectAuthority(bindRegisteredWorkProject(projects.list(), target), prior);
    }

    function checkForegroundWrite(bound: ProjectDirectory | undefined, target: string) {
      signal.throwIfAborted();
      if (initialWriteMode === "readonly" || workMode(store, sourceSession) === "readonly") throw new Error("当前会话为只读，无法写入文件。");
      const destinations = projects.list().filter(p => p.exists && isWithin(canonicalPolicyPath(p.path,p.path),target));
      if (bound && !destinations.some(p => sameWorkDirectory(bound,bindProjectDirectory(p.path)))) throw new Error("目标项目在写入前已变化。");
      if (event && bound) {
        const targetProject = destinations.find(project => sourceRuns.some(run => run.projectId === project.id));
        if (!targetProject) throw new Error("任务收尾只能保存到已绑定的项目。");
        assertEventTarget(targetProject.id);
      }
      if (destinations.some(p => p.id !== sourceId) && (initialDefaultMode === "readonly" || workMode(store) === "readonly")) throw new Error("目标项目的权限为只读。");
    }

    const customTools: ToolDefinition[] = [
      officeWorkbookTool({inputs,store:deliveredFiles,owner:requestId,files,signal,notify,guard:()=>{
        if(trigger.kind!=="user" || !host.active() || !connected() || !inputs.running().includes(requestId)) throw new Error("当前请求没有工作簿操作权限");
      }}),
      miboTodoTool(todos,()=>{signal.throwIfAborted();if(!host.active()||!connected())throw new Error("MiBo 待办所属主机或连接已失效。");},notify),
      ...(device.ordinaryFiles ? [ordinaryFileTool(device.ordinaryFiles,()=>{
        signal.throwIfAborted();
        if(trigger.kind!=="user"||!acceptedClient||!host.active()||!connected()||!canUseProjects(acceptedClient))throw new Error("发起设备未获设备文件操作权限。");
      },requestId,callId=>{
        const hash=createHash("sha256").update(generation+"/"+requestId+"/device-files/"+callId).digest("hex");
        return hash.slice(0,8)+"-"+hash.slice(8,12)+"-4"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
      },r=>{const id=inputs.registerFile(r);notify();return id;})]:[]),
      defineTool({
        name:"send_file",label:"发送文件",
        description:"将已授权项目或本对话任务中的现有文件发送到当前聊天，用户可在手机或电脑下载。远程项目传普通项目会话接单回执的 taskId 和项目内相对路径；主机项目可传 project 和相对路径；已保存的文件可传 fileId；文件最多20MB。主机保存成功才返回回执，不修改源文件。配对电脑桌面、下载等普通文件可用 device_files 直接查找和发送，不需要借项目目录中转。已交付的附件优先引用原回报；用户确实需要再发时才重发。",
        parameters:{type:"object",properties:{fileId:{type:"string"},taskId:{type:"string"},project:{type:"string"},path:{type:"string"}},additionalProperties:false},
        async execute(callId,raw,toolSignal) {
          const args=z.object({fileId:z.uuid().optional(),taskId:z.string().min(1).optional(),project:z.string().min(1).optional(),path:z.string().min(1).max(1024).optional()}).strict().parse(raw);
          const privateDigest = args.fileId ? inputs.privateChatDigest(args.fileId) : undefined;
          const authorized = () => connected() && (!!privateDigest || (canUseProjects(acceptedClient) && enabled("project-read")));
          if(!authorized()) throw new Error("此设备未获项目文件访问权限。");
          if(!args.fileId&&(!args.path||(!args.taskId&&!args.project))) throw new Error("请指定已授权项目/任务与相对路径，或先前保存文件的ID。");
          const task=args.taskId?latest(args.taskId):undefined;
          if(args.taskId&&!task) throw new Error("当前对话没有该任务。");
          if(task) assertEventTask(task);
          const projectId=task?.projectId??args.project;
          if(!projectId&&!args.fileId)throw new Error("该任务没有项目文件范围，请提供先前保存文件的 fileId。");
          if(task&&args.project&&args.project!==task.projectId) throw new Error("文件项目与任务不匹配。");
          // A stable tool operation gives retries the same host receipt; no second card.
          const hash=createHash("sha256").update(generation+"/"+requestId+"/"+callId).digest("hex");
          const id=hash.slice(0,8)+"-"+hash.slice(8,12)+"-4"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
          let receipt:MiBoFileReceipt;
          if(args.fileId) {
            const prior=inputs.deliveredFile(args.fileId);
            const priorTask=prior&&ledger.all().find(row=>row.runId===prior.owner);
            if(!prior||(!inputs.current(prior.owner)&&!priorTask&&!ledger.hasPublishedMainEvent(prior.owner))) throw new Error("文件不属于当前对话。");
            if(priorTask) assertEventTask(priorTask);
            const archived=deliveredFiles.get(args.fileId);
            if(archived){
              if(archived.owner!==prior.owner || (privateDigest && privateDigest!==archived.sha256)) throw new Error("文件回执归属不符。");
              toolSignal?.throwIfAborted();
              inputs.attachArchivedFile(requestId,archived);
              notify();
              return toolResult({id:archived.id,name:archived.name,size:archived.size,sha256:archived.sha256,stored:true});
            }
            const packet={id,owner:requestId,name:path.basename(prior.path)};
            if(privateDigest) {
              const bytes=await readMiBoReceiptBytes(prior,privateDigest);
              if(!authorized()) throw new Error("发起设备授权已变化。");
              receipt=await deliveredFiles.receive(packet,(async function*(){yield bytes;})(),toolSignal);
            } else {
              const source=await openMiBoReceiptFile(prior);
              try {receipt=await deliveredFiles.receive(packet,source.handle.createReadStream({autoClose:false}),toolSignal);}
              finally {await source.handle.close();}
            }
          } else if(splitMiBoProject(projectId!)) {
            if(!task) throw new Error("发送远程项目文件，请使用本对话在目标项目发起的会话接单回执中的 taskId，另附项目内相对路径。");
            if(!device.exportFile) throw new Error("当前连接未提供远程项目文件回传。");
            receipt=await device.exportFile(task,args.path!,id,requestId,toolSignal);
          } else {
            assertEventTarget(projectId!);
            const project=projects.get(projectId!);
            if(!project?.exists) throw new Error("项目不存在或未授权。");
            const source=await openMiBoFile(bindProjectDirectory(project.path),args.path!);
            try {receipt=await deliveredFiles.receive({id,owner:requestId,name:path.basename(args.path!)},source.handle.createReadStream({autoClose:false}),toolSignal);}
            finally {await source.handle.close();}
          }
          toolSignal?.throwIfAborted();
          if(!authorized() || (privateDigest && receipt.sha256!==privateDigest)) throw new Error("文件内容或发起设备授权已变化。");
          const publishedId=inputs.registerFile(receipt,args.fileId);
          notify();
          return toolResult({id:publishedId,name:receipt.name,size:receipt.size,sha256:receipt.sha256,stored:true});
        },
      }),
      defineTool({
        name:"chat_confirmation_checklist",label:"聊天确认清单",
        description:"在当前 MiBo 聊天单独钉住确认清单，供用户或你逐项勾选和取消。create 指定 items 及当前助手回复的 ref，不传 ref 则随本轮最终答复发布。list 查看已钉清单和稳定条目 ID；check 显式指定 id,itemId 和 checked；remove 只取消这张清单。普通 Markdown 列表不会自动创建清单。",
        parameters:{type:"object",properties:{action:{type:"string",enum:["list","create","check","remove"]},ref:{type:"string"},id:{type:"string"},itemId:{type:"string"},checked:{type:"boolean"},items:{type:"array",items:{type:"string"}}},required:["action"],additionalProperties:false},
        async execute(_id,raw){
          const args=z.discriminatedUnion("action",[
            z.object({action:z.literal("list")}).strict(),
            z.object({action:z.literal("create"),ref:z.string().min(1).max(1024).optional(),items:checklistTexts}).strict(),
            z.object({action:z.literal("check"),id:z.uuid(),itemId:z.uuid(),checked:z.boolean()}).strict(),
            z.object({action:z.literal("remove"),id:z.uuid()}).strict()
          ]).parse(raw);
          const guard=()=>{signal.throwIfAborted();if(!host.active()||!connected())throw new Error("对话或连接已失效。");};
          guard();
          if(event && !user && !(args.action==="create"&&!args.ref))throw new Error("本次任务回报只能为自己的最终回复附上确认清单。");
          if(args.action==="list")return toolResult({checklists:inputs.pinChecklists()});
          if(args.action==="create"&&!args.ref){finalChecklist=args.items;return toolResult({pendingFinal:true});}
          if(args.action==="create"){
            if(!await timeline.pinTarget(args.ref!))throw new Error("请选择本对话的助手回复。");guard();
            const id=inputs.addPinChecklist(args.ref!,args.items);notify();return toolResult({id});
          }
          const ok=args.action==="remove"?inputs.removePinChecklist(args.id):inputs.setPinItem(args.id,args.itemId,args.checked);
          if(!ok)throw new Error("清单或条目不在当前对话中。");notify();return toolResult({ok});
        }
      }),
      defineTool({
        name:"pin_chat_reply",label:"钉住聊天回复",
        description:"只在当前 MiBo 聊天中钉住自己的回复。用户要求时使用，也可主动钉住待用户确认的事项或需持续关注的报告。钉本轮即将写出的最终回复时省略 ref；已有回复须用主聊天历史工具查得的完整 ref。不能钉用户消息或其他项目的原文。取消已有钉住设 pinned=false。",
        parameters:{type:"object",properties:{ref:{type:"string"},pinned:{type:"boolean"}},additionalProperties:false},
        async execute(_id,raw){
          const {ref,pinned}=z.object({ref:z.string().min(1).max(1024).optional(),pinned:z.boolean().default(true)}).strict().parse(raw);
          const guard=()=>{signal.throwIfAborted();if(!host.active()||!connected())throw new Error("对话或连接已失效。");};
          guard();
          if(event && !user && ref)throw new Error("本次任务回报只能钉住自己的最终回复。");
          if(!ref){pinFinal=pinned;return toolResult({pendingFinal:pinFinal});}
          await setChatPin(generation,ref,pinned,guard);
          return toolResult({ref,pinned});
        }
      }),
      await timeline.tool(requestId,event ? Date.now() : receivedAt.getTime(),cutoff, hasEvidence => localReadDetails(undefined,hasEvidence)),
      await createMintBotEnvironmentTool({user:text,background:trigger.kind!=="user",signal,defaultProjectDir:()=>store.getSettings().defaultProjectDir,projects:()=>projects.list(),
        project:async id => bindRegisteredWorkProject(projects.list(), id),noteLocalEvidence:localReadDetails }),
      // Only the current accepted user turn grants generic file creation. Historical
      // authority is not a generic write grant. Legacy schedules retain only their
      // original explicitly named destination; task results use save_report.
      await createBotFileTool({
        user:userText, owner:requestId, inputs, historicalDestinationOnly: trigger.kind !== "user",
        project: projectTarget,
        writable:(project,target,privateDelivery)=>{
          if(!connected() || (!privateDelivery && !canUseProjects(acceptedClient))) throw new Error("此设备没有目标文件的写入权限。");
          checkForegroundWrite(project,target);
        },
      }),
      ...createMintBotHistoryTools(defineTool, projects, (_source,id,hasEvidence) => localReadDetails(id,hasEvidence), receivedAt, {
        source: () => activeSource(origin),
        status: (id,projectId) => projects.get(projectId)?.exists ? agents.getChatStatus(id) : undefined,
        directory: async (...args) => {
          if (event) throw new Error("本轮任务回报不可查询会话目录。");
          return sessionDirectory(...args);
        },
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
      }, device.projectHistory),
      defineTool({
        name: "read_mintbot_tasks", label: "查看本对话安排的任务",
        description: "查当前执行和交付状态。taskId 查任务，noticeId 查已发回报，delivery.replyRef 可回看原答复；publishedFiles 是当前页回报已发的附件，读取不会重发。省略 ID 列任务，openOnly=true 只列仍在执行、等待、需核实或尚未交付的任务；可用 offset 或 resultOffset 翻页。reportedResult 是待核对的原报告。打算在聊天答复中完整交付待发终稿时，在读取详情时设 deliverInReply=true，宿主在答复结束后登记。部分引用和进度保持只读。",
        parameters: { type: "object", properties: { deliverInReply: {type:"boolean"}, openOnly:{type:"boolean"}, noticeId: { type: "string" }, taskId: { type: "string" }, projectId:{type:"string"}, offset: { type: "integer", minimum: 0 }, resultOffset: { type: "integer", minimum: 0 } } },
        async execute(_callId: string, input: { noticeId?: string; taskId?: string; projectId?:string; offset?: number; resultOffset?: number; deliverInReply?: boolean; openOnly?: boolean }) {
          const authorizedTask = (id:string) => !event || !!user || event.taskId === id || event.sources.some(ref=>ref.id===id);
          if (input.noticeId) {
            const notice = ledger.notices().find(item => item.id === input.noticeId && item.sequence <= cutoff);
            if (!notice || !notice.refs.every(authorizedTask)) return deliveryEvidenceResult({ error: "找不到这条回报。" });
            const offset = input.resultOffset ?? 0;
            const end = offset + 14000;
            const files = readPublishedNoticeFiles(notice);
            return deliveryEvidenceResult({ tasks: notice.refs, files, result: notice.text.slice(offset, end),
              nextResultOffset: notice.text.length > end ? end : undefined },undefined,notice);
          }
          if (!input.taskId) {
            const offset = input.offset ?? 0;
            const pendingFinalRuns = input.openOnly ? ledger.unpublishedFinalRuns() : undefined;
            const records = currentTasks().filter(task => authorizedTask(task.id) && (!input.projectId || task.projectId === input.projectId)
              && (!input.openOnly || ["recorded", "submitted", "received", "running", "queued", "stopping", "waiting", "attention", "uncertain", "interrupted"].includes(task.state)
                || pendingFinalRuns?.has(task.runId)));
            const page = records.slice(offset, offset + 20);
            page.forEach(observe);
            const recentReports = ledger.notices().filter(notice => notice.sequence <= cutoff && notice.refs.every(authorizedTask)).slice(-5).reverse().map(notice => ({
              noticeId:notice.id, timestamp:notice.timestamp, topics:notice.refs.map(id => seen.get(id)?.title).filter(Boolean),
            }));
            const delivery = ledger.deliveryReceipts(page.map(task=>task.runId),cutoff);
            return deliveryEvidenceResult({ total: records.length, recentReports, tasks: page.map(task => ({
              ...taskLabel(task), paused:task.paused, project: task.projectName ?? task.projectId,
              projectId:task.projectId, sessionId:task.sessionId, delivery:visibleDelivery(delivery.get(task.runId)),
            })) });
          }
          if (!authorizedTask(input.taskId)) throw new Error("该回报只关联原任务的资料。");
          const task = latest(input.taskId);
          if (!task) return deliveryEvidenceResult({ error: "找不到该任务。" });
          const record = ledger.details(task.id)[0];
          if (!record) return deliveryEvidenceResult({error:"找不到该任务。"});
          const delivered = ledger.notices({ taskIds: new Set([task.id]) }).filter(item => item.sequence <= cutoff).reverse();
          const noticeOffset = input.offset ?? 0;
          const notices = delivered.slice(noticeOffset, noticeOffset + 20).map(n => ({ noticeId: n.id, timestamp: n.timestamp, files:readPublishedNoticeFiles(n) }));
          const publishedFiles = [...new Map(notices.flatMap(n=>n.files.map(file=>[file.id,file] as const))).values()];
          observe(record);
          if (ownedTask(record) || task.trackedSession) readScopes.set(record.runId, record.scopeVersion ?? 1);
          const offset = input.resultOffset ?? 0;
          const end = offset + 14000;
          const files = readTaskFiles([{runId:task.runId,version:record.scopeVersion ?? 1}]);
          const reportedResult = record.result === undefined ? ledger.finalReport(task.runId)?.text : undefined;
          const fullText = record.result ?? reportedResult;
          const matchingNotice = record.kind === "parent" ? delivered.find(notice => notice.id === record.id && notice.text === fullText) : undefined;
          if (record.result && offset >= 0 && offset <= (readFinalThrough.get(record.runId) ?? 0)) {
            readFinalThrough.set(record.runId,Math.max(readFinalThrough.get(record.runId) ?? 0, Math.min(end,record.result.length)));
          }
          const pendingFinal = ledger.hasUnpublishedFinal(record.runId);
          if(!event && input.deliverInReply===true && pendingFinal && record.result && readScopes.has(record.runId)) {
            replyDeliveries.set(record.runId,{version:record.scopeVersion ?? 1,length:record.result.length});
          }
          const delivery = visibleDelivery(ledger.deliveryReceipts([record.runId],cutoff).get(record.runId));
          return deliveryEvidenceResult({ ...taskLabel(record), runId:record.runId, delivery, pendingFinal, notices, nextNoticeOffset: delivered.length > noticeOffset + 20 ? noticeOffset + 20 : undefined, files, publishedFiles, executionRole: record.executionRole, executionMode: record.executionMode, executionTools: record.executionTools,
            projectId:record.projectId, sessionId:record.sessionId, paused:record.paused,
            instruction: record.effectiveInstruction ?? record.instruction, receivedDay: record.effectiveDay ?? record.receivedDay, condition: record.condition, muted: !!record.muted, error: record.error,
            scopeVersion: record.scopeVersion, requiredScopeVersion: record.requiredScopeVersion,
            inbox: record.inbox?.map(({text,status,version,kind,sender,answerTo})=>({text,status,version,kind,sender,answerTo})),
            mainReview: record.mainReview, pendingDecisions:ledger.openDecisions(task.runId),
            reports: record.reports?.filter(r => (r.kind !== "final" && r.kind !== "incomplete") || r.text !== fullText)
              .slice(-12).map(({text,kind,version,sender,decision,command}) => ({ text:text.slice(0,2000),kind,version,sender,decision,command })),
            result: record.result?.slice(offset, end), reportedResult: reportedResult?.slice(offset, end),
            nextResultOffset: (fullText?.length ?? 0) > end ? end : undefined },[{id:record.id,runId:record.runId,version:record.scopeVersion ?? 1}],matchingNotice);
        },
      }),
    ];
    const topicTool = defineTool({
      name:"mintbot_topic", label:"查找与记录聊天主题",
      description:"find 按标题或结论查「任务」里的主题，可用 state 只看某种状态。read 读取某主题的主聊天问答，query 可缩小范围。record 记录同一主题的关联或有实质变化的进度。首次创建填写 title，续接已知主题填 topicId。refs 只填本轮查到的主聊天原文引用。普通追问可只关联问答。让用户知道的内容写在真实聊天回复里。",
      parameters:{type:"object",additionalProperties:false,properties:{
        action:{type:"string",enum:["find","read","record"]},topicId:{type:"string"},query:{type:"string"},
        title:{type:"string"},state:{type:"string",enum:[...MINTBOT_TOPIC_STATES]},summary:{type:"string"},
        refs:{type:"array",items:{type:"string"}},
      },required:["action"]},
      async execute(callId,raw) {
        const input=z.object({action:z.enum(["find","read","record"]),topicId:z.uuid().optional(),query:z.string().trim().max(300).optional(),
          title:z.string().trim().min(1).max(100).optional(),state:z.enum(MINTBOT_TOPIC_STATES).optional(),
          summary:z.string().trim().min(1).max(500).optional(),refs:z.array(z.string().min(1).max(2048)).max(16).optional()}).strict().parse(raw);
        if (input.action==="find") {
          const query=input.query?.toLowerCase() ?? "";
          const matching=activityTopics().filter(topic=>(!event || topic.id===activeTopicId) && (!input.state || input.state === topic.state)
            && (topic.title.toLowerCase().includes(query) || topic.summary.toLowerCase().includes(query)));
          return toolResult(matching.slice(0,12).map(({progress:_progress,...topic})=>topic));
        }
        const id=input.topicId ?? activeTopicId;
        if (event && (!id || id!==activeTopicId)) throw new Error("本轮回报只能访问其关联的主题。");
        const topic=id ? currentTopic(id) : undefined;
        if (!topic && (id || input.action==="read")) throw new Error("找不到当前对话中的主题。");
        if (input.action==="read" && topic) {
          const page=await timeline.topicPage(topicReferences(topic.id),{limit:8,query:input.query,cutoff,
            ...(event ? {} : {requestId,at:receivedAt.getTime()})});
          return toolResult({...page,messages:page.messages.map(({ref,role,text,requestId})=>({ref,role,text:text.slice(0,2000),truncated:text.length>2000,
            plans:requestId ? inputs.planRefs(requestId, receivedAt.getTime()) : undefined}))});
        }
        if (topic?.scheduleId) return toolResult({ topicId: topic.id, scheduleId: topic.scheduleId, readOnly: true });
        const refs=event ? [] : await timeline.topicReferences(input.refs ?? [],cutoff,requestId,receivedAt.getTime());
        signal.throwIfAborted();
        const targetId=id ?? randomUUID();
        if (!event && (!activeTopicId || activeTopicId===targetId)) {
          refs.push({kind:"request",ref:conversationRequestId ?? requestId});
          for (const task of ledger.all()) if (task.requestId===requestId) refs.push({kind:"task",ref:task.id});
        }
        if (id && latest(id) && !inputs.topics.get(id,publishedTopicEvents())) {
          refs.push({kind:"task",ref:id});
        }
        inputs.topics.record(targetId,{id:requestId+"/"+callId,title:input.title ?? (id ? latest(id)?.title : undefined),state:input.state,summary:input.summary,eventId:event?.id},refs);
        if (!event && !activeTopicId) activeTopicId=targetId;
        notify();
        return toolResult({topicId:targetId});
      },
    });
    customTools.push(topicTool);
    const deliverySchema = z.enum(["final", "quiet"]).optional();
    const deliveryParameter = {type:"string",enum:deliverySchema.unwrap().options,
      description:"final 只在完成时汇报，quiet 仅保留记录供用户查询。"};
    const projectParameter = {type:"string",description:"目标设备项目目录中的完整项目 ID。省略时使用本轮已知的来源项目。"};
    function requireOrdinaryRequest(action: ScheduledSessionOperation["action"], projectId:string, sessionId?:string) {
      if (trigger.kind === "user" && connected()) return;
      if (scheduled) {
        const target=scheduled.task.sessionTarget;
        const grant=target?.kind === "mintbot" && target.generation === generation && target.requestId === scheduled.originalRequestId
          ? target.sessionOperations?.find(scope => scope.action === action && scope.projectId === projectId && scope.sessionId === sessionId)
          : undefined;
        if (!grant?.workspaceId) throw new Error("这项定时计划未绑定该普通会话操作和目标。");
        if (!connected() || !canUseProjects(acceptedClient) || !enabled("project-work")) throw new Error("发起设备未获项目操作权限。");
        return grant.workspaceId;
      }
      // Report callbacks retain their separate event authority and scope checks.
      if (!user || !authorizesOrdinarySessionRequest(text,action === "create_and_send" ? "create" : action))
        throw new Error("只有用户主动指定普通开发会话及操作时才能管理。独立委托请使用临时 Agent。");
    }
    function projectForSession(projectId?:string) {
      const id=projectId ?? sourceId;
      if (!id) throw new Error("请通过 project_session_read 选择目标项目。");
      return id;
    }
    async function postToOrdinary(projectId:string, sessionId:string, instruction:string, callId:string,
      options: {workspaceId?:string;title?:string; delivery?:z.infer<typeof deliverySchema>; continuation?:{taskId:string;runId:string}} = {}) {
      const workspaceId=options.workspaceId ?? assertEventTarget(projectId,sessionId);
      const receipt = await projectSessions.send({
        projectId,...(workspaceId ? {workspaceId} : {}),sessionId,instruction,title:options.title,requestId,
        operationId:localSessionOperationId(requestId,callId,"send"),
        ...(options.continuation ? {continuation:options.continuation} : {}),
        finalOnly:options.delivery==="final",...(options.delivery==="quiet" ? {muted:true} : {}),
      },signal);
      taskChanged = true;
      const recorded=latest(receipt.taskId);
      if (recorded) {
        observe(recorded);
        if (trigger.kind === "user" && splitMiBoProject(projectId) && recorded.projectId === projectId && recorded.sessionId === sessionId &&
            recorded.requestId === requestId && receipt.projectId === projectId && receipt.sessionId === sessionId)
          inputs.recordRemoteSubmission(requestId, recorded.runId, projectId, sessionId);
      }
      linkTopicTask(receipt.taskId);
      return receipt;
    }
    customTools.push(defineTool({
      name:"create_project_session",label:"创建普通项目会话",
      description:"在用户明确要求或明确同意新建时，在其选定的 EasyMint 项目创建普通开发会话，会出现在客户端项目历史中。不要用来找设备文件或当后台任务的临时空间。用户回合须提供当前用户明确授权新建的原话 userAuthorization；不明确先问。可只创建，也可用 instruction 代发首条消息。用完整项目 ID 指明设备和项目。",
      parameters:{type:"object",additionalProperties:false,properties:{projectId:projectParameter,title:{type:"string"},
        instruction:{type:"string",description:"仅在还要启动工作时填写首条消息"},delivery:deliveryParameter,
        userAuthorization:{type:"string",description:"直接用户回合中，逐字引用本条用户消息中明确要求或同意新建普通开发会话的部分；不可引用助手、历史、普通附件或工具回执。用户明确要求执行的粘贴指令视为本条消息的一部分。"}}},
      async execute(callId,raw) {
        const args = z.object({projectId:z.string().trim().min(1).optional(),title:z.string().trim().max(120).optional(),
          instruction:z.string().min(1).max(12000).refine(value=>!!value.trim()).optional(),
          delivery:deliverySchema,userAuthorization:z.string().trim().min(1).max(1000).optional()}).strict().parse(raw);
        const projectId = projectForSession(args.projectId);
        const workspaceId=requireOrdinaryRequest(args.instruction ? "create_and_send" : "create",projectId) ?? assertEventTarget(projectId);
        // Bind the model’s authorization evidence to the accepted user input, not reply quotes or tool output.
        if (!scheduled && (!args.userAuthorization || !text.includes(args.userAuthorization)))
          throw new Error("新建会话会写入客户端项目历史。请提供本条用户消息中明确授权新建的原话；没有授权就先问，不要为文件查找或后台任务开会话。");
        const title = args.title || args.instruction?.slice(0,60) || "新会话";
        const created = await projectSessions.create({
          projectId, ...(workspaceId ? {workspaceId} : {}), title, requestId, operationId:localSessionOperationId(requestId,callId,"create"),
        },signal);
        taskChanged = true;
        signal.throwIfAborted();
        rememberEventSession(created.projectId,created.sessionId);
        const receipt={...created,created:true};
        if (args.instruction) {
          try {
            if (created.projectId !== projectId) throw new Error("创建回执的项目与目标不一致。");
            const task=await postToOrdinary(projectId,created.sessionId,args.instruction,callId,{...args,workspaceId});
            return toolResult({...receipt,...task});
          } catch (error) {
            signal.throwIfAborted();
            return toolResult({...receipt,submitted:false,error:error instanceof Error ? error.message : String(error)});
          }
        }
        return toolResult(receipt);
      },
    }),defineTool({
      name:"send_to_project_session",label:"向普通项目会话发消息",
      description:"代用户向指定设备上已授权的普通 EasyMint 会话发送消息。用会话目录定位完整项目 ID 和 sessionId，或使用已知的真实会话引用。保留用户指定的原文。会话忙时排队，返回接单回执。",
      parameters:{type:"object",additionalProperties:false,properties:{projectId:projectParameter,sessionId:{type:"string"},
        instruction:{type:"string"},delivery:deliveryParameter},required:["sessionId","instruction"]},
      async execute(callId,raw) {
        const args=z.object({projectId:z.string().trim().min(1).optional(),sessionId:z.string().trim().min(1).max(256),
          instruction:z.string().min(1).max(12000).refine(text=>!!text.trim()),
          delivery:deliverySchema}).strict().parse(raw);
        const projectId=projectForSession(args.projectId);
        const workspaceId=requireOrdinaryRequest("send",projectId,args.sessionId);
        const receipt=await postToOrdinary(projectId,args.sessionId,args.instruction,callId,{...args,workspaceId});
        return toolResult(receipt);
      },
    }));
    customTools.push(defineTool({
      name:"follow_project_session",label:"跟进开发会话当前执行",
      description:"用户明确指定跟进某个正在运行的普通开发会话时，登记这一轮的进展和结果。会话继续原来的工作。",
      parameters:{type:"object",additionalProperties:false,properties:{projectId:projectParameter,sessionId:{type:"string"}},required:["sessionId"]},
      async execute(callId,raw) {
        const args = z.object({projectId:z.string().min(1).optional(),sessionId:z.string().min(1)}).strict().parse(raw);
        if (!projectSessions.follow) throw new Error("该设备暂未提供开发会话跟进。");
        const projectId = projectForSession(args.projectId);
        const workspaceId=requireOrdinaryRequest("follow",projectId,args.sessionId) ?? assertEventTarget(projectId,args.sessionId);
        const receipt = await projectSessions.follow({
          projectId,...(workspaceId ? {workspaceId} : {}),sessionId:args.sessionId,requestId,instruction:text,
          operationId:localSessionOperationId(requestId,callId,"follow"),
        },signal);
        taskChanged = true;
        linkTopicTask(receipt.taskId);
        return toolResult(receipt);
      },
    }));
    const materialRefsSchema = z.array(z.string().min(1).max(256)).max(8).optional();
    const materialRefsParameter = { type: "array", items: { type: "string" },
      description: "仅在要随工作交接原始查询资料时，填写那些查询返回的资料引用。" };
    const verificationChecks = z.array(z.object({
      label:z.string().trim().min(1).max(80), command:z.string().trim().min(1).max(2000), expectedExitCode:z.number().int().min(0).optional(),
    }).strict()).max(20);
    const verificationParameter = { type:"array" as const, items:{type:"object" as const, properties:{
      label:{type:"string" as const},command:{type:"string" as const},expectedExitCode:{type:"integer" as const}},
      required:["label","command"]} };
    const reportParameter = {type:"boolean",description:"这项调查明确要求报告文件时填 true，明确只要聊天答复时填 false。"};
    const dispatchSchema = z.object({
      memoryScopes: workerMemoryScopes.optional(),
      role: z.string().min(1), project: z.string().trim().min(1).optional(),
      title: z.string().trim().min(1).max(120), instruction: z.string().trim().min(1).max(12000),
      reuseTaskId: z.uuid().optional(), contextScope: z.enum(["public", "project"]).optional(),
      readOnly: z.boolean().optional(), reportPath: z.string().trim().min(1).optional(), requiresReport: z.boolean().optional(), materialRefs: materialRefsSchema,
      verificationChecks: verificationChecks.min(1).optional(),
      delivery: deliverySchema,
    }).strict();
    type Dispatch = z.infer<typeof dispatchSchema>;
    function dispatchMemory(role: PreparedRole, input: Dispatch, projectId?: string, prior?: MintBotTaskRun) {
      return bindWorkerMemory(role, input.memoryScopes, session.sessionId, projectId, prior ? prior.preparedRole ?? null : undefined);
    }

    async function dispatchWork(input: Dispatch, key: string, prior?: MintBotTaskRun) {
      const bound = await executionTarget(input.project, prior);
      const { project, cwd, directoryId, permissionMode, permissionSessionId } = bound;
      assertEventTarget(project.id);
      const role = dispatchMemory(botRole("work", input.role, prior, input.readOnly), input, project.id, prior);
      const materials = selectedMaterials(input.materialRefs);
      signal.throwIfAborted();
      if (prior) currentTask(prior.id, prior);
      if (prior && (prior.kind !== "work" || !prior.workspace || prior.projectId !== project.id || !sameWorkDirectory(prior.workspace, bound))) {
        throw new Error("请使用目标项目自己的执行会话。");
      }
      const reuseJournal = !!prior && compatibleRole(prior, role) && prior.workspace?.permissionMode === permissionMode &&
        prior.workspace.permissionSessionId === permissionSessionId;
      if (prior && [...materials.projects].some(id => id !== project.id)) {
        throw new Error("本次交接有其他项目的资料，请用独立的执行会话。");
      }
      if (prior && !reuseJournal) throw new Error("执行角色或项目权限已变化，请独立开始。");
      if (prior && openRun(prior.state)) {
        if (JSON.stringify(prior.preparedRole?.memory?.scopes ?? []) !== JSON.stringify(role.memory?.scopes ?? [])) throw new Error("原执行仍在进行，新记忆范围请在下一次执行时指定。");
        return toolResult({ ...taskLabel(prior), status: "still_running" });
      }
      const verificationTargets = planProjectVerification(input.verificationChecks);
      const id = prior?.id ?? randomUUID(), runId = prior ? randomUUID() : id;
      const task: MintBotTaskRun = {
        id, runId, revision: (prior?.revision ?? 0) + 1, kind: "work", preparedRole: role,
        agentId: prior?.agentId ?? runId, projectId: project.id, projectName: project.name,
        verificationTargets,
        workspace: { cwd, directoryId, permissionSessionId, permissionMode },
        state: "recorded", title: input.title, instruction: input.instruction,
        requestId, receivedDay: userDay, finalOnly: input.delivery === "final", muted: input.delivery === "quiet" || undefined,
      };
      const duplicate = dispatched.get(key);
      if (duplicate) return toolResult(taskLabel(duplicate));
      startOwnedTask(task, materials.text);
      dispatched.set(key, task);
      return acceptTask(task);
    }

    async function dispatchResearch(input: Dispatch, key: string, prior?: MintBotTaskRun) {
      let workspace = prior?.workspace;
      let projectId = prior?.researchScope === "public" ? undefined : prior?.projectId;
      if (input.project || input.reportPath && !workspace) {
        const bound = await executionTarget(input.project, prior);
        workspace = { cwd: bound.cwd, directoryId: bound.directoryId, permissionMode: bound.permissionMode, permissionSessionId: bound.permissionSessionId };
        projectId = bound.project.id;
      }
      signal.throwIfAborted();
      if (prior) currentTask(prior.id, prior);
      if (input.reportPath) {
        if (event && projectId) assertEventTarget(projectId);
        if (!workspace || (trigger.kind !== "user" && !(event && prior?.reportPath === input.reportPath && prior.projectId === projectId) && !(scheduled && requestsDocument(userText) && explicitlyNamesFile(userText, input.reportPath))) || !/\.(?:md|txt)$/iu.test(input.reportPath)) {
          throw new Error("请指定项目内的 Markdown 或文本报告位置。");
        }
        checkedFile(workspace, input.reportPath, true);
      }
      const materials = selectedMaterials(input.materialRefs);
      const [onlySource] = materials.projects.size === 1 ? materials.projects : [];
      // A declared local brief can inherit the current project. Reused journals keep their original binding.
      const [historicalProject] = retainedProjects.size === 1 ? retainedProjects : [];
      projectId ??= onlySource ?? (input.contextScope === "project" ? historicalProject ?? sourceId : undefined);
      const outsideProject = [...materials.projects].some(id => id === null || id !== projectId);
      const role = dispatchMemory(botRole("research", input.role, prior, input.readOnly || (workspace?.permissionMode ?? workMode(store, sourceSession)) === "readonly"),
        input, workspace ? projectId : undefined, prior);
      const projectMaterial = workspace || role.memory || materials.projects.size || input.contextScope === "project" ||
        !!prior && prior.researchScope !== "public";
      const scope = outsideProject ? "isolated" : projectMaterial ? "project" : "public";
      if (prior) {
        const sameScope = scope === (prior.researchScope ?? "project") &&
          (scope === "public" || (scope === "project" && prior.projectId === projectId && (input.contextScope !== "public" || !!role.memory)));
        const sameWorkspace = workspace && prior.workspace ? sameWorkDirectory(workspace, prior.workspace) &&
          workspace.permissionMode === prior.workspace.permissionMode &&
          workspace.permissionSessionId === prior.workspace.permissionSessionId : workspace === prior.workspace;
        if (prior.kind !== "research" || !prior.agentId || !sameScope || !sameWorkspace || !compatibleRole(prior, role) ||
            !researchJournalAllowed(prior, ledger.all())) {
          throw new Error("指定的资料会话不属于本次可用范围，请使用同一项目和角色，或单独开始。");
        }
      }
      const id = randomUUID();
      const task: MintBotTaskRun = {
        id, runId: id, preparedRole: role, agentId: prior?.agentId ?? id, projectId, workspace,
        reportPath: input.reportPath, requiresReport: input.reportPath ? true : input.requiresReport,
        researchScope: scope, revision: 1, requestId, title: input.title, instruction: input.instruction,
        receivedDay: userDay, finalOnly: input.delivery === "final",
        muted: input.delivery === "quiet" || undefined, kind: "research", state: "recorded",
      };
      const duplicate = dispatched.get(key);
      if (duplicate) return toolResult(taskLabel(duplicate));
      startOwnedTask(task, materials.text);
      dispatched.set(key, task);
      return acceptTask(task);
    }

    customTools.push(defineTool({
      name: "dispatch_agent", label: "安排后台任务",
      description: "交代目标、相关材料、约束和验收要求。沿用同一工作线时传 reuseTaskId；需要独立的新会话时省略。当前任务追加或续做用 update_task。",
      parameters: { type: "object", additionalProperties: false, properties: {
        role: { type: "string", description:"本次任务采用的执行模板 ID，见当前工作上下文的 roles。" },
        memoryScopes: workerMemoryParameter,
        title: { type: "string" }, instruction: { type: "string" },
        project: { type: "string", description: "临时 Agent 仅在 MiBo 主机的登记项目执行。远程设备的普通文件用 device_files。用户指定已有项目会话时用 send_to_project_session，明确授权新建时才调用 create_project_session。保留目录列出的带设备前缀的完整 ID。续做沿用原目标" },
        reuseTaskId: { type: "string" }, materialRefs: materialRefsParameter,
        contextScope: { type: "string", enum: ["public", "project"], description: "说明涉及已有项目资料时选 project，原始查询资料可按引用交接" },
        readOnly: { type: "boolean", description:"选择 EasyMint 只读工具集。只使用读取能力，无法执行任何命令，包括 Git 状态查询。需要在现有权限下运行命令来调查时，把保持项目原样的要求写进 instruction。" },
        reportPath: { type: "string", description: "调查报告的指定项目内路径" },
        requiresReport: reportParameter,
        verificationChecks: {...verificationParameter, description:"需要逐项核对退出回执且命令已知时使用"},
        delivery: { type: "string", enum: ["final", "quiet"], description: "final 只发结果，quiet 等用户问再说" },
      }, required: ["role", "title", "instruction"] },
      async execute(_callId, raw) {
        const input = dispatchSchema.parse(raw);
        signal.throwIfAborted();
        const role = prepareTemplate(callableTemplates("mintbot"), input.role);
        if ((input.reportPath || input.requiresReport !== undefined) && role.profile !== "web-research") throw new Error("报告文件要求适用于资料调查。");
        if (input.verificationChecks && role.profile === "web-research") throw new Error("验证项适用于项目执行。");
        const prior = input.reuseTaskId ? currentTask(input.reuseTaskId) : undefined;
        if (prior) assertEventTask(prior);
        const defaultScopes = prior ? prior.preparedRole?.memory?.scopes ?? [] : role.profile === "web-research" ? [] : ["project"];
        const key = JSON.stringify(["agent", input.role, input.project, input.instruction, input.reuseTaskId,
          input.contextScope, input.readOnly ?? false, input.reportPath, input.requiresReport, input.delivery, input.verificationChecks, input.materialRefs, input.memoryScopes ?? defaultScopes]);
        const duplicate = dispatched.get(key);
        if (duplicate) return toolResult(taskLabel(duplicate));
        return role.profile === "web-research" ? dispatchResearch(input, key, prior) : dispatchWork(input, key, prior);
      },
    }));

    const updateSchema = z.object({
      taskId: z.uuid(), action: z.enum(["note", "scope", "continue", "pause", "resume", "stop", "mute", "unmute"]),
      answerTo:z.string().min(1).optional(), verificationChecks:verificationChecks.optional(),
      text: z.string().trim().min(1).max(12000).optional(),
      materialRefs: materialRefsSchema, requiresReport:z.boolean().optional(),
    }).strict();
    customTools.push(defineTool({
      name: "update_task", label: "更新已登记任务",
      description: "更新自己派出的任务，或用户已委托跟进的开发会话任务。note 补资料，scope 改范围，continue 继续工作。前三项用 text 交代新要求。pause 暂停任务的后续调度，resume 恢复调度，stop 停止对应执行或撤回待发回报，mute 暂缓通知，unmute 恢复通知。",
      parameters: { type: "object", additionalProperties: false, properties: {
        taskId: { type: "string" }, action: { type: "string", enum: updateSchema.shape.action.options },
        text: { type: "string" }, materialRefs: materialRefsParameter,
        requiresReport: {...reportParameter, description:reportParameter.description + " 用 scope 修改本轮要求，或在任务结束后用 continue 指定下一轮要求。省略沿用原要求。"},
        answerTo:{type:"string",description:"回答待决定问题时，带上该问题的 decision id"},
        verificationChecks:{...verificationParameter, description:"scope 或 continue 沿用当前验收项。改变验收时给完整新清单，空数组清除"},
      }, required: ["taskId", "action"] },
      async execute(_id, raw) {
        const input = updateSchema.parse(raw);
        signal.throwIfAborted();
        const task = currentTask(input.taskId);
        assertEventTask(task);
        const basis = task.scopeVersion ?? 1;
        if (input.verificationChecks !== undefined && (task.kind !== "work" || !["scope","continue"].includes(input.action))) throw new Error("验收项只适用于项目执行的范围变更或续做。");
        if (input.requiresReport !== undefined && (task.kind !== "research" || !["scope","continue"].includes(input.action))) throw new Error("报告文件要求适用于资料调查的范围变更或续做。");
        if (input.answerTo && (!ownedTask(task) || !["note","continue"].includes(input.action)
          || !ledger.openDecisions(task.runId).some(question => question.key === input.answerTo))) throw new Error("请选择当前任务尚待处理的问题。");
        const verificationTargets = input.verificationChecks === undefined ? undefined : planProjectVerification(input.verificationChecks) ?? [];
        if (input.action === "note" || input.action === "scope" || input.action === "continue") {
          if (event && task.projectId) assertEventTarget(task.projectId,task.trackedSession ? task.sessionId : undefined);
          const instruction = z.string().min(1).parse(input.text);
          const materials = selectedMaterials(input.materialRefs);
          const kind = input.action === "scope" ? "scope" : "note";
          const accepting = ["recorded", "queued", "running"].includes(task.state) && !ledger.finalReport(task.runId);
          if (accepting && input.action === "continue" && input.requiresReport !== undefined) throw new Error("本轮仍在执行，请用 scope 修改报告要求。");
          if (task.kind === "session" && input.action === "continue") {
            if (event || materials.text || !task.trackedSession || !task.projectId || !task.sessionId) {
              throw new Error("开发会话续做需要用户指定原工作和新要求。");
            }
            const workspaceId=scheduled ? requireOrdinaryRequest("send",task.projectId,task.sessionId) : undefined;
            return toolResult(await postToOrdinary(task.projectId,task.sessionId,instruction,_id,
              {workspaceId,title:task.title,continuation:{taskId:task.id,runId:task.runId}}));
          }
          if (task.kind === "session" && input.action !== "continue") {
            if (materials.text) throw new Error("普通会话只接收用户提出的文本引导。");
            if (!isUserSessionTarget(task)) throw new Error("引导其他开发会话的执行，请从对应会话或任务回报发起。");
            if (!task.projectId || !splitMiBoProject(task.projectId) || !device.guide) {
              const control = await projectControl(task);
              signal.throwIfAborted();
              currentTask(task.id,task);
              if (!control.live()) throw new Error("原执行已经结束。");
            }
          } else if (!ownedTask(task)) {
            throw new Error("请选择本对话安排的任务。");
          } else if (task.kind === "research") {
            if (task.researchScope !== "isolated" && [...materials.projects].some(id => !id || id !== task.projectId)) {
              throw new Error("新资料来自其他位置，请单独开始这次调查。");
            }
            if (!researchJournalAllowed(task, ledger.all())) throw new Error("原调查会话的范围已变化。");
          } else if ([...materials.projects].some(id => id !== task.projectId)) {
            throw new Error("本次交接有其他项目的资料，请用独立的执行会话。");
          }
          const revise = ownedTask(task) && input.action === "scope" && !accepting &&
            (["result","attention"].includes(task.state) || task.state === "running" && !!ledger.finalReport(task.runId));
          if (task.requestId === requestId && (task.followUp === instruction || (input.action === "scope" && task.instruction === instruction && task.revision > 1))) {
            return toolResult(taskLabel(task));
          }
          if (ownedTask(task) && !accepting) {
            if (!revise && !(input.answerTo && ledger.finalReport(task.runId)) && (input.action !== "continue" && !input.answerTo || openRun(task.state))) {
              return toolResult({ ...taskLabel(task), status: "intake_closed", received: false });
            }
            if (task.workspace) {
              const bound = await executionTarget(undefined, task);
              if (bound.project.id !== task.projectId || !sameWorkDirectory(task.workspace, bound)) throw new Error("原执行的项目目录已变化。");
            }
            signal.throwIfAborted();
            const receipt = continueOwned(task, instruction, requestId, basis, {replace:revise,day:userDay,materials:materials.text,answerTo:input.answerTo,verificationTargets,requiresReport:input.requiresReport});
            observe(latest(task.id)!);
            return toolResult(revise ? { ...receipt, status: "revised" } : receipt);
          }
          const key = requestId + "/" + createHash("sha256").update(JSON.stringify(input)).digest("hex");
          if (task.kind === "session" && task.projectId && splitMiBoProject(task.projectId) && device.guide) {
            await device.guide(task,instruction,kind,key,basis,signal);
          }
          const receipt = ledger.append(task.id, task.revision, key, instruction, kind, false, undefined, basis, {
            projectId: task.projectId, publicOnly: !materials.projects.size && task.researchScope === "public",
            day: userDay, requiresReport:input.requiresReport, materials: materials.text, answerTo:input.answerTo, verificationTargets,
            originRequestId:conversationRequestId ?? event?.requestId, sender:"mibo",
          });
          observe(latest(task.id)!);
          return toolResult(receipt);
        }
        if (input.action === "pause" || input.action === "resume") {
          if (event) throw new Error("暂停和恢复须由用户提出。");
          taskChanged = true;
          if (task.projectId && splitMiBoProject(task.projectId)) await device.hold?.(task,input.action === "pause");
          return toolResult(ledger.setPaused(task.runId,input.action === "pause"));
        }
        if (!ownedTask(task)) {
          if (trigger.kind !== "user" || !connected()) throw new Error("普通任务控制只接受已连接用户的当前请求。");
          if (task.kind !== "parent" && !(task.kind === "session" && task.trackedSession && task.projectId && task.sessionId)) {
            throw new Error("找不到可控制的任务。");
          }
          if (task.kind === "session" && input.action === "stop" &&
              !isUserSessionTarget(task)) {
            throw new Error("停止其他开发会话的执行，请从对应会话或任务回报发起。");
          }
        }
        taskChanged = true;
        if (task.kind === "parent" && input.action === "stop") {
          const deliveryWithdrawn = cancelParent(task);
          return toolResult({...taskLabel(latest(task.id)!),deliveryWithdrawn});
        }
        if (task.kind === "session" && input.action === "stop") {
          await stopSessionTask(task);
          return toolResult(taskLabel(latest(task.id)!));
        }
        if (input.action === "mute" || input.action === "unmute") {
          return toolResult(ledger.setMuted(task.id, task.runId, input.action === "mute"));
        }
        await reconcile(task);
        signal.throwIfAborted();
        const withdrawn = stopResearch(currentTask(task.id, task));
        return toolResult({ ...taskLabel(latest(task.id)!), deliveryWithdrawn: !!withdrawn });
      },
    }));
    customTools.push(defineTool({
      name: "wait_for_task_reports", label: "登记汇总条件",
      description: "用户要求结果齐备后汇总，或遇到待决定事项再问时，登记已派任务及要交付的内容。",
      parameters: { type: "object", properties: {
        taskIds: { type: "array", items: { type: "string" } }, when: { type: "string", enum: ["results", "decision"] },
        instruction: { type: "string" },
        delivery: { type: "string", enum: ["final", "quiet"] },
        evidenceRequired: { type: "string", enum: ["reports", "test_runs", "passing_tests"] },
        recheckRef: { type:"string", description:"约定完成后再查同一项目记录时，传本轮基线查询的资料引用；主会话会重新取证。" },
      }, required: ["taskIds", "when", "instruction"] },
      async execute(_callId: string, raw: unknown) {
        signal.throwIfAborted();
        const input = z.object({
          taskIds: z.array(z.uuid()).min(1).max(12), when: z.enum(["results", "decision"]),
          instruction: z.string().trim().min(2).max(2000),
          delivery: deliverySchema, evidenceRequired: z.enum(["reports", "test_runs", "passing_tests"]).optional(), recheckRef:z.string().min(1).optional(),
        }).strict().parse(raw);
        const tasks = input.taskIds.map(id => currentTask(id));
        for (const task of tasks) assertEventTask(task);
        if (event && tasks.every(task => event.sources.some(ref => ref.runId === task.runId))) throw new Error("本轮依赖的回报已经就绪，请直接核对或安排新的工作。");
        const recheck = input.recheckRef ? readReceipts.get(input.recheckRef) : undefined;
        if (input.recheckRef && (!recheck || input.when !== "results")) throw new Error("请引用本轮成功的基线查询，并选择结果就绪条件。");
        const allOwned = tasks.every(task => ownedTask(task) || task.trackedSession);
        const quiet = input.delivery === "quiet";
        const requirePasses = input.evidenceRequired === "passing_tests";
        return toolResult(ledger.waitFor(input.taskIds, input.when, input.instruction, undefined, requestId,
          allOwned && !quiet, allOwned && quiet, requirePasses || input.evidenceRequired === "test_runs", requirePasses, recheck));
      },
    }));
    customTools.push(...webTools);
    const memory = agents.memory;
    let session: AgentSession;
    customTools.push(createMintBotPastedTextTool(defineTool,
      () => files.flatMap(file => file.pastedTextId ? [file.pastedTextId] : []),
      () => {
        const branch = session.sessionManager.getBranch();
        const owners = branch.flatMap(entry => entry.type === "custom" && entry.customType === "mintbot-input" && typeof entry.data === "string" ? [entry.data] : []);
        const bound = inputs.inputBoundary(conversationRequestId ?? requestId);
        return bound ? pastedHistoryMessages(branch, inputs.historyTurns(owners), bound.position) : [];
      }, undefined, () => localReadDetails(sourceId)));
    const memoryContext = (): MintBotMemoryContext => {
      const usage = session.getContextUsage();
      return { sessionId: session.sessionId, projectPath: directory, entries: session.sessionManager.getBranch(),
        signal, readOnly: initialWriteMode === "readonly" || workMode(store, sourceSession) === "readonly",
        ...(usage ? { usage: { tokens: usage.tokens, contextWindow: usage.contextWindow } } : {}) };
    };
    const readMemory = enabled("memory") && memory ? async () => {
      try {
        const reference = await memory.reference(memoryContext(), text, "bot");
        if (!reference) return;
        retainedProjects.add(null);
        return { customType: "easymint_memory", content: reference, display: false,
          details: { mintbotTaskRead: localReadScope(generation) } };
      }
      catch (error) { console.warn("[mintbot] Global memory unavailable:", (error as Error).message); return undefined; }
    } : undefined;
    if (enabled("memory") && memory?.settings().enabled) {
      customTools.push(...await createMintBotMemoryTools(memory, memoryContext, text, {
        readOnly: !!event || initialWriteMode === "readonly",
        readEvidence: hasEvidence => localReadDetails(undefined, hasEvidence),
      }), createProjectMemoryReadTool(defineTool, projects, () => store.getDataDir(),
        () => !signal.aborted && memory.canRead(session.sessionId), ids => localReadDetails(ids)));
    }
    // A scheduled wake opens the same conversation loadout with the original request as authority.
    if (enabled("schedule") && schedules) {
      const changed = (id: string) => { scheduleChanged = true; rememberPlan("schedule", id); };
      customTools.push(await createScheduleTool(schedules, () => { if (!conversationRequestId) throw new Error("本轮没有定时计划的原始授权。"); return {kind:"mintbot", generation, requestId:conversationRequestId}; }, {
        saved: changed,
        runId: scheduled?.run.id,
        async bindSessionOperation(scope:ScheduledSessionOperation,userAuthorization?:string) {
          if(trigger.kind!=="user") throw new Error("普通会话操作范围只能由用户在当前 MiBo 会话创建时保存。");
          signal.throwIfAborted();
          if (!connected() || !canUseProjects(acceptedClient) || !enabled("project-work")) throw new Error("发起设备未获项目操作权限。");
          if ((scope.action === "create" || scope.action === "create_and_send") && (!userAuthorization || !text.includes(userAuthorization)))
            throw new Error("请提供本条用户消息中明确授权按计划新建普通开发会话的原话。");
          const projectId=scope.projectId;
          if (splitMiBoProject(projectId)) {
            const page=await device.projectHistory.read(scope.sessionId
              ? {action:"read_turns",project:projectId,sessionId:scope.sessionId,maxChars:200}
              : {action:"list_sessions",project:projectId,limit:1},signal);
            if (!page.workspaceId || !("projectId" in page) || page.projectId !== projectId || (scope.sessionId
              ? !("sessionId" in page) || page.sessionId !== scope.sessionId : !("sessions" in page))) {
              throw new Error("未能核对目标设备的项目或会话。");
            }
            return {...scope, workspaceId:page.workspaceId};
          }
          const bound=localSessionTarget(projects,projectId);
          if (bound.project.id !== projectId) throw new Error("请使用登记项目 ID。");
          if (scope.sessionId) await requireLocalProjectSession(bound,scope.sessionId,store.getDataDir());
          checkLocalSessionTarget(projects,bound);
          return {...scope, workspaceId:bound.directoryId};
        },
        async resolveTarget({ projectId, sessionId }) {
          if (trigger.kind !== "user") throw new Error("后台执行不能自行创建针对普通开发会话的新计划。");
          if (splitMiBoProject(projectId) && device.scheduleTarget) return device.scheduleTarget(projectId, sessionId, signal);
          const target = localSessionTarget(projects, projectId);
          await requireLocalProjectSession(target, sessionId, store.getDataDir());
          signal.throwIfAborted();
          checkLocalSessionTarget(projects, target);
          return { kind: "development", projectId, sessionId, cwd: path.resolve(target.project.path) };
        },
      }),
        await createAssistantScheduleReadTool(schedules, generation), await createAssistantScheduleUpdateTool(schedules, generation, requestId, changed));
    }
    if (enabled("follow-up")) customTools.push(await createFollowUpTool(inputs.followUps, requestId, () => activeTopicId, id => {
      followUpChanged = true;
      rememberPlan("follow_up", id);
      followUpClock.change(id);
    }, signal, automaticFollowUpsEnabled));
    // Call-bound photos keep their real user bubble. Only their result defaults to the call.
    // Ordinary typed/chat/project turns don't gain this delivery capability.
    const callReceipt=trigger.kind==="user"&&trigger.input.relayDelivery==="voice"&&clientId&&trigger.input.callId
      ? {owner:clientId,id:trigger.input.callId}:undefined;
    const callImage = !!callReceipt && files.some(file=>file.image?.type==="image");
    customTools.push(defineTool({
      name:"call_chat",label:"通话中的文字交付",
      description:"read_spoken 读取这次请求之前实际说过的内容，会等迟到转写；publish_quote 只按助手行 ID 和逐字引文发布，不补写。publish_draft 由文字端定稿并发出尚未创作的新内容或核实结果，自然地只写一份。用户只要发聊天就不播报，同时要说和写才设 alsoSpeak=true；用真实发布回执确认。",
      parameters:{type:"object",additionalProperties:false,properties:{action:{type:"string",enum:["read_spoken","publish_quote","publish_draft"]},lineId:{type:"string"},text:{type:"string"},alsoSpeak:{type:"boolean"}},required:["action"]},
      async execute(_callId,raw){
        signal.throwIfAborted();
        const args=z.discriminatedUnion("action",[
          z.object({action:z.literal("read_spoken")}).strict(),
          z.object({action:z.literal("publish_quote"),lineId:voiceCitation.shape.lineId,text:voiceCitation.shape.quote,alsoSpeak:z.boolean().optional()}).strict(),
          z.object({action:z.literal("publish_draft"),text:z.string().min(1).max(24_000),alsoSpeak:z.boolean().optional()}).strict(),
        ]).parse(raw);
        if(!callReceipt)throw new Error("当前回合没有已绑定的语音通话。");
        const {owner,id}=callReceipt;
        if(!host.active()||!connected()||!headless?.devices?.get(owner)||
          (inputs.reservedRelay(owner,requestId)?.callId!==id&&!(callImage&&inputs.callInput(requestId,id,owner)?.imageCount)))
          throw new Error("通话原请求或设备授权已失效。");
        const source=voice.callHandoff(id,requestId);
        const earlier=()=>fragmentsBeforeVoiceRequest(voice.call(id,owner)?.fragments??[],source?.fragments??[]);
        if(args.action==="read_spoken"){
          const until=Date.now()+3000;
          const recent=()=>voiceLines(earlier()).slice(-12);
          let rows=recent(), signature=JSON.stringify(rows), unchangedSince=Date.now();
          // Transcript chunks can arrive after delegation. Use a bounded quiet window
          // only when reading a quote, never to delay tasks or drafting.
          while(activeCallId(owner)===id&&Date.now()<until){
            if(rows.some(row=>row.role==="assistant")&&Date.now()-unchangedSince>=1000)break;
            await delay(200,undefined,{signal});
            rows=recent();
            const next=JSON.stringify(rows);
            if(signature!==next){signature=next;unchangedSince=Date.now();}
          }
          return toolResult({channel:"voice",call:id,lines:rows.map(({lineId,role,text})=>({lineId,speaker:role,text:text.slice(-2400)}))});
        }
        const text=args.action==="publish_quote"?spokenQuote(earlier(),{lineId:args.lineId,quote:args.text}):args.text;
        if(!text?.trim())throw new Error("没有匹配的助手原文；查阅本次转写，不要猜字或声称已发。");
        if(!inputs.publishVoice(owner,id,requestId,args.action==="publish_quote"?args.lineId:"pi/"+requestId,text,args.alsoSpeak===true))
          throw new Error("此请求已经交付了不同内容。");
        notify();
        return toolResult({published:true,delivery:args.alsoSpeak?"both":"chat"});
      },
    }));
    customTools.push(defineTool({
      name: "react_to_message", label: "表情回应",
      description: "只需表达收到、感谢、赞同等情绪确认，而且没有新信息要交代时，优先用一个表情作为完整回应。用户在问结论、要步骤、要解释，或等你交代任务安排和结果时，用文字说清楚。普通对话贴到本轮用户消息，定时回合贴到登记计划的原消息。",
      parameters: {type:"object", additionalProperties:false, properties:{emoji:{type:"string"}}, required:["emoji"]},
      async execute(callId, raw) {
        signal.throwIfAborted();
        const {emoji} = z.object({emoji:mintBotReactionEmoji}).parse(raw);
        if (!reactionTarget) throw new Error("找不到可贴表情的原消息，请直接回复。");
        if (needsTextReply()) throw new Error("本轮有工作需要向用户交代，请直接回复。");
        reaction = {callId,emoji};
        return {...toolResult({accepted:true}),terminate:true};
      },
    }));
    customTools.push(await createImportantUpdateTool(() => {
      if (scheduled?.task.kind !== "agent" || scheduled.task.notification !== "important") throw new Error("当前不是需要判断重要更新的定时执行。");
      signal.throwIfAborted();
      importantScheduleUpdate = true;
    }));
    customTools.push(defineTool({
      name:"finish_task_report", label:"提交本次任务处置",
      description:"登记本次任务的处置。delivered、partial、needs_user 分别表示已完成、部分完成、等用户决定；请在本轮聊天答复中给出结论或具体问题。continued 需先取得续做回执；noted 仅记录阶段发现。",
      parameters:{type:"object",additionalProperties:false,properties:{
        outcome:{type:"string",enum:["delivered","partial","needs_user","continued","noted"]},
      },required:["outcome"]},
      async execute(_callId,raw) {
        const {outcome}=z.object({outcome:z.enum(["delivered","partial","needs_user","continued","noted"])}).strict().parse(raw);
        reviewDisposition(outcome);
        eventOutcome=outcome;
        return toolResult({outcome});
      },
    }));
    // A recheck recorded with its own device receipt survives revisions by different user turns.
    const boundRead = event && !user ? event.recheck : undefined;
    for (const tool of customTools) {
      const execute = tool.execute;
      tool.execute = async (...args: Parameters<ToolDefinition["execute"]>) => {
        signal.throwIfAborted();
        if (!connected()) throw new Error("发起设备已解除配对。");
        if (tool.name === "save_file" && trigger.kind !== "user" && !(scheduled && requestsDocument(userText))) throw new Error("本轮没有文件写入授权。");
        if ((tool.name === topicTool.name && event && !activeTopicId) ||
            (!conversationRequestId && ["create_scheduled_task","read_scheduled_tasks","update_scheduled_task","mintbot_follow_up","react_to_message"].includes(tool.name))) {
          throw new Error("本轮没有此操作所需的原始请求或主题。");
        }
        if (event && tool.name !== "finish_task_report" && !ledger.mainEventCurrent(event.id)) throw new Error("任务所属的执行或范围已变化。");
        if (boundRead && tool.name === historyTool.name) {
          const raw = args[1] as Record<string, unknown>;
          const scope = { ...raw, project: raw.project ?? boundRead.projectId, sessionId: raw.sessionId ?? boundRead.sessionId };
          const selection = projectSessionReadCondition(scope, receivedAt);
          if (raw.action !== boundRead.action || scope.project !== boundRead.projectId ||
              scope.sessionId !== boundRead.sessionId ||
              (boundRead.criteria !== undefined && boundRead.criteria !== selection.criteria) ||
              (boundRead.evidence && !selection.evidence)) {
            throw new Error("当前回合只可重查已登记的项目、会话和查询条件。");
          }
          args[1] = scope;
        }
        const result = await execute(...args);
        const read = (result.details as {mintbotTaskRead?: ReturnType<typeof taskReadScope>} | undefined)?.mintbotTaskRead;
        if (read?.generation !== generation) return result;
        const deviceRead = (result.details as {mintbotDeviceRead?: unknown}).mintbotDeviceRead;
        const observation = observedRead(args[0],tool.name,deviceRead,read.projects);
        if (observation) readReceipts.set(args[0],observation);
        if (read.empty) return observation ? {...result,content:[...result.content,{type:"text" as const,text:"资料引用 " + args[0]}]} : result;
        const body = messageText(result.content);
        if (!body.trim()) return result;
        materialReads.set(args[0], {projects:read.projects, text:body});
        return { ...result, content: [...result.content, { type: "text" as const, text: "资料引用 " + args[0] }] };
      };
    }
    // The model sees the same catalog across turns. An event changes the implementation's
    // authority, never its declaration, and no executable closure survives into a later turn.
    const eventReads = new Set(["read_mintbot_tasks","finish_task_report","pin_chat_reply","chat_confirmation_checklist","mibo_todo",topicTool.name,
      ...(boundRead ? [historyTool.name] : [])]);
    const scoped = [...customTools.map(tool => event && !user && !eventReads.has(tool.name) ? unavailable(tool) : tool),
      ...(headless ? miBoModuleTools(headless.hostRuntime, headless.devices, clientId).map(tool=>event ? unavailable(tool) : tool) : [])];
    const availableTools = headless ? activateMiBoTools(scoped,enabled,() => canUseProjects(acceptedClient)) : scoped;
    if (trigger.kind === "follow-up") return reviewFollowUp(trigger.item,signal,cutoff,availableTools.map(unavailable));
    availableTools.push(unavailable(followUpNoteTool(()=>{})));
    const relatedFollowUp = trigger.kind === "user" && activeTopicId ? inputs.followUps.relatedContext(activeTopicId, receivedAt.getTime()) : undefined;
    const wake: MintBotWakeContext = {};
    const releaseMemory = memory?.holdForeground();
    try {
      const sourceContext=event ? (topicContext ? "\n本轮回报关联的主题（数据） "+JSON.stringify(topicContext) : "") : "\n本轮工作上下文（数据） " + context;
      const voiceReadOwner=clientId&&headless?.devices?.get(clientId)?.access?.manage!==true?clientId:undefined;
      const voiceContext=trigger.kind==="user"
        ? voice.requestContext(requestId,receivedAt.getTime(),id=>!!inputs.originalRequest(id),voiceReadOwner) : undefined;
      const reactionContext=trigger.kind==="user" ? await timeline.reactionContext(cutoff,receivedAt.getTime()) : undefined;
      const relay=trigger.kind==="user"?trigger.input.relayDelivery:undefined;
      const deliveryPrompt=callImage
        ? "\n本轮是用户在同一通话期间通过文字聊天发来的输入，包含图片，不是语音转写。只有能查看实际图片时才做解读；无法读取就如实说明，不猜。用户的图片留在聊天里，我的最终答复默认只私下回到这通电话。用户明确要书面解读时用 call_chat 发布，不要把做了分析当成已发到聊天；明确要求同时说和写才设 alsoSpeak。"
        : relay?("\n本轮是用户在通话中说的原话，不是文字框发送的消息。我用自己的文字模式处理，原话不显示为文字聊天。工具、权限与审批照常，按原意办理，不重复派单或另造回执。"+
        (relay==="voice"?"我的最终答复私下回到本通话，不是主聊天发布。当前 Pi 回合直接处理：用户要查项目或外部事实就用已有工具；只要听，给真实结论。用户要求发聊天时，用 call_chat 交付，工具回执才代表已写入。明确要求同时说和写时指定 alsoSpeak。要发送已说定的答案就 read_spoken 读取用户开口前的原话，再 publish_quote 原样发布；取不到对应的原话不要退回 publish_draft 代写。用户要一份尚未决定的新文稿，就由我在文字端定稿一次，再 publish_draft。两边都要时，以这份发布正文作为唯一口播来源。简短回应，不复述内部协作过程。":"用户希望有文字或文件交付。只有最终答复发布在当前聊天，请写出所需正文或交付真实文件；没有回执不能声称已送达。"))
        :voiceContext?.fromCall
        ? "\n本轮用户原话来自当前通话。你在文字模式承接自己语音模式的对话；最终答复在当前文字聊天发布，并可回到同一通电话。结合之前实际说过的话理解指代，按原意回应，沿用普通聊天的权限和工具。若用户请把内容发到当前文字聊天，本轮最终答复就是交付位置，请写出请求的内容本身；口头说过要做不是执行回执。"
        : trigger.kind==="user"&&trigger.input.callId
          ? "\n本轮是用户在同一通话期间通过文字聊天发来的输入，不是语音转写。结合当时的通话理解指代；只有实际收到图片且能查看时，才根据图像回答。你的最终答复正常发布到文字聊天，通话仍在时可供你自己在语音中接续，但不等于已经播出。" : "";
      const turnPrompt = (conversationRequestId ? mintbotReactionPreference + "\n" : "") + sourceContext + deliveryPrompt +
        (trigger.kind==="user"&&trigger.input.clientId ? inputs.callMode.context(requestId) : "");
      session = await openAgent({systemPrompt:mainSystemPrompt(), turnPrompt, file:sessionFile, customTools:availableTools,
        memoryReference: readMemory, canUseMemory: () => !signal.aborted && (memory?.canRead(session.sessionId) ?? false),
        foregroundPolicy:{signal,cutoff,reportSequence,eventId:event?.id,wake,reactionContext,quote:trigger.kind==="user"?trigger.input.quote:undefined, voiceRows: voiceContext?withVoiceReceipts(voiceContext.rows,inputs.voicePublications(receivedAt.getTime())):readVoiceRows(receivedAt.getTime()), followUpContext: relatedFollowUp ? {text: relatedFollowUp} : undefined}});
      watchMiBoUsage(session,headless?.usage,scheduled ? "schedule" : event ? "task-report" : "chat",requestId);
    } catch (error) {
      releaseMemory?.();
      throw error;
    }

    function completedReaction() {
      const last = session.messages.at(-1);
      if (!reactionTarget || !reaction || signal.aborted || last?.role !== "toolResult" ||
          last.isError || last.toolCallId !== reaction.callId || needsTextReply()) return;
      return { requestId: reactionTarget, emoji: reaction.emoji };
    }

    function recordReplyDelivery(replyId?: string) {
      if (signal.aborted) return;
      if (replyId && replyDeliveries.size === 1) {
        const [[runId, planned]] = replyDeliveries;
        if ((readFinalThrough.get(runId) ?? 0) >= planned.length &&
          ledger.presentFinal(runId, planned.version, requestId, undefined, undefined, replyId)) {
          // Reading attachments is not publishing them. Attach only the artifacts of an explicitly adopted pending final.
          const refs=ledger.fileRefs([{runId,version:planned.version}]);
          if(refs.length)session.sessionManager.appendCustomEntry("mintbot-file-refs",{requestId,refs});
        }
      }
    }

    try {
      retainedProjects = await deliveredContext(session, ledger, inputs, generation, cutoff, reportSequence, signal);
      if (scheduled) {
        const result = await replyToScheduledPlan(session, scheduled, signal, completedReaction, () => importantScheduleUpdate, wake);
        if ("textReplyId" in result && result.textReplyId) {
          recordReplyDelivery(result.textReplyId);
          if(pinFinal||finalChecklist){
            const ref=generation+":pi/"+session.sessionId+"/"+result.textReplyId;
            if(await timeline.pinTarget(ref) && !signal.aborted && host.active() && connected()){
              if(pinFinal)inputs.setPin(ref,true);
              if(finalChecklist)inputs.addPinChecklist(ref,finalChecklist);
            }
          }
          headless?.notifyMessage?.(generation + "/schedule/" + scheduled.run.id);
        }
        return result;
      }
      if (event) {
        for (const id of indexDeliveryEvidence(history).projects(event.sources)) retainedProjects.add(id);
        signal.throwIfAborted();
        if (!ledger.mainEventCurrent(event.id)) return;
        beginMintBotEvent(session.sessionManager,event.id);
        const abort = () => { void session.abort().catch(queueError); };
        signal.addEventListener("abort",abort,{once:true});
        try {
          const original = trigger.kind === "task" && trigger.authority && event.requestId ? {
            ref:generation + (trigger.authority.origin === "task" ? ":task-request/" : ":input/") + event.requestId,
            text:trigger.authority.text,
          } : undefined;
          const taskProjects = sourceRuns.map(task => ({taskId:task.id,projectId:task.projectId,sessionId:task.sessionId}));
          const message = mintBotTaskEventMessage(event, original, { userLocalDate: userDay, taskProjects });
          wake.evidence = { kind: "task", id: event.id, content: message.content };
          await session.sendCustomMessage({
            ...message,
            content: "任务系统交回回报。" + JSON.stringify({ taskId: event.taskId, kind: event.kind }),
          }, { triggerTurn: true });
          signal.throwIfAborted();
          const reply=storedMainReply(session.sessionManager.getBranch(),"task",event.id);
          const outcome=eventOutcome ?? (reply && !ledger.requestRecorded(event.id) ? taskReplyOutcome(event) : undefined);
          if (!outcome) throw new Error("主会话尚未完成对这项结果的处置，保留记录待核对。");
          const disposition=reviewDisposition(outcome);
          if (outcome!=="continued" && outcome!=="noted") {
            if (!reply) throw new Error("主会话尚未生成答复，保留任务结果待交付。");
            disposition.text=reply.text;
            if(pinFinal)disposition.pinReply=true;
            if(finalChecklist)disposition.checklist=finalChecklist;
            disposition.projects=readProjectsForReply();
          }
          recordMintBotEventDisposition(session.sessionManager,event.id,disposition,reply?.entryId);
          if (!ledger.settleMainEvent(event.id,disposition)) throw new Error("任务已变化，此版回复没有发布。");
        } finally {
          wake.evidence = undefined;
          signal.removeEventListener("abort",abort);
          endMintBotEvent(session.sessionManager,event.id);
        }
        return;
      }
      const payload = attachmentPrompt(userText, files);
      if (payload.images.length && !session.model?.input.includes("image")) throw new Error("当前助手模型不支持图片，请在设置中更换模型。");
      signal.throwIfAborted();
      session.sessionManager.appendCustomEntry("mintbot-input", requestId);
      let hasReplyPart = false;
      let markedRead=false;
      const markRead=()=>{
        if(markedRead||signal.aborted||!host.active())return;
        try{
          markedRead=inputs.markModelRead(requestId);
          if(markedRead)notify();
        }catch{console.warn("[mintbot] 未能保存模型已读状态。");}
      };
      const previousResponse=session.agent.onResponse;
      session.agent.onResponse=async(result,model)=>{
        await previousResponse?.(result,model);
        if(result.status>=200&&result.status<300)markRead();
      };
      const stopWatchingReplies = session.subscribe(event => {
        // Some Pi adapters do not surface response headers. Do not count the
        // synthetic assistant error/aborted event emitted on a failed request.
        if(event.type==="message_start"&&event.message.role==="assistant"&&
          event.message.stopReason!=="error"&&event.message.stopReason!=="aborted")markRead();
        if (event.type !== "message_end" || signal.aborted || !assistantStageText(event.message)) return;
        hasReplyPart = true;
        // Pi appends the message after calling message_end listeners.
        queueMicrotask(() => notify());
      });
      try {
        await promptWithStop(session, payload.text, signal, undefined, payload.images);
      } finally { stopWatchingReplies();session.agent.onResponse=previousResponse; }
      const last = session.messages.at(-1);
      const postedReaction = completedReaction();
      if (postedReaction) session.sessionManager.appendCustomEntry(mintBotReactionType, postedReaction);
      if (last?.role === "assistant" && last.stopReason === "length") throw new Error("回复达到输出上限，请缩小范围后再试。");
      if (last?.role === "assistant" && last.stopReason === "error") {
        throw new Error(last.errorMessage ?? "模型请求失败。");
      }
      if (!signal.aborted && last?.role === "assistant" && last.stopReason === "stop" && !messageText(last.content).trim()) {
        if (scheduleChanged && !hasReplyPart) throw new Error("定时计划已保存。本轮没有生成聊天回复。");
        const tasks = ledger.all().filter(task => task.requestId === requestId && task.kind !== "parent");
        const deferred = tasks.length > 0 && tasks.every(task => task.finalOnly || task.muted);
        if (!deferred) {
          if (inputs.sessionCreationRefs(requestId).length) throw new Error("本轮未生成聊天答复。请在项目会话列表查看本次创建的会话。");
          if (!hasReplyPart && ledger.requestRecorded(requestId)) throw new Error("任务已登记，本轮未生成聊天答复。可以继续询问这项工作。");
        }
      }
      if (!signal.aborted && last?.role === "assistant" && last.stopReason === "stop") {
        const replyId = replyDeliveries.size === 1 ? storedMainReply(session.sessionManager.getBranch(), "user", requestId)?.entryId : undefined;
        recordReplyDelivery(replyId);
      }
      if (!signal.aborted && session.model?.contextWindow) {
        const sample = mintBotBudgetSample(session);
        if (sample) session.sessionManager.appendCustomEntry("mintbot-budget",sample);
      }
      if (!signal.aborted && last?.role === "assistant" && last.stopReason === "stop") {
        session.sessionManager.appendCustomEntry("mintbot-input-end", requestId);
        if((pinFinal||finalChecklist) && trigger.kind==="user" && trigger.input.relayDelivery!=="voice" && connected() && host.active()){
          const entryId=storedMainReply(session.sessionManager.getBranch(),"user",requestId)?.entryId;
          const ref=generation+":pi/"+session.sessionId+"/"+entryId;
          if(entryId && await timeline.pinTarget(ref) && !signal.aborted && connected() && host.active()){
            if(pinFinal)inputs.setPin(ref,true);
            if(finalChecklist)inputs.addPinChecklist(ref,finalChecklist);
          }
        }
        if (!(trigger.kind==="user"&&trigger.input.relayDelivery==="voice")&&messageText(last.content).trim()) headless?.notifyMessage?.(generation + "/reply/" + requestId);
      }
      if (last?.role === "assistant" && last.stopReason === "stop" && !files.length && !signal.aborted) {
        try {
          const context = memoryContext();
          if (enabled("memory") && !context.readOnly) await memory?.capture(context, sessionFile, true);
        }
        catch (error) { console.warn("[mintbot] Memory capture failed:", (error as Error).message); }
      }
    } finally {
      releaseMemory?.();
      await disposePiSession(session);
    }
  }

  ipcMain.handle("mintbot:profile", () => profile());
  ipcMain.handle("mintbot:companion-state", () => {
    companionObserved = true;
    return companionState();
  });
  ipcMain.handle("mintbot:role-settings", () => profiles.role());
  ipcMain.handle("mintbot:save-role-settings", (_event, input: unknown) => profiles.saveRole(input));
  ipcMain.handle("mintbot:unread", async () => {
    await unreadReady;
    return Math.max(0, await timeline.replyCount() - repliesRead);
  });
  ipcMain.handle("mintbot:save-appearance", (_event,input:unknown) => {
    return saveProfile(parseMiBoAppearance(input)).style;
  });
  ipcMain.handle("mintbot:save-profile", async (_event, input: unknown) => {
    const { name, preferences } = z.object({
      name: z.string().trim().min(1).max(60).optional(),
      preferences: z.object({ style: z.enum(MINTBOT_STYLES).optional(), model: selectedModelSchema.nullable().optional(),
        chatThinking: z.enum(MINTBOT_THINKING).optional(), automaticFollowUps: z.boolean().optional() }).optional(),
    }).parse(input);
    const { style, model, chatThinking, automaticFollowUps } = preferences ?? {};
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
    if (automaticFollowUps !== undefined) next.automaticFollowUps = automaticFollowUps;
    if (!Object.keys(next).length) return profile();
    const saved = saveProfile(next);
    idle.activity();
    if (automaticFollowUps !== undefined) {
      followUpClock.wake();
      mainQueue.wake();
    }
    return saved;
  });
  if (!headless) ipcMain.handle("mintbot:open", async (event, value: unknown) => {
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
      desktopAttachments.clear();
      desktopDraftLoaded = false;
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
    if (headless && host.active() && (event as Electron.IpcMainInvokeEvent & {miboClientId?:string})?.miboClientId) return;
    if (!host.active() || !botWindow || event.sender.id !== botWindow.webContents.id || event.senderFrame !== event.sender.mainFrame) throw new Error("请在 MintBot 窗口操作。");
  };

  ipcMain.handle("mintbot:activity",event=>{botOnly(event);idle.activity();});
  function chatClient(event:Electron.IpcMainInvokeEvent) {
    botOnly(event);
    const id=(event as Electron.IpcMainInvokeEvent & {miboClientId?:string}).miboClientId;
    if(headless?.devices && (!id || !headless.devices.get(id))) throw new Error("设备配对已解除。");
  }
  const checklistTexts=z.array(pinChecklistItemInputSchema).min(1).max(32);
  ipcMain.handle("mintbot:list-todos",event=>{chatClient(event);return todos.list();});
  ipcMain.handle("mintbot:mutate-todo",(event,change:import("../../shared/mintbot-todo").MintBotTodoChange)=>{
    chatClient(event);const result=todos.mutate(change);notify();return result;
  });
  ipcMain.handle("mintbot:set-pin-checklist",async(event,raw:unknown)=>{
    chatClient(event);
    const args=z.union([z.object({generation:z.string(),ref:z.string().min(1).max(1024),items:checklistTexts}).strict(),
      z.object({generation:z.string(),id:z.uuid(),remove:z.literal(true)}).strict()]).parse(raw);
    if(args.generation!==generation)throw new Error("清单不属于当前对话。");
    if("remove" in args){if(!inputs.removePinChecklist(args.id))throw new Error("未找到该清单。");}
    else{
      if(!await timeline.pinTarget(args.ref))throw new Error("请选择本对话的助手回复。");
      chatClient(event);inputs.addPinChecklist(args.ref,args.items);
    }
    notify();return true;
  });
  ipcMain.handle("mintbot:set-pin-check-item",(event,raw:unknown)=>{
    chatClient(event);
    const args=z.object({generation:z.string(),id:z.uuid(),itemId:z.uuid(),checked:z.boolean(),returnReceipt:z.literal(true).optional()}).strict().parse(raw);
    const result=args.generation===generation&&(args.returnReceipt?inputs.setPinItemWithReceipt(args.id,args.itemId,args.checked):inputs.setPinItem(args.id,args.itemId,args.checked));
    if(!result)throw new Error("清单或条目不在当前对话中。");
    if(result===true||result.changed)notify();return result;
  });
  async function setChatPin(gen:string,ref:string,pinned:boolean,guard:()=>void) {
    guard();
    if(gen!==generation || !await timeline.pinTarget(ref)) throw new Error("只能钉住当前 MiBo 对话中的助手回复。");
    guard();
    inputs.setPin(ref,pinned);
    notify();
    return true;
  }
  ipcMain.handle("mintbot:set-pin",async(event,raw:unknown)=>{
    chatClient(event);
    const {generation:gen,ref,pinned}=z.object({generation:z.string(),ref:z.string().min(1).max(1024),pinned:z.boolean()}).strict().parse(raw);
    return setChatPin(gen,ref,pinned,()=>chatClient(event));
  });
  ipcMain.handle("mintbot:set-user-reaction",async(event,raw:unknown)=>{
    chatClient(event);
    const args=z.object({generation:z.string(),ref:z.string().min(1).max(1024),emoji:mintBotReactionEmoji.nullable()}).strict().parse(raw);
    if (args.generation!==generation || !await timeline.userReactionTarget(args.ref)) throw new Error("只能给当前 MiBo 对话中的助手回复加表情。");
    chatClient(event);
    if (!host.active()) throw new Error("原对话已停用。");
    if (inputs.setUserReaction(args.ref,args.emoji)) notify(true);
    return true;
  });
  ipcMain.handle("mintbot:mark-read", async (event, value: unknown) => {
    botOnly(event);
    const { generation: requestedGeneration, replyCount } = z.object({
      generation: z.string(),
      replyCount: z.number().int().nonnegative(),
    }).strict().parse(value);
    await unreadReady;
    botOnly(event);
    // Only the focused Bot window can acknowledge a snapshot it has received.
    if (requestedGeneration !== generation || replyCount > displayedReplyCount || (!headless && !botWindow?.isFocused())) return false;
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
  function addDraftFiles(event: Electron.IpcMainInvokeEvent, files: Awaited<ReturnType<typeof readMintBotAttachment>>[]) {
    const attachments = drafts(event,true);
    checkAttachmentCount(attachments.size + files.length);
    persistedDraft(event).save([...attachments.values(), ...files]);
    for (const file of files) attachments.set(file.id, file);
    return files.map(attachmentInfo);
  }

  ipcMain.handle("mintbot:add-attachments", async (event, raw:unknown) => {
    botOnly(event);
    const files = z.array(z.object({
      name: z.string().max(1024), type: z.string().max(128), data: z.instanceof(ArrayBuffer), pastedText: z.literal(true).optional(),
    })).parse(raw);
    const owner = draftOwner(event);
    checkAttachmentCount(drafts(event).size + (pendingDraftCounts.get(owner) ?? 0) + files.length);
    pendingDraftCounts.set(owner, (pendingDraftCounts.get(owner) ?? 0) + files.length);
    try {
      const selected = await Promise.all(files.map(file => file.pastedText ? uploadedPastedAttachment(file) : uploadedAttachment(file)));
      // The authenticated owner may close its window while a paste is saving.
      // Keep the draft for that owner as long as this Bot generation is still active.
      if (!host.active()) throw new Error("原对话已停用或已切换。");
      return addDraftFiles(event, selected);
    } finally {
      const left = (pendingDraftCounts.get(owner) ?? 0) - files.length;
      if (left > 0) pendingDraftCounts.set(owner, left); else pendingDraftCounts.delete(owner);
    }
  });
  ipcMain.handle("mintbot:attachment-image", (event, id:unknown) => {
    botOnly(event);
    const image = drafts(event).get(z.uuid().parse(id))?.image;
    return image && `data:${image.mimeType};base64,${image.data}`;
  });
  ipcMain.handle("mintbot:sent-attachment-images", async (event, value: unknown) => {
    botOnly(event);
    const images=await timeline.sentImages(z.string().min(1).max(512).parse(value));
    botOnly(event);
    return images.map(image=>`data:${image.mimeType};base64,${image.data}`);
  });
  if (!headless) ipcMain.handle("mintbot:pick-attachments", async (event, value: unknown) => {
    botOnly(event);
    const kind = z.enum(["image", "file"]).parse(value);
    if (picking) return [];
    picking = true;
    try {
      checkAttachmentCount(drafts(event).size + (pendingDraftCounts.get(draftOwner(event)) ?? 0) + 1);
      const filter = kind === "image" ? { name: "Images", extensions: imageExtensions }
        : { name: "Documents", extensions: [...textExtensions, "xlsx"] };
      const selected = await dialog.showOpenDialog(botWindow!, {
        properties: ["openFile", "multiSelections"],
        filters: [filter],
      });
      if (selected.canceled) return [];
      checkAttachmentCount(drafts(event).size + (pendingDraftCounts.get(draftOwner(event)) ?? 0) + selected.filePaths.length);
      const files = await Promise.all(selected.filePaths.map(file => readMintBotAttachment(file, kind)));
      botOnly(event);
      return addDraftFiles(event, files);
    } finally { picking = false; }
  });
  ipcMain.handle("mintbot:remove-attachment", (event, id: unknown) => {
    botOnly(event);
    removeDraftFiles(event, [z.uuid().parse(id)]);
  });
  ipcMain.handle("mintbot:refresh-tasks", async event => { botOnly(event); await recover(); });
  ipcMain.handle("mintbot:follow-ups", event => {
    botOnly(event);
    return enabled("follow-up") ? inputs.followUps.settingsList(automaticFollowUpsEnabled()) : [];
  });
  ipcMain.handle("mintbot:follow-up-settings", (event, raw: unknown) => {
    botOnly(event);
    if (!enabled("follow-up")) throw new Error("MiBo 关注能力已停用。");
    const change = watchChange.parse(raw);
    const row = inputs.followUps.editSettings(change, automaticFollowUpsEnabled());
    followUpClock.change(row.id);
    mainQueue.wake();
    notify();
    return row;
  });
  ipcMain.handle("mintbot:topics", event => {
    botOnly(event);
    return activityTopics(true).map(({progress:_progress,...topic})=>topic);
  });
  ipcMain.handle("mintbot:topic", async (event, raw:unknown) => {
    botOnly(event);
    const {topicId, historyLimit}=z.object({topicId:z.uuid(),historyLimit:z.number().int().positive().optional()}).strict().parse(raw);
    const topic=currentTopic(topicId);
    if (!topic) throw new Error("找不到当前对话中的主题。");
    const page=historyLimit ? await timeline.topicPage(topicReferences(topicId),{limit:historyLimit}) : {messages:[],hasOlder:false};
    botOnly(event);
    return {topic,...page};
  });
  ipcMain.handle("mintbot:tasks", async event => {
    chatClient(event);
    const roleNames = new Map(callableTemplates("mintbot").list().items.map(role => [role.id,role.name]));
    return currentTasks().map(task => ({ id:task.id,runId:task.runId,revision:task.revision,kind:task.kind,title:task.title,
      state:task.state,paused:task.paused,projectId:task.projectId,projectName:task.projectName ?? (task.projectId && projects.get(task.projectId)?.name),
      roleName:roleNames.get(task.preparedRole?.template?.id ?? ""),executedModel:task.executedModel,executedThinking:task.executedThinking,
      sessionId:task.sessionId,instruction:(task.effectiveInstruction ?? task.instruction).slice(0,120) }));
  });
  ipcMain.handle("mintbot:session-directory", async event => {
    botOnly(event);
    const groups = await sessionDirectory();
    botOnly(event);
    return groups;
  });
  ipcMain.handle("mintbot:follow-session", async (event, raw:unknown) => {
    botOnly(event);
    const {projectId,sessionId}=z.object({projectId:z.string().min(1),sessionId:z.string().min(1)}).strict().parse(raw);
    if (!projectSessions.follow) throw new Error("该设备暂未提供开发会话跟进。");
    const requestId=randomUUID();
    const operationId=localSessionOperationId(requestId,sessionId,"follow");
    const instruction="跟进用户选定的开发会话的当前执行。";
    inputs.rememberTaskRequest({id:requestId,taskId:operationId,runId:operationId,text:instruction,source:{projectId,sessionId},
      clientId: headless ? draftOwner(event) : undefined});
    const result=await projectSessions.follow({projectId,sessionId,requestId,operationId,instruction},new AbortController().signal);
    return result.taskId;
  });
  function assertDeliveryAccess(event:Electron.IpcMainInvokeEvent,privateContent:boolean) {
    const client=draftOwner(event);
    if(headless?.devices && !headless.devices.get(client) || !privateContent && !canUseProjects(client)) throw new Error("此设备没有文件访问权限。");
  }
  function storedDelivery(event:Electron.IpcMainInvokeEvent,id:unknown) {
    botOnly(event);
    const key=z.uuid().parse(id), file=inputs.deliveredFile(key), stored=deliveredFiles.get(key);
    if(!file || file.identity!=="host-blob" || !stored || stored.owner!==file.owner || (!inputs.current(file.owner)&&!ledger.hasPublishedMainEvent(file.owner)&&!ledger.all().some(row=>row.runId===file.owner))) throw new Error("文件不属于当前对话或已失效。");
    if(headless) assertDeliveryAccess(event,inputs.privateChatDigest(key)===stored.sha256);
    return stored;
  }
  ipcMain.handle("mintbot:delivery-download",(event,id:unknown)=>storedDelivery(event,id));
  ipcMain.handle("mintbot:delivery-info",(event,id:unknown)=>{
    const {id:key,name,size,sha256}=storedDelivery(event,id);
    return {id:key,name,size,sha256};
  });
  ipcMain.handle("mintbot:open-delivery", async (event,id:unknown) => {
    const archived=deliveredFiles.get(z.uuid().parse(id));
    if(archived){
      const file=storedDelivery(event,id);
      if(headless) return {name:file.name,base64:readFileSync(file.path).toString("base64")};
      const target=await dialog.showSaveDialog({defaultPath:path.basename(file.name)});
      if(!target.canceled&&target.filePath) await (await import("node:fs/promises")).copyFile(file.path,target.filePath);
      return;
    }
    botOnly(event);
    const key=z.uuid().parse(id), privateDigest=inputs.privateChatDigest(key);
    if(headless) assertDeliveryAccess(event,!!privateDigest);
    const file = inputs.deliveredFile(key);
    if (!file || (!inputs.current(file.owner) && !ledger.hasPublishedMainEvent(file.owner) && !ledger.all().some(row=>row.runId===file.owner)) || !sameDeliveredFile(file.path,file.identity)) throw new Error("交付文件已经移动或替换。");
    if (headless) {
      const bytes=await readMiBoReceiptBytes(file,privateDigest);
      assertDeliveryAccess(event,!!privateDigest);
      return {name:path.basename(file.path),base64:bytes.toString("base64")};
    }
    if (noteExtensions.slice(0,2).includes(path.extname(file.path).toLowerCase())) {
      const error = await shell.openPath(file.path);
      if (error) throw new Error(error);
    } else shell.showItemInFolder(file.path);
  });
  ipcMain.handle("mintbot:task-conversation",async (event,raw:unknown) => {
    chatClient(event);
    const {taskId,runId} = runKey.parse(raw);
    const run = ledger.all().find(r => r.id === taskId && r.runId === runId);
    if (run?.trackedSession && run.projectId && run.sessionId && splitMiBoProject(run.projectId) && device.conversation) {
      const messages=await device.conversation(run);
      chatClient(event);return messages;
    }
    if (run?.trackedSession && run.projectId && run.sessionId) {
      const project=projects.get(run.projectId);
      if(!project?.exists)return [];
      const entries=await readProjectSessionBranch(run.sessionId,project.path);
      chatClient(event);
      chatClient(event);return trackedConversation(entries,run.runId,run.instruction,sessionTurns.get(run.runId)?.live() ?? false);
    }
    if (!run || !ownedTask(run)) return [];
    const file = workerFile(run);
    if (!existsSync(file)) return [];
    const SM = await getSessionManagerClass();
    chatClient(event);
    return ownedConversation(SM.open(file,path.dirname(file)).getBranch(),runId,run.followUp ?? run.instruction);
  });
  ipcMain.handle("mintbot:task-input",async (event,raw:unknown) => {
    botOnly(event);
    const input = runKey.extend({version:z.number().int().positive(),text:z.string().trim().min(1).max(12000),
      action:z.enum(["note","scope","continue"]),requiresReport:z.boolean().optional(),answerTo:z.string().min(1).optional(),requestId:z.uuid()}).parse(raw);
    const task = latest(input.taskId);
    if (!task) throw new Error("任务不存在。");
    if (input.action !== "continue") {
      const previous = ledger.inputReceipt(task.id,input.runId,input.requestId+"/task-dialog");
      if (previous) return previous;
    }
    if (input.action === "continue" && task.requestId === input.requestId) return {version:task.revision,runId:task.runId,status:"recorded"};
    if (task.runId !== input.runId) throw new Error("任务执行版次已变化。");
    const taskSource = task.projectId ? {
      projectId:task.projectId,
      sessionId:task.sessionId ?? task.workspace?.permissionSessionId,
    } : undefined;
    function rememberRequest() {
      inputs.rememberTaskRequest({id:input.requestId,taskId:input.taskId,runId:input.runId,text:input.text,source:taskSource,
        clientId: headless ? draftOwner(event) : undefined});
    }
    if (input.action === "continue") {
      rememberRequest();
      if (task.kind === "session" && task.trackedSession && task.projectId && task.sessionId) {
        if (ledger.scope(task.runId).version !== input.version) throw new Error("任务范围已变化，请重新核对。");
        const operationId=localSessionOperationId(input.requestId,"task-dialog","send");
        const receipt = await projectSessions.send({
          projectId:task.projectId,sessionId:task.sessionId,workspaceId:task.workspace?.directoryId,instruction:input.text,title:task.title,
          requestId:input.requestId,operationId,continuation:{taskId:task.id,runId:task.runId},
        },new AbortController().signal);
        return {runId:operationId,version:receipt.execution,status:receipt.state};
      }
      return continueOwned(task,input.text,input.requestId,input.version,{answerTo:input.answerTo,
        requiresReport:input.requiresReport,sender:"user"});
    }
    if (task.kind === "session") {
      if (task.projectId && splitMiBoProject(task.projectId) && device.guide) {
        if (ledger.scope(task.runId).version !== input.version) throw new Error("任务范围已变化，请重新核对。");
        await device.guide(task,input.text,input.action,input.requestId+"/task-dialog",input.version);
        botOnly(event);
      } else {
        const control = await projectControl(task); botOnly(event);
        if (!control.live()) throw new Error("原执行已经结束。");
      }
    }
    else if (!ownedTask(task) || !inboxes.has(task.runId)) throw new Error("本轮已关闭收件。");
    if (ledger.scope(task.runId).version !== input.version) throw new Error("任务范围已变化，请重新核对。");
    rememberRequest();
    return ledger.append(task.id,task.revision,input.requestId+"/task-dialog",input.text,input.action,false,undefined,input.version,
      {projectId:task.projectId,publicOnly:false,day:localDay(),requiresReport:input.requiresReport,answerTo:input.answerTo,originRequestId:input.requestId,sender:"user"});
  });
  async function stopSessionTask(task: MintBotTaskRun) {
    if (!host.active()) throw new Error("原对话已停用。");
    if (task.projectId && splitMiBoProject(task.projectId) && device.stop) {
      await device.stop(task);
      return;
    }
    if (["queued","recorded"].includes(task.state) && sendingSessions.has(task.runId) && !sessionTurns.has(task.runId)) {
      sendingSessions.get(task.runId)!.abort();
      ledger.transition({...task,state:"stopped"});
      return;
    }
    const control=sessionTurns.get(task.runId);
    if (!task.trackedSession || latest(task.id)?.runId!==task.runId || !control?.live()) throw new Error("原执行已经结束或已切换。");
    const stopped = await control.stop();
    if (stopped.stopTimedOut) throw new Error("停止已请求，原执行尚待确认。");
  }
  ipcMain.handle("mintbot:task-runs", async (event, id: unknown) => {
    botOnly(event);
    const taskId = z.uuid().parse(id);
    const runs = ledger.details(taskId);
    const refs = ledger.indexedFileRefs(runs.map(run => ({runId:run.runId,version:run.scopeVersion ?? 1})));
    const files = inputs.deliveryIndex([...refs.values()].flat());
    return runs.map(run => ({
      ...run,
      canGuide: run.kind === "session" && run.runId === runs[0]?.runId && !!sessionTurns.get(run.runId)?.live(),
      files: (refs.get(run.runId + "/" + (run.scopeVersion ?? 1)) ?? []).flatMap(ref => files.get(ref.owner + "/" + ref.version) ?? []),
    }));
  });
  ipcMain.handle("mintbot:task-hold", async (event, value: unknown) => {
    botOnly(event);
    const {taskId,runId,paused} = runKey.extend({paused:z.boolean()}).parse(value);
    const task = latest(taskId);
    if (!task || task.runId !== runId) throw new Error("任务版本已变化，请查看当前版本。");
    if (task.projectId && splitMiBoProject(task.projectId)) await device.hold?.(task,paused);
    ledger.setPaused(runId,paused);
  });
  ipcMain.handle("mintbot:stop-task", (event, value: unknown) => {
    botOnly(event);
    const { taskId, runId } = runKey.parse(value);
    const task = latest(taskId);
    if (!task || task.runId !== runId) throw new Error("任务版本已变化，请查看当前版本。");
    if (task.kind === "parent") { cancelParent(task); return; }
    if (task.kind === "session") return stopSessionTask(task);
    if (!ownedTask(task)) throw new Error("无法停止此类任务。");
    return stopResearch(task);
  });
  ipcMain.handle("mintbot:stop-reply", (event, id: unknown) => {
    botOnly(event);
    if (turn && turn.id === z.uuid().parse(id)) {
      try { if (turn.followUp) inputs.followUps.finishNotice(turn.followUp, "noted"); }
      finally { turn.controller.abort(noticeStoppedByUser); }
    }
  });
  ipcMain.handle("mintbot:view", async (event, limit: unknown) => {
    const historyLimit = z.number().int().positive().optional().parse(limit) ?? 80;
    botOnly(event);
    const [{messages, hasOlder, sequence, replyCount},pins] = await Promise.all([timeline.page(historyLimit),timeline.pinnedReplies()]);
    botOnly(event);
    displayedReplyCount = Math.max(displayedReplyCount,replyCount);
    const current = activeSource(source);
    return {
      profile:profile(), messages, supportsContinuousChat:true, supportsTodos:true, supportsMessageReply:true, supportsUserReactions:true, supportsPinCheckReceipt:true, pins, checklists:inputs.pinChecklists(), hasOlder, sequence, generation, replyCount,
      queuedRequestIds: inputs.visibleQueuedIds(messages.flatMap(m=>m.role==="user" && m.requestId ? [m.requestId] : [])),
      inputError, busy: !!turn || inputs.pending(), turnId: turn?.id, draftAttachments: [...drafts(event).values()].map(attachmentInfo),
      target: current && projects.get(current.projectId) ? {
        projectId: current.projectId, sessionId: current.sessionId,
      } : null,
    };
  });
  function pairedVoiceOwner(event:Electron.IpcMainInvokeEvent) {
    botOnly(event);
    const owner=draftOwner(event);
    if(!headless?.devices?.get(owner))throw new Error("请先配对 MiBo，再使用全双工语音。");
    return owner;
  }
  const activeCalls=new Map<string,{id:string;since:number;started?:boolean}>();
  const activeCallId=(owner:string)=>{const c=activeCalls.get(owner);return c?.started?c.id:undefined;};
  function voiceMode(owner:string,id:string,event:"started"|"ended"){
    if(event==="started"){
      if(activeCallId(owner)===id)return true;
      if(activeCalls.get(owner)?.id!==id)return false;
      inputs.callMode.started(owner,id);activeCalls.get(owner)!.started=true;
    }else{
      if(activeCalls.get(owner)?.id!==id)return false;
      inputs.callMode.ended(owner,id);activeCalls.delete(owner);
    }
    return true;
  }
  ipcMain.handle("mintbot:voice-alpha-mode",(event,raw:unknown)=>{
    const owner=pairedVoiceOwner(event);
    const mode=z.union([
      z.object({generation:z.string(),id:z.uuid(),event:z.enum(["started","ended"]),observedAt:z.number().finite().optional()}).strict(),
      z.object({generation:z.string(),event:z.literal("reconcile-idle"),observedAt:z.number().finite()}).strict(),
    ]).parse(raw);
    if(!host.active()||mode.generation!==generation)return false;
    if(mode.event!=="reconcile-idle")return voiceMode(owner,mode.id,mode.event);
    const active=activeCalls.get(owner);
    // A local observation made before this call existed cannot end it. Future times are not valid observations.
    if(active&&active.since<mode.observedAt&&mode.observedAt<=Date.now())voiceMode(owner,active.id,"ended");
    return true;
  });
  const lastRelayRefs=new Map<string,{id:string;seen:Set<string>}>();
  let voiceSummary:AbortController|undefined;
  const pendingVoiceSummaries:string[]=[];
  function summarizeNextVoiceCall(){
    if(voiceSummary||!host.active())return;
    const id=pendingVoiceSummaries.shift();
    if(!id)return;
    const controller=voiceSummary=new AbortController();
    void (async()=>{
      const snapshot=voice.call(id);
      if(!snapshot)return;
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15_000)]);
      const {name,model:selection}=profile();
      const [runtime,model]=await cancellable(Promise.all([getModelRuntime(store),resolveMintBotModel(store,selection)]),signal);
      if(!model||signal.aborted||!host.active())return;
      const summary=await summarizeVoiceCall(runtime,model,snapshot.fragments,signal,{complete:snapshot.complete,name});
      if(summary&&host.active()&&!signal.aborted&&voice.completeSummary(id,summary))notify();
    })().catch(()=>{/* the durable extractive card remains usable */}).finally(()=>{
      if(voiceSummary!==controller)return;
      voiceSummary=undefined;
      summarizeNextVoiceCall();
    });
  }
  function liveSeed(gen:string,owner?:string){
    if(!host.active()||gen!==generation)throw new Error("MiBo 对话已切换。");
    return { rows:voice.rowsFor(owner,Date.now(),id=>!!inputs.originalRequest(id)).slice(-240), identity:profiles.identity() };
  }
  ipcMain.handle("mintbot:voice-alpha-history",(event,raw:unknown)=>{
    const owner=pairedVoiceOwner(event);
    const readScope=headless?.devices?.get(owner)?.access?.manage===true?undefined:owner;
    const value=z.discriminatedUnion("kind",[
      z.object({kind:z.literal("store"),record:voiceRecord}).strict(),
      z.object({kind:z.literal("list")}).strict(),
      z.object({kind:z.literal("detail"),id:z.uuid()}).strict(),

      z.object({kind:z.literal("seed"),generation:z.string()}).strict(),
    ]).parse(raw);
    if(value.kind==="list")return voice.calls(readScope);
    if(value.kind==="detail"){
      const saved=voice.call(value.id,readScope);if(!saved)return;
      return timeline.callResults(value.id,owner).then(info=>{
        pairedVoiceOwner(event);return host.active()?{...saved,...info}:undefined;
      });
    }
    if(value.kind==="seed")return liveSeed(value.generation,readScope);
    return storeBoundVoiceRecord(owner,value.record);
  });
  function storeBoundVoiceRecord(owner:string,record:z.infer<typeof voiceRecord>){
    if(!host.active()||record.generation!==generation)throw new Error("MiBo 对话已切换。");
    // The trusted transport creates one empty record before opening its dedicated voice connection.
    // A restored/late transcript is not a live call and must not grant model access.
    const existing=voice.call(record.id);
    const opening=!record.completed&&!record.fragments.length&&!record.handoffs?.length&&record.mediaStarted===undefined&&!existing;
    if(!opening&&!voice.call(record.id,owner))throw new Error("当前设备不拥有这场通话。");
    const result=storeVoiceRecord(record,owner);
    if(record.handoffs?.length&&activeCalls.get(owner)?.id===record.id){
      let cache=lastRelayRefs.get(owner);
      if(cache?.id!==record.id){cache={id:record.id,seen:new Set()};lastRelayRefs.set(owner,cache);}
      for(const h of record.handoffs)if(h.delivery&&!cache.seen.has(h.requestId)){
        inputs.reserveRelay(owner,record.id,h.requestId,h.delivery);cache.seen.add(h.requestId);
      }
    }
    if(record.completed){voiceMode(owner,record.id,"ended");if(lastRelayRefs.get(owner)?.id===record.id)lastRelayRefs.delete(owner);}
    else if(opening){
      const previous=activeCalls.get(owner);
      if(previous)voiceMode(owner,previous.id,"ended");
      activeCalls.set(owner,{id:record.id,since:Date.now()});
    }
    else if(record.mediaStarted!==undefined)voiceMode(owner,record.id,"started");
    return result;
  }
  function storeVoiceRecord(record:z.infer<typeof voiceRecord>,owner:string){
    if(!host.active()||record.generation!==generation)throw new Error("MiBo 对话已切换。");
    const summarize=voice.append(record,owner);
    if(record.completed)notify();
    if(summarize&&pendingVoiceSummaries.length<8){
      pendingVoiceSummaries.push(record.id);
      summarizeNextVoiceCall();
    }
    return true;
  }
  // 旧 APK 留只读通话记录入口；不再在主机开启语音供应商或接收音频。
  ipcMain.handle("mintbot:voice-mobile",async(event,raw:unknown)=>{
    const owner=pairedVoiceOwner(event);
    if(headless?.devices?.get(owner)?.access?.manage!==true)throw new Error("请先确认手机的 MiBo 管理权限。");
    const value=z.discriminatedUnion("kind",[
      z.object({kind:z.literal("status")}).strict(),
      z.object({kind:z.literal("list")}).strict(),
      z.object({kind:z.literal("detail"),id:z.uuid()}).strict(),
    ]).safeParse(raw);
    if(!value.success)throw new Error("此版本已改为手机直接连接语音供应商，请更新 EasyMint 手机版。");
    if(value.data.kind==="status")return {configured:false,clientDirectRequired:true};
    if(value.data.kind==="list")return voice.calls();
    const id=value.data.id,saved=voice.call(id);
    if(!saved)return;
    const info=await timeline.callResults(id,owner);
    return host.active()&&headless?.devices?.get(owner)?.access?.manage===true?{...saved,...info}:undefined;
  });
  ipcMain.handle("mintbot:voice-alpha-input",(event,raw:unknown)=>{
    const owner=pairedVoiceOwner(event);
    const {id,generation:gen,requestId}=z.object({id:z.uuid(),generation:z.string(),requestId:z.uuid()}).strict().parse(raw);
    return gen===generation&&host.active()&&activeCallId(owner)===id?inputs.callInput(requestId,id,owner):null;
  });
  ipcMain.handle("mintbot:voice-alpha-reply",async(event,raw:unknown)=>{
    const owner=pairedVoiceOwner(event);
    const value=z.object({generation:z.string(),requestId:z.uuid()}).strict().parse(raw);
    if(value.generation!==generation||!host.active())return;
    if(inputs.inputOwner(value.requestId)!==owner)return;
    const reply=await timeline.voiceReply(value.requestId);
    pairedVoiceOwner(event);
    if(value.generation===generation&&host.active())return reply;
  });
  ipcMain.handle("mintbot:history-page", async (event, raw: unknown) => {
    botOnly(event);
    const { before, limit } = z.object({ before: z.string().min(1).max(1024).optional(), limit: z.number().int().min(1).max(200) }).strict().parse(raw);
    const page = before ? await timeline.pageBefore(before, limit) : await timeline.page(limit);
    botOnly(event);
    if (!page) return null;
    return {generation, messages:page.messages, hasOlder:page.hasOlder, ...(before ? {} : {profile:profile()})};
  });
  ipcMain.handle("mintbot:send",(event,value)=>sendUser(event,value));
  async function sendUser(event:Electron.IpcMainInvokeEvent,value:unknown) {
    botOnly(event);
    const { text:rawText, requestId = randomUUID(), source: expected, attachmentIds = [], boundary } = z.object({
      source: z.object({ projectId: z.string().nullable(), sessionId: z.string().optional() }).optional(),
      requestId: z.uuid().optional(),
      text: z.string().max(24_000),
      attachmentIds: z.array(z.uuid()).max(attachmentCount).optional(),
      boundary:z.object({generation:z.string(),sequence:z.number().int().nonnegative(),replyToRef:z.string().min(1).max(1024).optional(),replyToNotice:z.string().min(1).max(1024).optional(),topicId:z.uuid().optional()}).optional(),
      destination: z.never().optional(),
    }).parse(value);
    if (boundary?.generation !== generation) throw new Error("对话已更新，请在当前窗口重新发送。");
    const trimmed=rawText.trim();
    const text=trimmed&&trimmed!==rawText&&voice.isHandoff(requestId)?rawText:trimmed;
    const attachments = drafts(event);
    if (inputs.has(requestId)) {
      if(!inputs.current(requestId))throw new Error("该消息属于已清空的对话。");
      if (text && inputs.inputText(requestId) !== text) throw new Error("此发送请求已绑定另一条消息。");
      if(inputs.quotedRef(requestId)!==boundary.replyToRef)throw new Error("该请求已绑定另一条引用。");
      if(inputs.replyTopic(requestId)!==boundary.topicId)throw new Error("该发送请求已绑定另一个回复入口。");
      removeDraftFiles(event, attachmentIds);
      return "accepted";
    }
    if (restoringInputs && inputError) throw new Error(inputError);
    const origin = activeSource(source);
    if (expected && (expected.projectId !== (origin?.projectId ?? null) || expected.sessionId !== origin?.sessionId)) {
      throw new Error("来源窗口已切换，请核对当前会话后发送。");
    }
    if (ledger.requestRecorded(requestId)) {
      removeDraftFiles(event, attachmentIds);
      return "recorded";
    }
    const files = [...new Set(attachmentIds)].map(id => {
      const file = attachments.get(id);
      if (!file) throw new Error("附件已失效，请重新选择。");
      return file;
    });
    if (!text && !files.length) throw new Error("请输入消息或添加附件。");
    if (boundary.topicId && !currentTopic(boundary.topicId)) throw new Error("找不到当前对话中的主题。");
    const cutoff = Math.min(boundary.sequence,timeline.sequence());
    if(boundary.replyToRef&&(boundary.topicId||boundary.replyToNotice))throw new Error("请选择单一回复目标。");
    const quote=boundary.replyToRef?await timeline.quoteTarget(boundary.replyToRef,cutoff):undefined;
    if(boundary.replyToRef){
      chatClient(event);
      if(!quote)throw new Error("原消息不属于当前对话或已经清除。");
      // A second renderer may have retried this request while resolving the reference.
      if(inputs.has(requestId))return sendUser(event,value);
    }
    const noticeRef=boundary.replyToNotice??(quote?.ref.startsWith(generation+":delivery/")?quote.ref.slice((generation+":delivery/").length):undefined);
    if (boundary.replyToNotice && !ledger.notices().some(notice => notice.id === boundary.replyToNotice && notice.sequence <= cutoff)) throw new Error("引用的回报不在本条消息可见的对话中。");
    const clientId=headless?draftOwner(event):undefined;
    const activeCall=clientId?activeCallId(clientId):undefined;
    // A handoff reserved during an authenticated call may finish after hangup.
    const relay=clientId&&headless?.devices?.get(clientId)?inputs.reservedRelay(clientId,requestId):undefined;
    const callId=relay?.callId??(activeCall&&!voice.callHandoff(activeCall,requestId)?activeCall:undefined);
    const relayDelivery=relay?.delivery??(callId&&files.some(file=>file.image?.type==="image")?"voice":undefined);
    inputs.accept({ id: requestId, text, files, callId, relayDelivery, cutoff, quote, replyToNotice:noticeRef, topicId:boundary.topicId,
      source: origin ? { projectId: origin.projectId, sessionId: origin.sessionId } : undefined,
      clientId },clientId?{active:!!activeCall}:undefined);
    idle.cancel();
    if (origin) acceptedSources.set(requestId, origin);
    notify();
    mainQueue.wake();
    // The input receipt is already durable. Wake it even if draft cleanup later fails;
    // retry uses the same request ID and only retries the cleanup.
    removeDraftFiles(event, files.map(file => file.id));
    return "accepted";
  }

  function resolveInputSource(input: Pick<AcceptedInput,"id"|"source">): Source | undefined {
    const remembered = acceptedSources.get(input.id);
    acceptedSources.delete(input.id);
    if (remembered) return activeSource(remembered);
    const original = input.source;
    if (headless || !original?.projectId) return undefined;
    const window = BrowserWindow.getAllWindows().find(win => !win.isDestroyed() && getWindowProjectId(win.id) === original.projectId);
    return window ? { window, projectId: original.projectId, sessionId: original.sessionId } : undefined;
  }

  async function reviewFollowUp(item: FollowUpNotice, signal: AbortSignal, cutoff: number, catalog:ToolDefinition[]) {
    const current = () => inputs.followUps.currentNotice(item, automaticFollowUpsEnabled());
    if (!current()) { inputs.followUps.releaseNotice(item); return; }
    const runId = item.notice.id;
    if ((item.notice.failures || item.notice.reconcile) && existsSync(sessionFile)) {
      const SM = await getSessionManagerClass();
      signal.throwIfAborted();
      const receipt = backgroundPublications(SM.open(sessionFile, directory).getBranch()).get(runId);
      if (receipt) {
        inputs.followUps.finishNotice(item, receipt.replyId ? "reported" : "noted", receipt.publishedAt);
        return;
      }
    }
    let quiet = false;
    const note = followUpNoteTool(()=>{signal.throwIfAborted();quiet=true;});
    const text = "后台关注核查资料\n" + JSON.stringify({ kind: item.notice.kind ?? "progress", title: item.title, condition: item.condition,
      previous: item.baseline, checkedAt: item.verified.at, result: item.verified.summary, evidence: item.verified.evidence });
    const releaseMemory = agents.memory?.holdForeground();
    let session: AgentSession | undefined;
    const abort = () => { void session?.abort().catch(queueError); };
    try {
      const instruction = item.notice.kind === "health"
        ? "这项关注连续三次未能核实。直接告知用户哪项查不到、此次原因，不得说无变化或引用上次结论作为新证据。"
        : item.notice.kind === "routine"
        ? "用户要求每次核查都汇报。简短说明本次核实没有变化，并引用本次证据。"
        : "当前是后台关注取得新证据后的回报。回看用户最近是否已知道或改变要求。仍有价值时，用正常答复说清哪件事、核实了什么、哪些还待确认，引用证据。无需告知时调用 note_follow_up。";
      session = await openAgent({ file: sessionFile, customTools: [...catalog,item.notice.kind ? unavailable(note) : note],
        systemPrompt: mainSystemPrompt(), turnPrompt: instruction,
        foregroundPolicy: { signal, cutoff, followUpContext: { text, required: true } } });
      watchMiBoUsage(session,headless?.usage,"follow-up-report",runId);
      signal.throwIfAborted();
      if (!current()) { inputs.followUps.releaseNotice(item); return; }
      signal.addEventListener("abort", abort, { once: true });
      const previous = session.sessionManager.getLeafId();
      session.sessionManager.appendCustomEntry(mintBotFollowUpStart, runId);
      await session.sendCustomMessage({ customType: "mintbot-follow-up", display: false,
        details: { eventId: runId, watchId: item.id, version: item.version }, content: "处理本轮后台关注核查资料。" }, { triggerTurn: true });
      signal.throwIfAborted();
      if (!host.active() || !current()) { inputs.followUps.releaseNotice(item); return; }
      if (inputs.pending()) {
        inputs.followUps.releaseNotice(item);
        return;
      }
      const replyId = quiet ? undefined : scheduledReply(session, previous).replyId;
      if (!replyId && !quiet) throw new Error("本次关注回报没有生成完整答复。");
      const publishedAt = Date.now();
      session.sessionManager.appendCustomEntry(mintBotFollowUpEnd, { runId, replyId, publishedAt });
      if (replyId) headless?.notifyMessage?.(generation + "/follow-up/" + runId);
      inputs.followUps.finishNotice(item, replyId ? "reported" : "noted", publishedAt);
      if (replyId && item.topicId) {
        try { inputs.topics.record(item.topicId, { id: runId }, [{ kind: "message", ref: "pi/" + session.sessionId + "/" + replyId }]); }
        catch (error) { console.warn("[mintbot] 关注回报未能关联主题", error); }
      }
      followUpClock.wake();
    } finally {
      signal.removeEventListener("abort", abort);
      try { if (session) await disposePiSession(session); }
      finally { releaseMemory?.(); }
    }
  }

  async function processMain(trigger: MainTrigger | { kind: "follow-up"; item: FollowUpNotice }) {
    idle.cancel();
    const controller = new AbortController();
    const event = trigger.kind === "task" ? trigger.event : undefined;
    const input = trigger.kind === "user" ? trigger.input : undefined;
    const scheduled = trigger.kind === "schedule" ? trigger : undefined;
    const original = trigger.kind === "user" ? trigger.input : trigger.kind === "follow-up" ? undefined : trigger.authority;
    const id = trigger.kind === "user" ? trigger.input.id : trigger.kind === "task" ? trigger.event.id
      : trigger.kind === "schedule" ? trigger.run.id : trigger.item.notice.id;
    const origin = resolveInputSource({id,source:original?.source});
    const cutoff = input ? input.cutoff ?? timeline.legacyCutoff(input.receivedAt) : timeline.sequence();
    if (input) latestStartedInputId = input.id;
    turn = {id,controller,source:original?.source,event,followUp:trigger.kind === "follow-up" ? trigger.item : undefined};
    const cancel = () => controller.abort(scheduled?.run.signal.reason);
    scheduled?.run.signal.addEventListener("abort", cancel, { once: true });
    notify();
    try {
      scheduled?.run.signal.throwIfAborted();
      if (!host.active() || quitting) throw new Error("本次主会话处理已停止。");
      const result = await runMainTurn(trigger,origin,controller.signal,cutoff);
      if(input) inputs.finish(id,controller.signal.aborted ? "stopped" : "done");
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (input) {
        inputs.finish(id,controller.signal.aborted ? "stopped" : "failed",controller.signal.aborted ? undefined : reason);
      }
      else if (event) ledger.interruptMainEvent(event.id,reason);
      else if (scheduled) {
        if (controller.signal.aborted) return { text: "MiBo 的本次定时执行已中断。", interrupted: true };
        throw error;
      } else if (trigger.kind === "follow-up") {
        if (controller.signal.aborted) {
          if (controller.signal.reason !== noticeStoppedByUser) inputs.followUps.releaseNotice(trigger.item);
        }
        else {
          inputs.followUps.retryNotice(trigger.item);
          console.warn("[mintbot] 关注回报中断", maskSecrets(reason));
        }
      }
    } finally {
      scheduled?.run.signal.removeEventListener("abort", cancel);
      turn = undefined;
      idle.activity();
      publishReadyReports();
      followUpClock.wake();
      notify(true);
    }
  }

  let inputError: string | undefined;
  function queueError(error: unknown) {
    inputError = error instanceof Error ? error.message : String(error);
    console.error("[mintbot] Input queue unavailable", error);
    notify();
  }

  let reviewedSinceUser = false;
  function claimUserJob() {
    const input = inputs.claimNext();
    if (!input) return;
    reviewedSinceUser = false;
    inputError = undefined;
    return async () => { await processMain({kind:"user",input}); };
  }

  function claimScheduledJob() {
    for (const job of pendingSchedules.values()) {
      const reports = job.waitingForReports ? ledger.scheduledRuns(job.run.id) : undefined;
      if (reports?.some(task => openRun(task.state) || task.state === "waiting")) continue;
      pendingSchedules.delete(job.run.id);
      job.release();
      reviewedSinceUser = true;
      return () => completeScheduledJob(job, reports);
    }
  }

  function queueScheduledJob(job: ScheduledChatJob) {
    job.run.signal.throwIfAborted();
    const cancel = () => {
      pendingSchedules.delete(job.run.id);
      job.release();
      job.reject(job.run.signal.reason);
    };
    job.release = () => job.run.signal.removeEventListener("abort", cancel);
    pendingSchedules.set(job.run.id, job);
    job.run.signal.addEventListener("abort", cancel, { once: true });
    idle.cancel();
    mainQueue.wake();
  }

  async function completeScheduledJob(job: ScheduledChatJob, reports?: MintBotTaskRun[]) {
    const { task, run } = job;
    try {
      run.signal.throwIfAborted();
      const target = task.sessionTarget;
      if (target?.kind !== "mintbot" || target.generation !== generation || !host.active()) {
        job.resolve({ text: "原 MiBo 对话已停用或已切换。", interrupted: true });
        return;
      }
      if (reports && task.kind === "agent" && task.notification === "none") {
        const text = reports.map(report => `${report.title}\n${report.result ?? report.error ?? "本次没有返回结论。"}`).join("\n\n");
        job.resolve({ text: maskSecrets(text) || "本次没有返回结论。", failed: reports.every(report => report.state !== "result") });
        return;
      }
      const original = inputs.rememberTaskRequest({ id: run.id, taskId: task.id, runId: run.id, originRequestId: target.requestId });
      if (!original) throw new Error("无法找到这项定时计划的原始委托。");
      const authority = { ...original, receivedAt: run.at };
      const result = await processMain({ kind: "schedule", task, run, originalRequestId: target.requestId, authority, reports });
      if (!result) throw new Error("MiBo 的本次定时执行没有回执。");
      if ("waitingForReports" in result) queueScheduledJob({ ...job, waitingForReports: true });
      else job.resolve(result);
    } catch (error) { job.reject(error); }
  }

  const mainQueue = new MintBotMainQueue(
    () => host.active() && !quitting && !turn && !recovering && !restoringInputs,
    () => {
      publishReadyReports();
      const frontier = inputs.frontier();
      // Give a queued user a turn after one review. Frozen cutoffs protect available reviews
      // from indefinite delay when a user keeps sending new messages.
      if (reviewedSinceUser && frontier.finished < frontier.accepted) {
        const userJob = claimUserJob();
        if (userJob) return userJob;
      }
      const event = ledger.claimMainEvent(frontier);
      if (event) {
        reviewedSinceUser = true;
        return async () => {
          let authority: ReturnType<MintBotInputs["originalRequest"]>;
          try {
            authority = inputs.originalRequest(event.requestId);
          } catch (error) {
            ledger.interruptMainEvent(event.id,"暂时无法核对原用户委托。");
            throw error;
          }
          await processMain({kind:"task",event,authority});
        };
      }
      const scheduled = claimScheduledJob();
      if (scheduled) return scheduled;
      const userJob = claimUserJob();
      if (userJob) return userJob;
      const followUp = inputs.followUps.claimNotice(automaticFollowUpsEnabled());
      if (followUp) return async () => { await processMain({ kind: "follow-up", item: followUp }); };
      const next = ledger.claimContinuation();
      if (!next) return;
      return async () => {
        launchingContinuations.add(next.runId);
        try {
          if (host.active() && latest(next.id)?.runId === next.runId && latest(next.id)?.state === "recorded") startOwnedTask(next,next.handoffMaterials);
        } catch (error) { ledger.transition({...next,state:"failed",error:String(error)}); }
        finally { launchingContinuations.delete(next.runId); }
      };
    },
    queueError,
  );

  async function restoreInputs() {
    if (host.active()) {
      try { ledger.compactLegacyStorage(); }
      catch (error) { console.warn("[mintbot] 暂未精简任务账本", maskSecrets((error as Error).message)); }
    }
    const running = inputs.running();
    if (running.length) {
      const completed = new Set<unknown>();
      if (existsSync(sessionFile)) {
        try {
          const SM = await getSessionManagerClass();
          for (const entry of SM.open(sessionFile, directory).getBranch()) {
            if (entry.type === "custom" && entry.customType === "mintbot-input-end") completed.add(entry.data);
            if (entry.type === "custom_message" && entry.customType === "mintbot-ack") completed.add(acceptanceMessage(entry.details)?.requestId);
            const reaction = readMintBotReaction(entry);
            if (reaction) completed.add(reaction.requestId);
          }
        } catch (error) { console.warn("[mintbot] Cannot confirm interrupted input from transcript", error); }
      }
      for (const id of running) {
        const client = inputs.inputOwner(id);
        if (host.active() && (!client || !headless?.devices || headless.devices.get(client))) {
          try { restoreOfficeFiles({inputs,store:deliveredFiles,owner:id}); }
          catch { inputs.finish(id,"interrupted","表格结果未通过恢复校验"); continue; }
        }
        if (completed.has(id) || ledger.hasPresentedReply(id)) inputs.finish(id, "done");
        else if (inputs.sessionCreationRefs(id).length) inputs.finish(id,"interrupted","回复中断，普通会话创建回执：" + inputs.sessionCreationRefs(id).join("、"));
        else if (inputs.pendingFiles(id).length) inputs.finish(id,"interrupted","文件操作中断，请先核对这些文件：" + inputs.pendingFiles(id).join("、"));
        else if (inputs.deliveredFiles(id,1).length) inputs.finish(id,"interrupted","回复中断，已保存的文件附在这条消息中。");
        else inputs.finish(id, "interrupted", ledger.requestRecorded(id)
          ? "回复中断。已登记的任务可以在任务记录中查看。"
          : "回复中断，请根据已有结果决定是否继续。");
      }
    }
    const unfinished = ledger.unfinishedMainEvents();
    if (unfinished.length) {
      let branch: Parameters<typeof readMintBotEventDisposition>[0] = [];
      if (existsSync(sessionFile)) {
        try {
          const SM = await getSessionManagerClass();
          branch = SM.open(sessionFile,directory).getBranch();
        } catch (error) {
          console.warn("[mintbot] Cannot reconcile an interrupted task reply from the main journal",error);
        }
      }
      for (const event of unfinished) {
        try {
          const decided = readMintBotEventDisposition(branch,event.id);
          if (decided && ledger.settleMainEvent(event.id,decided)) continue;
        } catch (error) {
          console.warn("[mintbot] Interrupted task disposition no longer matches its receipts",error);
        }
        ledger.interruptMainEvent(event.id,"主会话中断，处置或交付尚待核对。");
      }
    }
    let followUpReceipts: ReturnType<typeof backgroundPublications> | undefined = new Map();
    if (inputs.followUps.list().some(item => item.notice) && existsSync(sessionFile)) {
      try {
        const SM = await getSessionManagerClass();
        followUpReceipts = backgroundPublications(SM.open(sessionFile, directory).getBranch());
      } catch (error) {
        followUpReceipts = undefined;
        console.warn("[mintbot] 无法核对关注回报的投递记录", error);
      }
    }
    inputs.followUps.recover(followUpReceipts);
    if (host.active() && existsSync(taskFile)) await recover();
    restoringInputs = false;
    idle.activity();
    followUpClock.wake();
    mainQueue.wake();
  }
  const restored = restoreInputs().catch(queueError);
  function applyDeviceReceipt(task: MintBotTaskRun, receipt: DeviceReceipt) {
    if (!receipt.state || !host.active() || receipt.sessionId && receipt.sessionId !== task.sessionId) return;
    if (["result", "failed", "stopped", "interrupted"].includes(task.state)) return;
    for (const report of receipt.reports ?? []) {
      if (report.kind !== "progress" && report.kind !== "finding") continue;
      const key = report.id || createHash("sha256").update(report.text).digest("hex");
      if (report.version <= ledger.scope(task.runId).version) ledger.report(task.runId,report.version,"device:" + key,report.kind,report.text,undefined,undefined,"worker");
    }
    if (task.state !== receipt.state) ledger.transition({runId:task.runId,state:receipt.state,result:receipt.result,error:receipt.error},receipt.basis);
  }
  return {
    remoteTasks: () => ledger.all().filter(row => row.kind === "session" && row.projectId && splitMiBoProject(row.projectId)),
    rememberDeviceTask(task: MintBotTaskRun) {
      const row = ledger.all().find(current => current.runId === task.runId);
      if (!row) { ledger.record(task,"mibo"); return; }
      if (row.projectId !== task.projectId || row.sessionId !== task.sessionId || row.requestId !== task.requestId ||
          row.instruction !== task.instruction) throw new Error("操作号已绑定其他任务内容。");
    },
    receiveDeviceReceipt(projectId: string, runId: string, receipt: DeviceReceipt) {
      const row = ledger.all().find(current => current.runId === runId && current.projectId === projectId && current.kind === "session");
      if (row) applyDeviceReceipt(row, receipt);
    },
    requestClient: (requestId: string | undefined) => inputs.requestClient(requestId),
    capabilityChanged() {
      if (!enabled("idle-compaction")) idle.cancel(); else idle.activity();
      if (!enabled("follow-up")) void followUpClock.sleep(); else followUpClock.resume();
      notify(true);
      mainQueue.wake();
    },
    async schedule(task: ScheduledTask, run: ScheduledExecution): Promise<ScheduledExecutionResult> {
      run.signal.throwIfAborted();
      if (!host.active() || quitting || task.sessionTarget?.kind !== "mintbot" || task.sessionTarget.generation !== generation) {
        return { text: "原 MiBo 对话已停用或已切换。", interrupted: true };
      }
      scheduledRequests.add(run.id);
      try {
        return await new Promise<ScheduledExecutionResult>((resolve, reject) => queueScheduledJob({ task, run, resolve, reject, release: () => {} }));
      } finally {
        scheduledRequests.delete(run.id);
        if (run.signal.aborted && host.active() && !quitting) {
          for (const child of ledger.scheduledRuns(run.id)) {
            if (ownedTask(child) && ["recorded", "queued", "running"].includes(child.state)) stopResearch(child);
          }
        }
      }
    },
    async pause(retire:boolean) {
      activeCalls.clear();lastRelayRefs.clear();
      pendingVoiceSummaries.length=0;
      voiceSummary?.abort();
      // A cancelled snapshot cannot publish, even if the provider is still draining.
      idle.cancel();
      const checkingFollowUp = followUpClock.sleep();
      const window=botWindow;
      if(window && !window.isDestroyed())window.destroy();
      botWindow=undefined; source=undefined;
      desktopAttachments.clear(); desktopDraftLoaded = false; clientAttachments.clear(); acceptedSources.clear();
      releaseSourceListeners?.(); releaseSourceListeners=undefined;
      stopQueuedSchedules();
      turn?.controller.abort();
      if(retire){
        quitting=true;
        disconnectResearch?.();
        stopFollowUpPower();
        unsubscribe();
        if (!headless) app.removeListener("before-quit",onQuit);
        for(const controller of sendingSessions.values())controller.abort();
        for(const controller of runningWorkers.values())controller.abort();
      }
      await Promise.all([restored,unreadReady]);
      await Promise.all([mainQueue.settled(),checkingFollowUp]);
    },
    resume(){
      if(quitting)return;
      const ready=existsSync(taskFile)?recover():Promise.resolve();
      void ready.then(()=>{idle.activity();followUpClock.resume();mainQueue.wake();}).catch(queueError);
    },
  };
}
