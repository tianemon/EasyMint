import { getDefineToolFn } from "../pi-sdk";
import { z } from "zod";
import { backgroundPlanReviews } from "../background-plan-review";
import { broadcast } from "../ipc-broadcast";
import { scheduledDefinition } from "./service";
import type { ScheduledTasks } from "./service";
import type { BoundScheduledSessionOperation, ScheduledSessionOperation, ScheduledSessionTarget, ScheduledTask, ScheduledTaskEntry } from "../../../shared/scheduled-tasks";

const timing = {
  repeat: { type: "string", enum: ["once", "daily", "weekly", "interval"] },
  time: { type: "string", description: "非 interval 必填：当地时间 HH:mm，例如 17:00。" },
  intervalMinutes: { type: "integer", minimum: 1, maximum: 10_080, description: "仅 interval：每隔多少分钟运行，计划生效后等一个间隔触发第一次。" },
  timeZone: { type: "string", description: "IANA 时区，例如 Asia/Shanghai。" },
  date: { type: "string", description: "单次计划日期 YYYY-MM-DD。" },
  weekday: { type: "integer", minimum: 0, maximum: 6, description: "每周计划星期。0 是周日，1 是周一。" },
};
const notificationPolicy = { type: "string", enum: ["important", "all", "none"],
  description: "执行结果的通知方式。important 只报重要变化，all 每次交付，none 仅保留记录。用户要求每次回复时用 all，默认 important。" };
const targetInput = z.object({
  projectId: z.string().trim().min(1),
  sessionId: z.string().trim().min(1).max(256),
}).strict();
const operationProject = z.string().trim().min(1);
const scheduledOperations = z.array(z.union([
  z.object({action:z.enum(["create","create_and_send"]),projectId:operationProject,userAuthorization:z.string().trim().min(1).optional()}).strict(),
  z.object({action:z.enum(["send","follow"]),...targetInput.shape}).strict(),
])).min(1).max(32);
const sessionOperationsParameter = {
  type:"array", minItems:1, maxItems:32,
  description:"计划获准执行的普通开发会话操作。create 建空会话，create_and_send 同时提交首条消息，均需 userAuthorization。send 和 follow 需指定已有 sessionId。",
  items:{type:"object",additionalProperties:false,required:["action","projectId"],properties:{
    action:{type:"string",enum:["create","create_and_send","send","follow"]}, projectId:{type:"string"}, sessionId:{type:"string"}, userAuthorization:{type:"string",description:"本条用户消息中明确授权按计划新建普通开发会话的原话。"},
  }},
};
const receipt = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: undefined });
function modelPlan(task: ScheduledTask) {
  const { id, revision, kind, title, state, schedule, nextAt, notification, newSession, sessionTarget } = task;
  const nextLocal = nextAt === null ? null : new Date(nextAt).toLocaleString("sv-SE", {
    timeZone: schedule.timeZone, dateStyle: "short", timeStyle: "short",
  });
  const target = kind === "agent" && (newSession || !sessionTarget) ? { kind: "independent" }
    : sessionTarget?.kind === "mintbot" && sessionTarget.agentSessionId ? {kind:"session",sessionId:sessionTarget.agentSessionId}
    : sessionTarget?.kind === "development" ? { kind: "development", projectId: sessionTarget.projectId, sessionId: sessionTarget.sessionId }
    : { kind: sessionTarget?.kind ?? "desktop", ...(sessionTarget?.kind === "mintbot" && sessionTarget.sessionOperations ? {sessionOperations:sessionTarget.sessionOperations.map(({workspaceId: _,...scope}) => scope)} : {}) };
  return { id, revision, kind, title, state, schedule, nextAt, nextLocal, notification, newSession, target };
}

