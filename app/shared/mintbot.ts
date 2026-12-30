import type { WatchChange, WatchListRow } from "./mintbot-watch";
import type { PreparedRole, TemplateProfile } from "./agent-templates";
import type { ThinkingLevelValue } from "./thinking-levels";

export const MINTBOT_MIN_COMPACTION_TOKENS = 300_000;
export const MINTBOT_MAX_COMPACTION_TOKENS = 500_000;
export const DEFAULT_MINTBOT_COMPACTION_TOKENS = MINTBOT_MAX_COMPACTION_TOKENS;
export const MINTBOT_THINKING = ["off", "low", "medium", "high"] as const;
export const DEFAULT_MINTBOT_NAME = "MiBo";
export const MINTBOT_NAP_STYLE = "catgirl-nap";
export const MINTBOT_STYLES = ["maid", "energy", "overtime", "builder", "teacher", "catgirl", MINTBOT_NAP_STYLE] as const;
export type MintBotStyle = typeof MINTBOT_STYLES[number];
export const DEFAULT_MINTBOT_STYLE: MintBotStyle = "maid";
export interface MintBotModelRef { provider: string; id: string }
export interface MintBotWorkerSettings { model?: MintBotModelRef; thinking?: string }

export type MintBotChatThinking = typeof MINTBOT_THINKING[number];
export const DEFAULT_MINTBOT_THINKING: MintBotChatThinking = "low";

export interface MintBotRoleSettings { rules: string }
export interface MintBotRoleSnapshot extends MintBotRoleSettings { revision: string }

export interface MintBotProfile {
  name: string;
  style: MintBotStyle;
  model?: MintBotModelRef;
  chatThinking?: MintBotChatThinking;
  automaticFollowUps?: boolean;
  contextCompactionThresholdTokens?: number;
}

export interface MintBotQuote {ref:string;role:"user"|"assistant";text:string;truncated?:true}
export interface MintBotMessage {
  platform?: "qq" | "weixin";
  quote?:MintBotQuote;
  role: "user" | "assistant";
  requestId?: string;
  replyToRequestId?: string;
  replyTopic?: { id: string; title: string };
  issue?: string;
  noticeId?: string;
  text: string;
  reaction?: string;
  userReaction?: string;
  attachments?: string;
  attachedFileNames?: string[];
  imageCount?: number;
  files?: {id:string;path:string;size?:number}[];
}

export interface MintBotSource {
  projectId: string | null;
  sessionId?: string;
}

export interface MiBoImageSettings {
  enabled:boolean;
  source:"easymint"|"own";

  nativeAi:import("./native-ai").NativeAiSettings;
  apiProviders:import("./platform-presets").ApiProvidersData;
  catalog:Record<"image"|"relay"|"chat",Array<{provider:string;model:string;name:string;custom:boolean}>>;
}
export interface MintBotAvailability {hostUpdate?:import("./mibo-runtime").MiBoHostUpdate;enabled:boolean;generation:string;revision:number;link?:import("./mibo-runtime").MiBoLinkStatus}
export interface MintBotCompanionState {
  generation:string;
  phase:"idle"|"working"|"reviewing"|"waiting";
  notice?: { sequence:number; outcome:"completed"|"failed" };
}
export interface MintBotBoundary {generation:string;sequence:number}
export type MintBotPinEdge = "left" | "right";
export interface MintBotChatMessage extends MintBotMessage {
  pinEdge?: MintBotPinEdge;
  /** Host observed a successful provider response for this user input. Not queue admission. */
  read?: boolean;
  ref: string;
  timestamp: number;
}

export interface MintBotHistoryPage {
  generation: string;
  messages: MintBotChatMessage[];
  hasOlder: boolean;
}

export interface MintBotCachedHistory extends MintBotHistoryPage {
  profile: MintBotProfile;
}

export const MINTBOT_TOPIC_STATES = ["running", "waiting", "completed", "ended"] as const;
export type MintBotTopicState = typeof MINTBOT_TOPIC_STATES[number];

export interface MintBotTopicSummary {
  id: string;
  /** Virtual topic whose state is owned by the schedule store. */
  scheduleId?: string;
  /** An ungrouped execution is shown using its own receipt, not a model-authored topic. */
  executionStatus?: MintBotTaskState | "paused" | "pendingDelivery";
  title: string;
  state: MintBotTopicState;
  summary: string;
  updatedAt: number;
}

