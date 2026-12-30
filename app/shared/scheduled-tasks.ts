import type { ThinkingLevelValue } from "./thinking-levels";
import type { BackgroundPlanReview } from "./background-plan-review";

export interface ScheduleTime {
  repeat: "once" | "daily" | "weekly" | "interval";
  timeZone: string;
  time: string;
  date?: string;
  weekday?: number;
  intervalMinutes?: number;
  /** Persisted cadence origin (set by the scheduler, not the user). */
  intervalAnchor?: number;
}

export interface ScheduleModel { provider: string; id: string }

export type ScheduledSessionOperation =
  | { action: "create" | "create_and_send"; projectId: string; sessionId?: never }
  | { action: "send" | "follow"; projectId: string; sessionId: string };
export type BoundScheduledSessionOperation = ScheduledSessionOperation & { workspaceId: string };

/** Legacy persisted plan metadata. MiBo does not use it as authorization. */
export interface ScheduledFileTarget { path: string; projectId?: string; workspaceId?: string }
export type ScheduledSessionTarget =
  | { kind: "development"; sessionId: string; projectId?: string; cwd: string }
  | { kind: "mintbot"; generation: string; requestId: string; agentSessionId?: string; ownerBindings?:Record<string,string>; sessionOperations?: BoundScheduledSessionOperation[]; fileTargets?: ScheduledFileTarget[] };

export interface ScheduledTaskInput {
  title: string;
  instructions: string;
  kind: "reminder" | "agent";
  schedule: ScheduleTime;
  projectId?: string;
  notification?: "important" | "all" | "none";
  reminderDelivery?: "notification" | "conversation";
  newSession?: boolean;
  model?: ScheduleModel;
  thinking?: ThinkingLevelValue;
}

export interface ScheduledTask extends ScheduledTaskInput {
  id: string;
  sessionTarget?: ScheduledSessionTarget;
  revision: number;
  state: "active" | "paused" | "ended";
  nextAt: number | null;
}

export interface ScheduledRun {
  id: string;
  scheduledAt: number;
  state: "queued" | "running" | "completed" | "failed" | "missed" | "interrupted";
  result: string | null;
}

export interface ScheduledTaskEntry { task: ScheduledTask; runs: ScheduledRun[]; createdAt?: number }
export interface ScheduledTaskOptions {
  projects: Array<{ id: string; name: string; path: string }>;
  models: Array<ScheduleModel & { name: string; providerName: string; thinking: ThinkingLevelValue[] }>;
}

export type ScheduledTaskChange =
  | { action: "create"; input: ScheduledTaskInput }
  | { action: "edit"; id: string; revision: number; input: ScheduledTaskInput }
  | { action: "stop_run"; runId: string }
  | { action: "pause" | "resume" | "end" | "run"; id: string; revision: number };

export interface ScheduledTaskApi {
  list(): Promise<ScheduledTaskEntry[]>;
  options(): Promise<ScheduledTaskOptions>;
  update(change: ScheduledTaskChange): Promise<ScheduledTask | { id: string; runId: string; stopRequested: boolean }>;
  reviews(sessionId: string): Promise<BackgroundPlanReview[]>;
  decideReview(sessionId: string, id: string, approved: boolean): Promise<void>;
  onReviewsChanged(listener: (sessionId: string) => void): () => void;
  onChanged(listener: () => void): () => void;
  onNotice(listener: (notice: { title: string; body: string }) => void): () => void;
}

// Paired screens need neither workspace paths nor execution logs and instructions.
export function scheduleSummary({id, title, revision, state, kind, nextAt, schedule}: ScheduledTask) {
  return {id, title, revision, state, kind, nextAt, schedule};
}
