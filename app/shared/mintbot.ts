export interface MintBotProfile {
  name: string;
  avatar: string | null;
  web: boolean;
}

export interface MintBotMessage {
  role: "user" | "assistant";
  text: string;
}

export interface MintBotSource {
  projectId: string | null;
  sessionId?: string;
}

export interface MintBotView {
  profile: MintBotProfile;
  target: { projectId: string; project: string; session: string | null; sessionId?: string } | null;
  messages: MintBotMessage[];
  busy: boolean;
  turnId?: string;
  pending?: string;
  hasOlder: boolean;
}

export interface MintBotApi {
  profile(): Promise<MintBotProfile>;
  saveProfile(name: string, web: boolean): Promise<MintBotProfile>;
  chooseAvatar(): Promise<MintBotProfile>;
  resetAvatar(): Promise<MintBotProfile>;
  open(sessionId?: string): Promise<void>;
  view(historyLimit?: number): Promise<MintBotView>;
  send(text: string, requestId?: string, source?: MintBotSource): Promise<"sent" | "recorded">;
  stopReply(turnId: string): Promise<void>;
  refreshTasks(): Promise<void>;
  listTasks(): Promise<MintBotTaskSummary[]>;
  taskRuns(taskId: string): Promise<MintBotTaskRun[]>;
  stopResearch(taskId: string, runId: string): Promise<void>;
  reviseResearch(taskId: string, runId: string, instruction: string, followUp?: boolean): Promise<void>;
  onTasksChanged(listener: () => void): () => void;
  onChange(listener: () => void): () => void;
}

export type MintBotTaskState = "recorded" | "submitted" | "received" | "running" | "queued" | "stopping"
  | "stopped" | "uncertain" | "result" | "failed" | "interrupted" | "waiting" | "attention";

export interface MintBotTaskSummary {
  id: string;
  runId: string;
  revision: number;
  kind: "research" | "session" | "parent";
  title: string;
  instruction: string;
  state: MintBotTaskState;
  projectId?: string;
  projectName?: string;
  agentId?: string;
  sessionId?: string;
}

export interface MintBotTaskRun extends MintBotTaskSummary {
  result?: string;
  error?: string;
  requestId?: string;
  followUp?: string;
  parentRunId?: string;
  condition?: { when: "results" | "decision"; notify: boolean; sources: string[] };
  effectiveInstruction?: string;
  scopeVersion?: number;
  inbox?: { text: string; status: "pending" | "attempted" | "included" | "unused" | "unknown" | "superseded"; version: number }[];
  reports?: { text: string; kind: "finding" | "decision" | "final"; version: number }[];
}
