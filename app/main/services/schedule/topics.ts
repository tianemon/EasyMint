import type { MintBotTopicDetails } from "../../../shared/mintbot";
import type { ScheduledRun, ScheduledTaskEntry } from "../../../shared/scheduled-tasks";

const runStates: Record<ScheduledRun["state"], string> = {
  queued: "等待执行", running: "正在执行", completed: "已完成", failed: "执行失败",
  missed: "已错过", interrupted: "已中断",
};

/** Read-only projection: the schedule store remains the only authority for plan/run state. */
export function scheduledTopic({ task, runs, createdAt }: ScheduledTaskEntry, sourceAt?: number): MintBotTopicDetails {
  const last = runs[0];
  const running = last?.state === "running" || last?.state === "queued";
  const state = running ? "running" : task.state === "active" || task.state === "paused" ? "waiting"
    : task.schedule.repeat === "once" && last?.state === "completed" ? "completed" : "ended";
  const next = task.nextAt === null ? undefined : new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "short", timeStyle: "short", timeZone: task.schedule.timeZone,
  }).format(task.nextAt);
  const summary = [task.kind === "reminder" ? "定时提醒" : "定时执行",
    task.state === "paused" ? "已暂停" : task.state === "ended" ? "已结束" : next && `下次 ${next}（${task.schedule.timeZone}）`,
    last && `最近一次：${runStates[last.state]}`].filter(Boolean).join(" · ");
  return {
    id: task.id, scheduleId: task.id, title: task.title, state, summary,
    updatedAt: last?.scheduledAt ?? createdAt ?? sourceAt ?? task.schedule.intervalAnchor ?? 0,
    progress: runs.slice().reverse().map(run => ({
      id: run.id, text: runStates[run.state], timestamp: run.scheduledAt,
    })),
  };
}
