import { projectControls, type ProjectControl } from "./mibo-agents/project-tool";
import { mainWorkContinuity, type MainWorkTurn } from "./mibo-agents/main-work";
import { readFile } from "node:fs/promises";
import { channelFileName, channelFileMaxBytes } from "./mibo-channels/types";
import { result as toolResult } from "./mibo-agents/tools";
import { createDialogueTaskTools } from "./mibo-agents/task-tools";
import { followUpNoteTool, reviewFollowUp } from "./mibo-follow-up-report";
import { createTaskActivity, createTopicTool } from "./mibo-task-activity";
import { registerTaskQueries } from "./mibo-task-ipc";
import { registerPluginHandlers } from "./mibo-packages/ipc";
import { createDeviceTool } from "./mibo-device-tool";
import { createPinTools, registerPinHandlers } from "./mibo-chat-pins";
import { registerDeliveryHandlers } from "./mibo-delivery-ipc";
import { createTaskReader } from "./mibo-task-read";
import { replyToScheduledPlan, type ScheduledTurn } from "./mibo-scheduled-reply";
import { runChannelConversation, runChannelContinuation } from "./mibo-channels/conversation";
import { PluginLoading } from "./mibo-agents/loading";
import {PackageRuntime} from "./mibo-packages/runtime";
import type {PluginSettings} from "../../shared/mibo-plugins";
import {completeWithProgress} from "./model-inactivity";
import type { MiBoChannelManager } from "./mibo-channels/manager";
import type { ChannelJob } from "./mibo-channels/runtime";
import { miboHandbookTool } from "./mibo-handbook";
import {fileLinksTool,type FileLinks} from "./mibo-file-links";
import { ownerDeliveryTool,notificationPreferences } from "./mibo-channels/owner-delivery";
import { connectionTool, noticeTools, platformTools } from "./mibo-channels/tools";
import { officeWorkbookTool, restoreOfficeFiles } from "./mibo-office";
import {MintBotTodos} from "./mintbot-todos";
import { featureState } from "../../shared/mibo-features";
import { PaperStore } from "./paper/store";
import { PaperService } from "./paper/service";
import { researchJournalAllowed, MintBotAgentPool } from "./mintbot-agent-pool";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, powerMonitor } from "electron";
import { openWorkspaceLink } from "./workspace-links";
import { installInputEditMenu } from "./input-edit-menu";
import { z } from "zod";
import { MINTBOT_STYLES, MINTBOT_THINKING } from "../../shared/mintbot";
import type { MintBotCompanionState, MintBotProfile, MintBotSource, MintBotTaskRun, MintBotPinEdge } from "../../shared/mintbot";
import type { AgentService } from "./agent-service";
import { appEventBus } from "./app-event-bus";
import { projectSessionStatus, createMintBotHistoryTools, projectResearchHistory, type MintBotProjectReader } from "./mintbot-history-mcp";
import { createWebTools } from "./builtin-mcp";
import { describeMiBoWebTool } from "./mibo-web-descriptions";
import { type PreparedRole } from "../../shared/agent-templates";
import { assertBundledRole, prepareWorkScope, sameTemplateHistory } from "./agent-templates";
import { materialTools, reportLocation, checkedFile } from "./agent-materials";
import { createBotFileTool, saveDelivery } from "./mintbot-files";
import { bindProjectDirectory, type ProjectDirectory } from "./project-directory";
import { canonicalPolicyPath, isWithin } from "./permission/access-policy";
import { workerLoadout } from "./tool-registry";
import { MintBotHandoff, ownedTask, taskLabel, openRun, type MintBotMainEvent, type MintBotMainDisposition } from "./mintbot-handoff";
import type { BotHost } from "./mintbot-lifecycle";
import { botConfiguration, botDirectory, botChildSessionFile, botSessionFile, botTaskFile } from "./mintbot-generation";
import { mintBotSessionDirectory } from "./mintbot-session-directory";
import { botSessionFactory } from "./mintbot-session";
import { deliveredContext, selectReport, localReadScope, taskReadScope, recordedProjectEvidence } from "./mintbot-delivery-context";
import { DialogueStore, type Actor } from "./mibo-agents/store";
import { DialogueRuntime } from "./mibo-agents/runtime";
import { privateFiles } from "./mibo-agents/files";
import { briefTools,conversationTools } from "./mibo-agents/catalog";
import { MintBotMainQueue, observedRead, verifiesRead, type MintBotReadCheck } from "./mintbot-main-turn";
import { backgroundOwner, eventOwner, inChannelTurn, readMintBotFixedReminder, backgroundPublications, beginMintBotEvent, endMintBotEvent, mintBotReactionEmoji, mintBotReactionType, scheduledTranscriptRequest, mintBotTaskEventMessage, readMintBotReaction, recordMintBotEventDisposition, readMintBotEventDisposition, storedMainReply, mintBotSteerInput, resumedInputId, steeredInputId, taskReplyOutcome, type MintBotWakeContext } from "./mintbot-event-journal";
import { indexDeliveryEvidence } from "./mintbot-evidence";
import { MintBotTimeline, acceptanceMessage } from "./mintbot-timeline";
import { MintBotInputs, type AcceptedInput } from "./mintbot-inputs";
import { createFollowUpTool, type FollowUpNotice } from "./mintbot-follow-ups";
import {adjudicateDiscovery,type DiscoveryOrigin} from "./mintbot-follow-up-proposals";
import { checkMintBotFollowUp, MintBotFollowUpClock } from "./mintbot-follow-up-worker";
import { bindRegisteredWorkProject, effectiveWorkMode, openProjectWorker, planProjectVerification, sameWorkDirectory, workMode } from "./mintbot-project-work";
import { ownedConversation, trackedConversation, runEntries, projectOutcome, type ProjectTurnControl } from "./mintbot-task-chat";
import { ResearchInbox } from "./mintbot-inbox";
import { assistantStageText, latestTaskRuns, messageText, promptWithStop, taskInstructionDates, terminalReply } from "./mintbot-tasks";
import { attachMainLatency, latencyWriter } from "./mibo-main-latency";
import type { AgentSession } from "./pi-sdk";
import { createMintBotMemoryTools, type MintBotMemoryContext } from "./mintbot-memory";
import { createProjectMemoryReadTool } from "./mintbot-project-memory";
import { resolveMintBotModel, sourceWorkerSettings } from "./mintbot-model";
import { mintBotProfileStore,parseMiBoAppearance,compactionThresholdSchema } from "./mintbot-profile";
import { bindWorkerMemory, workerMemoryParameter, workerMemoryScopes, workerMemoryTools } from "./memory/worker-read";
import { createMintBotEnvironmentTool } from "./mintbot-environment";
import { getAgentDeliveryRules } from "./agent-context-rules";
import { mintbot, mintbotResearchDelivery } from "./mintbot";
import { attachmentInfo, attachmentPrompt, readMintBotAttachment, uploadedAttachment, uploadedPastedAttachment } from "./mintbot-attachments";
import { createMintBotPastedTextTool, pastedHistoryMessages } from "./mintbot-pasted-text";
import { createMintBotPastedDraftStore } from "./mintbot-pasted-drafts";
import { pastedTextStore } from "./pasted-text";
import { attachmentCount, checkAttachmentCount, imageExtensions, textExtensions } from "../../shared/mintbot-attachments";
import { MintBotVolumes } from "./mintbot-volumes";
import { mintBotBudgetSample, MintBotIdle, effectiveMintBotThreshold } from "./mintbot-compaction";
import {resolveThinkingLevel,type ThinkingLevelValue} from "../../shared/thinking-levels";
import { supportedThinkingLevelsOfSpec } from "./pi-init-static";
import { getActiveModel, getModelRuntime } from "./pi-init";
import { disposePiSession } from "./pi-session";
import { getDefineToolFn, getSessionManagerClass, type ToolDefinition } from "./pi-sdk";
import { checkLocalSessionTarget, localMintBotProjectSessions, localSessionOperationId, localSessionTarget, requireLocalProjectSession } from "./mintbot-local-sessions";
import type { MintBotProjectSessions } from "../../shared/mintbot-project-sessions";
import { getWindowProjectId } from "./window-manager";
import { getSessionInfo, getSessionMessages } from "./session-service";
import { journalTranscriptTurns, sessionTranscriptText, readOwnedTranscriptJournal, publicTranscriptEvidence, type TranscriptTurn, type TranscriptMessage, type RecordedToolEvidence } from "./session-transcript-text";
import { historyTool, projectSessionReadCondition, readProjectSessionBranch, selectedRange } from "./project-session-read";
import type { SessionCoordinator } from "./session-coordinator";
import type { ProjectService } from "./project-service";
import { miBoImageTools } from "./mibo-images";
import type { Store } from "./store";
import type { ScheduledSessionOperation, ScheduledSessionTarget } from "../../shared/scheduled-tasks";
import { executionTarget as resolveDevice } from "./mibo-execution-target";
import { miBoDocumentWrite, splitMiBoProject, type MiBoHostRuntime } from "../../shared/mibo-runtime";
import { type OrdinaryReadPath } from "../../shared/mibo-ordinary-file";
import { type deviceCommandRequest } from "../../shared/mibo-device-command";
import type { MiBoDeviceDirectory } from "./mibo-modules";
import { countMiBoUsage, watchMiBoUsage, type MiBoUsageSink } from "./mibo-token-usage";
import type { ScheduledExecutionResult, ScheduledTasks } from "./schedule/service";
import { createAssistantScheduleReadTool, createAssistantScheduleUpdateTool, createImportantUpdateTool, createScheduleTool } from "./schedule/tool";
import { createScheduledChat } from "./mibo-scheduled-chat";
import { maskSecrets } from "../utils/secret-mask";
import { cancellable } from "./form-assist-service";
import {managePetPacks} from "./mibo-pet-packs";
import {loadPetMount} from "./mibo-pet-score";
import {prepareVoiceContinuation,voiceIdentity,voiceWindowStart,withoutPublishedQuotes} from "./mibo-live-seed";
import {refinementPrompt,trialPrompt} from "./mibo-persona-draft";
import {bindGrowth} from "./mibo-growth";
import {MiBoCandidates,candidateLanes,type CandidateLane} from "./mibo-candidates";
import {processMiBoCandidates} from "./mibo-candidate-process";
import {beginMiBoPersonalizationReset,finishMiBoPersonalizationReset,personalizationAllowsInput,type MiBoPersonalizationReset} from "./mibo-personalization-reset";
import {personalizationExtension} from "./mibo-personalization";
import {personaCue,previewRequest} from "./mibo-persona";
import {petAvatar} from "../../shared/mibo-pet";
import {directPet,petTicket,petTools,petTouch,petTurnPrompt,type SendPet} from "./mibo-pet";
import { summarizeVoiceCall } from "./mibo-voice-summary";
import { voiceHistory,withVoiceReceipts } from "./mintbot-voice-history";
import { voiceRecord,voiceHandoff } from "../../shared/mibo-voice";
import {fragmentsBeforeVoiceRequest,spokenQuote,voiceLines,spokenPage} from "./mibo-voice-lines";
import {voiceCitation} from "../../shared/mibo-voice";
import {setTimeout as delay} from "node:timers/promises";

interface Source {
  window: BrowserWindow;
  projectId: string;
  sessionId?: string;
}