export interface MintBotTopicDetails extends MintBotTopicSummary {
  progress: Array<{ id: string; text: string; timestamp: number }>;
}

export interface MintBotTopicView {
  topic: MintBotTopicDetails;
  messages: MintBotChatMessage[];
  hasOlder: boolean;
}

export type MintBotPinnedChecklist=import("./pin-checklist").PinChecklist & { id:string;ref:string;pinEdge?:MintBotPinEdge };
export interface MintBotView extends MintBotBoundary, MintBotHistoryPage {
  /** Display-only: never replicated as ordinary chat or injected into model/voice context. */
  chatDisplayLimit?:number;
  platformMessages?: MintBotChatMessage[];
  hasOlderPlatformMessages?: boolean;
  profile: MintBotProfile;
  /** Absent on hosts predating conversation pins. */
  supportsTodos?:true;
  paperVersion?:1;
  pluginDirectory?:import("./mibo-package").PackageDirectory;
  extensions?:Record<import("./mibo-features").FeatureId,boolean>;
  paperChange?:string;
  supportsMessageReply?:true;
  supportsUserReactions?:true;
  supportsPinCheckReceipt?:true;
  /** The host durably accepts more input without interrupting the current reply. */
  supportsVoiceContinuation?: boolean;
  supportsVoiceHandoff?: boolean;
  supportsContinuousChat?: boolean;
  /** Accepted inputs visible in this view which have not yet been claimed. */
  queuedRequestIds?: string[];
  pins?: MintBotChatMessage[];
  checklists?: MintBotPinnedChecklist[];
  target: MintBotSource | null;
  inputError?: string;
  busy: boolean;
  generatingImage?:string;
  turnId?: string;
  replyCount: number;
  draftAttachments: MintBotAttachment[];
}