export async function createScheduleTool(service: ScheduledTasks, getOrigin: () => ScheduledSessionTarget, bot?: {
  saved: (id: string) => void;
  runId?: string;
  currentAgent?:string;
  resolveAgent?(sessionId:string):string;
  bindSessionOperation?(scope:ScheduledSessionOperation,userAuthorization?:string): Promise<BoundScheduledSessionOperation>;
  resolveTarget(input: z.infer<typeof targetInput>): Promise<Extract<ScheduledSessionTarget, { kind: "development" }>>;
}) {
  const define = await getDefineToolFn();
  return define({
    name: "create_scheduled_task",
    label: "创建定时任务",
    executionMode: "sequential",
    description: bot
      ? "创建定时提醒或执行计划，返回计划 ID、目标和下次触发时间。执行目标创建后不可更换。"
      : "用户明确要求以后提醒或定时执行时，准备本机计划以供用户确认。收到 awaiting_confirmation 时，告诉用户已拟好计划，确认后才开始生效。定时执行默认在发起计划的会话里接着做。",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "用户能识别的简短标题。" },
        instructions: { type: "string", description: bot ? "reminder 填提醒正文，agent 填到时执行的完整要求。跨渠道交付用 agent，写明目标渠道和内容。" : "提醒正文，或 Agent 到时需要执行的完整说明。" },
        kind: { type: "string", enum: ["reminder", "agent"] },
        ...timing,
        notification: bot ? { ...notificationPolicy,
          description: "默认 important。执行结果只报重要变化，all 每次交付，none 只保留结果记录。固定文字提醒总发原 MiBo 对话，设为 none 时不额外发通知。" }
          : notificationPolicy,
        ...(bot ? { reminderDelivery: { type: "string", enum: ["notification", "conversation"],
          description: "notification 直接将固定提醒写入主对话。conversation 在原对话唤醒 MiBo 回应或操作。" } } : {}),
        newSession: { type: "boolean", description: "执行计划默认唤醒当前会话，明确要每次开独立会话时设为 true。" },
        ...(bot?.bindSessionOperation ? {sessionOperations:sessionOperationsParameter} : {}),
        ...(bot ? { target: {
          type: "object",
          description: bot.resolveAgent ? "指定 MiBo 会话只填 sessionId，定时执行时启动该会话的一轮工作。普通开发会话另需 projectId。与 newSession 互斥。" : "指定已有开发会话的项目 ID 和会话 ID。到点直接唤醒该会话，与 newSession 互斥。",
          properties: { projectId: { type: "string" }, sessionId: { type: "string" } },
          required: bot.resolveAgent ? ["sessionId"] : ["projectId", "sessionId"], additionalProperties: false,
        } } : {}),
      },
      required: ["title", "instructions", "kind", "repeat"], additionalProperties: false,
    },
    execute: async (callId: string, params: Record<string, unknown>, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const { title, instructions, kind, repeat, time, timeZone, date, weekday, intervalMinutes, notification, newSession, reminderDelivery } = params;
      let origin = getOrigin();
      const input = {
        title, instructions, kind, notification, newSession, reminderDelivery,
        projectId: kind === "agent" && origin.kind === "development" ? origin.projectId : undefined,
        schedule: { repeat, time, timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, date, weekday, intervalMinutes },
      };
      if (origin.kind === "mintbot") {
        if (params.target !== undefined && (!bot || newSession === true)) throw new Error("请选择已有会话或每次新建会话。");
        if (reminderDelivery === "notification" && (kind !== "reminder" || params.target !== undefined))
          throw new Error("固定文字提醒会发到原 MiBo 对话；指定其他会话执行时请选择会话提醒。");
        if (params.fileTargets !== undefined) throw new Error("不需要预绑文件目标，请把交付要求写入计划说明。");
        if (params.sessionOperations !== undefined) {
          if (!bot?.bindSessionOperation || params.target !== undefined || newSession || reminderDelivery === "notification")
            throw new Error("普通会话操作范围只能由用户在当前 MiBo 会话创建定时执行或会话提醒时保存。");
          const bound=await Promise.all(scheduledOperations.parse(params.sessionOperations).map(scope => {
            if ("userAuthorization" in scope) { const {userAuthorization,...operation}=scope; return bot.bindSessionOperation!(operation,userAuthorization); }
            return bot.bindSessionOperation!(scope);
          }));
          origin = {...origin, sessionOperations:bound};
        }
        if(bot?.currentAgent&&kind==="agent"&&params.target===undefined&&!newSession&&bot.currentAgent!==origin.generation)
          origin={...origin,agentSessionId:bot.currentAgent};
        const peer = bot?.resolveAgent && params.target !== undefined
          ? z.object({sessionId:z.uuid()}).strict().safeParse(params.target) : undefined;
        if(peer?.success && bot?.resolveAgent){
          if(kind!=="agent") throw new Error("指定 MiBo 会话请使用 agent 执行计划。");
          const agentSessionId=bot.resolveAgent(peer.data.sessionId);
          if(agentSessionId!==origin.generation)origin={...origin,agentSessionId};
        }
        const target = bot && params.target !== undefined && !peer?.success ? await bot.resolveTarget(targetInput.parse(params.target)) : undefined;
        signal?.throwIfAborted();
        const operation = bot?.runId ? JSON.stringify([bot.runId, callId]) : callId;
        const task = service.createForBot(input, origin, operation, target);
        bot?.saved(task.id);
        return receipt(modelPlan(task));
      }
      const { parsed: task } = scheduledDefinition(input);
      const owner = { kind: "development", id: origin.sessionId } as const;
      const reviewId = backgroundPlanReviews.propose(owner, {
        kind: task.kind === "agent" ? "scheduledAgent" : "reminder", title: task.title, description: task.instructions,
        schedule: task.schedule, target: origin.kind === "development" ? origin.cwd : undefined,
        newSession: task.newSession, notification: task.notification,
      }, () => { service.save(task, undefined, origin); });
      broadcast("schedule:reviews-changed", { sessionId: origin.sessionId });
      return receipt({ reviewId, status: "awaiting_confirmation", title: task.title, kind: task.kind, schedule: task.schedule });
    },
  });
}

