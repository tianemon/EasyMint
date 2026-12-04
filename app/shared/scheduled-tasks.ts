import type { ThinkingLevelValue } from "./thinking-levels";

export interface ScheduleTime {
  repeat: "once" | "daily" | "weekly";
  timeZone: string;
  time: string;
  date?: string;
  weekday?: number;
}

export interface ScheduleModel { provider: string; id: string }

export type ScheduledSessionTarget =
  | { kind: "development"; sessionId: string; projectId?: string; cwd: string }
  | { kind: "mintbot"; generation: string; requestId: string };

export interface ScheduledTaskInput {
  title: string;
  instructions: string;
  kind: "reminder" | "agent";
  schedule: ScheduleTime;
  projectId?: string;
  notification?: "important" | "all" | "none";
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

export interface ScheduledTaskEntry { task: ScheduledTask; runs: ScheduledRun[] }
export interface ScheduledTaskOptions {
  projects: Array<{ id: string; name: string; path: string }>;
  models: Array<ScheduleModel & { name: string; providerName: string; thinking: ThinkingLevelValue[] }>;
}

export type ScheduledTaskChange =
  | { action: "create"; input: ScheduledTaskInput }
  | { action: "edit"; id: string; revision: number; input: ScheduledTaskInput }
  | { action: "pause" | "resume" | "end" | "run"; id: string; revision: number };

export interface ScheduledTaskApi {
  list(): Promise<ScheduledTaskEntry[]>;
  options(): Promise<ScheduledTaskOptions>;
  update(change: ScheduledTaskChange): Promise<ScheduledTask>;
  onChanged(listener: () => void): () => void;
  onNotice(listener: (notice: { title: string; body: string }) => void): () => void;
}
