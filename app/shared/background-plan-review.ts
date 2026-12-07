import type { ScheduleTime, ScheduledTaskInput } from "./scheduled-tasks";

export type BackgroundPlanKind = "reminder" | "scheduledAgent";

export interface BackgroundPlanReview {
  id: string;
  kind: BackgroundPlanKind;
  title: string;
  description: string;
  schedule?: ScheduleTime;
  target?: string;
  newSession?: boolean;
  notification?: ScheduledTaskInput["notification"];
}
