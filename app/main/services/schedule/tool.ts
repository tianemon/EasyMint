import { getDefineToolFn } from "../pi-sdk";
import type { ScheduledTasks } from "./service";
import type { ScheduledSessionTarget } from "../../../shared/scheduled-tasks";

export async function createScheduleTool(service: ScheduledTasks, getTarget: () => ScheduledSessionTarget, onSaved?: () => void) {
  const define = await getDefineToolFn();
  return define({
    name: "create_scheduled_task",
    label: "创建定时任务",
    executionMode: "sequential",
    description: "在用户明确要求以后提醒或定时执行时登记本机计划。到时提醒直接显示保存的正文。定时执行默认在发起计划的会话里接着做。任务可在应用设置的定时任务里查看、再执行或停止。工具返回登记回执，请在对话里告诉用户登记了什么。",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "用户能识别的简短标题。" },
        instructions: { type: "string", description: "提醒正文，或 Agent 到时需要执行的完整说明。" },
        kind: { type: "string", enum: ["reminder", "agent"] },
        repeat: { type: "string", enum: ["once", "daily", "weekly"] },
        time: { type: "string", description: "本地时钟的 24 小时格式 HH:mm。" },
        timeZone: { type: "string", description: "IANA 时区，例如 Asia/Shanghai，省略则用当前系统时区。" },
        date: { type: "string", description: "单次提醒或执行所用日期 YYYY-MM-DD。" },
        weekday: { type: "integer", minimum: 0, maximum: 6, description: "每周计划所用星期。0 是周日，1 是周一。" },
        notification: { type: "string", enum: ["important", "all", "none"], description: "执行结果通知方式，默认重要更新。" },
        newSession: { type: "boolean", description: "明确要每次开独立会话时设为 true，默认唤醒当前会话。" },
      },
      required: ["title", "instructions", "kind", "repeat", "time"], additionalProperties: false,
    },
    execute: async (_id: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const { title, instructions, kind, repeat, time, timeZone, date, weekday, notification, newSession } = params;
      const origin = getTarget();
      const task = service.save({
        title, instructions, kind, notification, newSession,
        projectId: kind === "agent" && origin.kind === "development" ? origin.projectId : undefined,
        schedule: { repeat, time, timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, date, weekday },
      }, undefined, origin);
      onSaved?.();
      return {
        content: [{ type: "text" as const, text: JSON.stringify({
          id: task.id, title: task.title, kind: task.kind, schedule: task.schedule,
          nextAt: task.nextAt === null ? null : new Date(task.nextAt).toISOString(), state: task.state, projectId: task.projectId,
        }) }],
        details: undefined,
      };
    },
  });
}

export async function createImportantUpdateTool(mark: () => void) {
  const define = await getDefineToolFn();
  return define({
    name: "mark_important_update",
    label: "标记重要更新",
    description: "本次定时执行发现新的关键结果、变化或需要用户处理的阻塞时调用。实际报告写进最终答复。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      mark();
      return { content: [{ type: "text" as const, text: "已标记为重要更新。" }], details: undefined };
    },
  });
}

export async function createAssistantScheduleReadTool(service: ScheduledTasks, generation: string) {
  const define = await getDefineToolFn();
  return define({
    name: "read_scheduled_tasks",
    label: "查看本对话的定时任务",
    description: "用户问本对话有哪些定时计划、上次何时跑或查到了什么时调用。给出计划 ID 时读取该计划最近的运行结果。",
    parameters: { type: "object", properties: { id: { type: "string" } }, additionalProperties: false },
    execute: async (_id: string, params: { id?: string }, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const entries = service.list().filter(({ task }) => task.sessionTarget?.kind === "mintbot" && task.sessionTarget.generation === generation);
      const entry = params.id && entries.find(({ task }) => task.id === params.id);
      if (params.id && !entry) throw new Error("当前对话找不到这项定时计划。");
      const summarize = ({ task, runs }: typeof entries[number]) => ({
        id: task.id, title: task.title, state: task.state, schedule: task.schedule,
        nextAt: task.nextAt, latest: runs[0] && { state: runs[0].state, at: runs[0].scheduledAt },
      });
      const result = entry ? { ...summarize(entry), runs: entry.runs.slice(0, 3).map(run => ({ ...run, result: run.result?.slice(0, 3_000) })) }
        : entries.slice(0, 15).map(summarize);
      return { content: [{ type: "text" as const, text: JSON.stringify(result) }], details: undefined };
    },
  });
}
