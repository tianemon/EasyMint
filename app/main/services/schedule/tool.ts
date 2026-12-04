import { getDefineToolFn } from "../pi-sdk";
import type { ScheduledTasks } from "./service";

export async function createScheduleTool(service: ScheduledTasks, getProject: () => string | undefined) {
  const define = await getDefineToolFn();
  return define({
    name: "create_scheduled_task",
    label: "创建定时任务",
    executionMode: "sequential",
    description: "在用户明确要求以后提醒或定时执行时登记本机计划。提醒到时间直接通知，不会执行说明。执行计划使用独立会话，工作区默认当前项目，模型默认全局配置。任务可在应用设置的定时任务里查看或停止。工具只返回登记回执，请在对话里告诉用户登记了什么。",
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
        newSession: { type: "boolean", description: "每次执行开启独立新会话，默认复用本计划的会话。" },
      },
      required: ["title", "instructions", "kind", "repeat", "time"], additionalProperties: false,
    },
    execute: async (_id: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const { title, instructions, kind, repeat, time, timeZone, date, weekday, notification, newSession } = params;
      const task = service.save({
        title, instructions, kind, notification, newSession,
        projectId: kind === "agent" ? getProject() : undefined,
        schedule: { repeat, time, timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, date, weekday },
      });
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
