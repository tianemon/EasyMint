import type { PreparedRole, TemplateProfile } from "./agent-templates";
import type { ThinkingLevelValue } from "./thinking-levels";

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

export interface MintBotRoleSettings { personality: string; rules: string }
export interface MintBotRoleSnapshot extends MintBotRoleSettings { revision: string }

export interface MintBotProfile {
  name: string;
  style: MintBotStyle;
  model?: MintBotModelRef;
  chatThinking?: MintBotChatThinking;
  automaticFollowUps?: boolean;
}

export interface MintBotMessage {
  role: "user" | "assistant";
  requestId?: string;
  replyTopic?: { id: string; title: string };
  issue?: string;
  noticeId?: string;
  text: string;
  reaction?: string;
  attachments?: string;
  attachedFileNames?: string[];
  imageCount?: number;
  files?: {id:string;path:string}[];
}

export interface MintBotSource {
  projectId: string | null;
  sessionId?: string;
}

export interface MintBotAvailability {enabled:boolean;generation:string;revision:number;link?:import("./mibo-runtime").MiBoLinkStatus}
export interface MintBotCompanionState {
  generation:string;
  phase:"idle"|"working"|"reviewing"|"waiting";
  notice?: { sequence:number; outcome:"completed"|"failed" };
}
export interface MintBotBoundary {generation:string;sequence:number}
export interface MintBotChatMessage extends MintBotMessage {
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

export interface MintBotView extends MintBotBoundary, MintBotHistoryPage {
  profile: MintBotProfile;
  target: MintBotSource | null;
  inputError?: string;
  busy: boolean;
  turnId?: string;
  replyCount: number;
  draftAttachments: MintBotAttachment[];
}

export interface MintBotApi {
  availability(mode?: "history"):Promise<MintBotAvailability>;
  configure(change:MintBotAvailability & {clear:boolean}):Promise<void>;
  activity():Promise<void>;
  profile(): Promise<MintBotProfile>;
  roleSettings(): Promise<MintBotRoleSnapshot>;
  saveRoleSettings(role: MintBotRoleSettings | null, revision: string): Promise<MintBotRoleSnapshot>;
  unread(): Promise<number>;
  companionState(): Promise<MintBotCompanionState>;
  onCompanionChanged(listener: (state:MintBotCompanionState) => void): () => void;
  markRead(generation: string, replyCount: number): Promise<boolean>;
  saveProfile(name?: string, preferences?: { style?: MintBotStyle; chatThinking?: MintBotChatThinking; model?: MintBotModelRef | null; automaticFollowUps?: boolean }): Promise<MintBotProfile>;
  clearHistory(expected: MintBotAvailability): Promise<void>;
  readMemory(): Promise<import("./memory").MemoryDocument>;
  saveMemory(content: string, hash: string): Promise<import("./memory").MemoryDocument>;
  onMemoryChanged(listener: () => void): () => void;
  open(sessionId?: string, settings?: boolean): Promise<void>;
  onOpenSettings(listener: () => void): () => void;
  openSetupChat(prompt: string): Promise<void>;
  onSetupPrompt(listener: (prompt: string) => void): () => void;
  view(historyLimit?: number): Promise<MintBotView>;
  cachedHistory(instanceId: string, historyLimit?: number): Promise<MintBotCachedHistory | undefined>;
  models(): Promise<MintBotModel[]>;
  providers(): Promise<import("./platform-presets").ApiProvidersData>;
  saveProviders(data: import("./platform-presets").ApiProvidersData): Promise<import("./platform-presets").ApiProvidersData>;
  onProviderSettingsChanged(listener: () => void): () => void;
  providerCatalog(provider: string): Promise<import("./mibo-runtime").MiBoProviderCatalog>;
  devices(): Promise<import("./mibo-runtime").MiBoDeviceInfo[]>;
  deviceSettings(action: import("./mibo-runtime").MiBoDeviceSettingsAction): Promise<import("./mibo-runtime").MiBoDeviceSettingsResult>;
  onDevicesChanged(listener: () => void): () => void;
  pickAttachments(kind: MintBotAttachmentKind): Promise<MintBotAttachment[]>;
  addAttachments(files: MintBotUpload[]): Promise<MintBotAttachment[]>;
  attachmentImage(id: string): Promise<string | undefined>;
  sentAttachmentImages(ref: string): Promise<string[]>;
  removeAttachment(id: string): Promise<void>;
  send(text: string, requestId: string | undefined, source: MintBotSource | undefined, attachmentIds: string[] | undefined, boundary: MintBotBoundary & {
    instanceId?:string; replyToNotice?:string; topicId?:string;
  }): Promise<"accepted" | "recorded">;
  stopReply(turnId: string): Promise<void>;
  topics(): Promise<MintBotTopicSummary[]>;
  topic(topicId: string, historyLimit?: number): Promise<MintBotTopicView>;
  refreshTasks(): Promise<void>;
  openDelivery(id: string): Promise<void>;
  listTasks(): Promise<MintBotTaskSummary[]>;
  sessionDirectory(): Promise<MintBotSessionGroup[]>;
  followSession(projectId:string, sessionId:string): Promise<string>;
  setTaskPaused(taskId:string, runId:string, paused:boolean): Promise<void>;
  taskConversation(taskId: string, runId: string): Promise<MintBotMessage[]>;
  taskInput(taskId: string, runId: string, version: number, action: "note" | "scope" | "continue", text: string, requestId: string, answerTo?: string): Promise<{version:number;status:string;runId?:string}>;
  taskRuns(taskId: string): Promise<MintBotTaskRun[]>;
  stopResearch(taskId: string, runId: string): Promise<void>;
  onTasksChanged(listener: () => void): () => void;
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
  id: string;
  runId: string;
  revision: number;
  kind: "research" | "work" | "session" | "parent";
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
  files?: {id:string;path:string}[];
  workspace?: { cwd: string; directoryId: string; permissionMode: "readonly" | "standard" | "full"; permissionSessionId?: string };
  muted?: boolean;
  finalOnly?: boolean;
  reportPath?: string;
  noWeb?: boolean;
  receivedDay?: string;
  followUpDay?: string;
  result?: string;
  error?: string;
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