export async function createAssistantScheduleUpdateTool(service: ScheduledTasks, generation: string, requestId: string, changed: (id: string) => void) {
  const define = await getDefineToolFn();
  const actions = ["edit", "pause", "resume", "cancel", "run_now", "stop_run"] as const;
  const input = z.object({ action: z.enum(actions), id: z.uuid().optional(), runId: z.uuid().optional(),
    expectedRevision: z.number().int().positive().optional(), changes: z.record(z.string(), z.unknown()).optional(),
    rearm: z.boolean().optional() }).strict();
  return define({
    name: "update_scheduled_task", label: "修改定时计划或停止执行",
    description: "管理定时计划，不能更换创建时的会话目标。pause 暂停，resume 恢复，cancel 结束计划，run_now 立即触发。暂停和结束会撤下未开始的执行及后续触发，已开始的轮次继续。stop_run 只停止指定一轮。",
    executionMode: "sequential",
    parameters: { type: "object", properties: {
      action: { type: "string", enum: [...actions] },
      id: { type: "string", description: "计划 ID，stop_run 使用 runId。" },
      runId: { type: "string", description: "要停止的单次执行 ID。" },
      expectedRevision: { type: "integer", minimum: 1, description:"限定操作所基于的计划版本" },
      changes: { type: "object", description:"edit 只修改提供的字段", properties: {
        title: { type: "string" }, instructions: { type: "string" }, notification: notificationPolicy,
        schedule: { type: "object", properties: timing, additionalProperties: false },
      }, additionalProperties: false },
      rearm: { type: "boolean", description:"edit 时重新安排已结束的计划" },
    }, required: ["action"], additionalProperties: false },
    async execute(callId, raw, signal) {
      signal?.throwIfAborted();
      const args = input.parse(raw);
      if (args.action === "stop_run") {
        const result = service.stopRun(z.uuid().parse(args.runId), generation);
        if (result.stopRequested) changed(result.id);
        return receipt(result);
      }
      const id = z.uuid().parse(args.id);
      if (args.expectedRevision !== undefined) {
        const current = service.read(id, generation);
        if (!current) throw new Error("当前对话找不到这项定时计划。");
        if (current.task.revision !== args.expectedRevision) return receipt({ status: "conflict", current: modelPlan(current.task) });
      }
      if (args.action === "run_now") {
        const result = service.runNow(id, args.expectedRevision, generation, JSON.stringify([requestId, callId]));
        changed(id);
        return receipt({ ...modelPlan(result), runId: result.runId, alreadyRunning: result.alreadyRunning });
      }
      const task = args.action === "edit"
        ? service.patch(id, args.changes ?? {}, generation, args.expectedRevision, args.rearm).task
        : service.setState(id, args.expectedRevision, args.action === "cancel" ? "end" : args.action, generation);
      const run = service.read(id, generation)?.runs.find(run => run.state === "running" || run.state === "queued");
      changed(id);
      return receipt({ ...modelPlan(task), currentRun: run && { id: run.id, state: run.state, scheduledAt: run.scheduledAt } });
    },
  });
}