function localDay(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const taskMessage = (task: MintBotTaskRun) => `[助手任务 · ${task.id}]\n${task.instruction}`;

type DeviceReceipt = Partial<MintBotTaskRun> & {basis?:number};

import { MiBoFileStore, type MiBoFileReceipt } from "./mibo-file-store";
import { openMiBoFile, openMiBoReceiptFile } from "./mibo-file-source";

import type { OrdinaryFilePort } from "./mibo-ordinary-file-tool";
import { ordinaryExportPathInput, type OrdinaryExportPath } from "../../shared/mibo-ordinary-file";
export interface MintBotDevice {
  ordinaryFiles?:OrdinaryFilePort;
  exportOrdinaryFile?(deviceId:string,file:OrdinaryExportPath,id:string,owner:string,signal?:AbortSignal):Promise<MiBoFileReceipt>;
  readDeviceText?(deviceId:string,payload:OrdinaryReadPath,signal:AbortSignal):Promise<unknown>;
  runCommand?(deviceId:string,payload:z.output<typeof deviceCommandRequest>,signal:AbortSignal):Promise<unknown>;
  readStatus?(deviceId:string,signal?:AbortSignal):Promise<unknown>;
  writeDocument?(deviceId:string,payload:z.infer<typeof miBoDocumentWrite>,signal?:AbortSignal):Promise<unknown>;
  exportFile?(task:MintBotTaskRun,relative:string,id:string,owner:string,signal?:AbortSignal):Promise<MiBoFileReceipt>;
  projectControls?:ProjectControl;
  projectHistory: MintBotProjectReader;
  projectSessions?: MintBotProjectSessions;
  receipt?(run: MintBotTaskRun): Promise<DeviceReceipt | undefined>;
  stop?(run: MintBotTaskRun): Promise<void>;
  guide?(run: MintBotTaskRun, text: string, kind: "note" | "scope", key: string, version: number, signal?: AbortSignal): Promise<void>;
  hold?(run: MintBotTaskRun, paused: boolean): Promise<void>;
  conversation?(run: MintBotTaskRun): Promise<import("../../shared/mintbot").MintBotMessage[]>;
  scheduleTarget?(projectId: string, sessionId: string, signal: AbortSignal): Promise<Extract<ScheduledSessionTarget, {kind: "development"}>>;
}

export interface HeadlessMintBotPort {
  modules?:readonly import("./mibo-agents/catalog").MiBoModule[];
  setExtension?:(id:import("../../shared/mibo-features").FeatureId,enabled:boolean,check:()=>void)=>Promise<boolean>;
  imageStore?:()=>Store|undefined;
  sendPet?:SendPet;
  channels?: MiBoChannelManager;
  fileLinks?: FileLinks;
  notifyMessage?(publication: string): void;
  emit(channel: string, value?: unknown): void;
  enabled(capability: string): boolean;
  hostRuntime: MiBoHostRuntime;
  usage?: MiBoUsageSink;
  devices?: MiBoDeviceDirectory;
}

export function createBotRuntime(host:BotHost, store:Store, coordinator:SessionCoordinator, projects:ProjectService, agents:AgentService, rendererUrl:string, preload:string, device:MintBotDevice, schedules?: ScheduledTasks, headless?: HeadlessMintBotPort) {
  const traceMain=latencyWriter();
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
  const mainSystemPrompt = () => mintbot.systemPrompt + runtimeContext;
  const enabled = (capability: string) => headless?.enabled(capability) ?? true;
  const followUpsEnabled = () => enabled("follow-up");
  const automaticFollowUpDiscovery = () => enabled("automatic-discovery") && (headless !== undefined || profile().automaticFollowUps === true);
  const taskFile = botTaskFile(host.base, generation);
  const inputs = new MintBotInputs(host.base,generation);
  let checkChannelWelcome = !!headless?.channels;
  const todos=new MintBotTodos(host.base);
  const papers=new PaperStore(host.base);
  let paperChange=randomUUID();
  function notifyPapers(){
    paperChange=randomUUID();
    notify(true);
  }
  const activeImages=new Set<string>();
  const deliveredFiles=new MiBoFileStore(path.join(host.base,"delivered-files"));
  const readPrivateFile=privateFiles(inputs,deliveredFiles,id=>headless?.channels?.ownerFile(id,generation));
  papers.library.onChange=()=>{if(host.active())notifyPapers()};
  function deliveryId(owner:string, operation:string) {
    const hash=createHash("sha256").update(generation+"/"+owner+"/"+operation).digest("hex");
    return hash.slice(0,8)+"-"+hash.slice(8,12)+"-4"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
  }
  async function archiveSavedFile(file:{path:string;identity:string}, owner:string, id:string, sha256?:string, signal?:AbortSignal) {
    const source=await openMiBoReceiptFile(file);
    try {
      return await deliveredFiles.receive({id,owner,name:path.basename(file.path)},
        source.handle.createReadStream({autoClose:false,signal}),signal,{size:source.size,sha256});
    } finally {await source.handle.close();}
  }
  const canUseProjects = (clientId?: string) => {
    if (!clientId || !headless?.devices) return true;
    const device = headless.devices.get(clientId);
    return !!device && device.access?.projects !== false;
  };
  const noticeStoppedByUser = Symbol("notice-stopped-by-user");
  const acceptedSources = new Map<string, Source>();
  // Never persist tickets in chat history: a restarted or replayed turn is not a live gesture.
  const petTurns=new Map<string,{clientId:string;ticket:import("../../shared/mibo-pet").PetTicket;until:number;callId?:string}>();
  function voicePetAllowed(owner:string,id:string,phone=false){
    const device=headless?.devices?.get(owner);
    // Mobile's subscribed foreground surface is verified by the gateway;
    // desktop actions still require the existing management/execution peer.
    return !!device&&activeCallId(owner)===id&&(phone||device.executionOnline===true&&device.access?.manage===true);
  }
  const petCalls=new Map<string,AbortController>();
  let source: Source | undefined;
  let botWindow: BrowserWindow | undefined;
  type NativeSteer = {input:AcceptedInput;consumed:boolean};
  let activeNativeSteer: NativeSteer | undefined;
  let steerUser: ((input: AcceptedInput, origin: Source | undefined) => void) | undefined;
  let turn: { trackingWork?: boolean; channel?: true; id: string; controller: AbortController; source?: MintBotSource; event?: MintBotMainEvent; followUp?: FollowUpNotice } | undefined;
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
  let quitting = false;
  const onQuit = () => {
    quitting = true;
    void dialogues.pause();
    void packages.close();
    personalPages.stop();
    scheduledChat.stopQueued();
    stopFollowUpPower();
    disconnectCandidates?.();void candidateInbox.close();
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
  }, requestId => scheduledChat.owns(requestId));
  const projectSessions = device.projectSessions ?? localMintBotProjectSessions({
    projects,agents,store,ledger,inputs,pool,submissions:sendingSessions,turns:sessionTurns,
    active:host.active,waitEnabled:host.waitEnabled,changed:notify,
  });
  const timeline = new MintBotTimeline(sessionFile, directory, generation, inputs, ledger);
  const voice=voiceHistory(directory,generation);
  const readVoiceRows=(until:number)=>withVoiceReceipts(voice.modelRows(until,id=>!!inputs.originalRequest(id)),inputs.voicePublications(until));
  const activity = createTaskActivity(generation,inputs,ledger,schedules);
  const {currentTasks,latest,publishedTopicEvents,currentTopic,topicReferences}=activity;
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
    else if (turn && !turn.channel || working) phase = "working";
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

  // Private waiters only receive an invalidation, never the payload. Register before
  // the first read so completion between the read and await cannot be missed.
  const voiceWaiters=new Set<()=>void>();
  function notify(allWindows = false): void {
    for(const wake of voiceWaiters)wake();
    if (headless) { headless.emit("mintbot:changed"); notifyCompanion(); return; }
    const windows = allWindows ? BrowserWindow.getAllWindows() : botWindow ? [botWindow] : [];
    for (const window of windows) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send("mintbot:changed");
    }
    notifyCompanion();
  }

  function profileChanged(previous:Parameters<typeof profiles.interaction.profileChanged>[0]){
    try{profiles.interaction.profileChanged(previous);}
    catch{console.warn("[mintbot] 形象设置已保存，未能记录相处方式变化。");}
  }

  function saveProfile(patch: Partial<MintBotProfile>): MintBotProfile {
    const avatar=patch.style?petAvatar(profile().style):undefined;
    const next = profiles.updateProfile(patch);
    if(avatar&&petAvatar(next.style)!==avatar)profileChanged({avatar});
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
    if(task.kind==="dialogue")return task;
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
    if (event.channel === "memory:changed" && host.active()) {
      headless?.emit("memory:changed");
      return;
    }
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

  const { openAgent, openCompaction, canFreezeSynchronously } = botSessionFactory(host,store,directory,sessionFile,profile,canCheckpointNow,() => ledger.notices(),readVoiceRows,profiles.interaction.resetState);
  const rooms = new DialogueStore(host.base,generation);
  const packages=new PackageRuntime(host.base,()=>{
    if(host.active()&&!quitting){notify(true);headless?.emit("mintbot:settings-changed")}
  },headless?.modules?.map(m=>m.id));
  const roomSettings = () => ({model:profile().model,thinking:profile().chatThinking??"low"});
  const roomPlans = (sessionId:string) => schedules?.list(generation,"status").flatMap(({task}) =>
    task.state!=="ended" && !task.newSession && task.sessionTarget?.kind==="mintbot" && (task.sessionTarget.agentSessionId??generation)===sessionId ? [task.id] : []) ?? [];
  function agentTarget(sessionId:string) {
    if(sessionId!==generation&&!enabled("dispatch"))throw Error("子 Agent 能力已关闭。");
    rooms.require(sessionId);
    return sessionId;
  }
  const dialogues:DialogueRuntime=new DialogueRuntime(rooms,{
    foreground(id,controller){
      discoveryForeground();
      turn={id,controller};
      notify();
      return ()=>{if(turn?.controller===controller)turn=undefined;notify(true)};
    },
    pool,
    active:message=>host.active()&&!quitting&&(message?.source==="schedule"
      ? enabled("schedule") && (!!message.independent || enabled("dispatch")) : enabled("dispatch")),
    authorized:actor=>(!actor.clientId||!headless?.devices||!!headless.devices.get(actor.clientId)),
    wakeMain:()=>mainQueue.wake(),changed:()=>{notify(true);mainQueue.wake();},error:queueError,
    open:(actor,signal,runId)=>openConversation(actor,runId,signal)
  });
  const continuity=mainWorkContinuity({
    ledger,inputs,process:processMain,error:queueError,
    channelPending:()=>headless?.channels?.hasPending?.()??false,
    delegated:id=>rooms.hasActiveHandoff(id),
  });
  const scheduledChat = createScheduledChat({
    host,inputs,ledger,sessionFile,directory,dialogues,enabled,roomSettings,notify,stopResearch,processMain,
    quitting:()=>quitting, wake:()=>mainQueue.wake(),
    paired:id=>!headless?.devices || !!headless.devices.get(id),
    fromNote:(id,planId)=>papers.job(id)?.job.plan?.id===planId,
  });
  function toolsForBrief(id:string,signal:AbortSignal,check:()=>void,settings:Actor["settings"]=roomSettings()){
    const actor={sessionId:id,requestId:id,settings};
    return briefTools(rooms,{actor,runId:id,enabled,check:()=>{
      signal.throwIfAborted();
      if(!host.active()||quitting)throw Error("会话已失效。");
      check();
    }},headless?.modules);
  }
  const personalPages=new PaperService({
    store:papers,inputs,generation,schedules,enabled,scheduling:()=>enabled("schedule"),changed:notifyPapers,
    async paint(id,prompt,tool,signal) {
      signal.throwIfAborted();
      const shared=toolsForBrief(id,signal,()=>{if(!enabled("journal"))throw Error("手账扩展已关闭。")});
      const session=await openAgent({
        workerSettings:roomSettings(),customTools:[tool,...shared.tools],loading:await shared.prepare(),
        systemPrompt:"你是 "+profile().name+"，在主人的手账里协助创作。requests 是用户在纸面上的留言，其他字段是画布资料。按留言的空间关系和审美意图创作可试贴的矢量图层；保留人物个性、层次和留白。可以把图案拆成独立部件，调整时保留未提到的细节。坐标按每个框的宽高分别归一化。试贴结果以绘图工具回执为准。",
      });
      try {
        watchMiBoUsage(session,headless?.usage,"worker",id);
        await promptWithStop(session,prompt,signal);
      } finally {await disposePiSession(session);}
    },
  });
  const discover=()=>followUpsEnabled()&&automaticFollowUpDiscovery()&&host.active()&&!quitting;
  // Candidate storage distinguishes a verified owner receipt from a device UUID.
  const ownerCandidate="owner-dm";
  const candidateOrigin=(origin:DiscoveryOrigin,stage:"record"|"process")=>origin.clientId===ownerCandidate
    ? inputs.ownerCandidateAt(origin.requestId,stage)!==undefined
    : headless?.devices?.get(origin.clientId)?.access?.manage===true&&inputs.candidateInput(origin.requestId,origin.clientId,stage);
  const discoveryAuthorized=(origin:DiscoveryOrigin,stage:"record"|"process")=>
    discover()&&workMode(store)!=="readonly"&&candidateOrigin(origin,stage);
  const followUpClock:MintBotFollowUpClock = new MintBotFollowUpClock(inputs.followUps, () => enabled("follow-up") && host.active() && !quitting && !restoringInputs,
    () => canCompactNow()&&!candidateInbox.busy&&!idle.busy, followUpsEnabled,
    (item, signal) => checkMintBotFollowUp(item, signal, async (...args) => {
      const [options,maintenance]=args;
      const shared=toolsForBrief(item.id,signal,()=>{if(!followUpsEnabled())throw Error("关注处理已停用。")});
      const session = await openAgent({...options,customTools:[...options.customTools,...shared.tools],loading:await shared.prepare()},maintenance);
      watchMiBoUsage(session,headless?.usage,"follow-up-check",item.id);
      return session;
    }), ready => { notify(); if (ready) mainQueue.wake(); },{
      enabled:discover,next:now=>inputs.discovery.next(now),
      async run(now,control){
        const signal=control;
        const attempt=inputs.discovery.claim(now,origin=>discoveryAuthorized(origin,"process"));
        if(!attempt)return;
        const selection=profile().model;
        const [runtime,model]=await cancellable(Promise.all([getModelRuntime(store),resolveMintBotModel(store,selection)]),signal);
        if(!model)throw new Error("MiBo 未配置可用的审核模型。");
        const {used,oversized,decisions}=await adjudicateDiscovery(model,attempt.rows,inputs.followUps.existingForDiscovery(),
          (model,context,options)=>completeWithProgress(runtime,model,context,options,120_000),signal,
          response=>countMiBoUsage(headless?.usage,"follow-up-review",attempt.id,response));
        signal.throwIfAborted();
        if((!used.length&&!oversized.length)||!discover()||JSON.stringify(profile().model)!==JSON.stringify(selection))return;
        const approved=decisions.filter(decision=>attempt.rows.some(row=>row.id===decision.id&&discoveryAuthorized(row.origin,"process")));
        const saved=inputs.discovery.resolve(attempt,used,approved,(db,candidate,question)=>inputs.followUps.adoptDiscovery(db,candidate,question,Date.now()),oversized);
        if(saved.length)notify(true);
      },
    },()=>{candidateInbox.wake();if(maintenanceDue||volumeCheckAtDrain)mainQueue.wake();});
  const notifyGrowth=()=>headless?.emit("mintbot:settings-changed");
  function candidateScope(lane:CandidateLane){
    const reset=profiles.interaction.resetState();
    if(reset?.pending)return;
    if(lane==="memory")return agents.memory&&enabled("memory")&&enabled("memory-maintenance")
      ?generation+"/"+(reset?.id??"initial"):undefined;
    const persona=profiles.interaction.effective();
    if(persona.growing&&persona.epoch)return generation+"/"+(reset?.id??"initial")+"/"+persona.epoch;
  }
  function afterReset(received?:number){
    const reset=profiles.interaction.resetState();
    return !reset||(!reset.pending&&(generation!==reset.generation||received!==undefined&&received>reset.at));
  }
  function candidateSource({clientId,requestId}:{clientId:string;requestId:string},stage:"record"|"process"){
    if(!host.active()||quitting||workMode(store)==="readonly"||!candidateOrigin({requestId,clientId},stage))return false;
    if(clientId===ownerCandidate)return afterReset(inputs.ownerCandidateAt(requestId,stage));
    return personalizationAllowsInput(profiles.interaction.resetState(),generation,inputs.inputBoundary(requestId)?.position);
  }
  function growthCandidateAccess(){
    const persona=profiles.interaction.effective(),scope=candidateScope("growth");
    const access=scope&&bindGrowth(profiles.interaction,persona,()=>host.active()&&!quitting&&candidateScope("growth")===scope,notifyGrowth);
    if(!access)throw new Error("角色成长没有授权。");
    return {access,persona};
  }
  const candidateInbox:MiBoCandidates=new MiBoCandidates({
    base:host.base,scope:candidateScope,source:candidateSource,
    idle:()=>canCompactNow()&&!followUpClock.busy&&!idle.busy&&![...activeCalls.values()].some(call=>call.started),
    settled:()=>{followUpClock.wake();if(maintenanceDue||volumeCheckAtDrain)mainQueue.wake();},
    record(lane){
      if(lane==="memory"){
        const saved=agents.memory!.readDocument("bot");
        return {revision:saved.hash,text:saved.content};
      }
      const {access,persona}=growthCandidateAccess();
      return {revision:persona.revision,text:access.read().portrait};
    },
    async plan(lane,record,rows,reference,signal){
      const selection=profile().model;
      const [runtime,model]=await cancellable(Promise.all([getModelRuntime(store),resolveMintBotModel(store,selection)]),signal);
      if(!model)throw new Error("MiBo 未配置可用的整理模型。");
      const growth=lane==="growth"?growthCandidateAccess():undefined;
      const authored=growth?.access.context().character??"";
      const memoryScope=lane==="memory"?candidateScope("memory"):undefined;
      const result=await processMiBoCandidates(lane,model,record.text,authored,rows,
        (model,context,options)=>completeWithProgress(runtime,model,context,options,120_000),signal,
        message=>countMiBoUsage(headless?.usage,lane==="memory"?"memory-maintenance":"persona-growth",reference,message),
        memoryScope?async(row,toolSignal)=>{
          const allowed=()=>candidateScope("memory")===memoryScope&&candidateSource(row,"process");
          if(row.clientId!==ownerCandidate)return timeline.privateCandidateRound(row.requestId,row.clientId,toolSignal,allowed);
          toolSignal.throwIfAborted();
          const original=allowed()?inputs.originalRequest(row.requestId):undefined;
          return original?{messages:[{role:"user",text:original.text,ref:generation+":task-request/"+row.requestId}]}:undefined;
        }:undefined,record.revision,
        memoryScope?sent=>candidateScope("memory")===memoryScope&&agents.memory!.readDocument("bot").hash===record.revision&&
          sent.every(row=>candidateSource(row,"process")):undefined);
      return {...result,commit(){
        signal.throwIfAborted();
        if(JSON.stringify(profile().model)!==JSON.stringify(selection))throw new Error("整理模型已变化。");
        if(result.next===record.text)return;
        if(lane==="memory"){
          agents.memory!.saveDocument(result.next,record.revision,"bot","candidate");
          headless?.emit("memory:changed",{settings:agents.memory!.settings()});
        }else growth!.access.update({portrait:result.next});
      }};
    },
  });
  const disconnectCandidates=agents.memory?.connectBotCandidateWithdrawal(()=>candidateInbox.invalidate("memory"));
  const discoveryForeground=()=>{
    candidateInbox.foreground();
    followUpClock.interruptReview();
  };
  const discoverySettingChanged=()=>{
    if(!automaticFollowUpDiscovery()){
      followUpClock.interruptReview();
      try{inputs.discovery.clearPending();}catch{console.warn("[mintbot] 无法撤回未采用的关注候选。");}
    }
  };
  const suspendFollowUps = () => { candidateInbox.pause(); void followUpClock.sleep(); };
  const resumeFollowUps = () => { followUpClock.resume(); mainQueue.wake(); candidateInbox.wake(); };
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

  // A queued input is not a journal writer yet. Only this synchronous seam
  // and the existing drained state admit a checkpoint, never a running turn.
  let atWriterBoundary = false;
  function canCheckpointNow() {
    return canCompactNow() || atWriterBoundary && host.active() && !quitting && !turn && !recovering && !restoringInputs;
  }
  const volumes = new MintBotVolumes(host.base, generation, canCompactNow, stage => timeline.prepareArchive(stage));
  let maintenanceDue = existsSync(sessionFile);
  let volumeCheckAtDrain = false;
  const idle:MintBotIdle = new MintBotIdle(()=>canCheckpointNow()&&!candidateInbox.busy&&!followUpClock.busy, async signal => {
    const draft = await openCompaction(signal, (manager,committed) => {
      // Physical archive rotation still requires a fully drained queue.
      if (canCompactNow()) {
        volumes.boundary(manager);
      } else {
        volumes.adopt(manager);
        if (committed) volumeCheckAtDrain = true;
      }
      return !volumes.busy;
    });
    if (!draft) return;
    return {...draft, commit(result) {
      const model = draft.session.model;
      if (model && result.usage) headless?.usage?.({feature:"idle-compaction",reference:randomUUID(),provider:model.provider,model:model.id,usage:result.usage});
      draft.commit(result);
    }};
  }, disposePiSession, () => host.active() && !quitting && enabled("idle-compaction"),
    () => profile().contextCompactionThresholdTokens, {
      settled:()=>{candidateInbox.wake();followUpClock.wake();if((maintenanceDue||volumeCheckAtDrain)&&enabled("idle-compaction"))mainQueue.wake();},
      due: () => { maintenanceDue=true; mainQueue.wake(); },
    });

  function recordCompletedBudget(session:AgentSession) {
    const sample=mintBotBudgetSample(session);
    if (sample) session.sessionManager.appendCustomEntry("mintbot-budget",sample);
    if (!enabled("idle-compaction") || idle.deferred) return;
    const model=session.model;
    // Unknown usage is measured on the frozen projection, not treated as zero.
    maintenanceDue ||= !model?.contextWindow || !sample || sample.tokens >= effectiveMintBotThreshold(
      model.contextWindow, model.maxTokens, profile().contextCompactionThresholdTokens);
  }

  function publishReadyReports() {
    if (!host.active() || turn || recovering) return;
    const published = ledger.publishPending(inputs.frontier());
    if (published) {
      for (const item of ledger.notices({ limit: published })) {
        // Foreground adoptions already notify as the user's final chat answer.
        const ref=generation+":delivery/"+item.id;
        if(item.pinReply)inputs.setPin(ref,true,item.pinReplyEdge);
        if(item.checklist)inputs.addPinChecklist(ref,item.checklist,item.checklistEdge);
        if (!item.adoptedBy && item.mainEventId) headless?.notifyMessage?.(generation + "/task/" + item.id);
      }
      notify(true);
    }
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


  function assertCurrentWorker(task: MintBotTaskRun): asserts task is MintBotTaskRun & { preparedRole: PreparedRole } {
    if (!task.preparedRole || task.preparedRole.template !== null) throw new Error("此任务使用已停用的执行类型，请新建任务。原记录仍可查看。");
    assertBundledRole(task.preparedRole);
  }

  function botRole(kind: "work" | "research", prior?: MintBotTaskRun, readOnly?: boolean, disableWeb?: boolean) {
    if (prior) assertCurrentWorker(prior);
    const offline = disableWeb || prior?.preparedRole?.disableWeb || (prior?.kind === "research" && (prior.noWeb || ledger.inheritedScope(prior.runId).noWeb));
    const role = prepareWorkScope(kind === "research" ? "web-research" : "project-work",
      { readOnly: readOnly || prior?.preparedRole?.readOnly, disableWeb: offline });
    return prior?.preparedRole?.memory ? { ...role, memory: prior.preparedRole.memory } : role;
  }

  function compatibleRole(task: MintBotTaskRun, role: PreparedRole) {
    return !!task.preparedRole && sameTemplateHistory(task.preparedRole, role);
  }

  function startOwnedTask(task: MintBotTaskRun, handoff?: string, sender: "mibo" | "user" = "mibo") {
    assertCurrentWorker(task);
    const role = task.preparedRole;
    if ((task.kind === "research") !== (role.profile === "web-research")) throw new Error("执行快照与任务类型不符。");
    if (role.memory && (task.researchScope === "public" ||
        role.memory.scopes.includes("project") && (!task.workspace || role.memory.projectId !== task.projectId))) {
      throw new Error("本次任务的记忆范围与执行目标不符。");
    }
    task.preparedRole = role;
    if (!task.workerSettings) {
      const origin = task.requestId && task.requestId === turn?.id ? turn?.source
        : task.requestId ? activeSource(source) : undefined;
      task.workerSettings = sourceWorkerSettings(origin?.sessionId, agents, store);
    }
    const controller = new AbortController();
    if (role.disableWeb && task.kind === "research") Object.assign(task, { noWeb: true });
    if (task.agentId && pool.busy(task.agentId)) task.state = "queued";
    const originInput = task.requestId ?? latestStartedInputId;
    const originClient = inputs.requestClient(originInput);
    const inbox = new ResearchInbox(ledger, task.runId, () =>
      originInput && latestStartedInputId && latestStartedInputId !== originInput ? task.title : undefined, task.kind === "work", taskInstructionDates(task));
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
          description: "progress 只记任务进展，finding 提交会影响结论或下一步的重要发现，decision 提交用户需要决定的问题。resolved 在实际核实答复已解除阻塞后确认 decisionIds。必做项缺证据时，用 incomplete 提交完整的部分结果和缺口，并结束本轮。普通完成或回应主会话的具体求证，直接回复已核实的事实；原记录不足就说缺什么，不重跑或编造。",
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
            controller.signal.throwIfAborted();
            inbox.report(key, input.kind, input.text);
            return { ...toolResult({ recorded: true, ...(input.kind === "decision" ? {decisionId:"tool:" + key} : {}) }), terminate: input.kind === "incomplete" };
          },
        });
        // A preceding turn may have received private material while this work was queued.
        if (task.kind === "research" && !researchJournalAllowed(task,ledger.all())) {
          throw new Error("资料会话的可用范围已变化，请重新选择执行会话。");
        }
        const webTools = role.disableWeb || !enabled("web") ? [] : (await createWebTools({ cancellableWeb: true, publicSourcesOnly: task.kind === "research" })).map(describeMiBoWebTool);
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
        const shared=toolsForBrief(task.runId,controller.signal,()=>checkMaterials(false),task.workerSettings);
        const worker = task.kind === "work" ? await openProjectWorker({
          store, projects, task, workCwd: host.base, file: workerFile(task),
          inbox, ledger, tools: [report, ...webTools, ...memoryTools], shared:shared.tools.filter(t=>!t.exposure||t.exposure==="direct"||t.exposure==="model-only"),control: controller,checkActive,
          getWorkRules: () => profiles.role().rules,
        }) : undefined;
        const local = !worker ? await materialTools({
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
        if (!worker && task.workspace) {
          checkMaterials(false);
          local.push(await projectResearchHistory(projects.get(task.projectId!)!, () => checkMaterials(false)));
        }
        const session = worker?.session ?? await openAgent({systemPrompt:[getAgentDeliveryRules("task"), mintbotResearchDelivery, profiles.sections()?.mibo_rules].filter(Boolean).join("\n\n"), file:workerFile(task), workerSettings:task.workerSettings,
          customTools:inbox.tools(researchTools.map(tool=>({...tool,execute:(...args:Parameters<typeof tool.execute>)=>{checkActive();return tool.execute(...args);}})), report,[...local, ...memoryTools,...shared.tools]),loading:await shared.prepare(),
          fork:task.parentRunId ? {parent:task.parentRunId,runId:task.runId} : undefined, inbox});
        watchMiBoUsage(session,headless?.usage,"worker",task.runId);
        try {
          controller.signal.throwIfAborted();
          inbox.attach(session);
          if (session.getActiveToolNames) ledger.noteLoadout(task.runId, session.getActiveToolNames(), worker?.mode() ?? "materials");
          if (task.agentId) session.sessionManager.appendCustomEntry("mintbot-run", task.runId);
          const input = task.followUp
            ? `当前任务要求：${task.instruction}\n用户追问：${task.followUp}`
            : task.instruction;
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
        inbox.dispose();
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
    assertCurrentWorker(task);
    const inherited = ledger.inheritedScope(task.runId);
    const preparedRole = task.preparedRole;
    const checks = ledger.verification(task.runId,expected);
    const workspace = task.workspace && {...task.workspace, permissionMode:effectiveWorkMode(store,task.workspace)};
    const next: MintBotTaskRun = {
      id:task.id, runId:randomUUID(), revision:task.revision+1, requestId, agentId:task.agentId ?? task.runId,
      kind:task.kind, state:"recorded", title:task.title, projectId:task.projectId, projectName:task.projectName,
      researchScope:task.researchScope, preparedRole, workspace, receivedDay:replace ? day : inherited.instruction === undefined ? task.receivedDay : inherited.day,
      instruction:replace ? text : inherited.instruction ?? task.instruction, instructionDays:replace ? undefined : inherited.instructionDays, followUp:replace ? undefined : text, followUpDay:replace ? undefined : day,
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
    | MainWorkTurn
    | {kind: "task"; event: MintBotMainEvent; authority: ReturnType<MintBotInputs["originalRequest"]>}
    | ScheduledTurn;

  // All delivery routes use the same tool factories. The address selects a journal,
  // not a role. The caller owns transport-specific receipts and session disposal.
  type SessionInput = {kind:"inbound";inspect?:(value:PluginSettings)=>void; actor:Actor; id:string; channel?:{job:ChannelJob;notice:ReturnType<typeof noticeTools>}};
  async function openConversation(actor:Actor,id:string,signal:AbortSignal,channel?:SessionInput["channel"]){
    return runConversation({kind:"inbound",actor,id,channel},undefined,signal,timeline.sequence());
  }
  type MainWork = MainTrigger | {kind:"follow-up"; item:FollowUpNotice};
  type MainReceipt = void | ScheduledExecutionResult | { waitingForReports: true };
  function runConversation(trigger:SessionInput,origin:undefined,signal:AbortSignal,cutoff:number):Promise<AgentSession>;
  function runConversation(trigger:MainWork,origin:Source|undefined,signal:AbortSignal,cutoff:number):Promise<MainReceipt>;
  async function runConversation(trigger:MainWork|SessionInput,origin:Source|undefined,signal:AbortSignal,cutoff:number):Promise<MainReceipt|AgentSession> {
    const event = trigger.kind === "task" ? trigger.event : undefined;
    const scheduled = trigger.kind === "schedule" ? trigger : undefined;
    const resume=trigger.kind==="resume"?trigger:undefined;

    const channelResume=resume?.authority.origin==="task";
    const target = scheduled?.task.sessionTarget;
    const inbound=trigger.kind==="inbound"?trigger:undefined;
    const channel=inbound?.channel?.job.notice;
    // Only claimed owner DMs reach this entry. Keep the destination and the
    // actual device identity separate from the user's authority.
    const ownerMessage=!!channel || (channelResume && inputs.ownerCommission(resume.claim.requestId));
    const directUser=trigger.kind==="user" || !!channel;
    const chat=directUser || resume?.authority.origin==="chat" || ownerMessage;
    const peer=inbound&&inbound.actor.sessionId!==generation?inbound.actor:undefined;
    const scheduledPeer=inbound?scheduledChat.peer(inbound.id):undefined;
    const cycle=host.cycle();
    const user = trigger.kind === "user" ? trigger.input : trigger.kind === "follow-up" || trigger.kind === "inbound" ? undefined : trigger.authority;
    // Only an actual accepted user message supplies the authority for tools. The event body stays evidence.
    const userText = user?.text ?? channel?.text ?? "";
    let steer: NativeSteer | undefined;
    const acceptedUserQuote = (quote:string) => (steer?.consumed ? steer.input.text : userText).includes(quote);
    const capturedSource = user?.source;
    const clientId = chat ? user?.clientId : undefined;
    const acceptedClient = user?.clientId??inbound?.actor.clientId;
    // Child sessions inherit the persisted commission, never a device inferred from presence.
    // Scheduled work keeps its own target-specific bindings.
    const delegatedOwner=!!peer&&!peer.scheduledOrigin&&inputs.ownerCommission(peer.requestId);
    const hasProjectSource=()=>ownerMessage||delegatedOwner||(!inbound?.actor.scheduledOrigin&&!!acceptedClient&&!!conversationRequestId&&
      inputs.ownsHistoryRequest(conversationRequestId,acceptedClient)&&canUseProjects(acceptedClient));
    const fromDevice=()=>chat||!!(peer&&!scheduledPeer&&hasProjectSource());
    // The same owner can pick up work from another management device.
    // An ordinary paired client retains its original per-client boundary.
    const ownsCommission=(id:string|undefined)=>{
      if(!id)return false;
      if(inputs.ownsHistoryRequest(id,acceptedClient))return true;
      if(!directUser||(!ownerMessage&&(!acceptedClient||!headless?.devices?.get(acceptedClient)?.access?.manage)))return false;
      const source=inputs.requestClient(id);
      return source ? headless?.devices?.get(source)?.access?.manage===true && canUseProjects(source) &&
        inputs.ownsHistoryRequest(id,source) : inputs.ownerCommission(id);
    };
    const connected = () => !acceptedClient || !headless?.devices || !!headless.devices.get(acceptedClient);
    if (!connected()) throw new Error("发起设备已解除配对。");
    const scheduledPrivateDelivery=()=>!!scheduled&&scheduled.task.kind==="agent"&&
      target?.kind==="mintbot"&&target.generation===generation&&target.requestId===scheduled.originalRequestId&&
      scheduledChat.currentCommission(scheduled.task,scheduled.run.signal)&&
      turn?.id===scheduled.run.id&&turn.controller.signal===signal&&
      !signal.aborted&&!scheduled.run.signal.aborted&&host.active()&&enabled("schedule")&&connected();
    const clientDevice = clientId ? headless?.devices?.get(clientId) ?? { id: clientId } : undefined;
    const receivedAt = new Date(resume ? Date.now() : user?.receivedAt ?? channel?.received ?? Date.now());
    const requestId = trigger.kind === "inbound" ? trigger.id : trigger.kind === "resume" ? trigger.claim.id : trigger.kind === "user" ? trigger.input.id : trigger.kind === "task" ? trigger.event.id : trigger.kind === "follow-up" ? trigger.item.notice.id : trigger.run.id;
    let pinFinal=false;
    let finalPinEdge:MintBotPinEdge|undefined;
    let finalChecklistEdge:MintBotPinEdge|undefined;
    let finalChecklist:string[]|undefined;
    const conversationRequestId = trigger.kind === "user" ? requestId : resume?.claim.requestId ?? inbound?.actor.requestId ?? scheduled?.originalRequestId;
    const workBoundary=channel||resume ? inputs.frontier().accepted : undefined;
    const mayRecordPersonalization=()=>channel?afterReset(channel.received):personalizationAllowsInput(profiles.interaction.resetState(),generation,
      trigger.kind==="user"?inputs.inputBoundary(requestId)?.position:undefined);
    const pendingPet=clientId?petTurns.get(requestId):undefined;
    if(pendingPet)petTurns.delete(requestId);
    const petCurrent=()=>pendingPet&&pendingPet.until>Date.now()&&(!pendingPet.callId||voicePetAllowed(pendingPet.clientId,pendingPet.callId,!!pendingPet.ticket.phone));
    const pet=pendingPet&&pendingPet.clientId===clientId&&petCurrent()?pendingPet.ticket:undefined;
    const reactionTarget = resume || inbound || (scheduled && scheduled.authority.origin !== "chat") ? undefined : conversationRequestId;
    const files = trigger.kind === "user" ? trigger.input.files : resume && chat ? inputs.mainWorkFiles(requestId) : [];
    // Keep a preface and its material distinct; never infer delegated authority from keywords.
    const pastedRequests = files.flatMap(file => file.pastedTextId ? [file.pastedTextId] : []);
    const text = userText.trim() ? userText : (await Promise.all(pastedRequests.map(id => pastedTextStore().readAll(id)))).join("\n\n");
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
      enabled("web")?createWebTools({cancellableWeb:true,publicSourcesOnly:true}):Promise.resolve([]),
    ]);
    const dispatched = new Map<string, MintBotTaskRun>();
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
    function isUserSessionTarget(task: MintBotTaskRun, explicit?:{runId?:string;userAuthorization?:string}) {
      return directUser && connected() && task.trackedSession && !!task.sessionId && !!task.projectId &&
        ((task.projectId === capturedSource?.projectId && task.sessionId === capturedSource?.sessionId) ||
          userControlRuns.has(task.runId) || task.requestId === requestId ||
          (lastSentRun?.runId === task.runId && lastSentRun.projectId === task.projectId && lastSentRun.sessionId === task.sessionId) ||
          // The model resolves the user's naming to a recorded run; the host checks
          // accepted source, ownership, current scope, and project/target admission.
          (explicit?.runId === task.runId && !!explicit.userAuthorization && acceptedUserQuote(explicit.userAuthorization) &&
            canUseProjects(acceptedClient) && enabled("project-work") && openRun(task.state) &&
            ownsCommission(task.requestId)));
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
    const selected = event ? undefined : selectReport(ledger, cutoff, replyToNotice);
    const reportSequence = selected?.sequence ?? null;
    const selectedTitle = current
      ? await targetSession(current).then(item => item.session.title).catch(() => undefined)
      : undefined;
    const userDay = localDay(receivedAt);
    const context = JSON.stringify({
      userLocalDate: userDay,
      projectId: capturedSource?.projectId, sessionId: capturedSource?.sessionId, sourceWindowAvailable: !!current, sessionTitle: selectedTitle,
      topic:topicContext,
    });

    function reviewDisposition(outcome: MintBotMainDisposition["outcome"]): MintBotMainDisposition {
      if (!event) throw new Error("当前没有待核对的任务回报。");
      signal.throwIfAborted();
      if (outcome !== "continued" && !ledger.mainEventCurrent(event.id)) throw new Error("原任务或通知范围已经变化。");
      if (outcome === "noted" && !event.dialogue && event.kind !== "finding") throw new Error("只有阶段发现可以静默记为已阅。");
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
        throw new Error("临时项目 Agent 在 MiBo 主机执行，不能在远程设备打开这个目录。查找、读取远程普通文件用 device_exec，传回聊天用 send_file；若用户指定已有项目会话，用 send_to_project_session。只有用户明确要求或同意新建普通会话时，才可用 create_project_session。");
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

    function pairedTarget(selection:{deviceId?:string;taskId?:string}) {
      const devices=headless?.devices;
      if (!devices || !fromDevice() || (!acceptedClient&&!ownerMessage&&!delegatedOwner)) throw new Error("本轮没有设备执行来源。");
      const runs=ledger.all();
      const quoted=trigger.kind==="user"?trigger.input.quote?.originalRequestId:undefined;
      const refs=activeTopicId ? topicReferences(activeTopicId) : [];
      const tasks=new Set(refs.flatMap(r=>r.kind==="task"?[r.ref]:[]));
      const related=latestTaskRuns(runs).filter(t=>tasks.has(t.id)||t.requestId===requestId||!!quoted&&t.requestId===quoted);
      for (const run of runs) if (userControlRuns.has(run.runId) && !related.includes(run)) related.push(run);
      const requestIds=[conversationRequestId??requestId,...(quoted?[quoted]:[]),...refs.flatMap(r=>r.kind==="request"?[r.ref]:[])];
      return resolveDevice({devices,clientId:acceptedClient,sourceProject:sourceId,history:runs,related,requestIds,prior:(ids,taskIds)=>inputs.executionBindings(ids,taskIds)},selection);
    }

    const mayOperateDevice=hasProjectSource();
    const {runCommand,readDeviceText}=device;
    const visibleHistoryTool = await timeline.tool(requestId,event ? Date.now() : receivedAt.getTime(),cutoff, hasEvidence => localReadDetails(undefined,hasEvidence));
    const dialogueActor:Actor=inbound?.actor??{sessionId:generation,clientId:acceptedClient,scheduledOrigin:!!scheduled||undefined,requestId:conversationRequestId??event?.requestId??requestId,settings:roomSettings()};
    const acceptsDialogs=!!inbound||!!resume||trigger.kind==="user"||scheduledPrivateDelivery()||!!(event&&user);
    const checkLive=()=>{
      signal.throwIfAborted();
      if((scheduledPeer&&!scheduledChat.currentCommission(scheduledPeer.task,scheduledPeer.signal))||
         (scheduled&&!scheduledChat.currentCommission(scheduled.task,scheduled.run.signal)))throw Error("定时委托已失效。");
      if(!host.active()||quitting||host.cycle()!==cycle||!connected()||(peer?!dialogues.ownsRun(peer.sessionId,requestId):turn?.id!==requestId))
        throw Error("当前会话已失效。");
    };
    const privateGuard=()=>{
      if(!acceptsDialogs||(scheduled&&!scheduledPrivateDelivery()))throw Error("此操作需要私人会话。");
      checkLive();
    };
    // A scheduled turn must never silently acquire a replacement channel identity.
    const originalBindings=resume ? resume.claim.bindings : scheduled ? (target?.kind==="mintbot"?target.ownerBindings:undefined)
      :scheduledPeer?scheduledPeer.bindings:inbound?.actor.scheduledOrigin?undefined:headless?.channels?.ownerBindings();
    await packages.ready;
    const canManage = () => host.active() && !signal.aborted && (ownerMessage ||
      !!clientId && headless?.devices?.get(clientId)?.access?.manage === true);
    const checkManagement=()=>{
      privateGuard();
      if(headless&&!canManage())throw Error("需要本人管理权限。");
    };
    const catalog=conversationTools({
      packages,
      actor:dialogueActor,runId:requestId,dialogues,plans:roomPlans,papers,todos,notify,notifyPapers,enabled,readFile:readPrivateFile,
      check:privateGuard,checkTodo:checkLive,
      checkCli(){
        privateGuard();
        if(acceptedClient&&headless?.devices&&!headless.devices.get(acceptedClient)?.access?.manage)
          throw Error("主机命令需要来自管理设备或已绑定本人的委托。");
      },
      async librarySnapshot(name,bytes,_call,guard){
        guard()
        const sha256=createHash("sha256").update(bytes).digest("hex");
        const id=deliveryId("library-snapshot",JSON.stringify([name,sha256]));
        const existing=deliveredFiles.get(id);
        if(existing&&(existing.owner!==id||existing.sha256!==sha256||existing.name!==name))throw Error("资料库快照不匹配。");
        const receipt=existing??await deliveredFiles.receive({id,owner:id,name},(async function*(){yield bytes})(),signal,{sha256,size:bytes.length});
        guard();
        return inputs.registerFile(receipt,undefined,true);
      },
      async saveAttachment(name,body,guard){
        privateGuard();
        const sha256=createHash("sha256").update(body).digest("hex");
        const key=deliveryId(requestId,sha256);
        if(!name||name.startsWith(".")||path.basename(name)!==name||name.includes("\\"))throw Error("无效的附件名称。");
        if(Buffer.isBuffer(body)){
          const receipt=await deliveredFiles.receive({id:deliveryId(requestId,name+"/"+sha256),name,owner:requestId},(async function*(){yield body})(),signal,{size:body.length,sha256})
          privateGuard()
          guard?.();
          const fileId=inputs.registerFile(receipt,undefined,true)
          return {fileId,sha256,size:receipt.size}
        }
        const {root,relative}=reportLocation("Exports/"+key,name);
        const saved=saveDelivery(inputs,requestId,1,root,relative,"create",body,true);
        if(inputs.privateChatDigest(saved.id)!==sha256)throw Error("导出文件已变化，未取得有效回执。");
        return {fileId:saved.id,path:saved.path,sha256,size:Buffer.byteLength(body)};
      },
      manage:checkManagement,
      async setExtension(id,active){
        if(!headless?.setExtension)throw Error("此主机没有已授权的扩展设置入口。");
        return headless.setExtension(id,active,checkManagement);
      },
      profile:()=>({name:profile().name,settings:roomSettings()}),
      async models(){
        return (await currentBotModels()).models.map(model=>({provider:model.provider,id:model.id,thinking:supportedThinkingLevelsOfSpec(model)??["off"]}));
      },
      latestWork(){
        const titles=new Map<string,string>();
        for(const task of ledger.all())if(task.kind==="dialogue"&&task.sessionId)titles.set(task.sessionId,task.title);
        return titles;
      },
      async resolveSettings(requested){
        const model=await resolveMintBotModel(store,requested.model);
        if(!model)throw Error("没有可用模型。");
        return {model:{provider:model.provider,id:model.id},thinking:resolveThinkingLevel(requested.thinking??"low",supportedThinkingLevelsOfSpec(model))};
      },
      checkNotes(){
        checkLive();
        if(!inbound && !resume && trigger.kind!=="user" && !(scheduled && scheduled.task.kind==="agent" && target?.kind==="mintbot"))
          throw new Error("此回报没有访问笔记的授权。");
      }
    },headless?.modules);
    const dialogueTasks = createDialogueTaskTools(defineTool,{
      generation,requestId,deliveryId,ledger,latest,observe,privateGuard,
      actor:dialogueActor,
      get originId(){return event?.id??(steer?.consumed?steer.input.id:dialogueActor.requestId);},
      foreground: (trigger.kind==="user"&&trigger.input.relayDelivery!=="voice" || channel || resume) ? ()=>{
        checkLive();
        if(turn)turn.trackingWork=true;
        const original=steer?.consumed?steer.input.id:resume?.claim.requestId??requestId;
        const through=steer?.consumed||workBoundary===undefined?inputs.inputBoundary(original)?.position:workBoundary;
        return {requestId:original,bindings:originalBindings,through:through??inputs.frontier().accepted};
      } : undefined,
      linkCreated:peer ? undefined : linkTopicTask,
    });
    const taskReader=createTaskReader(defineTool,{
      generation,requestId,signal,cutoff,inputs,ledger,activity,event,user:!!user,seen,observe,
    });
    const coreTools: ToolDefinition[] = [
      ...catalog.tools,
      ...(headless?.fileLinks?[fileLinksTool(headless.fileLinks,generation,readPrivateFile,privateGuard,signal)]:[]),
      dialogueTasks.create,
      officeWorkbookTool({inputs,store:deliveredFiles,owner:requestId,files,signal,notify,
        ownerUpload:id=>ownerMessage||clientId&&headless?.devices?.get(clientId)?.access?.manage?headless?.channels?.ownerFile(id,generation):undefined,
        ownsWorkbook:id=>(inputs.currentDelivery(id)||inputs.ownerCommission(id))&&ownsCommission(id),
        guard:()=>{
        if(!chat || !host.active() || !connected() || !inputs.executingChat(requestId)) throw new Error("当前请求没有工作簿操作权限");
      }}),
      ...(runCommand ? [createDeviceTool(defineTool,{
        runCommand,readDeviceText,signal,devices:headless?.devices,pairedTarget,
        projectEnabled:()=>enabled("project-work"),
        checkSource(){
          if(!mayOperateDevice||!fromDevice())throw Error("本轮没有设备执行来源。");
        },
        checkAccess(){
            checkLive();
            if(!fromDevice() || !canUseProjects(acceptedClient) || (!peer&&!inputs.executingChat(requestId)))
              throw new Error("当前请求未获设备操作权限。");
            if ([initialWriteMode,initialDefaultMode,workMode(store,sourceSession),workMode(store)].includes("readonly"))
              throw new Error("当前只读模式不能执行命令。");
        },
        bindTarget(deviceId,taskId){if(!peer)inputs.bindExecutionDevice(requestId,deviceId,taskId);},
      })]:[]),
      defineTool({
        name:"send_file",label:"发送文件",
        description:"按原名向当前聊天发送文件。平台私聊可用已保存的主机附件路径，发送占用本条来信的回复机会。平台投递以实际受理状态为准。",
        parameters:{type:"object",properties:{fileId:{description:"MiBo 私有文件 ID",type:"string"},taskId:{description:"远程项目的普通会话接单回执 ID，搭配项目内 path",type:"string"},project:{description:"主机登记项目，搭配项目内 path",type:"string"},path:{description:"已保存的主机路径，或相对项目、location 的文件路径",type:"string"},deviceId:{description:"location 所在的配对设备",type:"string"},location:{description:"配对电脑的 desktop、downloads、documents 或获准资料目录",type:"string"}},additionalProperties:false},
        async execute(callId,raw,toolSignal) {
          const operation=toolSignal?AbortSignal.any([signal,toolSignal]):signal;
          operation.throwIfAborted();
          const args=z.object({fileId:z.uuid().optional(),taskId:z.string().min(1).optional(),project:z.string().min(1).optional(),path:z.string().min(1).max(1024).optional(),
            deviceId:z.uuid().optional(),location:z.string().min(1).max(2048).optional()}).strict().parse(raw);
          const route=inbound?.channel?.notice;
          const sendReceipt=async(receipt:MiBoFileReceipt)=>{
            privateGuard();
            if(!route||receipt.size>channelFileMaxBytes)throw Error("当前平台无法直接发送此文件，可改用文件链接。");
            const bytes=await readFile(receipt.path,{signal:operation});
            operation.throwIfAborted();
            privateGuard();
            if(bytes.length!==receipt.size||createHash("sha256").update(bytes).digest("hex")!==receipt.sha256)
              throw Error("文件回执与内容不符。");
            return toolResult(await route.file({name:channelFileName(receipt.name),bytes}));
          };
          if(route&&!args.location&&!args.deviceId&&!args.taskId&&!args.project&&
              (!args.fileId||inputs.privateChatDigest(args.fileId)||headless?.channels?.ownerFile(args.fileId,generation))){
            privateGuard();
            const file=await readPrivateFile(args,operation);
            privateGuard();
            return toolResult(await route.file(file));
          }
          if((inbound&&!channel)||channelResume)throw Error("没有绑定真人消息的交付目标，文件保留在主机。");
          if(args.location!==undefined||args.deviceId!==undefined) {
            if(args.fileId||args.project||args.taskId||!args.path||!args.location)throw new Error("设备附件请提供 location、相对 path 和可选 deviceId；不要混用项目、任务或 fileId。");
            const guard=()=>{
              operation.throwIfAborted();
              if(!chat||!mayOperateDevice||!host.active()||!connected()||!canUseProjects(acceptedClient)||!inputs.executingChat(requestId))
                throw new Error("当前请求未获设备文件交付权限。");
            };
            guard();
            const target=pairedTarget({deviceId:args.deviceId});
            if(!device.exportOrdinaryFile)throw new Error("当前连接未提供设备文件传回。");
            const file=ordinaryExportPathInput.parse({location:args.location,relative:args.path});
            const id=deliveryId(requestId,"device-files/"+callId);
            const receipt=await device.exportOrdinaryFile(target.id,file,id,requestId,operation);
            guard();
            if(!headless?.devices?.get(target.id)||receipt.id!==id||receipt.owner!==requestId)throw new Error("文件回执不属于本次请求。");
            if(route)return sendReceipt(receipt);
            const publishedId=inputs.registerFile(receipt);
            notify();
            return toolResult({id:publishedId,name:receipt.name,size:receipt.size,sha256:receipt.sha256,stored:true});
          }
          const incoming=args.fileId&&chat?headless?.channels?.ownerFile(args.fileId,generation):undefined;
          if(incoming){
            privateGuard();
            const archived=await deliveredFiles.receive({id:deliveryId(requestId,callId),owner:requestId,name:incoming.name},
              (async function*(){yield incoming.bytes})(),operation);
            privateGuard();
            const id=inputs.registerFile(archived,undefined,true);
            notify();
            return toolResult({id,name:archived.name,size:archived.size,sha256:archived.sha256,stored:true});
          }
          const priorFile=args.fileId?inputs.deliveredFile(args.fileId):undefined;
          const privateDigest = args.fileId ? inputs.privateChatDigest(args.fileId) : undefined;
          const ownScheduledFile=!!scheduled&&!!privateDigest&&priorFile?.owner===requestId;
          const authorized = () => !operation.aborted&&host.active()&&connected()&&
            (ownScheduledFile?scheduledPrivateDelivery():!!privateDigest || (canUseProjects(acceptedClient) && enabled("project-read")));
          if(!authorized()) throw new Error("此设备未获项目文件访问权限。");
          if(!args.fileId&&(!args.path||(!args.taskId&&!args.project))) throw new Error("请指定已授权项目/任务与相对路径，或先前保存文件的ID。");
          const task=args.taskId?latest(args.taskId):undefined;
          if(args.taskId&&!task) throw new Error("当前对话没有该任务。");
          if(task) assertEventTask(task);
          const projectId=task?.projectId??args.project;
          if(!projectId&&!args.fileId)throw new Error("该任务没有项目文件范围，请提供先前保存文件的 fileId。");
          if(task&&args.project&&args.project!==task.projectId) throw new Error("文件项目与任务不匹配。");
          // A stable tool operation gives retries the same host receipt; no second card.
          const id=deliveryId(requestId,callId);
          let receipt:MiBoFileReceipt;
          if(args.fileId) {
            const prior=priorFile;
            const priorTask=prior&&ledger.all().find(row=>row.runId===prior.owner);
            if(!prior||(!privateDigest&&!ownScheduledFile&&!inputs.currentDelivery(prior.owner)&&!priorTask&&!ledger.hasPublishedMainEvent(prior.owner))) throw new Error("文件不属于当前对话。");
            if(priorTask) assertEventTask(priorTask);
            const archived=deliveredFiles.get(args.fileId);
            if(archived){
              if(archived.owner!==prior.owner || (privateDigest && privateDigest!==archived.sha256)) throw new Error("文件回执归属不符。");
              operation.throwIfAborted();
              if(privateDigest&&!inputs.currentDelivery(prior.owner)&&!ownScheduledFile&&chat){
                const f=await readPrivateFile({fileId:args.fileId},operation);
                const copy=await deliveredFiles.receive({id,owner:requestId,name:f.name},(async function*(){yield f.bytes})(),operation);
                privateGuard();
                const publishedId=inputs.registerFile(copy,args.fileId);
                notify();
                return toolResult({id:publishedId,name:copy.name,size:copy.size,sha256:copy.sha256,stored:true});
              }
              if(route)return sendReceipt(archived);
              inputs.attachArchivedFile(requestId,archived);
              if(ownScheduledFile&&scheduled?.task.notification!=="none")importantScheduleUpdate=true;
              notify();
              return toolResult({id:archived.id,name:archived.name,size:archived.size,sha256:archived.sha256,stored:true});
            }
            receipt=await archiveSavedFile(prior,requestId,id,privateDigest,operation);
          } else if(splitMiBoProject(projectId!)) {
            if(!task) throw new Error("发送远程项目文件，请使用本对话在目标项目发起的会话接单回执中的 taskId，另附项目内相对路径。");
            if(!device.exportFile) throw new Error("当前连接未提供远程项目文件回传。");
            receipt=await device.exportFile(task,args.path!,id,requestId,operation);
          } else {
            assertEventTarget(projectId!);
            const project=projects.get(projectId!);
            if(!project?.exists) throw new Error("项目不存在或未授权。");
            const source=await openMiBoFile(bindProjectDirectory(project.path),args.path!);
            try {receipt=await deliveredFiles.receive({id,owner:requestId,name:path.basename(args.path!)},source.handle.createReadStream({autoClose:false,signal:operation}),operation,{size:source.size});}
            finally {await source.handle.close();}
          }
          operation.throwIfAborted();
          if(!authorized() || (privateDigest && receipt.sha256!==privateDigest)) throw new Error("文件内容或发起设备授权已变化。");
          if(route)return sendReceipt(receipt);
          const publishedId=inputs.registerFile(receipt,args.fileId);
          if(ownScheduledFile&&scheduled?.task.notification!=="none")importantScheduleUpdate=true;
          notify();
          return toolResult({id:publishedId,name:receipt.name,size:receipt.size,sha256:receipt.sha256,stored:true});
        },
      }),
      ...createPinTools(defineTool,{
        inputs,timeline,generation,notify,setChatPin,finalOnly:!!event&&!user,
        guard(){signal.throwIfAborted();if(!host.active()||!connected())throw new Error("对话或连接已失效。");},
        stageChecklist(items,edge){finalChecklist=items;finalChecklistEdge=edge;},
        stagePin(pinned,edge){pinFinal=pinned;finalPinEdge=pinned?edge:undefined;},
      }),
      visibleHistoryTool,
      await createMintBotEnvironmentTool({user:text,background:!chat,signal,defaultProjectDir:()=>store.getSettings().defaultProjectDir,projects:()=>projects.list(),
        project:async id => bindRegisteredWorkProject(projects.list(), id),noteLocalEvidence:localReadDetails }),
      // A verified private schedule can create an attachment, not grant project/device writes.
      await createBotFileTool({
        owner:requestId,inputs,mode:chat?"foreground":inbound||channelResume?"private":scheduledPrivateDelivery()?"scheduled":"blocked",
        project: projectTarget,
        pairedHost:!!headless?.devices && (!!inbound || !!resume || trigger.kind==="user"),
        pairedHostDescription:!!headless?.devices&&scheduledPrivateDelivery(),
        writable:(project,target,privateDelivery)=>{
          if(!chat&&(inbound||channelResume)){privateGuard();if(!privateDelivery)throw Error("仅可写入本会话的私有附件。");}
          if(!connected() || (!privateDelivery && !canUseProjects(acceptedClient))) throw new Error("此设备没有目标文件的写入权限。");
          if(scheduled&&(!privateDelivery||!scheduledPrivateDelivery()))throw new Error("定时回合没有有效的私有文件交付授权。");
          checkForegroundWrite(project,target);
        },
      }),
      ...createMintBotHistoryTools(defineTool, projects, (_source,id,hasEvidence) => localReadDetails(id,hasEvidence), receivedAt, {
        source: () => activeSource(origin),
        status: (id,projectId) => projects.get(projectId)?.exists ? projectSessionStatus(agents.getBusyState(id)) : undefined,
        directory: async (...args) => {
          if (event) throw new Error("本轮任务回报不可查询会话目录。");
          return sessionDirectory(...args);
        },
        async conversation(raw, readSignal) {
          const guard=()=>{
            signal.throwIfAborted();readSignal?.throwIfAborted();
            if(!connected()||!host.active())throw new Error("会话或连接已失效。");
            if(chat)return;
            if(!scheduled||!scheduledPrivateDelivery())throw new Error("当前回合未获读取会话原文的授权。");
            const livePlan=schedules?.read(scheduled.task.id,generation,0,"status")?.task;
            if(livePlan?.state!=="active"||livePlan.revision!==scheduled.task.revision||
              !inputs.ownsHistoryRequest(scheduled.originalRequestId,acceptedClient)||
              schedules?.originRequest(livePlan.id,generation)!==scheduled.originalRequestId||
              schedules?.readRun(livePlan.id,scheduled.run.id,generation)?.state!=="running")
              throw new Error("定时执行或原始授权已变化。");
          };
          const readAt=scheduled?Date.now():receivedAt.getTime();
          guard();
          const a=z.object({action:z.literal("read_conversation"),kind:z.enum(["main","worker","schedule"]),taskId:z.uuid().optional(),runId:z.uuid().optional(),
            turnRef:z.string().min(1).max(8192).optional(),turns:z.string().max(80).optional(),
            evidence:z.boolean().default(false),pageRef:z.string().max(64).optional(),charOffset:z.number().int().nonnegative().default(0),maxChars:z.number().int().positive().default(Number.MAX_SAFE_INTEGER)}).strict().parse(raw);
          const proof=(result:RecordedToolEvidence)=>result.toolName==="project_session_read"
            ? recordedProjectEvidence(result.details,generation) : undefined;
          const localProjectCurrent=(projectId:string,workspaceId:string)=>{
            if(!canUseProjects(acceptedClient)||!enabled("project-read"))return false;
            const project=projects.get(projectId);
            if(!project?.exists)return false;
            try{return bindProjectDirectory(project.path).directoryId===workspaceId;}catch{return false;}
          };
          async function evidencePolicy(entries:Awaited<ReturnType<typeof readOwnedTranscriptJournal>>) {
            const approved=new Set<string>();
            const candidates=new Map<string,{projectId:string;workspaceId:string}>();
            if(a.evidence&&canUseProjects(acceptedClient)&&enabled("project-read")){
              for(const entry of entries){
                if(entry.type!=="message"||entry.message.role!=="toolResult")continue;
                const ref=proof(entry.message);
                if(ref&&splitMiBoProject(ref.projectId))candidates.set(JSON.stringify(ref),ref);
              }
            }
            await Promise.all([...candidates].map(async ([key,ref])=>{
              guard();
              const peer=splitMiBoProject(ref.projectId)!;
              const current=()=>!!headless?.devices?.get(peer.deviceId)?.executionOnline&&canUseProjects(acceptedClient)&&enabled("project-read");
              if(!current())return;
              try{
                const page=await device.projectHistory.read({action:"list_sessions",project:ref.projectId,limit:1},readSignal??signal);
                guard();
                if(current()&&"sessions" in page&&page.projectId===ref.projectId&&page.workspaceId===ref.workspaceId)approved.add(key);
              }catch{guard();}
            }));
            guard();
            return (result:RecordedToolEvidence)=>{
              if(publicTranscriptEvidence(result))return true;
              const ref=proof(result);
              if(!ref||!canUseProjects(acceptedClient)||!enabled("project-read"))return false;
              const peer=splitMiBoProject(ref.projectId);
              return peer ? approved.has(JSON.stringify(ref)) && !!headless?.devices?.get(peer.deviceId)?.executionOnline
                : localProjectCurrent(ref.projectId,ref.workspaceId);
            };
          }
          if(a.kind==="main"){
            if(!a.turnRef||a.taskId||a.runId||a.turns)throw new Error("请用主对话历史中的专属 ref 指定消息。");
            const selected=await timeline.conversationLine(resume?.claim.requestId??scheduled?.originalRequestId??requestId,
              readAt,cutoff,a.turnRef,acceptedClient,!!scheduled||!!resume,ownsCommission);
            let messages:TranscriptMessage[]=selected.messages;
            let priorOnly=false;
            if(selected.input){
              const entries=existsSync(sessionFile)?await readOwnedTranscriptJournal(sessionFile,readSignal):[];
              let request:string|undefined, background:string|undefined, reviewing:string|undefined, channel=false;
              let found=false;
              const scoped=entries.filter(entry=>{
                channel=inChannelTurn(entry,channel);
                background=backgroundOwner(entry,background);
                reviewing=eventOwner(entry,reviewing);
                const input=steeredInputId(entry)??resumedInputId(entry);
                if(input)request=input;
                else if(entry.type==="custom"&&entry.customType==="mintbot-input"&&typeof entry.data==="string")request=entry.data;
                else if(entry.type==="custom"&&entry.customType==="mintbot-input-end")request=undefined;
                if(background||reviewing||channel)request=undefined;
                if(request!==selected.input||!(Date.parse(entry.timestamp)<=readAt))return false;
                if(entry.type==="message"&&entry.message.role==="assistant")found=true;return true;
              });
              if(found){
                const allow=await evidencePolicy(scoped);
                if(!ownsCommission(selected.input))throw new Error("会话原文的读取授权已变化。");
                const live=journalTranscriptTurns(scoped,a.evidence,undefined,allow).flatMap(t=>t.messages).filter(m=>m.role!=="user");
                const user=selected.messages.find(m=>m.role==="user");
                messages=user?[user,...live]:live;
              }
              priorOnly=!found;
            }
            guard();
            const page=sessionTranscriptText("MiBo · 主对话",[{messages}],1,1,a.charOffset,a.maxChars,JSON.stringify([generation,a.turnRef]),a.pageRef);
            return {content:[{type:"text",text:page.plainText
              +(priorOnly?"\n\n（活动记录中找不到该轮，当前只显示已发布正文。）":"")
              +(page.nextCharOffset!==null?"\n\n续读：charOffset="+page.nextCharOffset+"；pageRef="+page.pageRef:"")}],details:localReadDetails(undefined,true)};
          }
          if(!a.taskId||!a.runId||a.turnRef)throw new Error("请指定计划或任务 ID 与执行 ID。");
          let body:TranscriptTurn[], projectId:string|undefined;
          if(a.kind==="worker"){
            const rows=ledger.all();
            const run=rows.find(row=>row.id===a.taskId&&row.runId===a.runId);
            if(!run||!ownedTask(run)||!ownsCommission(run.requestId)||
              (run.projectId&&(!canUseProjects(acceptedClient)||!projects.get(run.projectId)?.exists))||
              (run.kind==="research"&&!researchJournalAllowed(run,rows)))throw new Error("找不到获准读取的任务执行。");
            projectId=run.projectId;
            const file=workerFile(run);
            if(!existsSync(file))throw new Error("该任务尚无可读的执行记录。");
            const entries=await readOwnedTranscriptJournal(file,readSignal);
            const picked=runEntries(entries,"mintbot-run",a.runId);
            if(!picked.length)throw new Error("该执行不在当前有效会话分支，或尚无可读消息。");
            const allow=await evidencePolicy(picked);
            if(!ownsCommission(run.requestId)||
              (projectId&&(!canUseProjects(acceptedClient)||!projects.get(projectId)?.exists||
                (run.workspace&&!localProjectCurrent(projectId,run.workspace.directoryId))))||
              (run.kind==="research"&&!researchJournalAllowed(run,ledger.all())))throw new Error("任务所属的读取授权已变化。");
            body=journalTranscriptTurns(picked,a.evidence,run.followUp
              ? run.instruction+"\n\n"+run.followUp : run.instruction,allow);
          }else{
            const permitted=schedules?.originRequest(a.taskId,generation);
            const run=schedules?.readRun(a.taskId,a.runId,generation);
            if(!enabled("schedule")||!permitted||!ownsCommission(permitted)||!run)
              throw new Error("找不到获准读取的计划执行。");
            let active:string|undefined;
            const entries=existsSync(sessionFile)?await readOwnedTranscriptJournal(sessionFile,readSignal):[];
            const picked=entries.filter(entry=>{
              active=backgroundOwner(entry,active);
              return active===a.runId;
            });
            const allow=await evidencePolicy(picked);
            if(!enabled("schedule")||schedules?.originRequest(a.taskId,generation)!==permitted||
              !ownsCommission(permitted)||!schedules?.readRun(a.taskId,a.runId,generation))
              throw new Error("计划执行的读取授权已变化。");
            body=journalTranscriptTurns(picked,a.evidence,undefined,allow);
            const instruction=picked.map(entry=>scheduledTranscriptRequest(entry,a.taskId!,a.runId!)).find(Boolean);
            const reminder=entries.map(readMintBotFixedReminder).find(row=>row?.runId===a.runId);
            if(!body.length&&(instruction||reminder||run.result))body=[{messages:reminder||run.result?[{role:"notice",text:reminder?.text??run.result??""}]:[]}];
            if(instruction&&body.length){
              body[0]!.messages.unshift(
                ...(instruction.original&&instruction.original!==instruction.instructions?[{role:"user" as const,text:instruction.original}]:[]),
                ...(instruction.instructions?[{role:"plan" as const,text:instruction.instructions}]:[]),
              );
            }else if(body.length&&!reminder){
              body[0]!.messages.unshift({role:"notice",text:"这一轮未留存可单独核对的计划原文，以下只显示实际留存的消息。"});
            }
            if(!body.length)throw new Error("该计划尚无可读的文字记录。");
          }
          guard();
          const [from,to]=selectedRange(a.turns??"from:1",body.length);
          const page=sessionTranscriptText(a.kind==="worker"?"MiBo · 任务执行":"MiBo · 计划执行",body.slice(from-1,to),from,body.length,a.charOffset,a.maxChars,JSON.stringify([generation,a.kind,a.taskId,a.runId]),a.pageRef);
          const more=page.nextCharOffset===null?"":"\n\n续读：charOffset="+page.nextCharOffset+"；turns="+from+"-"+to+"；pageRef="+page.pageRef;
          return {content:[{type:"text",text:page.plainText+more}],details:localReadDetails(projectId,!!body.length)};
        },
        async recent(sessionId) {
          const target = await targetSession(origin, sessionId);
          const messages = await getSessionMessages(target.sessionId, target.project.path);
          if (!activeSource(target.current)) throw new Error("来源项目窗口已关闭或切换。");
          return {
            status: projectSessionStatus(agents.getBusyState(target.sessionId)),
            messages: messages.filter(entry => entry.type !== "toolResult").map(entry => ({
              role: entry.type,
              text: messageText((entry.message as { content?: unknown }).content),
            })),
          };
        },
      }, device.projectHistory),
      taskReader.tool,
    ];
    const topicTool = createTopicTool(defineTool,{
      activity,timeline,inputs,ledger,event,requestId,conversationRequestId,signal,cutoff,receivedAt,notify,
      active:()=>activeTopicId,select:id=>{activeTopicId=id;},
    });
    const projectTools:ToolDefinition[]=[];
    if(device.projectControls)projectTools.push(projectControls(device.projectControls,write=>{
      privateGuard();
      if(!hasProjectSource()||!canUseProjects(acceptedClient)||!enabled(write?"project-work":"project-read"))
        throw Error("此项目能力未授权或已停用");
      if(write&&(!directUser||initialWriteMode==="readonly"||workMode(store,sourceSession)==="readonly"))
        throw Error("修改项目设置需要有写入权限的本人委托");
    },signal));
    const deliverySchema = z.enum(["final", "quiet"]).optional();
    const deliveryParameter = {type:"string",enum:deliverySchema.unwrap().options,
      description:"final 只在完成时汇报，quiet 仅保留记录供用户查询。"};
    const projectParameter = {type:"string",description:"目标设备的完整项目 ID。未指定时使用已有来源项目。"};
    function requireOrdinaryRequest(action: ScheduledSessionOperation["action"], projectId:string, sessionId?:string) {
      if (chat && connected()) return;
      if (scheduled) {
        const target=scheduled.task.sessionTarget;
        const grant=target?.kind === "mintbot" && target.generation === generation && target.requestId === scheduled.originalRequestId
          ? target.sessionOperations?.find(scope => scope.action === action && scope.projectId === projectId && scope.sessionId === sessionId)
          : undefined;
        if (!grant?.workspaceId) throw new Error("这项定时计划未绑定该普通会话操作和目标。");
        if (!connected() || !canUseProjects(acceptedClient) || !enabled("project-work")) throw new Error("发起设备未获项目操作权限。");
        return grant.workspaceId;
      }
      // The source run bounds the project/session. Creation separately checks the original
      // user evidence below; neither generated report text nor a verb grants authority.
      if (!event || !user) throw new Error("任务回报缺少原始用户请求。");
      const workspace = assertEventTarget(projectId,sessionId);
      if (sessionId && !sourceRuns.some(run => run.trackedSession && run.projectId === projectId && run.sessionId === sessionId))
        throw new Error("回报仅可接续原任务绑定的普通开发会话。");
      return workspace;
    }
    function projectForSession(projectId?:string) {
      const id=projectId ?? sourceId;
      if (!id) throw new Error("请通过 project_session_read 选择目标项目。");
      return id;
    }
    async function postToOrdinary(projectId:string, sessionId:string, instruction:string, callId:string,
      options: {workspaceId?:string;title?:string; mode?:"steer"|"followUp"; delivery?:z.infer<typeof deliverySchema>; continuation?:{taskId:string;runId:string}} = {}) {
      const workspaceId=options.workspaceId ?? assertEventTarget(projectId,sessionId);
      const receipt = await projectSessions.send({
        projectId,...(workspaceId ? {workspaceId} : {}),sessionId,instruction,title:options.title,requestId,
        operationId:localSessionOperationId(requestId,callId,"send"),
        ...(options.mode==="steer" ? {mode:options.mode} : {}),
        ...(options.continuation ? {continuation:options.continuation} : {}),
        finalOnly:options.delivery==="final",...(options.delivery==="quiet" ? {muted:true} : {}),
      },signal);
      taskChanged = true;
      const recorded=latest(receipt.taskId);
      if (recorded) {
        observe(recorded);
        if (directUser && splitMiBoProject(projectId) && recorded.projectId === projectId && recorded.sessionId === sessionId &&
            recorded.requestId === requestId && receipt.projectId === projectId && receipt.sessionId === sessionId)
          inputs.recordRemoteSubmission(requestId, recorded.runId, projectId, sessionId);
      }
      linkTopicTask(receipt.taskId);
      return receipt;
    }
    projectTools.push(defineTool({
      name:"create_project_session",label:"创建普通项目会话",
      description:"在指定项目新建普通开发会话，写入客户端项目历史。创建与首条消息提交分别返回结果。",
      parameters:{type:"object",additionalProperties:false,properties:{projectId:projectParameter,title:{type:"string"},
        instruction:{type:"string",description:"可选首条消息，省略时仅创建空会话"},delivery:deliveryParameter,
        userAuthorization:{type:"string",description:"直接用户回合中，逐字引用本条用户消息中明确要求或同意新建普通开发会话的部分；不可引用助手、历史、普通附件或工具回执。粘贴文本附有用户说明时引用该说明，不用附件内容替代授权。"}}},
      async execute(callId,raw) {
        const args = z.object({projectId:z.string().trim().min(1).optional(),title:z.string().trim().optional(),
          instruction:z.string().min(1).refine(value=>!!value.trim()).optional(),
          delivery:deliverySchema,userAuthorization:z.string().trim().min(1).optional()}).strict().parse(raw);
        const projectId = projectForSession(args.projectId);
        const workspaceId=requireOrdinaryRequest(args.instruction ? "create_and_send" : "create",projectId) ?? assertEventTarget(projectId);
        // Bind the model’s authorization evidence to the accepted user input, not reply quotes or tool output.
        if (!scheduled && (!args.userAuthorization || !acceptedUserQuote(args.userAuthorization)))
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
      description:"向指定的已有开发会话发送 instruction，适合代发用户原话或继续项目工作。根据用户意图选择 mode。会话空闲时直接发送，接收或排队回执不代表执行完成。",
      parameters:{type:"object",additionalProperties:false,properties:{projectId:projectParameter,sessionId:{type:"string"},
        instruction:{type:"string"},mode:{type:"string",enum:["followUp","steer"],
          description:"followUp（默认）等当前工作结束后继续。steer 在当前执行的下一个可接收点补充或修正要求，不会中止正在执行的工具或代替用户确认。"},
        delivery:deliveryParameter},required:["sessionId","instruction"]},
      async execute(callId,raw) {
        const args=z.object({projectId:z.string().trim().min(1).optional(),sessionId:z.string().trim().min(1).max(256),
          instruction:z.string().min(1).refine(text=>!!text.trim()),
          mode:z.enum(["followUp","steer"]).optional(),delivery:deliverySchema}).strict().parse(raw);
        const projectId=projectForSession(args.projectId);
        const workspaceId=requireOrdinaryRequest("send",projectId,args.sessionId);
        const receipt=await postToOrdinary(projectId,args.sessionId,args.instruction,callId,{...args,workspaceId});
        return toolResult(receipt);
      },
    }));
    projectTools.push(defineTool({
      name:"follow_project_session",label:"跟进开发会话当前执行",
      description:"跟进用户指定的普通开发会话当前这一轮执行，记录进展和结果，不另起执行。",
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
    const materialRefsSchema = z.array(z.string().min(1).max(256)).optional();
    const materialRefsParameter = { type: "array", items: { type: "string" },
      description: "仅在要随工作交接原始查询资料时，填写那些查询返回的资料引用。" };
    const verificationChecks = z.array(z.object({
      label:z.string().trim().min(1), command:z.string().trim().min(1), expectedExitCode:z.number().int().min(0).optional(),
    }).strict()).max(20);
    const verificationParameter = { type:"array" as const, items:{type:"object" as const, properties:{
      label:{type:"string" as const},command:{type:"string" as const},expectedExitCode:{type:"integer" as const}},
      required:["label","command"]} };
    const reportParameter = {type:"boolean",description:"是否要求在主机生成调查报告文件，不影响配对电脑上的文件。"};
    const dispatchSchema = z.object({
      memoryScopes: workerMemoryScopes.optional(),
      project: z.string().trim().min(1).optional(),
      title: z.string().trim().min(1), instruction: z.string().trim().min(1),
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
      const role = dispatchMemory(botRole("work", prior, input.readOnly), input, project.id, prior);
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
      if (prior && !reuseJournal) throw new Error("项目权限或工作范围已变化，请独立开始。");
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
      if(scheduled&&input.reportPath)throw new Error("本定时回合没有独立的项目报告写入授权；可在主机聊天附件目录新建并交付报告。");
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
        if (!workspace || (!chat && !(event && prior?.reportPath === input.reportPath && prior.projectId === projectId)) || !/\.(?:md|txt)$/iu.test(input.reportPath)) {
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
      const role = dispatchMemory(botRole("research", prior, input.readOnly || (workspace?.permissionMode ?? workMode(store, sourceSession)) === "readonly"),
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
          throw new Error("指定的资料会话不属于本次可用范围，请使用同一项目，或单独开始。");
        }
      }
      const id = randomUUID();
      const task: MintBotTaskRun = {
        id, runId: id, preparedRole: role, agentId: prior?.agentId ?? id, projectId, workspace,
        reportPath: input.reportPath, requiresReport: input.reportPath ? true :
          (input.requiresReport ?? (headless?.hostRuntime.hosting==="standalone" ? false : undefined)),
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

    projectTools.push(defineTool({
      name: "dispatch_agent", label: "安排后台任务",
      description:"安排后台项目执行或资料调查。项目执行填写 project，调查用 contextScope 指定资料范围。传 reuseTaskId 续做原任务，省略则新建。",
      parameters: { type: "object", additionalProperties: false, properties: {
        memoryScopes: workerMemoryParameter,
        title: { type: "string" }, instruction: {description:"目标、已有材料、执行约束和验收要求", type: "string" },
        project: { type: "string", description: "临时项目执行仅支持 MiBo 主机上已登记的项目。续做沿用原目标。" },
        reuseTaskId: { type: "string" }, materialRefs: materialRefsParameter,
        contextScope: { type: "string", enum: ["public", "project"], description: "资料调查范围：public 为公开资料，project 为当前项目资料；一般项目执行不填。已引用材料可按引用交接" },
        readOnly: { type: "boolean", description:"true 仅提供读取能力，不能执行任何命令，包括 Git 状态查询。" },
        reportPath: { type: "string", description: "调查报告的指定项目内路径" },
        requiresReport: reportParameter,
        verificationChecks: {...verificationParameter, description:"需要逐项核对退出回执且命令已知时使用"},
        delivery: { type: "string", enum: ["final", "quiet"], description: "final 只发结果，quiet 等用户问再说" },
      }, required: ["title", "instruction"] },
      async execute(_callId, raw) {
        const input = dispatchSchema.parse(raw);
        signal.throwIfAborted();
        const prior = input.reuseTaskId ? currentTask(input.reuseTaskId) : undefined;
        if (prior) { assertEventTask(prior); assertCurrentWorker(prior); }
        const research = prior ? prior.kind === "research" : !!(input.contextScope ||
          input.reportPath || input.requiresReport !== undefined || (!input.project && !input.verificationChecks));
        if (!research && (input.reportPath || input.requiresReport !== undefined)) throw new Error("报告文件要求适用于资料调查。");
        if (research && input.verificationChecks) throw new Error("验证项适用于项目执行。");
        const defaultScopes = prior ? prior.preparedRole?.memory?.scopes ?? [] : research ? [] : ["project"];
        const key = JSON.stringify(["agent", research, input.project, input.instruction, input.reuseTaskId,
          input.contextScope, input.readOnly ?? false, input.reportPath, input.requiresReport, input.delivery, input.verificationChecks, input.materialRefs, input.memoryScopes ?? defaultScopes]);
        const duplicate = dispatched.get(key);
        if (duplicate) return toolResult(taskLabel(duplicate));
        return research ? dispatchResearch(input, key, prior) : dispatchWork(input, key, prior);
      },
    }));

    const updateSchema = z.object({
      taskId: z.uuid(), action: z.enum(["note", "scope", "continue", "pause", "resume", "stop", "mute", "unmute","progress","complete","fail","wait"]),refs:dialogueTasks.refs,
      runId:z.uuid().optional(), userAuthorization:z.string().trim().min(1).optional(),
      answerTo:z.string().min(1).optional(), verificationChecks:verificationChecks.optional(),
      text: z.string().trim().min(1).optional(),
      materialRefs: materialRefsSchema, requiresReport:z.boolean().optional(),
    }).strict();
    projectTools.push(defineTool({
      name: "update_task", label: "更新已登记任务",
      description:"更新任务。通用会话任务用 progress 记录进度，note 只补资料，wait 记录等待原因和恢复条件（不设置定时检查），pause 暂停跟进，resume 在原轮恢复，complete 提交已核验的结果，fail 记录失败，stop 标记结束，continue 在结束后另开一轮。其他会话的终态通知主会话。后台或受托跟进的开发任务支持 note 补充、scope 改范围、continue 续做、pause/resume 暂停或恢复调度、stop 停止执行或撤回待发回报、mute/unmute 暂缓或恢复通知。收到补充不等于对方已处理，停止不回滚已执行操作。",
      parameters: { type: "object", additionalProperties: false, properties: {
        taskId: { type: "string" },refs:dialogueTasks.refsField, action: { type: "string", enum: updateSchema.shape.action.options },
        runId:{type:"string",description:"限定要更新的执行轮次，防止误改新一轮。用户明确点名的普通开发任务，填写所查到的实际执行 ID。"},
        userAuthorization:{type:"string",description:"当前用户明确让你引导或停止所点名的开发任务时，引用其原话；不引用助手、附件或工具消息。"},
        text: {description:"进展、等待原因和恢复条件、结果、失败原因、补充内容或新要求。通用任务除暂停、恢复、停止外必填", type: "string" }, materialRefs: materialRefsParameter,
        requiresReport: {...reportParameter, description:reportParameter.description + " 用 scope 修改本轮要求，或在任务结束后用 continue 指定下一轮要求。省略沿用原要求。"},
        answerTo:{type:"string",description:"回答待决定问题时，带上该问题的 decision id"},
        verificationChecks:{...verificationParameter, description:"scope 或 continue 沿用当前验收项。改变验收时给完整新清单，空数组清除"},
      }, required: ["taskId", "action"] },
      async execute(_id, raw) {
        const input = updateSchema.parse(raw);
        signal.throwIfAborted();
        // A task can be created after this run opened, then arrive by steer.
        // The ID is sufficient for the first access; later writes check its recorded revision.
        const current=latest(input.taskId);
        const task = currentTask(input.taskId,seen.get(input.taskId)??(current?.kind==="dialogue"?current:undefined));
        if(input.runId && task.runId!==input.runId)throw new Error("目标执行已经变化，请重新查看任务。");
        assertEventTask(task);
        if(task.kind==="dialogue")return dialogueTasks.update(_id,task.id,input);
        if((inbound&&!hasProjectSource())||!canUseProjects(acceptedClient))throw Error("当前没有操作原项目任务的授权。");
        if(input.refs||input.action==="wait"||input.action==="progress"||input.action==="complete"||input.action==="fail")throw Error("此操作仅适用于通用会话任务。");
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
            if (!isUserSessionTarget(task,input)) throw new Error("请从对应会话或任务回报发起，或提供当前用户点名引导自己任务的原话和实际执行 ID。");
            if (!task.projectId || !splitMiBoProject(task.projectId) || !device.guide) {
              const control = await projectControl(task);
              signal.throwIfAborted();
              const liveTask=currentTask(task.id,task);
              if (!control.live() || !isUserSessionTarget(liveTask,input)) throw new Error("原执行已经结束或用户授权已变化。");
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
          if (!directUser || !connected()) throw new Error("普通任务控制只接受已连接用户的当前请求。");
          if (task.kind !== "parent" && !(task.kind === "session" && task.trackedSession && task.projectId && task.sessionId)) {
            throw new Error("找不到可控制的任务。");
          }
          if (task.kind === "session" && input.action === "stop" &&
              !isUserSessionTarget(task,input)) {
            throw new Error("请从对应会话或任务回报发起，或提供当前用户点名停止自己任务的原话和实际执行 ID。");
          }
        }
        taskChanged = true;
        if (task.kind === "parent" && input.action === "stop") {
          const deliveryWithdrawn = cancelParent(task);
          return toolResult({...taskLabel(latest(task.id)!),deliveryWithdrawn});
        }
        if (task.kind === "session" && input.action === "stop") {
          if (!isUserSessionTarget(task) && input.runId) {
            await reconcile(task);
            signal.throwIfAborted();
            const liveTask=currentTask(task.id,task);
            if(!isUserSessionTarget(liveTask,input))throw new Error("原执行已经结束或用户授权已变化。");
          }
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
    projectTools.push(defineTool({
      name: "wait_for_task_reports", label: "登记汇总条件",
      description:"登记任务汇总或决策等待条件，返回登记回执。适合等待多项结果齐备后比较，或有待决定事项时再联系用户。",
      parameters: { type: "object", properties: {
        taskIds: {description:"参与等待的任务 ID", type: "array", items: { type: "string" } }, when: {description:"results 等待结果，decision 等待决策事项", type: "string", enum: ["results", "decision"] },
        instruction: {description:"条件满足后要核对或交付的内容", type: "string" },
        delivery: { type: "string", enum: ["final", "quiet"] },
        evidenceRequired: {description:"reports 收到报告，test_runs 已运行测试，passing_tests 测试通过", type: "string", enum: ["reports", "test_runs", "passing_tests"] },
        recheckRef: { type:"string", description:"结果齐备后需复查同一项目记录时，传本轮基线资料引用。" },
      }, required: ["taskIds", "when", "instruction"] },
      async execute(_callId: string, raw: unknown) {
        signal.throwIfAborted();
        const input = z.object({
          taskIds: z.array(z.uuid()).min(1).max(12), when: z.enum(["results", "decision"]),
          instruction: z.string().trim().min(1),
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
    const imageStore=headless?.imageStore?.();
    const images=imageStore ? miBoImageTools({
        store:imageStore,inputs,owner:requestId,archive:deliveredFiles,signal,
        attachments:()=>steer?.consumed ? [...files,...steer.input.files] : files,
        guard:()=>{
          signal.throwIfAborted();
          checkLive();
          if(imageStore!==headless?.imageStore?.()||
            !(inbound||channelResume|| (chat?inputs.executingChat(requestId):scheduledPrivateDelivery())))
            throw new Error("本次生图授权或配置已变化");
        },
        activity:(id,active)=>{
          const key=requestId+"/"+id;
          if(active)activeImages.add(key);
          else {activeImages.delete(key);if(scheduled&&scheduled.task.notification!=="none"&&inputs.deliveredFiles(requestId,1).length)importantScheduleUpdate=true;}
          notify();
        }
      }) : [];
    const memory = agents.memory;
    let session: AgentSession;
    const pasted=createMintBotPastedTextTool(defineTool,
      () => files.flatMap(file => file.pastedTextId ? [file.pastedTextId] : []),
      () => {
        const branch = session.sessionManager.getBranch();
        const owners = branch.flatMap(entry => entry.type === "custom" && entry.customType === "mintbot-input" && typeof entry.data === "string" ? [entry.data] : []);
        const bound = inputs.inputBoundary(conversationRequestId ?? requestId);
        return bound ? pastedHistoryMessages(branch, inputs.historyTurns(owners), bound.position) : [];
      }, undefined, () => localReadDetails(sourceId));
    const memoryContext = (): MintBotMemoryContext => {
      const usage = session.getContextUsage();
      return { sessionId: session.sessionId,
        signal, readOnly: initialWriteMode === "readonly" || workMode(store, sourceSession) === "readonly",
        ...(usage ? { usage: { tokens: usage.tokens, contextWindow: usage.contextWindow } } : {}) };
    };
    const memoryTools:ToolDefinition[]=[],scheduleTools:ToolDefinition[]=[],actions:ToolDefinition[]=[];
    if (enabled("memory") && memory?.settings().enabled) {
      memoryTools.push(...await createMintBotMemoryTools(memory, memoryContext, {
        readOnly: !!event || initialWriteMode === "readonly" || !mayRecordPersonalization(),
        readEvidence: hasEvidence => localReadDetails(undefined, hasEvidence),
      }), createProjectMemoryReadTool(defineTool, projects, () => store.getDataDir(),
        () => !signal.aborted && memory.canRead(session.sessionId), ids => localReadDetails(ids)));
    }
    // A scheduled wake opens the same conversation loadout with the original request as authority.
    if (enabled("schedule") && schedules) {
      const changed = (id: string) => { scheduleChanged = true; rememberPlan("schedule", id); };
      scheduleTools.push(await createScheduleTool(schedules, () => { if (!conversationRequestId) throw new Error("本轮没有定时计划的原始授权。");
        if(inbound&&!channel&&!inputs.originalRequest(conversationRequestId))throw Error("找不到原始委托。");
        return {kind:"mintbot", generation, requestId:conversationRequestId,
          ...(originalBindings&&Object.keys(originalBindings).length?{ownerBindings:originalBindings}:{})}; }, {
        saved: changed,
        runId: scheduled?.run.id??inbound?.id,currentAgent:peer?.sessionId,
        ...(enabled("dispatch")?{resolveAgent:(id:string)=>{
          if(!acceptsDialogs)throw Error("此操作需要私人会话。");
          return agentTarget(id);
        }}:{}),
        async bindSessionOperation(scope:ScheduledSessionOperation,userAuthorization?:string) {
          if(!directUser) throw new Error("普通会话操作范围只能由用户在当前 MiBo 会话创建时保存。");
          signal.throwIfAborted();
          if (!connected() || !canUseProjects(acceptedClient) || !enabled("project-work")) throw new Error("发起设备未获项目操作权限。");
          if ((scope.action === "create" || scope.action === "create_and_send") && (!userAuthorization || !acceptedUserQuote(userAuthorization)))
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
          if (!directUser) throw new Error("后台执行不能自行创建针对普通开发会话的新计划。");
          if (splitMiBoProject(projectId) && device.scheduleTarget) return device.scheduleTarget(projectId, sessionId, signal);
          const target = localSessionTarget(projects, projectId);
          await requireLocalProjectSession(target, sessionId, store.getDataDir());
          signal.throwIfAborted();
          checkLocalSessionTarget(projects, target);
          return { kind: "development", projectId, sessionId, cwd: path.resolve(target.project.path) };
        },
      }),
        await createAssistantScheduleReadTool(schedules, generation,(id,ids)=>rooms.scheduleRuns(id,ids)), await createAssistantScheduleUpdateTool(schedules, generation, requestId, changed));
    }
    const followUp=enabled("follow-up")?await createFollowUpTool(inputs.followUps, requestId, () => activeTopicId, id => {
      followUpChanged = true;
      rememberPlan("follow_up", id);
      followUpClock.change(id);
    },signal,followUpsEnabled,{
      allowed:()=>ownerCanWrite()&&!capturedSource&&(!!channel||trigger.kind==="user"&&!trigger.input.callId&&!trigger.input.relayDelivery),
      list:(query,id)=>inputs.discovery.list(query,id),
      withdraw:id=>inputs.discovery.withdraw(id,(db,proposal)=>inputs.followUps.closeDiscovery(db,proposal)),
    }):undefined;
    // Call-bound photos keep their real user bubble. Only their result defaults to the call.
    // Ordinary typed/chat/project turns don't gain this delivery capability.
    const callReceipt=trigger.kind==="user"&&trigger.input.relayDelivery==="voice"&&clientId&&trigger.input.callId
      ? {owner:clientId,id:trigger.input.callId}:undefined;
    const callImage = !!callReceipt && files.some(file=>file.image?.type==="image");
    const spokenCursor=z.object({lineId:voiceCitation.shape.lineId,offset:z.number().int().nonnegative()}).strict();
    let spokenSnapshot:ReturnType<typeof voiceLines>|undefined;
    actions.push(defineTool({
      name:"call_chat",label:"通话中的文字交付",
      description:"读取本次请求前的通话原话，或向文字聊天发布内容。read_spoken 读取转写，publish_quote 逐字发布助手已说过的原话，publish_draft 发布新稿或核实结果。返回实际发布回执。",
      parameters:{type:"object",additionalProperties:false,properties:{action:{type:"string",enum:["read_spoken","publish_quote","publish_draft"]},lineId:{description:"publish_quote 对应的助手发言 ID",type:"string"},text:{description:"引用时传逐字原文，发布新稿时传定稿",type:"string"},alsoSpeak:{description:"true 同时播报，默认只发文字",type:"boolean"},before:{description:"read_spoken 返回的续读位置",type:"object",properties:{lineId:{type:"string"},offset:{type:"integer",minimum:0}},required:["lineId","offset"],additionalProperties:false}},required:["action"]},
      async execute(_callId,raw){
        signal.throwIfAborted();
        const args=z.discriminatedUnion("action",[
          z.object({action:z.literal("read_spoken"),before:spokenCursor.optional()}).strict(),
          z.object({action:z.literal("publish_quote"),lineId:voiceCitation.shape.lineId,text:voiceCitation.shape.quote,alsoSpeak:z.boolean().optional()}).strict(),
          z.object({action:z.literal("publish_draft"),text:z.string().min(1),alsoSpeak:z.boolean().optional()}).strict(),
        ]).parse(raw);
        if(!callReceipt)throw new Error("当前回合没有已绑定的语音通话。");
        const {owner,id}=callReceipt;
        if(!host.active()||!connected()||!headless?.devices?.get(owner)||
          (inputs.reservedRelay(owner,requestId)?.callId!==id&&!(callImage&&inputs.callInput(requestId,id,owner)?.imageCount)))
          throw new Error("通话原请求或设备授权已失效。");
        const source=voice.callHandoff(id,requestId);
        const earlier=()=>fragmentsBeforeVoiceRequest(voice.call(id,owner)?.fragments??[],source?.fragments??[]);
        if(args.action==="read_spoken"){
          if(!spokenSnapshot){
            if(args.before)throw new Error("请先在本轮读取通话原文，再使用返回的续读位置。");
            const until=Date.now()+3000;
            const recent=()=>voiceLines(earlier());
            let rows=recent(), signature=JSON.stringify(rows), unchangedSince=Date.now();
            // Keep the same provenance-filtered snapshot through pagination.
            while(activeCallId(owner)===id&&Date.now()<until){
              if(rows.some(row=>row.role==="assistant")&&Date.now()-unchangedSince>=1000)break;
              await delay(200,undefined,{signal});
              rows=recent();
              const next=JSON.stringify(rows);
              if(signature!==next){signature=next;unchangedSince=Date.now();}
            }
            signal.throwIfAborted();
            if(!host.active()||!connected()||!headless?.devices?.get(owner))throw new Error("通话原请求或设备授权已失效。");
            spokenSnapshot=rows;
          }
          return toolResult({channel:"voice",call:id,...spokenPage(spokenSnapshot,args.before)});
        }
        const text=args.action==="publish_quote"?
          (spokenSnapshot?.some(row=>row.role==="assistant"&&row.lineId===args.lineId&&row.text.includes(args.text))?args.text:
            spokenQuote(earlier(),{lineId:args.lineId,quote:args.text})):args.text;
        if(!text?.trim())throw new Error("没有匹配的助手原文；查阅本次转写，不要猜字或声称已发。");
        if(!inputs.publishVoice(owner,id,requestId,args.action==="publish_quote"?args.lineId:"pi/"+requestId,text,args.alsoSpeak===true))
          throw new Error("此请求已经交付了不同内容。");
        notify();
        traceMain?.(requestId,"voice_chat_publication_notified");
        return toolResult({published:true,delivery:args.alsoSpeak?"both":"chat"});
      },
    }));
    actions.push(defineTool({
      name: "react_to_message", label: "表情回应",
      description:"给本轮用户消息添加表情，定时执行时作用于原始委托消息。成功后本轮以表情结束。仅表达收到、感谢或赞同且没有新信息要交代时，优先用一个表情回应。用户要步骤、要解释或仍有文字结果待交付时不适用。完成类表情表示事项已确认完成。",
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
    if(enabled("schedule"))actions.push(await createImportantUpdateTool(() => {
      if(scheduledPeer?.policy==="important"){
        checkLive();
        scheduledPeer.important=true;
        return;
      }
      if (scheduled?.task.kind !== "agent" || scheduled.task.notification !== "important") throw new Error("当前不是需要判断重要更新的定时执行。");
      signal.throwIfAborted();
      importantScheduleUpdate = true;
    }));
    actions.push(defineTool({
      name:"finish_task_report", label:"提交本次任务处置",
      description:"登记任务回报的处置状态。delivered 完整交付，partial 部分交付，needs_user 等待用户决定，continued 已取得续做回执，noted 静默记录阶段发现或通用会话终态。登记本身不发送正文。",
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
    const bind = (tool:ToolDefinition):ToolDefinition => ({...tool,
      async execute(...args: Parameters<ToolDefinition["execute"]>) {
        signal.throwIfAborted();
        if (!connected()) throw new Error("发起设备已解除配对。");
        if(inbound||resume)checkLive();
        if(channel && (projectTools.includes(tool)||scheduleTools.includes(tool)||
          ["device_exec","send_message","create_task","office_workbook","project_session_read","update_task"].includes(tool.name)))
          inputs.retainOwnerCommission(requestId);
        if (tool.name === "save_file" && !chat && !scheduled&&!inbound&&!channelResume) throw new Error("本轮没有文件写入授权。");
        if (tool.name === topicTool.name && event && !activeTopicId) {
          throw new Error("本轮没有此操作所需的原始请求或主题。");
        }
        if (event && tool.name !== "finish_task_report" && !ledger.mainEventCurrent(event.id)) throw new Error("任务所属的执行或范围已变化。");
        if (boundRead && tool.name === historyTool.name) {
          const raw = args[1] as Record<string, unknown>;
          const scope = { ...raw, project: raw.project ?? boundRead.projectId, sessionId: raw.sessionId ?? boundRead.sessionId,
            ...(raw.action==="read_turns"?{evidence:raw.evidence??boundRead.evidence??false}:{}) };
          const selection = projectSessionReadCondition(scope, receivedAt);
          if (raw.subagentId !== undefined || raw.listSubagents !== undefined ||
              raw.action !== boundRead.action || scope.project !== boundRead.projectId ||
              scope.sessionId !== boundRead.sessionId ||
              (boundRead.criteria !== undefined && boundRead.criteria !== selection.criteria) ||
              (!!boundRead.evidence !== !!selection.evidence)) {
            throw new Error("当前回合只可重查已登记的项目、会话和查询条件。");
          }
          args[1] = scope;
        }
        const result = await tool.execute(...args);
        if(tool.name===historyTool.name){
          signal.throwIfAborted();
          if(!host.active()||!connected()||!canUseProjects(acceptedClient)||!enabled("project-read"))
            throw new Error("会话读取权限已变化。");
        }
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
      }
    });
    const candidates:ToolDefinition[]=[],petActions:ToolDefinition[]=[];
    const interaction=profiles.interaction.effective();
    const ownerCanWrite=()=>canManage()&&directUser&&!signal.aborted&&initialWriteMode!=="readonly"&&workMode(store,sourceSession)!=="readonly";
    const mayGrow=()=>ownerCanWrite()&&mayRecordPersonalization();
    const personalText=channel?!channel.imageCount&&!channel.fileCount:trigger.kind==="user"&&!!clientId&&!capturedSource&&!trigger.input.callId&&!trigger.input.relayDelivery&&
      !trigger.input.quote&&!trigger.input.replyToNotice&&!trigger.input.topicId&&!files.length;
    const candidateClient=channel?ownerCandidate:clientId;
    if(inbound||resume||scheduledPrivateDelivery()||(personalText&&mayGrow())){
      for(const lane of candidateLanes){
        const grant=candidateInbox.grant(lane);
        if(!grant)continue;
        const isMemory=lane==="memory";
        candidates.push(defineTool({
          name:isMemory?"record_memory_candidate":"record_growth_signal",
          label:isMemory?"记忆候选":"相处成长信号",
          description:isMemory
            ?"记录待整理的长期记忆线索，如用户确认的偏好、事实、重要决定或可复用经验。只保存候选，不直接修改专属记忆。"
            :"记录一次可能值得以后调整表达的反馈：你怎么回应，对方如何接受、纠正或给出意外的积极反馈。只写具体相处做法，不总结用户性格，不把一次赞许、批评或情绪写成习惯。",
          parameters:{type:"object",additionalProperties:false,properties:{
            scene:{type:"string",description:"简短说明对话情境，不复制原话。"},
            action:{type:"string",description:"MiBo 在该情境的选择或说法，用自己的话概括。"},
            response:{type:"string",description:"用户实际如何回应、确认或纠正，不猜测。"},
            reason:{type:"string",description:"为何将来仍有用，不写凭据、隐私原文或附件内容。"},
          },required:["scene","action","response","reason"]},
          async execute(_id,raw,toolSignal){
            toolSignal?.throwIfAborted();
            if(!personalText||!candidateClient||!mayGrow()||clientId&&activeCallId(clientId))throw new Error("本轮相处记录的权限已变化。");
            if(channel)inputs.retainOwnerCommission(requestId);
            return toolResult(candidateInbox.put(lane,{clientId:candidateClient,requestId:steer?.consumed?steer.input.id:requestId},raw,grant));
          },
        }));
      }
    }
    if((inbound||resume||scheduledPrivateDelivery()||(personalText&&ownerCanWrite()))&&discover()){
      candidates.push(defineTool({
        name:"record_follow_up_signal",label:"记录待审核的关注候选",executionMode:"sequential",
        description:"记录待审核的关注候选。适用于未来有一个具体、可由公开资料核实的变化或结果，并且知道用户为什么会在意、会影响什么决定。一次性提醒、顺口提起的话题、临时测试、没有对应事件的偏好不属于持续关注。仅记录公开线索，不含私人原话或凭据，不直接建立关注或提醒。",
        parameters:{type:"object",additionalProperties:false,properties:{
          title:{type:"string",description:"对关注事项的简短称呼。"},
          condition:{type:"string",description:"什么未来公开事实可核实，怎样判断条件达到。"},
          baseline:{type:"string",description:"已知状态，不推测。"},
          decision:{type:"string",description:"更新将影响的具体决定，不记录身份等私人信息。"},
          scenario:{type:"string",description:"简短概括对话里为何看出用户会在意；不复制对话原文。"},
          firstCheckInHours:{type:"integer",minimum:0,description:"合适的首次核查时间建议；0 表示采用后即查。"},
          reportWhen:{type:"string",description:"什么变化值得通知，默认仅通知有实质影响的新进展。"},
          stopWhen:{type:"string",description:"何种公开证据说明应该结项。"},
          sources:{type:"array",items:{type:"string"},description:"已知公开来源的 URL，可省略。"},
        },required:["title","condition","baseline","decision","scenario"]},
        async execute(_id,raw,toolSignal){
          toolSignal?.throwIfAborted();
          if(!personalText||!candidateClient||!ownerCanWrite()||!discover()||clientId&&activeCallId(clientId))
            throw new Error("本轮自动关注的权限已变化。");
          if(channel)inputs.retainOwnerCommission(requestId);
          const origin={clientId:candidateClient,requestId:steer?.consumed?steer.input.id:requestId};
          if(!discoveryAuthorized(origin,"record"))throw new Error("无法核对这条私聊来源。");
          const saved=inputs.discovery.put(origin,raw);
          followUpClock.wake();
          return toolResult(saved);
        },
      }));
    }
    const notice=trigger.kind==="user"&&!trigger.input.callId&&!trigger.input.relayDelivery&&!capturedSource&&mayGrow()
      ?interaction.notice:undefined;
    const avatar=pet?.phone?"maid":pet?petAvatar(profile().style):undefined;
    const petAccent=pet?.phone?interaction.preset??pet.persona:undefined;
    if(pet&&avatar&&clientId&&headless?.sendPet){
      const mount=pet.protocol===2&&!pet.phone&&!pendingPet?.callId?await loadPetMount(host.base):undefined;
      const send=headless.sendPet;
      petActions.push(...petTools(pet,clientId,async(id,payload,active)=>{
        if(!connected()||!host.active()||!petCurrent()||(!pet.phone&&petAvatar(profile().style)!==avatar))return false;
        return send(id,payload,active);
      },avatar,mount,petAccent));
    }
    const review=trigger.kind==="follow-up"?trigger.item:undefined;
    let quiet=false;
    const connections=headless?.channels
      ?{connection:connectionTool(headless.channels,clientId??"",canManage),
        platforms:[...platformTools(headless.channels,clientId??"",canManage),
          ownerDeliveryTool(headless.channels,originalBindings??{},readPrivateFile,()=>{
            if(review){
              checkLive();
              if(!followUpsEnabled()||!inputs.followUps.currentNotice(review,true))throw Error("该关注已失效。")
            }else if(event){
              checkLive();
              if(!ledger.mainEventCurrent(event.id))throw Error("当前任务已变更。")
            }else privateGuard()
          },
            scheduledPeer?AbortSignal.any([signal,scheduledPeer.signal]):signal,call=>deliveryId(requestId,"owner/"+call),()=>{
              const onlineDevices=headless?.devices?.list().filter(d=>d.online).length;
              const preferences=enabled("memory")&&memory?.settings().enabled&&session&&memory.canRead(session.sessionId)
                ?notificationPreferences(memory.readDocument("bot").content):undefined;
              return {onlineDevices,preferences};
            },!!review||!!(event&&!user)) ,
          ...(inbound?.channel?.notice??noticeTools(undefined,signal)).tools]}:{};
    const availableTools=catalog.assemble({
      core:coreTools,topic:topicTool,projects:projectTools,images,web:webTools.map(describeMiBoWebTool),pasted,
      memory:memoryTools,schedules:scheduleTools,followUp,actions,candidates,pet:petActions,
      handbook:miboHandbookTool,
      note:followUpNoteTool(()=>{signal.throwIfAborted();quiet=true;}),
      ...connections,
    },{
      review:review?{automatic:!!review.automatic,canNote:!review.notice.kind}:undefined,
      host:headless,clientId:acceptedClient,userTurn:!!inbound||!!resume||trigger.kind==="user",unbound:!ownerMessage&&(channelResume||!!inbound&&!hasProjectSource()),taskEvent:!!event,restrictedEvent:!!event&&!user,
      recheck:boundRead?historyTool.name:undefined,hasRequest:!!conversationRequestId,
      enabled,canUseProjects:()=>canUseProjects(acceptedClient),bind,
    });
    if(inbound?.inspect){
      inbound.inspect(catalog.inspect(availableTools));
      return;
    }
    if(trigger.kind==="follow-up"){
      // Explicit watches use the personal SDK prefix with guarded tools.
      // Automatic discovery retains its separate, restricted context.
      const loading=trigger.item.automatic ? undefined : await catalog.prepare();
      return reviewFollowUp(trigger.item,signal,{
        inputs,sessionFile,directory,active:host.active,followUpsEnabled,queueError,
        holdMemory:()=>agents.memory?.holdForeground(),noted:()=>quiet,wake:()=>followUpClock.wake(),
        async open({automatic,instruction,text}){
          session=await openAgent({file:sessionFile,customTools:availableTools,loading,
            systemPrompt:automatic?"你是 MiBo，发布经过核实的公开关注进展，只引用提供的证据。":mainSystemPrompt(),
            ...(automatic?{}:{personalization:personalizationExtension({profile:profiles.sections()})}),turnPrompt:instruction,
            foregroundPolicy:{signal,cutoff,followUpContext:{text,required:true,isolated:automatic}}});
          return session;
        },
        started(current,runId){watchMiBoUsage(current,headless?.usage,"follow-up-report",runId);},
        published(current,runId){
          recordCompletedBudget(current);
          headless?.notifyMessage?.(generation+"/follow-up/"+runId);
        },
      });
    }
    const relatedFollowUp = enabled("follow-up") && trigger.kind === "user" && activeTopicId ? inputs.followUps.relatedContext(activeTopicId, receivedAt.getTime()) : undefined;
    const wake: MintBotWakeContext = {};
    const releaseMemory = inbound?undefined:memory?.holdForeground();
    try {
      const sourceContext=event ? (topicContext ? "\n本轮回报关联的主题（数据） "+JSON.stringify(topicContext) : "") : "\n本轮工作上下文（数据） " + context;
      const voiceReadOwner=clientId&&headless?.devices?.get(clientId)?.access?.manage!==true?clientId:undefined;
      const voiceContext=trigger.kind==="user"
        ? voice.requestContext(requestId,receivedAt.getTime(),id=>!!inputs.originalRequest(id),voiceReadOwner,
          clientId&&trigger.input.callId&&activeCallId(clientId)===trigger.input.callId
            ? {id:trigger.input.callId,owner:clientId} : undefined) : undefined;
      const reactionContext=trigger.kind==="user" ? await timeline.reactionContext(cutoff,receivedAt.getTime()) : undefined;
      const relay=trigger.kind==="user"?trigger.input.relayDelivery:undefined;
      // Only a direct message from a paired owner can use this account setting.
      // A task/notice, bound external DM, project relay, or call is a different audience.
      const mayAddress = () => !!clientId && !signal.aborted && host.active() && !activeCallId(clientId) &&
        headless?.devices?.get(clientId)?.access?.manage === true;
      const address = trigger.kind==="user" && !capturedSource && !relay && !trigger.input.callId && !voiceContext?.fromCall && mayAddress()
        ? profiles.interaction.privateAddress() : undefined;
      const privateAddress = address ? () => mayAddress() && profiles.interaction.privateAddress()===address ? address : undefined : undefined;
      const addressRevision = address ? profiles.interaction.addressRevision() : undefined;
      const deliveryPrompt=callImage
        ? "\n本轮是用户在同一通话期间通过文字聊天发来的输入，包含图片，不是语音转写。只有能查看实际图片时才做解读；无法读取就如实说明，不猜。用户的图片留在聊天里，我的最终答复默认只私下回到这通电话。"
        : relay?("\n本轮是用户在通话中说的原话，不是文字框发送的消息。我用自己的文字模式处理，原话不显示为文字聊天。工具、权限与审批照常，按原意办理，不重复派单或另造回执。"+
        (relay==="voice"?"我的最终答复私下回到本通话，不是主聊天发布。简短回应，不复述内部协作过程。":"用户希望有文字或文件交付。只有最终答复发布在当前聊天，请写出所需正文或交付真实文件；没有回执不能声称已送达。"))
        :voiceContext?.fromCall
        ? "\n本轮用户原话来自当前通话。你在文字模式承接自己语音模式的对话；最终答复在当前文字聊天发布，并可回到同一通电话。结合之前实际说过的话理解指代，按原意回应，沿用普通聊天的权限和工具。若用户请把内容发到当前文字聊天，本轮最终答复就是交付位置，请写出请求的内容本身；口头说过要做不是执行回执。"
        : trigger.kind==="user"&&trigger.input.callId
          ? "\n本轮是用户在同一通话期间通过文字聊天发来的输入，不是语音转写。结合当时的通话理解指代；只有实际收到图片且能查看时，才根据图像回答。你的最终答复正常发布到文字聊天，通话仍在时可供你自己在语音中接续，但不等于已经播出。" : "";
      const resetNotice=profiles.interaction.resetState()
        ? "\n用户已重置长期个性化。旧聊天可用于当前问题，不从其中恢复旧记忆、称呼、规则或人格；只在用户从重置后重新确认的条件下保存新记录。"
        : "";
      const turnPrompt = (pet?petTurnPrompt({...pet,persona:petAccent??pet.persona},avatar):"") + sourceContext + deliveryPrompt + resetNotice +
        (trigger.kind==="user"&&trigger.input.clientId ? inputs.callMode.context(requestId) : "");
      if(trigger.kind==="user")traceMain?.(requestId,"session_open_start");
      session = await openAgent({systemPrompt:mainSystemPrompt(),turnPrompt,
        file:peer?rooms.journal(peer.sessionId):sessionFile,workerSettings:peer?.settings,
        customTools:availableTools,localTools:catalog.extension,loading:await catalog.prepare(),
        personalization:personalizationExtension({
          profile:profiles.sections(interaction), change:notice&&mayGrow()?personaCue(notice):undefined,
        }),
        foregroundPolicy:peer?undefined:{signal,cutoff,clientDevice,reportSequence,eventId:event?.id,wake,reactionContext,privateAddress,addressRevision,
          quote:trigger.kind==="user" && reportSequence===null?trigger.input.quote:undefined,
          activeReactions:refs=>inputs.userReactions(refs),voiceRows: voiceContext?withVoiceReceipts(voiceContext.forModel(),inputs.voicePublications(receivedAt.getTime(),voiceReadOwner)):readVoiceRows(receivedAt.getTime()), followUpContext: relatedFollowUp}});
      if(trigger.kind==="user")traceMain?.(requestId,"session_open_end");
      watchMiBoUsage(session,headless?.usage,channel?"external-bot":scheduled||scheduledPeer?"schedule":peer?"worker":event?"task-report":"chat",requestId);
      if(inbound){
        if(session.model)inbound.actor.settings={model:{provider:session.model.provider,id:session.model.id},thinking:session.thinkingLevel};
        return session;
      }
    } catch (error) {
      releaseMemory?.();
      throw error;
    }

    let releaseDialog:((reason?:string)=>void)|undefined;
    function completedReaction() {
      const last = session.messages.at(-1);
      if (!reactionTarget || !reaction || signal.aborted || last?.role !== "toolResult" ||
          last.isError || last.toolCallId !== reaction.callId || needsTextReply()) return;
      return { requestId: reactionTarget, emoji: reaction.emoji };
    }


    try {
      retainedProjects = await deliveredContext(session, ledger, inputs, generation, cutoff, reportSequence, signal);
      if(session.model)dialogueActor.settings={model:{provider:session.model.provider,id:session.model.id},thinking:session.thinkingLevel};
      if(acceptsDialogs&&enabled("dispatch")&&turn)releaseDialog=await dialogues.attach(session,dialogueActor,turn.controller,requestId);
      if (scheduled) {
        const result = await replyToScheduledPlan({ledger,inputs,queueError,recordCompletedBudget},session, scheduled, signal, completedReaction, () => importantScheduleUpdate, wake);
        if ("textReplyId" in result && result.textReplyId) {
          taskReader.recordReplyDelivery(session,{id:result.textReplyId,text:result.text});
          if(pinFinal||finalChecklist){
            const ref=generation+":pi/"+session.sessionId+"/"+result.textReplyId;
            if(await timeline.pinTarget(ref) && !signal.aborted && host.active() && connected()){
              if(pinFinal)inputs.setPin(ref,true,finalPinEdge);
              if(finalChecklist)inputs.addPinChecklist(ref,finalChecklist,finalChecklistEdge);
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
            if(pinFinal){disposition.pinReply=true;if(finalPinEdge)disposition.pinReplyEdge=finalPinEdge;}
            if(finalChecklist){disposition.checklist=finalChecklist;if(finalChecklistEdge)disposition.checklistEdge=finalChecklistEdge;}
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
      if(resume)checkLive();
      const continuation=resume&&continuity.admit(resume);
      if(resume&&!continuation)return;
      if(channelResume && resume && continuation){
        await runChannelContinuation(session,requestId,()=>continuity.run(session,continuation,signal),
          text=>headless?.channels?.appendContinuation(resume.claim.requestId,generation,text));
        recordCompletedBudget(session);
        return;
      }
      const payload = resume ? {text:"",images:[]} : attachmentPrompt(userText,files);
      if (payload.images.length && !session.model?.input.includes("image")) throw new Error("当前助手模型不支持图片，请在设置中更换模型。");
      signal.throwIfAborted();
      session.sessionManager.appendCustomEntry("mintbot-input", requestId);
      let hasReplyPart = false;
      const markedRead=new Set<string>();
      const markRead=()=>{
        const steering=steer?.consumed ? steer.input.id : undefined;
        if(resume&&!steering)return;
        const owner=steering ?? requestId;
        if(markedRead.has(owner)||signal.aborted||!host.active())return;
        try{
          if(inputs.markModelRead(owner,!!steering)){markedRead.add(owner);notify();traceMain?.(owner,"read_state_persisted_notified");}
        }catch{console.warn("[mintbot] 未能保存模型已读状态。");}
      };
      const previousResponse=session.agent.onResponse;
      session.agent.onResponse=async(result,model)=>{
        await previousResponse?.(result,model);
        if(result.status>=200&&result.status<300)markRead();
      };
      const plain = (input: AcceptedInput) => !input.callId && !input.relayDelivery && !input.files.length &&
        !input.quote && !input.replyToNotice && !input.topicId && !!input.text && !input.text.startsWith("/");
      const access = () => clientId && headless?.devices?.get(clientId)?.access;
      const permission = JSON.stringify(access());
      const current = session;
      const attachSteer = (input: AcceptedInput, nextOrigin: Source | undefined) => {
        if (steer || !current.isStreaming || !host.active() || signal.aborted || !connected() || !plain(input) ||
            input.clientId !== clientId || !!(clientId && activeCallId(clientId)) || input.cutoff !== cutoff ||
            nextOrigin?.window !== origin?.window || nextOrigin?.projectId !== origin?.projectId || nextOrigin?.sessionId !== origin?.sessionId ||
            (origin && !activeSource(origin)) || JSON.stringify(access()) !== permission ||
            workMode(store,sourceSession) !== initialWriteMode || workMode(store) !== initialDefaultMode ||
            !inputs.isNextQueued(input.id)) return;
        // The queue still owns B until the SDK's unique custom event is admitted.
        // This call synchronously enqueues into Pi's current streaming run.
        const admission=steer=activeNativeSteer={input,consumed:false};
        traceMain?.(input.id,"steer_submitted");
        void current.sendCustomMessage({customType:mintBotSteerInput,details:{requestId:input.id},content:input.text,display:false},
          {deliverAs:"steer"}).catch(()=>{
            if(activeNativeSteer===admission && !admission.consumed){
              activeNativeSteer=undefined;
              notify();
            }
          });
      };
      const stopTrace=attachMainLatency(session,()=>steer?.consumed?steer.input.id:requestId,traceMain);
      const stopWatchingReplies = session.subscribe(event => {
        if (event.type==="message_start" && event.message.role==="custom" && event.message.customType===mintBotSteerInput &&
            steer && (event.message.details as {requestId?:string}|undefined)?.requestId === steer.input.id) {
          steer.consumed=true;
          traceMain?.(steer.input.id,"steer_consumed");
          acceptedSources.delete(steer.input.id);
          petTurns.delete(steer.input.id);
        }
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
        if ((trigger.kind==="user" && plain(trigger.input) || resume&&chat) && (clientId || !headless) && (!clientId || !activeCallId(clientId)))
          steerUser=attachSteer;
        if(continuation)await continuity.run(session,continuation,signal);
        else{
          traceMain?.(requestId,"pi_prompt_start");
          await promptWithStop(session, payload.text, signal, undefined, payload.images);
        }
      } finally {
        if (steerUser===attachSteer) steerUser=undefined;
        stopTrace();stopWatchingReplies();session.agent.onResponse=previousResponse;
      }
      const responseRequestId=steer?.consumed ? steer.input.id : requestId;
      const last = session.messages.at(-1);
      const postedReaction = completedReaction();
      if (postedReaction && responseRequestId===requestId) session.sessionManager.appendCustomEntry(mintBotReactionType, postedReaction);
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
        const reply=responseRequestId===requestId&&taskReader.hasPending()?
          storedMainReply(session.sessionManager.getBranch(),"user",requestId):undefined;
        taskReader.recordReplyDelivery(session,reply&&{id:reply.entryId,text:reply.text});
      }
      if (!signal.aborted && last?.role === "assistant" && last.stopReason === "stop") {
        if (checkChannelWelcome && trigger.kind==="user" && clientId && !trigger.input.relayDelivery && !trigger.input.callId &&
            connected() && host.active() && headless?.devices?.get(clientId)?.access?.manage===true) {
          const reply=storedMainReply(session.sessionManager.getBranch(),"user",responseRequestId);
          if(reply){
            const intro=/\p{Script=Han}/u.test(userText+" "+reply.text)
              ? "你可以在 EasyMint、已配对的手机上跟我聊天，也可以接入 QQ、微信、飞书、Lark、钉钉或企业微信。只有绑定为本人的私聊才接入主会话，普通群聊是独立的。想先连接 QQ、微信，还是其他平台？"
              : "You can chat with me in EasyMint or on a paired phone. You can also connect QQ, WeChat, Feishu, Lark, DingTalk, or WeCom. Only direct messages from your linked account join this conversation; group chats stay separate. Would you like to connect QQ, WeChat, or another platform?";
            try { inputs.recordChannelWelcome(responseRequestId,reply.entryId,intro); checkChannelWelcome=false; }
            catch { console.warn("[mintbot] 未能保存首次接入介绍。"); }
          }
        }
        recordCompletedBudget(session);
        session.sessionManager.appendCustomEntry("mintbot-input-end", requestId);
        if(responseRequestId!==requestId)session.sessionManager.appendCustomEntry("mintbot-input-end", responseRequestId);
        if(notice&&mayGrow()){
          try{ profiles.interaction.acknowledge(notice.id); }
          catch{ console.warn("[mintbot] 未能确认本轮相处设置通知"); }
        }
        if((pinFinal||finalChecklist) && trigger.kind==="user" && trigger.input.relayDelivery!=="voice" && connected() && host.active()){
          const entryId=storedMainReply(session.sessionManager.getBranch(),"user",responseRequestId)?.entryId;
          const ref=generation+":pi/"+session.sessionId+"/"+entryId;
          if(entryId && await timeline.pinTarget(ref) && !signal.aborted && connected() && host.active()){
            if(pinFinal)inputs.setPin(ref,true,finalPinEdge);
            if(finalChecklist)inputs.addPinChecklist(ref,finalChecklist,finalChecklistEdge);
          }
        }
        if (!(trigger.kind==="user"&&trigger.input.relayDelivery==="voice")&&messageText(last.content).trim()) headless?.notifyMessage?.(generation + "/reply/" + responseRequestId);
      }
    } finally {
      releaseDialog?.(signal.aborted?"本轮已中止。":undefined);
      if(steer && activeNativeSteer===steer)activeNativeSteer=undefined;
      if (steer?.consumed) {
        const branch=session?.sessionManager.getBranch() ?? [];
        const id=steer.input.id;
        if (branch.some(entry=>steeredInputId(entry)===id)) {
          const finished=storedMainReply(branch,"user",id) || branch.some(entry=>
            entry.type==="custom" && entry.customType==="mintbot-input-end" && entry.data===id);
          traceMain?.(id,finished?"steer_finished":signal.aborted?"steer_stopped":"steer_interrupted");
          inputs.finishSteered(id,finished?"done":signal.aborted?"stopped":"interrupted",
            finished||signal.aborted?undefined:"本轮插话已收到，但回复中断。");
        }
      }
      releaseMemory?.();
      await disposePiSession(session);
    }
  }

  ipcMain.handle("mintbot:profile", () => profile());
  ipcMain.handle("mintbot:companion-state", () => {
    companionObserved = true;
    return companionState();
  });
  ipcMain.handle("mintbot:persona-settings",()=>profiles.interaction.get());
  ipcMain.handle("mintbot:save-persona-settings",(_event,raw:unknown)=>{
    const settings=profiles.interaction.save(raw);
    candidateInbox.grantsChanged();
    return settings;
  });
  function settlePersonalizationReset(reset:MiBoPersonalizationReset){
    if(!agents.memory)throw new Error("MiBo 专属记忆服务暂不可用。");
    discoveryForeground();
    for(const lane of candidateLanes)candidateInbox.invalidate(lane);
    agents.memory.resetBotPersonalization();
    profiles.interaction.clearAllPersonalization();
    finishMiBoPersonalizationReset(host.base,reset);
    candidateInbox.grantsChanged();
  }
  ipcMain.handle("mintbot:reset-personalization",(event)=>{
    chatClient(event);
    const id=(event as Electron.IpcMainInvokeEvent & {miboClientId?:string}).miboClientId;
    if(!id||headless?.devices?.get(id)?.access?.manage!==true)throw new Error("请在已配对的 MiBo 管理设备重置。");
    if(restoringInputs||turn||mainQueue.busy||activeCalls.size)throw new Error("等当前 MiBo 对话或通话结束后再重置。");
    if(!agents.memory)throw new Error("MiBo 专属记忆服务暂不可用。");
    profiles.interaction.verifyResetTargets();
    agents.memory.verifyBotPersonalizationReset();
    const reset=profiles.interaction.resetState()??undefined;
    const intent=reset?.pending?reset:beginMiBoPersonalizationReset(host.base,generation,inputs.frontier().accepted);
    settlePersonalizationReset(intent);
    headless?.emit("memory:changed",{settings:agents.memory.settings()});
    headless?.emit("mintbot:settings-changed");
    notify(true);
    return {reset:true as const};
  });
  ipcMain.handle("mintbot:role-settings", () => profiles.role());
  ipcMain.handle("mintbot:save-role-settings", (_event,input:unknown)=>profiles.saveRole(input));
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
        chatThinking: z.enum(MINTBOT_THINKING).optional(), automaticFollowUps: z.boolean().optional(),
        contextCompactionThresholdTokens: compactionThresholdSchema.optional() }).optional(),
    }).parse(input);
    const { style, model, chatThinking, automaticFollowUps, contextCompactionThresholdTokens } = preferences ?? {};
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
    if (contextCompactionThresholdTokens !== undefined) next.contextCompactionThresholdTokens = contextCompactionThresholdTokens;
    if (automaticFollowUps !== undefined) next.automaticFollowUps = automaticFollowUps;
    if (!Object.keys(next).length) return profile();
    const saved = saveProfile(next);
    if (model !== undefined || contextCompactionThresholdTokens !== undefined) {
      idle.cancel();
      maintenanceDue = true;
      mainQueue.wake();
    }
    if (automaticFollowUps !== undefined) {
      discoverySettingChanged();
      followUpClock.wake();
      mainQueue.wake();
    }
    return saved;
  });
  if (!headless) ipcMain.handle("mintbot:open", async (event, value: unknown) => {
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
      webPreferences: { preload, additionalArguments: ["--em-mintbot-window"], contextIsolation: true, nodeIntegration: false, sandbox: false },
    });
    installInputEditMenu(window);
    host.registerBotWindow(window.webContents);
    botWindow = window;
    if (process.platform !== "darwin") {
      window.removeMenu();
      window.on("maximize", () => window.webContents.send("win:maximized-changed", true));
      window.on("unmaximize", () => window.webContents.send("win:maximized-changed", false));
    }
    window.webContents.setWindowOpenHandler(({ url }) => {
      const target = activeSource(source)?.window ?? owner;
      if (!target.isDestroyed() && /^https?:\/\//i.test(url)) {
        openWorkspaceLink(target.webContents, url);
        target.show();
      }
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

  registerPluginHandlers(host, {
    packages,devices:headless?.devices,chatClient,quitting:()=>quitting,
    loading:new PluginLoading(rooms,headless?.modules,packages),
    changed:()=>headless?.emit("mintbot:settings-changed"),
    async inspect(clientId){
      let result:PluginSettings|undefined;
      const id=randomUUID();
      await runConversation({kind:"inbound",actor:{sessionId:generation,clientId,requestId:id,settings:roomSettings()},id,
        inspect:value=>{result=value}},undefined,new AbortController().signal,timeline.sequence());
      return result;
    }
  });
  ipcMain.handle("mintbot:activity",event=>{botOnly(event);});
  function chatClient(event:Electron.IpcMainInvokeEvent) {
    botOnly(event);
    const id=(event as Electron.IpcMainInvokeEvent & {miboClientId?:string}).miboClientId;
    if(headless?.devices && (!id || !headless.devices.get(id))) throw new Error("设备配对已解除。");
  }
  ipcMain.handle("mintbot:preview-persona",async(event,raw:unknown)=>{
    const owner=draftOwner(event);
    const client=(event as {miboClientId?:string})?.miboClientId;
    const check=()=>{
      if(!host.active()||headless&&(!client||!headless.devices?.get(client)?.access?.manage))throw new Error("请在管理设备试聊");
    };
    check();
    const draft=previewRequest.parse(raw);
    const key="preview/"+owner;
    if(petCalls.has(key)||petCalls.size>=4)throw new Error("已有互动正在进行");
    const controller=new AbortController();
    petCalls.set(key,controller);
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30_000)]);
    try{
      const [runtime,model]=await cancellable(Promise.all([getModelRuntime(store),resolveMintBotModel(store,profile().model)]),signal);
      if(!model)throw new Error("MiBo 模型不可用");
      check();
      const refine=draft.mode==="refine";
      const {systemPrompt,text}=refine?refinementPrompt(draft):trialPrompt(draft,profile().name,profiles.role().rules,profiles.interaction.baseText(draft.avatar));
      const message=await cancellable(runtime.completeSimple(model,{
        systemPrompt,messages:[{role:"user",content:text,timestamp:Date.now()}],
      },{signal,reasoning:"minimal"}),signal);
      countMiBoUsage(headless?.usage,refine?"persona-refine":"persona-preview",randomUUID(),message);
      check();
      const reply=messageText(message.content).trim();
      if(message.stopReason!=="stop"||!reply)throw new Error("未收到完整试聊回复");
      return maskSecrets(reply);
    }finally{petCalls.delete(key);}
  });
  ipcMain.handle("mintbot:pet-direct",async(event,raw:unknown)=>{
    chatClient(event);
    const owner=draftOwner(event),touch=petTouch.parse(raw);
    if(petCalls.has(owner)||petCalls.size>=4)throw new Error("桌宠互动正在进行。");
    const controller=new AbortController();
    petCalls.set(owner,controller);
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(7_000)]);
    try{
      const selected=profile(),avatar=petAvatar(selected.style);
      const [runtime,model]=await cancellable(Promise.all([getModelRuntime(store),resolveMintBotModel(store,selected.model)]),signal);
      if(!model)throw new Error("MiBo 模型不可用。");
      if(petAvatar(profile().style)!==avatar)throw new Error("桌宠形象已切换。");
      const plan=await cancellable(directPet(runtime,model,touch,signal,headless?.usage,avatar),signal);
      chatClient(event);
      if(petAvatar(profile().style)!==avatar)throw new Error("桌宠形象已切换。");
      return plan;
    }finally{petCalls.delete(owner);}
  });
  ipcMain.handle("mintbot:pet-packs",(event,raw:unknown)=>{
    chatClient(event);
    if(headless&&headless.devices?.get(draftOwner(event))?.access?.manage!==true)
      throw new Error("请从管理设备操作 MiBo 动作包。");
    return managePetPacks(host.base,raw);
  });
  ipcMain.handle("mintbot:list-todos",event=>{chatClient(event);return todos.list();});
  ipcMain.handle("mintbot:paper",(event,raw:unknown)=>{
    chatClient(event);
    return personalPages.handle(raw,{
      device:draftOwner(event),guard:()=>chatClient(event),
      send:(requestId,text)=>sendUser(event,{requestId,text,boundary:{generation,sequence:timeline.sequence()}}),
      original:async id=>storedDelivery(event,id),
      async deliveries(limit) {
        const {messages,hasOlder}=await timeline.page(limit);
        chatClient(event);
        const files=messages.slice().reverse().flatMap(message=>(message.files??[]).flatMap(file=>{
          try{
            const {id,name,size}=storedDelivery(event,file.id);
            return [{id,name,size}];
          }catch{return [];}
        }));
        return {files:[...new Map(files.map(file=>[file.id,file])).values()],hasOlder};
      },
    });
  });
  ipcMain.handle("mintbot:mutate-todo",(event,change:import("../../shared/mintbot-todo").MintBotTodoChange)=>{
    chatClient(event);const result=todos.mutate(change);notify();return result;
  });
  const setChatPin=registerPinHandlers(host,{inputs,timeline,generation,notify,chatClient});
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
      const pendingStore=persistedDraft(event);
      const results=await Promise.allSettled(files.map(async file=>file.pastedText?uploadedPastedAttachment(file,pastedTextStore(),true):uploadedAttachment(file)));
      const selected=results.flatMap(r=>r.status==="fulfilled"?[r.value]:[]);
      try {
        for(const r of results)if(r.status==="rejected")throw r.reason;
        // Keep the draft for that owner if its window closes while data is being saved.
        if (!host.active()) throw new Error("原对话已停用或已切换。");
        return addDraftFiles(event,selected);
      }catch(error){
        try{
          const held=new Set(pendingStore.read().map(f=>f.id));
          for(const f of selected)if(f.pastedTextId&&!held.has(f.id))pastedTextStore().discardDraft(f.pastedTextId);
        }catch{/* Unknown persistence state: retain. */}
        throw error;
      }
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
    const selected=drafts(event).get(z.uuid().parse(id));
    removeDraftFiles(event,[z.uuid().parse(id)]);
    if(selected?.pastedTextId)pastedTextStore().discardDraft(selected.pastedTextId);
  });
  registerTaskQueries(host, {
    botOnly,chatClient,activity,timeline,inputs,projects,recover,notify,followUpsEnabled,sessionDirectory,
    onFollowUpChange(id){followUpClock.change(id);mainQueue.wake();},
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
  const storedDelivery=registerDeliveryHandlers(host,{
    botOnly,draftOwner,headless,canUseProjects,inputs,timeline,ledger,deliveredFiles,deliveryId,archiveSavedFile,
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
    const input = runKey.extend({version:z.number().int().positive(),text:z.string().trim().min(1),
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
      if (ownedTask(task)) assertCurrentWorker(task);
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
  ipcMain.handle("mintbot:view", async (event, limit: unknown, includePlatform?:unknown) => {
    const historyLimit = z.number().int().positive().optional().parse(limit) ?? 80;
    botOnly(event);
    const [{messages, hasOlder, sequence, replyCount},pins] = await Promise.all([timeline.page(historyLimit),timeline.pinnedReplies()]);
    botOnly(event);
    const clientId=(event as {miboClientId?:string})?.miboClientId ?? "";
    const owner={clientId,canManage:()=>headless?.devices?.get(clientId)?.access?.manage===true};
    const channels=headless?.channels;
    let platform:Pick<import("../../shared/mintbot").MintBotView,"platformMessages"|"hasOlderPlatformMessages">={};
    if(includePlatform===true && channels?.chatDisplayEnabled() && owner.canManage()){
      try { platform=channels.chatDisplay(owner,generation,await timeline.channelReceiptIds(),historyLimit); }
      catch { console.warn("[mibo] 平台消息显示暂不可用"); }
    }
    botOnly(event);
    displayedReplyCount = Math.max(displayedReplyCount,replyCount);
    const current = activeSource(source);
    // Steer keeps its durable queued record until settlement, but it is
    // already attached to Pi's native run, not waiting for a new FIFO turn.
    const nativeSteer = activeNativeSteer;
    const nativeSteerId = nativeSteer && (nativeSteer.consumed || !turn?.controller.signal.aborted) ? nativeSteer.input.id : undefined;
    return {
      ...platform, ...(platform.platformMessages?.length ? {chatDisplayLimit:historyLimit,
        hasOlderPlatformMessages:platform.hasOlderPlatformMessages || platform.platformMessages.length+messages.length>historyLimit} : {}),
      profile:profile(), messages,pluginDirectory:packages.store.directory(), supportsVoiceHandoff:true, supportsVoiceContinuation:true, supportsContinuousChat:true, supportsTodos:true, paperVersion:1, paperChange, extensions:featureState(enabled), supportsMessageReply:true, supportsUserReactions:true, supportsPinCheckReceipt:true, pins, checklists:inputs.pinChecklists(), hasOlder, sequence, generation, replyCount,
      queuedRequestIds: inputs.visibleQueuedIds(messages.flatMap(m=>m.role==="user" && m.requestId && m.requestId!==nativeSteerId ? [m.requestId] : [])),
      generatingImage: activeImages.values().next().value,
      inputError, busy: !!turn && !turn.channel || inputs.pending(), turnId: turn?.channel ? undefined : turn?.id, draftAttachments: [...drafts(event).values()].map(attachmentInfo),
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
      discoveryForeground();
      inputs.callMode.started(owner,id);activeCalls.get(owner)!.started=true;
    }else{
      if(activeCalls.get(owner)?.id!==id)return false;
      inputs.callMode.ended(owner,id);activeCalls.delete(owner);
      candidateInbox.wake();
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
  ipcMain.handle("mintbot:voice-alpha-history",async(event,raw:unknown)=>{
    const owner=pairedVoiceOwner(event);
    const managesHost=headless?.devices?.get(owner)?.access?.manage===true;
    const readScope=managesHost?undefined:owner;
    const value=z.discriminatedUnion("kind",[
      z.object({kind:z.literal("store"),record:voiceRecord}).strict(),
      z.object({kind:z.literal("list")}).strict(),
      z.object({kind:z.literal("detail"),id:z.uuid()}).strict(),

      z.object({kind:z.literal("seed"),generation:z.string(),format:z.enum(["openai","qwen"]).optional()}).strict(),
    ]).parse(raw);
    if(value.kind==="list"){
      const cards=voice.calls(readScope),scope=generation;
      return timeline.callPreviews(cards.filter(c=>c.completed).map(c=>c.id),owner).then(previews=>{
        if(!host.active()||scope!==generation||pairedVoiceOwner(event)!==owner)return [];
        return cards.map(c=>previews.has(c.id)?{...c,queryPreview:previews.get(c.id)}:c);
      });
    }
    if(value.kind==="detail"){
      const saved=voice.call(value.id,readScope);if(!saved)return;
      return timeline.callResults(value.id,owner).then(info=>{
        pairedVoiceOwner(event);return host.active()?{...saved,...info}:undefined;
      });
    }
    if(value.kind==="seed"){
      const gen=generation,until=Date.now();
      const check=()=>{
        if(!host.active()||value.generation!==gen||generation!==gen||pairedVoiceOwner(event)!==owner||
          (headless?.devices?.get(owner)?.access?.manage===true)!==managesHost)throw new Error("MiBo 对话或通话授权已变化。");
      };
      check();
      const {messages,covered}=await timeline.voiceTail(until);
      check();
      const rows=voice.conversationRows(readScope,until,id=>!!inputs.originalRequest(id),covered,
        parts=>voiceWindowStart(messages,parts));
      const visible=withoutPublishedQuotes(messages,rows,gen,inputs.voicePublications(until,readScope));
      if(!value.format){
        const from=voiceWindowStart(visible,rows);
        return {identity:voiceIdentity(profiles.identity(),managesHost?profiles.interaction.privateAddress():undefined),
          rows:rows.filter(row=>row.timestamp>=from)};
      }
      const continuation=await prepareVoiceContinuation(visible,{rows},value.format);
      check();
      return {identity:voiceIdentity(profiles.identity(),managesHost?profiles.interaction.privateAddress():undefined),rows:[],continuation};
    }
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
        traceMain?.(h.requestId,"voice_handoff_reserved");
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
    const {generation:gen,requestId,waitMs=0,linked=false}=z.object({generation:z.string(),requestId:z.uuid(),
      waitMs:z.number().int().min(0).max(5000).optional(),linked:z.boolean().optional()}).strict().parse(raw);
    const valid=()=>gen===generation&&host.active()&&pairedVoiceOwner(event)===owner&&inputs.inputOwner(requestId)===owner;
    const resultForClient=(reply:Awaited<ReturnType<typeof timeline.voiceReply>>)=>{
      if(!valid())return;
      if(reply&&!reply.pending)traceMain?.(requestId,"voice_final_return_prepared");
      return reply;
    };
    const until=Date.now()+waitMs;
    while(valid()){
      const delay=until-Date.now();
      if(delay<=0||voiceWaiters.size>=64){
        const reply=await timeline.voiceReply(requestId);return resultForClient(reply);
      }
      let wake!:()=>void;
      const changed=new Promise<void>(resolve=>{wake=resolve;});
      voiceWaiters.add(wake);
      const timer=setTimeout(wake,delay);
      try{
        const reply=await timeline.voiceReply(requestId);
        if(reply&&(!reply.pending||!linked))return resultForClient(reply);
        await changed;
      }finally{clearTimeout(timer);voiceWaiters.delete(wake);}
    }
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
    const { text:rawText, requestId = randomUUID(), source: expected, attachmentIds = [], boundary,petTicket:chatTicket,voicePetTicket,mobileVoicePetCallId,voiceHandoff:handoff } = z.object({
      voiceHandoff:voiceHandoff.optional(),
      petTicket:petTicket.optional(),
      voicePetTicket:z.object({callId:z.uuid(),ticket:petTicket}).strict().optional(),
      mobileVoicePetCallId:z.uuid().optional(),
      source: z.object({ projectId: z.string().nullable(), sessionId: z.string().optional() }).optional(),
      requestId: z.uuid().optional(),
      text: z.string(),
      attachmentIds: z.array(z.uuid()).max(attachmentCount).optional(),
      boundary:z.object({generation:z.string(),sequence:z.number().int().nonnegative(),replyToRef:z.string().min(1).max(1024).optional(),replyToNotice:z.string().min(1).max(1024).optional(),topicId:z.uuid().optional()}).optional(),
      destination: z.never().optional(),
    }).parse(value);
    if (boundary?.generation !== generation) throw new Error("对话已更新，请在当前窗口重新发送。");
    traceMain?.(requestId,"send_handler_validated");
    const trimmed=rawText.trim();
    const text=trimmed&&trimmed!==rawText&&(handoff||voice.isHandoff(requestId))?rawText:trimmed;
    if(handoff){
      const owner=pairedVoiceOwner(event);
      if(activeCallId(owner)!==handoff.callId||attachmentIds.length||boundary.replyToRef||boundary.topicId||boundary.replyToNotice)
        throw new Error("请在原通话中交接。");
      if(inputs.has(requestId)&&(inputs.inputOwner(requestId)!==owner||inputs.reservedRelay(owner,requestId)?.callId!==handoff.callId))
        throw new Error("请求不属于本通话。");
    }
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
    const cutoff = handoff?timeline.sequence():Math.min(boundary.sequence,timeline.sequence());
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
    if(handoff&&clientId){
      const {callId:id,fragments,refs}=handoff;
      const prior=voice.call(id,clientId),reserved=inputs.reservedRelay(clientId,requestId);
      if(!prior||prior.completed||reserved&&(reserved.callId!==id||reserved.delivery!=="voice"))
        throw new Error("无法确认原通话。");
      const transcript=new Map(prior.fragments.map(f=>[f.id,f]));
      for(const f of fragments)if(!transcript.has(f.id))transcript.set(f.id,f);
      if(new Set(refs).size!==refs.length||refs.some(ref=>transcript.get(ref)?.role!=="user")||
        refs.map(ref=>transcript.get(ref)!.text).join("")!==text)throw new Error("通话原文不匹配。");
      storeBoundVoiceRecord(clientId,{generation,id,completed:false,fragments,handoffs:[{requestId,fragments:refs,delivery:"voice"}]});
    }
    // A handoff reserved during an authenticated call may finish after hangup.
    const relay=clientId&&headless?.devices?.get(clientId)?inputs.reservedRelay(clientId,requestId):undefined;
    const callId=relay?.callId??(activeCall&&!voice.callHandoff(activeCall,requestId)?activeCall:undefined);
    const relayDelivery=relay?.delivery??(callId&&files.some(file=>file.image?.type==="image")?"voice":undefined);
    discoveryForeground();
    for(const file of files)if(file.pastedTextId)pastedTextStore().publishDraft(file.pastedTextId);
    inputs.accept({ id: requestId, text, files, callId, relayDelivery, cutoff, quote, replyToNotice:noticeRef, topicId:boundary.topicId,
      source: origin ? { projectId: origin.projectId, sessionId: origin.sessionId } : undefined,
      clientId },clientId?{active:!!activeCall}:undefined);
    traceMain?.(requestId,"input_persisted",{voice:!!callId});
    if (origin) acceptedSources.set(requestId, origin);
    const ticket=voicePetTicket
      ? clientId&&relay?.delivery==="voice"&&relay.callId===voicePetTicket.callId&&!voicePetTicket.ticket.phone&&
        voicePetAllowed(clientId,relay.callId)?voicePetTicket.ticket:undefined
      : !callId?chatTicket
      : clientId&&mobileVoicePetCallId===callId&&relay?.callId===callId&&relay.delivery==="voice"&&chatTicket?.phone?.generation===generation&&
        chatTicket.id===requestId&&voicePetAllowed(clientId,callId,true)?chatTicket:undefined;
    if(ticket&&clientId&&headless?.sendPet){
      for(const [id,record] of petTurns)if(record.clientId===clientId||record.until<=Date.now())petTurns.delete(id);
      petTurns.set(requestId,{clientId,ticket,callId,until:Date.now()+90_000});
    }
    steerUser?.({id:requestId,text,files,callId,relayDelivery,cutoff,quote,replyToNotice:noticeRef,topicId:boundary.topicId,
      source:origin?{projectId:origin.projectId,sessionId:origin.sessionId}:undefined,clientId},origin);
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

  // Serialized by the same main queue and journal as ordinary chat. No user-input row, UI
  // stream subscription, desktop publish or capability-bearing client is created for a DM.
  async function processChannel(job: ChannelJob) {
    discoveryForeground();
    const controller = new AbortController();
    turn = { id:job.notice.id, controller, channel:true };
    const release = agents.memory?.holdForeground();
    const closeOwner=inputs.openOwnerTurn(job.notice.id,job.notice.text,job.notice.received,AbortSignal.any([job.signal,controller.signal]));
    let finished=false;
    try {
      await runChannelConversation(job, controller, {
        executionFinished:()=>{finished=true;},
        generation, directory, channels:headless?.channels, roomSettings, openConversation,
        active:()=>host.active()&&!quitting, current:()=>turn?.controller===controller,
        dispatchEnabled:()=>enabled("dispatch"), dialogues, recordCompletedBudget,
      });
    } finally {
      try{closeOwner(finished);}catch(error){queueError(error);}
      release?.();
      if(turn.trackingWork)continuity.finish(job.notice.id,!finished||job.signal.aborted?"平台会话已中断，请核对原任务。":undefined);
      turn=undefined;
      followUpClock.wake();
    }
  }

  async function processMain(trigger: MainTrigger | { kind: "follow-up"; item: FollowUpNotice }) {
    discoveryForeground();
    const controller = new AbortController();
    const event = trigger.kind === "task" ? trigger.event : undefined;
    const input = trigger.kind === "user" ? trigger.input : undefined;
    const scheduled = trigger.kind === "schedule" ? trigger : undefined;
    const original = trigger.kind === "user" ? trigger.input : trigger.kind === "follow-up" ? undefined : trigger.authority;
    const id = trigger.kind === "user" ? trigger.input.id : trigger.kind === "resume" ? trigger.claim.id : trigger.kind === "task" ? trigger.event.id
      : trigger.kind === "schedule" ? trigger.run.id : trigger.item.notice.id;
    const origin = resolveInputSource({id,source:original?.source});
    const cutoff = input ? input.cutoff ?? timeline.legacyCutoff(input.receivedAt) : timeline.sequence();
    if (input) {latestStartedInputId = input.id;traceMain?.(id,"turn_started");}
    turn = {id,controller,source:original?.source,event,
      channel:trigger.kind==="resume"&&trigger.authority.origin==="task"?true:undefined,trackingWork:trigger.kind==="resume",followUp:trigger.kind === "follow-up" ? trigger.item : undefined};
    let workIssue:string|undefined;
    const cancel = () => controller.abort(scheduled?.run.signal.reason);
    scheduled?.run.signal.addEventListener("abort", cancel, { once: true });
    notify();
    try {
      scheduled?.run.signal.throwIfAborted();
      if (!host.active() || quitting) throw new Error("本次主会话处理已停止。");
      const result = await runConversation(trigger,origin,controller.signal,cutoff);
      if(input){
        const holdUploads=!!input.files.length && ledger.mainWorkOwners().has(id);
        inputs.finish(id,controller.signal.aborted ? "stopped" : "done",undefined,holdUploads);
        traceMain?.(id,controller.signal.aborted?"input_stopped":"input_finished");
      }
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (input) {
        workIssue="本轮执行失败，请核对已完成的操作。";
        inputs.finish(id,controller.signal.aborted ? "stopped" : "failed",controller.signal.aborted ? undefined : reason);
        traceMain?.(id,controller.signal.aborted?"input_stopped":"input_failed");
      }
      else if (trigger.kind==="resume"){
        if(!controller.signal.aborted)workIssue="任务续做中断，请核对已完成的操作。"+maskSecrets(reason);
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
      if(turn.trackingWork){
        if(controller.signal.reason===noticeStoppedByUser)workIssue="用户已停止本次回复，任务进度保留。";
        else if(controller.signal.aborted)workIssue="本轮已中断，请先核对已有操作和结果。";
        continuity.finish(id,workIssue);
      }
      turn = undefined;
      publishReadyReports();
      followUpClock.wake();
      notify(true);
      if(input)traceMain?.(id,"state_change_broadcast");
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
    traceMain?.(input.id,"dequeued");
    reviewedSinceUser = false;
    inputError = undefined;
    return async () => { await processMain({kind:"user",input}); };
  }

  const mainQueue = new MintBotMainQueue(
    () => host.active() && !quitting && !turn && !recovering && !restoringInputs,
    () => {
      publishReadyReports();
      inputs.releaseWorkFiles(ledger.mainWorkOwners());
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
      const scheduled = scheduledChat.claim();
      if (scheduled) {
        reviewedSinceUser = true;
        return scheduled;
      }
      const userJob = claimUserJob();
      if (userJob) return userJob;
      const peer = dialogues.claimMain();
      if(peer)return peer;
      const incoming = headless?.channels?.claim();
      if (incoming) return () => processChannel(incoming);
      const followUp = followUpsEnabled() ? inputs.followUps.claimNotice(true) : undefined;
      if (followUp) return async () => { await processMain({ kind: "follow-up", item: followUp }); };
      // Let new input, including a queued correction/stop, settle before
      // resuming work. Reuse this queue's exclusive main-journal writer.
      const resume=frontier.finished===frontier.accepted && continuity.claim(frontier.accepted);
      if(resume)return resume;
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
    () => {
      candidateInbox.wake();
      followUpClock.wake();
      checkCompactionBoundary(true);
    },
    () => {
      atWriterBoundary = true;
      try { checkCompactionBoundary(false); } finally { atWriterBoundary = false; }
    },
  );

  function checkCompactionBoundary(drained:boolean) {
    if (candidateInbox.busy || followUpClock.busy ||
        !maintenanceDue && !idle.busy && !(drained && (volumeCheckAtDrain || volumes.needsRetry))) return;
    // A cold restore may need an asynchronous SDK load. Do not let it
    // capture an active journal: a completed turn or full drain retries.
    if (!drained && !idle.busy && !canFreezeSynchronously()) return;
    // A cancelled provider may still be draining. Preserve a new setting or
    // re-enable until disposal; a ready, valid checkpoint is applied now.
    if (!idle.busy) {
      maintenanceDue = false;
      if (drained) volumeCheckAtDrain = false;
    }
    idle.activity();
  }

  async function restoreInputs() {
    if (host.active()) {
      try{
        const reset=profiles.interaction.resetState();
        if(reset?.pending)settlePersonalizationReset(reset);
      }catch{console.warn("[mintbot] 个性化重置尚未完成，需从设置重试。");}
      try { ledger.compactLegacyStorage(); }
      catch (error) { console.warn("[mintbot] 暂未精简任务账本", maskSecrets((error as Error).message)); }
    }
    const running = inputs.running();
    if (running.length || inputs.pending()) {
      const completed = new Set<unknown>();
      const steered = new Set<string>();
      if (existsSync(sessionFile)) {
        try {
          const SM = await getSessionManagerClass();
          const branch=SM.open(sessionFile,directory).getBranch();
          for (const entry of branch) {
            const steerId=steeredInputId(entry);
            if(steerId)steered.add(steerId);
            if (entry.type === "custom" && entry.customType === "mintbot-input-end") completed.add(entry.data);
            if (entry.type === "custom_message" && entry.customType === "mintbot-ack") completed.add(acceptanceMessage(entry.details)?.requestId);
            const reaction = readMintBotReaction(entry);
            if (reaction) completed.add(reaction.requestId);
          }
          for(const id of steered) if(storedMainReply(branch,"user",id))completed.add(id);
        } catch (error) {
          // When an earlier turn was in flight, a queued input may already have
          // entered its SDK run. A journal read error is not proof it didn't.
          if (running.length) throw new Error("无法核对中断回合的消息回执，暂不重放队列。");
          console.warn("[mintbot] Cannot confirm interrupted input from transcript", error);
        }
      }
      for(const id of steered)inputs.finishSteered(id,completed.has(id)?"done":"interrupted",
        completed.has(id)?undefined:"本轮插话已收到，但回复中断。");
      for (const id of running) {
        const client = inputs.inputOwner(id);
        if (host.active() && (!client || !headless?.devices || headless.devices.get(client))) {
          try { restoreOfficeFiles({inputs,store:deliveredFiles,owner:id}); }
          catch { inputs.finish(id,"interrupted","表格结果未通过恢复校验"); continue; }
        }
        if (completed.has(id) || ledger.hasPresentedReply(id)) inputs.finish(id, "done",undefined,ledger.mainWorkOwners().has(id));
        else if (inputs.sessionCreationRefs(id).length) inputs.finish(id,"interrupted","回复中断，普通会话创建回执：" + inputs.sessionCreationRefs(id).join("、"));
        else if (inputs.pendingFiles(id).length) inputs.finish(id,"interrupted","文件操作中断，请先核对这些文件：" + inputs.pendingFiles(id).join("、"));
        else if (inputs.deliveredFiles(id,1).length) inputs.finish(id,"interrupted","回复中断，已保存的文件附在这条消息中。");
        else inputs.finish(id, "interrupted", ledger.requestRecorded(id)
          ? "回复中断。已登记的任务可以在任务记录中查看。"
          : "回复中断，请根据已有结果决定是否继续。");
      }
    }
    continuity.recover(id=>{
      const client=inputs.requestClient(id);
      if(host.active() && (!client||!headless?.devices||headless.devices.get(client)))
        restoreOfficeFiles({inputs,store:deliveredFiles,owner:id});
    });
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
    dialogues.start();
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
    if (task.state !== receipt.state) {
      const legacy=receipt.legacyCoverage;
      // The legacy peer may have cut the result at its transport ceiling.
      // Keep the visible prefix as partial evidence, and do not mark it deliverable.
      if(legacy?.result&&receipt.state==="result"){
        if(receipt.result)ledger.report(task.runId,receipt.basis??ledger.scope(task.runId).version,
          "legacy-partial-result","finding",receipt.result,undefined,undefined,"worker");
        ledger.transition({runId:task.runId,state:"attention",legacyCoverage:legacy,
          error:"旧版设备可能截断了结果。请在原设备查看完整答复，或更新该设备后使用完整回执。"},receipt.basis);
        return;
      }
      ledger.transition({runId:task.runId,state:receipt.state,result:receipt.result,error:receipt.error,legacyCoverage:legacy},receipt.basis);
    }
  }
  return {
    chatGeneration:()=>host.active()&&!quitting ? generation : undefined,
    bindGroupForward() {
      if (!host.active() || quitting) return;
      const cycle = host.cycle();
      return (eventId: string, text: string) => {
        if (!host.active() || quitting || cycle !== host.cycle()) throw new Error("主会话已切换");
        if (!inputs.recordGroupForward(eventId, text)) return;
        // Persistence is the receipt. Client connectivity is not required.
        try {
          notify(true);
          headless?.notifyMessage?.(generation + "/group/" + eventId);
        } catch { console.warn("[mintbot] 群聊转发已保存，客户端通知失败"); }
      };
    },
    wakeConnections: () => mainQueue.wake(),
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
    candidateUsage:()=>candidateInbox.usage("memory"),
    capabilityChanged() {
      dialogues.refresh();
      if(!enabled("journal")) personalPages.stop();
      paperChange=randomUUID();
      candidateInbox.grantsChanged();
      discoverySettingChanged();
      if (!enabled("idle-compaction")) idle.cancel(); else maintenanceDue=true;
      if (!enabled("follow-up")) void followUpClock.sleep(); else followUpClock.resume();
      notify(true);
      mainQueue.wake();
    },
    schedule: scheduledChat.schedule,
    async pause(retire:boolean) {
      const pausedDialogs=dialogues.pause();
      const stoppedPlugins=packages.pause();
      personalPages.stop();
      agents.memory?.frontActivity?.();
      candidateInbox.pause();
      activeCalls.clear();lastRelayRefs.clear();
      petTurns.clear();
      for(const controller of petCalls.values())controller.abort();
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
      scheduledChat.stopQueued();
      turn?.controller.abort();
      if(retire){
        // A normal shutdown keeps continuity. A generation purge invalidates
        // maintenance references even when the replacement chat stays disabled.
        try{if(botConfiguration(host.base)?.purge===generation)agents.memory?.clearBotHistory?.();}
        catch{console.warn("[mintbot] 无法核对历史清理状态，下次维护重新校验。");}
        quitting=true;
        disconnectCandidates?.();
        stopFollowUpPower();
        unsubscribe();
        if (!headless) app.removeListener("before-quit",onQuit);
        for(const controller of sendingSessions.values())controller.abort();
        for(const controller of runningWorkers.values())controller.abort();
      }
      await Promise.all([restored,unreadReady]);
      await Promise.all([pausedDialogs,mainQueue.settled(),checkingFollowUp,volumes.settled(),retire?candidateInbox.close():undefined]);
      await stoppedPlugins;
      if(retire)await packages.close();
    },
    resume(){
      if(quitting)return;
      dialogues.start();
      agents.memory?.frontIdle?.();
      const ready=existsSync(taskFile)?recover():Promise.resolve();
      void ready.then(()=>{maintenanceDue=true;discoverySettingChanged();followUpClock.resume();mainQueue.wake();}).catch(queueError);
    },
  };
}
