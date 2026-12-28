import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ToolDefinition } from "./pi-sdk";
import { result as toolResult, type DefineTool } from "./mibo-agents/tools";
import type { MintBotInputs } from "./mintbot-inputs";
import type { MintBotTimeline } from "./mintbot-timeline";
import type { MintBotTopicReference } from "./mintbot-topics";
import { MINTBOT_TOPIC_STATES, type MintBotTopicDetails, type MintBotTaskRun } from "../../shared/mintbot";
import { openRun, type MintBotHandoff } from "./mintbot-handoff";
import { latestTaskRuns } from "./mintbot-tasks";
import { scheduledTopic } from "./schedule/topics";
import type { ScheduledTasks } from "./schedule/service";

// One projection of authored topics, task runs and schedules for both UI and model.
export function createTaskActivity(
  generation: string,
  inputs: MintBotInputs,
  ledger: MintBotHandoff,
  schedules?: ScheduledTasks,
) {
  const currentTasks = () => latestTaskRuns(ledger.all());
  const latest = (taskId: string) => currentTasks().find((task) => task.id === taskId);
  const publishedTopicEvents = () =>
    new Set(ledger.notices().flatMap((notice) => (notice.mainEventId ? [notice.mainEventId] : [])));

  const projectSchedule = (entry: Parameters<typeof scheduledTopic>[0]) =>
    scheduledTopic(entry, inputs.originalRequest(schedules?.originRequest(entry.task.id, generation))?.receivedAt);
  function executionTopic(task: MintBotTaskRun, pendingDelivery: boolean): MintBotTopicDetails {
    const states = {
      recorded: "running",
      queued: "running",
      submitted: "running",
      received: "running",
      running: "running",
      stopping: "running",
      waiting: "waiting",
      attention: "waiting",
      uncertain: "waiting",
      interrupted: "waiting",
      stopped: "ended",
      failed: "ended",
      result: "completed",
    } as const;
    const executionStatus =
      task.paused && (openRun(task.state) || task.state === "waiting")
        ? "paused"
        : task.state === "result" && pendingDelivery
          ? "pendingDelivery"
          : task.state;
    const state =
      executionStatus === "paused" ? "waiting" : executionStatus === "pendingDelivery" ? "running" : states[task.state];
    return {
      id: task.id,
      title: task.title,
      state,
      summary: "",
      executionStatus,
      updatedAt: task.assignment?.recordedAt ?? 0,
      progress: [],
    };
  }

  function activityExecutions() {
    const links = inputs.topics.activityReferences();
    const tasks = new Map<string, Set<string>>(),
      requests = new Map<string, Set<string>>();
    for (const { kind, ref, topicId } of links) {
      const index = kind === "task" ? tasks : requests;
      const matches = index.get(ref) ?? new Set<string>();
      matches.add(topicId);
      index.set(ref, matches);
    }
    const groups = new Map<string, MintBotTaskRun[]>(),
      ungrouped: MintBotTaskRun[] = [];
    for (const task of currentTasks()) {
      const explicit = tasks.get(task.id);
      const implicit = task.requestId ? requests.get(task.requestId) : undefined;
      const choices = explicit?.size ? explicit : implicit;
      if (choices?.size !== 1) {
        ungrouped.push(task);
        continue;
      }
      const [id] = choices;
      if (!id) {
        ungrouped.push(task);
        continue;
      }
      const group = groups.get(id) ?? [];
      group.push(task);
      groups.set(id, group);
    }
    return { groups, ungrouped };
  }

  function topicWithExecution(
    topic: MintBotTopicDetails,
    runs: MintBotTaskRun[],
    pending: ReadonlySet<string>,
  ): MintBotTopicDetails {
    const projected = runs.map((run) => executionTopic(run, pending.has(run.runId)));
    // Keep authored waiting/closed progress once all linked work has settled.
    // An individual completed run need not settle the wider activity.
    const current =
      projected.find((row) => row.state === "waiting") ??
      projected.find((row) => row.state === "running") ??
      projected.find((row) => row.executionStatus === "failed") ??
      projected.find((row) => row.executionStatus === "stopped") ??
      projected[0];
    if (!current || (current.state === "completed" && (topic.state === "waiting" || topic.state === "ended")))
      return topic;
    return { ...topic, state: current.state, executionStatus: current.executionStatus };
  }

  function activityTopics(includeSchedules = false): MintBotTopicDetails[] {
    const topics = inputs.topics.list(publishedTopicEvents());
    const ids = new Set(topics.map((topic) => topic.id));
    const { groups, ungrouped } = activityExecutions();
    const planned = schedules?.list(generation, "status") ?? [];
    const plannedIds = new Set(planned.map(({ task }) => task.id));
    const pending = ledger.unpublishedFinalRuns();
    const projected = topics.map((topic) => topicWithExecution(topic, groups.get(topic.id) ?? [], pending));
    for (const task of ungrouped) {
      if (ids.has(task.id) || plannedIds.has(task.id)) continue;
      projected.push(executionTopic(task, pending.has(task.runId)));
    }
    if (includeSchedules)
      for (const entry of planned) if (!ids.has(entry.task.id)) projected.push(projectSchedule(entry));
    return projected.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  }

  // The list stays lightweight. Expand the existing task panel with the actual
  // execution history only when its detail is requested.
  function withDialogueActivity(topic: MintBotTopicDetails, tasks: MintBotTaskRun[]) {
    const related = tasks.filter((t) => t.kind === "dialogue");
    if (!related.length) return topic;
    const progress = related.flatMap((task) =>
      ledger
        .details(task.id)
        .reverse()
        .flatMap((run) =>
          (run.reports ?? []).map((event, i) => ({
            id: run.runId + "/" + (event.id ?? i),
            text: [event.text, ...(event.refs ?? [])].join("\n"),
            timestamp: event.recordedAt ?? run.assignment?.recordedAt ?? 0,
          })),
        ),
    );
    return { ...topic, progress: [...topic.progress, ...progress].sort((a, b) => a.timestamp - b.timestamp) };
  }
  function currentTopic(topicId: string) {
    const topic = inputs.topics.get(topicId, publishedTopicEvents());
    if (topic) {
      const tasks = activityExecutions().groups.get(topicId) ?? [];
      return withDialogueActivity(topicWithExecution(topic, tasks, ledger.unpublishedFinalRuns()), tasks);
    }
    const entry = schedules?.read(topicId, generation, 15, "status");
    if (entry) return projectSchedule(entry);
    // A previously opened task link remains valid even once it belongs to a topic.
    const task = latest(topicId);
    return task && withDialogueActivity(executionTopic(task, ledger.hasUnpublishedFinal(task.runId)), [task]);
  }

  function topicReferences(topicId: string): MintBotTopicReference[] {
    const refs = inputs.topics.references(topicId);
    const run = latest(topicId);
    if (run && !refs.some((ref) => ref.kind === "task" && ref.ref === run.id)) refs.push({ kind: "task", ref: run.id });
    if (run?.requestId && !refs.some((ref) => ref.kind === "request" && ref.ref === run.requestId))
      refs.push({ kind: "request", ref: run.requestId });
    const origin = schedules?.originRequest(topicId, generation);
    if (origin && !refs.some((ref) => ref.kind === "request" && ref.ref === origin))
      refs.push({ kind: "request", ref: origin });
    // The accepted request also identifies work if a separate task link was unavailable during dispatch.
    const requests = new Set(refs.filter((ref) => ref.kind === "request").map((ref) => ref.ref));
    return [
      ...refs,
      ...ledger
        .all()
        .flatMap((task) =>
          task.requestId && requests.has(task.requestId) ? [{ kind: "task" as const, ref: task.id }] : [],
        ),
    ];
  }

  return { currentTasks, latest, publishedTopicEvents, activityTopics, currentTopic, topicReferences };
}
export type TaskActivity = ReturnType<typeof createTaskActivity>;
export function createTopicTool(
  defineTool: DefineTool,
  ctx: {
    activity: TaskActivity;
    timeline: MintBotTimeline;
    inputs: MintBotInputs;
    ledger: MintBotHandoff;
    event?: { id: string };
    requestId: string;
    conversationRequestId?: string;
    signal: AbortSignal;
    cutoff: number;
    receivedAt: Date;
    active: () => string | undefined;
    select: (id: string) => void;
    notify: () => void;
  },
): ToolDefinition {
  const { timeline, inputs, ledger, event, requestId, conversationRequestId, signal, cutoff, receivedAt, notify } = ctx;
  const { activityTopics, currentTopic, latest, topicReferences, publishedTopicEvents } = ctx.activity;
  return defineTool({
    name: "mintbot_topic",
    label: "查找与记录聊天主题",
    description:
      "查找、读取或记录 MiBo 聊天主题与进度。find 按标题、结论或状态筛选，默认列出全部可见主题。read 按 topicId 读取结论和问答，query 筛选问答。record 新建填 title，续接填 topicId，可只关联问答。refs 限本轮查到的主聊天原文引用。",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["find", "read", "record"] },
        topicId: { type: "string" },
        query: { type: "string" },
        title: { type: "string" },
        state: { type: "string", enum: [...MINTBOT_TOPIC_STATES] },
        summary: { type: "string" },
        refs: { type: "array", items: { type: "string" } },
      },
      required: ["action"],
    },
    async execute(callId, raw) {
      const input = z
        .object({
          action: z.enum(["find", "read", "record"]),
          topicId: z.uuid().optional(),
          query: z.string().trim().optional(),
          title: z.string().trim().min(1).optional(),
          state: z.enum(MINTBOT_TOPIC_STATES).optional(),
          summary: z.string().trim().min(1).optional(),
          refs: z.array(z.string().min(1).max(2048)).optional(),
        })
        .strict()
        .parse(raw);
      if (input.action === "find") {
        const query = input.query?.toLowerCase() ?? "";
        const matching = activityTopics().filter(
          (topic) =>
            (!event || topic.id === ctx.active()) &&
            (!input.state || input.state === topic.state) &&
            (topic.title.toLowerCase().includes(query) || topic.summary.toLowerCase().includes(query)),
        );
        if (!query)
          return toolResult(matching.map(({ id, title, state, updatedAt }) => ({ id, title, state, updatedAt })));
        return toolResult(matching.map(({ progress: _progress, ...topic }) => topic));
      }
      const id = input.topicId ?? ctx.active();
      if (event && (!id || id !== ctx.active())) throw new Error("本轮回报只能访问其关联的主题。");
      const topic = id ? currentTopic(id) : undefined;
      if (!topic && (id || input.action === "read")) throw new Error("找不到当前对话中的主题。");
      if (input.action === "read" && topic) {
        const page = await timeline.topicPage(topicReferences(topic.id), {
          limit: Number.MAX_SAFE_INTEGER,
          query: input.query,
          cutoff,
          ...(event ? {} : { requestId, at: receivedAt.getTime() }),
        });
        return toolResult({
          topicId: topic.id,
          title: topic.title,
          summary: topic.summary,
          ...page,
          messages: page.messages.map(({ ref, role, text, requestId }) => ({
            ref,
            role,
            text,
            truncated: false,
            plans: requestId ? inputs.planRefs(requestId, receivedAt.getTime()) : undefined,
          })),
        });
      }
      if (topic?.scheduleId) return toolResult({ topicId: topic.id, scheduleId: topic.scheduleId, readOnly: true });
      const refs = event
        ? []
        : await timeline.topicReferences(input.refs ?? [], cutoff, requestId, receivedAt.getTime());
      signal.throwIfAborted();
      const targetId = id ?? randomUUID();
      if (!event && (!ctx.active() || ctx.active() === targetId)) {
        refs.push({ kind: "request", ref: conversationRequestId ?? requestId });
        for (const task of ledger.all()) if (task.requestId === requestId) refs.push({ kind: "task", ref: task.id });
      }
      if (id && latest(id) && !inputs.topics.get(id, publishedTopicEvents())) {
        refs.push({ kind: "task", ref: id });
      }
      inputs.topics.record(
        targetId,
        {
          id: requestId + "/" + callId,
          title: input.title ?? (id ? latest(id)?.title : undefined),
          state: input.state,
          summary: input.summary,
          eventId: event?.id,
        },
        refs,
      );
      if (!event && !ctx.active()) ctx.select(targetId);
      notify();
      return toolResult({ topicId: targetId });
    },
  });
}