export interface MintBotApi {
  chatAvatar?:import("./mibo-chat-avatar").MiBoChatAvatarApi;
  petPreviewAsset?(style:MintBotStyle):Promise<ArrayBuffer>;
  desktopCompanion?: import("./mibo-desktop-companion").MiBoDesktopCompanionApi;
  voiceAlpha?: import("./mibo-voice").MintBotVoiceAlpha;
  availability(mode?: "history"):Promise<MintBotAvailability>;
  configure(change:MintBotAvailability & {clear:boolean}):Promise<void>;
  activity():Promise<void>;
  profile(): Promise<MintBotProfile>;
  personaSettings?(instanceId?:string):Promise<import("./mibo-persona").InteractionSnapshot>;
  previewPersona?(input:import("./mibo-persona").InteractionPreview|import("./mibo-persona").InteractionRefinement,instanceId?:string):Promise<string>;
  savePersonaSettings?(edit:import("./mibo-persona").InteractionEdit,instanceId?:string):Promise<import("./mibo-persona").InteractionSnapshot>;
  resetPersonalization(instanceId:string):Promise<{reset:true}>;
  roleSettings(instanceId?:string): Promise<MintBotRoleSnapshot>;
  saveRoleSettings(role: MintBotRoleSettings | null, revision: string, instanceId?:string): Promise<MintBotRoleSnapshot>;
  unread(): Promise<number>;
  companionState(): Promise<MintBotCompanionState>;
  onCompanionChanged(listener: (state:MintBotCompanionState) => void): () => void;
  petPacks?(request:import("./mibo-pet-packs").PackRequest,instanceId:string):Promise<import("./mibo-pet-packs").PackView>;
  listTodos():Promise<import("./mintbot-todo").MintBotTodo[]>;
  plugins?(request:import("./mibo-plugins").PluginRequest):Promise<import("./mibo-plugins").PluginSettings>;
  setExtension?(change:{instanceId:string;id:import("./mibo-features").FeatureId;enabled:boolean}):Promise<boolean>;
  pluginRuntime?<T>(request:import("./mibo-package").PackageRequest, instanceId:string, deviceId:string):Promise<T>;
  pluginFrame?(html:string, digest:string, instanceId:string, deviceId:string):Promise<import("./chat-assets").AssetPreview>;
  paper?(request:import("./paper/model").PaperRequest, instanceId:string, deviceId?:string):Promise<unknown>;
  mutateTodo(change:import("./mintbot-todo").MintBotTodoChange,instanceId?:string):Promise<import("./mintbot-todo").MintBotTodo|null>;
  setPinChecklist(change:{generation:string;ref:string;items:string[]}|{generation:string;id:string;remove:true}):Promise<boolean>;
  setPinCheckItem(change:{generation:string;id:string;itemId:string;checked:boolean;returnReceipt?:true}):Promise<boolean|{changed:boolean;checklist:import("./pin-checklist").PinChecklist}>;
  setUserReaction(change:{generation:string;ref:string;emoji:string|null}):Promise<boolean>;
  setPin(change:{generation:string;ref:string;pinned:boolean}):Promise<boolean>;
  markRead(generation: string, replyCount: number): Promise<boolean>;
  saveAppearance(style:MintBotStyle):Promise<MintBotStyle>;
  saveProfile(name?: string, preferences?: { style?: MintBotStyle; chatThinking?: MintBotChatThinking; model?: MintBotModelRef | null; automaticFollowUps?: boolean; contextCompactionThresholdTokens?: number }): Promise<MintBotProfile>;
  clearHistory(expected: MintBotAvailability): Promise<void>;
  backgroundPersonalization?(instanceId:string,enabled?:boolean|{memory:boolean}):Promise<{
    configured:boolean;enabled:boolean;memoryEnabled:boolean;dailyRequests?:number;
    usage?:{calls:number;pending:number;failed:boolean};
  }>;
  readMemory(): Promise<import("./memory").MemoryDocument>;
  saveMemory(content: string, hash: string): Promise<import("./memory").MemoryDocument>;
  onMemoryChanged(listener: () => void): () => void;
  open(sessionId?: string, settings?: boolean): Promise<void>;
  onWorkspaceView?(listener: (open:boolean) => void): () => void;
  onOpenSettings(listener: () => void): () => void;
  openSetupChat(prompt: string): Promise<void>;
  onSetupPrompt(listener: (prompt: string) => void): () => void;
  view(historyLimit?: number,includePlatform?:true): Promise<MintBotView>;
  cachedHistory(instanceId: string, historyLimit?: number): Promise<MintBotCachedHistory | undefined>;
  models(): Promise<MintBotModel[]>;
  providers(): Promise<import("./platform-presets").ApiProvidersData>;
  saveProviders(data: import("./platform-presets").ApiProvidersData, instanceId?: string): Promise<import("./platform-presets").ApiProvidersData>;
  onProviderSettingsChanged(listener: () => void): () => void;
  onGroupTrafficAlert?(listener: (group: import("./mibo-connections").MiBoGroupTraffic) => void): () => void;
  beginWeixinLogin(input: import("./mibo-connections").MiBoWeixinLoginRequest): Promise<import("./mibo-connections").MiBoHostConnections>;
  submitWeixinLoginPin(input: import("./mibo-connections").MiBoWeixinLoginPin): Promise<import("./mibo-connections").MiBoHostConnections>;
  cancelWeixinLogin(input: import("./mibo-connections").MiBoWeixinLoginCancel): Promise<import("./mibo-connections").MiBoHostConnections>;
  hostConnections(): Promise<import("./mibo-connections").MiBoHostConnections>;
  hostGroupResources(input: import("./mibo-group-resources").GroupResourceTarget & import("./mibo-group-resources").GroupResourceAction): Promise<import("./mibo-group-resources").GroupResources>;
  saveHostConnection(input: import("./mibo-connections").MiBoSaveHostConnection | import("./mibo-connections").MiBoSaveGroupDefaults | import("./mibo-connections").MiBoSaveDisplayPreference): Promise<import("./mibo-connections").MiBoHostConnections>;
  recognizeConnectionImage?(png: ArrayBuffer): Promise<Array<{ text: string; confidence: number; x: number; y: number; width: number; height: number }> | null>;
  clearHostConnectionHistory(input: import("./mibo-connections").MiBoClearHostConnectionHistory): Promise<import("./mibo-connections").MiBoHostConnections>;
  importProvider(instanceId:string, provider:string):Promise<void>;
  imageSettings(instanceId:string):Promise<MiBoImageSettings | null>;
  saveImageSettings(data:Pick<MiBoImageSettings,"enabled"|"source">|import("./native-ai").NativeAiEdit, instanceId:string):Promise<void>;
  hostWebSettings(): Promise<import("./web-access").MiBoWebStatus>;
  saveHostWebSettings(data: import("./web-access").MiBoWebUpdate): Promise<import("./web-access").MiBoWebStatus>;
  providerCatalog(provider: string): Promise<import("./mibo-runtime").MiBoProviderCatalog>;
  devices(): Promise<import("./mibo-runtime").MiBoDeviceInfo[]>;
  deviceSettings(action: import("./mibo-runtime").MiBoDeviceSettingsAction): Promise<import("./mibo-runtime").MiBoDeviceSettingsResult>;
  /** 手机端配对：待确认清单与两个决定（连接信息在用户点「允许」后才经加密通道下发）。 */
  pendingMobilePairs(): Promise<import("./mibo-runtime").MiBoMobilePairRequest[]>;
  acceptMobilePair(requestId: string): Promise<{ ok: boolean }>;
  rejectMobilePair(requestId: string): Promise<{ ok: boolean }>;
  onMobilePairRequest(listener: (request?: import("./mibo-runtime").MiBoMobilePairRequest) => void): () => void;
  /** 扫码连接用的本机地址与 App 通道端口（Bot 窗口拿不到 mobileWeb / mobileTerminal，由主进程给） */
  mobilePairingTarget(): Promise<{ hosts: string[]; port: number; enabled: boolean }>;
  onDevicesChanged(listener: () => void): () => void;
  pickAttachments(kind: MintBotAttachmentKind): Promise<MintBotAttachment[]>;
  addAttachments(files: MintBotUpload[]): Promise<MintBotAttachment[]>;
  attachmentImage(id: string): Promise<string | undefined>;
  sentAttachmentImages(ref: string): Promise<string[]>;
  removeAttachment(id: string): Promise<void>;
  send(text: string, requestId: string | undefined, source: MintBotSource | undefined, attachmentIds: string[] | undefined, boundary: MintBotBoundary & {
    instanceId?:string; replyToRef?:string; replyToNotice?:string; topicId?:string;
  }): Promise<"accepted" | "recorded">;
  stopReply(turnId: string): Promise<void>;
  topics(): Promise<MintBotTopicSummary[]>;
  followUps(): Promise<WatchListRow[]>;
  editFollowUp(change: WatchChange): Promise<WatchListRow>;
  topic(topicId: string, historyLimit?: number): Promise<MintBotTopicView>;
  refreshTasks(): Promise<void>;
  openDelivery(id: string): Promise<void>;
  browseDelivery(id: string): Promise<void>;
  previewDelivery(id: string): Promise<import("./chat-assets").AssetPreview>;
  releaseDeliveryPreview(url: string): Promise<void>;
  listTasks(): Promise<MintBotTaskSummary[]>;
  sessionDirectory(): Promise<MintBotSessionGroup[]>;
  followSession(projectId:string, sessionId:string): Promise<string>;
  setTaskPaused(taskId:string, runId:string, paused:boolean): Promise<void>;
  taskConversation(taskId: string, runId: string): Promise<MintBotMessage[]>;
  taskInput(taskId: string, runId: string, version: number, action: "note" | "scope" | "continue", text: string, requestId: string, answerTo?: string, requiresReport?: boolean): Promise<{version:number;status:string;runId?:string}>;
  taskRuns(taskId: string): Promise<MintBotTaskRun[]>;
  stopResearch(taskId: string, runId: string): Promise<void>;
  onTasksChanged(listener: () => void): () => void;
  onHostUpdate?(listener: (offer?: import("./mibo-runtime").MiBoHostUpdate)=>void): ()=>void;
  onChange(listener: () => void): () => void;
}