export async function createImportantUpdateTool(mark: () => void) {
  const define = await getDefineToolFn();
  return define({
    name: "mark_important_update",
    label: "标记重要更新",
    description: "将本轮定时执行标为重要更新，适合关键变化或需用户处理的阻塞。标记本身不含报告正文。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => {
      mark();
      return { content: [{ type: "text" as const, text: "已标记为重要更新。" }], details: undefined };
    },
  });
}

export async function createAssistantScheduleReadTool(service: ScheduledTasks, generation: string,
  trace?:(scheduleId:string,ids:string[])=>{occurrenceId:string;runId?:string;sessionId:string;messageId:string}[]) {
  const define = await getDefineToolFn();
  return define({
    name: "read_scheduled_tasks",
    label: "查看本对话的定时任务",
    description: "列出本对话全部定时计划，query 可按标题筛选。传 id 查计划和运行记录，默认最近 3 次。可按 runId 精确查询，或用 from、until 按计划执行时间筛选，指定时间范围默认返回全部匹配。limit 选最近几次，all=true 读取全部历史。",
    parameters: { type: "object", properties: {
      id: { type: "string" }, query: { type: "string" }, runId:{type:"string"},targetSessionId:{type:"string",description:"按绑定的会话 ID 筛选计划列表。"},
      from: {type:"string",description:"起点（含），ISO 8601 时间，须带时区"},
      until: {type:"string",description:"终点（不含），ISO 8601 时间，须带时区"},
      limit:{type:"integer",minimum:1}, all:{type:"boolean"},
    }, additionalProperties: false },
    execute: async (_id: string, raw: unknown, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const time = z.iso.datetime({offset:true}).transform(value=>Date.parse(value)).optional();
      const params=z.object({id:z.string().min(1).optional(),query:z.string().trim().optional(),targetSessionId:z.uuid().optional(),
        runId:z.string().min(1).optional(),from:time,until:time,all:z.boolean().optional(),limit:z.number().int().positive().optional()}).strict().parse(raw);
      const {id,runId,from,until,limit,all}=params;
      const ranged = from!==undefined || until!==undefined;
      if (!id && (runId || ranged || limit || all)) throw new Error("查询运行记录需要计划 id。");
      if (id && params.query) throw new Error("请按计划 id 或标题 query 查询。");
      if ((all && limit) || (runId && (ranged || limit || all))) throw new Error("请单独指定 runId，或按时间范围和数量查询。");
      if (from!==undefined && until!==undefined && from>=until) throw new Error("起点必须早于终点。");
      const summarize = ({ task, runs }: ScheduledTaskEntry) => ({
        ...modelPlan(task), latest: runs[0] && { id: runs[0].id, state: runs[0].state, at: runs[0].scheduledAt },
      });
      if (!id) return receipt(service.list(generation, "status").filter(({task}) =>
        (!params.query || task.title.toLowerCase().includes(params.query.toLowerCase()))&&(!params.targetSessionId||(
          !task.newSession&&task.sessionTarget?.kind==="mintbot"&&(task.sessionTarget.agentSessionId??generation)===params.targetSessionId))).map(summarize));
      const entry = service.read(id,generation,1,"status");
      if (!entry) throw new Error("当前对话找不到这项定时计划。");
      const run = runId ? service.readRun(id,runId,generation) : undefined;
      if (runId && !run) throw new Error("该计划没有这条运行记录。");
      const history = run ? {runs:[run],hasMore:false} :
        service.readRuns(id,generation,{from,until,limit:limit ?? (all || ranged ? undefined : 3)});
      if (!history) throw new Error("当前对话找不到这项定时计划。");
      const links=new Map(trace?.(id,history.runs.map(r=>r.id)).map(link=>[link.occurrenceId,link]));
      return receipt({...summarize(entry),instructions:entry.task.instructions,...history,
        runs:history.runs.map(r=>links.has(r.id)?{...r,execution:links.get(r.id)}:r)});
    },
  });
}