export type MintBotAttachmentKind = "image" | "file";

export type MintBotTaskState = "recorded" | "submitted" | "received" | "running" | "queued" | "stopping"
  | "stopped" | "uncertain" | "result" | "failed" | "interrupted" | "waiting" | "attention";

export interface MintBotSessionGroup {
  id: string;
  name: string;
  projectId?: string;
  sessions: Array<{
    id: string;
    kind: "main" | "temporary" | "development";
    title: string;
    state?: MintBotTaskState | "idle";
    taskId?: string;
  }>;
}

export interface MintBotTaskSummary {
  /** Captured from this worker's live SDK session when Pi accepts its prompt. Never inferred from today's defaults. */
  executedModel?: {provider:string; id:string; name?:string};
  executedThinking?: string;
  id: string;
  runId: string;
  revision: number;
  kind: "research" | "work" | "session" | "parent" | "dialogue";
  title: string;
  instruction: string;
  state: MintBotTaskState;
  projectId?: string;
  projectName?: string;
  roleName?: string;
  agentId?: string;
  researchScope?: "public" | "project" | "isolated";
  sessionId?: string;
  paused?: boolean;
}

export interface MintBotReadCheck {
  tool: string;
  action?: string;
  projectId?: string;
  sessionId?: string;
  baselineCallId: string;
  workspaceId?: string;
  criteria?: string;
  evidence?: boolean;
  baseline?: { total?: number; returned?: number; offset?: number; nextOffset?: number | null };
}

export interface MintBotVerificationTarget {
  id: string;
  label: string;
  command: string;
  expectedExitCode?: number | "nonzero";
}

export interface MintBotCommandReceipt {
  attemptId: string;
  startedOrder: number;
  verificationId?: string;
  commandKey?: string;
  processId?: string;
  exitCode?: number;
  interrupted?: string;
}

export type MintBotTaskSender = "mibo" | "user" | "worker" | "host";

interface MintBotTaskMessageOrigin {
  sender?: MintBotTaskSender;
  recordedAt?: number;
  order?: number;
}

export interface MintBotTaskRun extends MintBotTaskSummary {
  /** Host snapshot; public task APIs return only the template reference and observed loadout. */
  trackedSession?: boolean;
  sessionMode?: "steer" | "followUp";
  canGuide?: boolean;
  preparedRole?: PreparedRole;
  workerSettings?: MintBotWorkerSettings;
  executionRole?: { id: string | null; revision?: string; profile: TemplateProfile };
  executionTools?: string[];
  executionMode?: string;
  /** Target resolved by the host before a project worker is admitted. */
  requiresCommand?: boolean;
  verificationTargets?: MintBotVerificationTarget[];
  expectedVerificationExit?: number | "nonzero";
  requiresReport?: boolean;
  files?: {id:string;path:string;size?:number}[];
  workspace?: { cwd: string; directoryId: string; permissionMode: "readonly" | "standard" | "full"; permissionSessionId?: string };
  muted?: boolean;
  finalOnly?: boolean;
  reportPath?: string;
  noWeb?: boolean;
  receivedDay?: string;
  /** Source days for a worker continuation assembled from separate request parts. Host-only. */
  instructionDays?: {start:number; end:number; day?:string}[];
  followUpDay?: string;
  result?: string;
  error?: string;
  /** Older execution peers omit pagination; capped values must not be called complete. */
  legacyCoverage?:{result:boolean;error:boolean;reports:boolean};
  requestId?: string;
  /** Durable inputs for a new execution of this same task. Host-only. */
  handoffMaterials?: string;
  decisionAnswer?: { id: string; text: string };
  carryDecisions?: boolean;
  followUp?: string;
  parentRunId?: string;
  mainReview?: { outcome:"pending" | "reviewing" | "interrupted" | "delivered" | "partial" | "needs_user" | "continued" | "noted"; text?:string };
  condition?: { when: "results" | "decision"; evidenceRequired?: "reports" | "test_runs" | "passing_tests"; recheck?: MintBotReadCheck; notify: boolean; sources: string[] };
  effectiveInstruction?: string;
  effectiveDay?: string;
  assignment?: { sender: Exclude<MintBotTaskSender, "worker">; recordedAt: number };
  /** Latest intake sequence, used for optimistic updates. */
  scopeVersion?: number;
  requiredScopeVersion?: number;
  inbox?: (MintBotTaskMessageOrigin & {
    text: string;
    kind?: "note" | "scope";
    answerTo?: string;
    status: "pending" | "attempted" | "included" | "unused" | "unknown" | "superseded";
    version: number;
    includedAt?: number;
  })[];
  reports?: (MintBotTaskMessageOrigin & {
    id?: string;
    sessionId?: string;
    executionId?: string;
    refs?: string[];
    text: string;
    kind: "progress" | "finding" | "decision" | "incomplete" | "final" | "operation" | "command_exit";
    version: number;
    decision?: { id: string; state: "open" | "answered" | "resolved" | "superseded" };
    command?: MintBotCommandReceipt;
  })[];
}

export interface MintBotAttachment { id: string; name: string; fingerprint: string; isImage?: true }
export interface MintBotUpload { name: string; type: string; data: ArrayBuffer; pastedText?: true }
export interface MintBotModel extends MintBotModelRef { providerLabel: string; label: string; thinking: ThinkingLevelValue[]; isDefault: boolean }
