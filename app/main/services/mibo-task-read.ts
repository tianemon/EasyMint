import type { AgentSession, ToolDefinition } from "./pi-sdk";
import { result as toolResult, type DefineTool } from "./mibo-agents/tools";
import type { MintBotInputs } from "./mintbot-inputs";
import type { MintBotTaskRun } from "../../shared/mintbot";
import { taskReadScope } from "./mintbot-delivery-context";
import {
  taskLabel,
  ownedTask,
  type MintBotHandoff,
  type MintBotMainEvent,
  type MintBotDeliveryReceipt,
} from "./mintbot-handoff";
import type { TaskActivity } from "./mibo-task-activity";

// A read and its delivery receipt belong to one turn. Never carry pending
// confirmations to another request, even in a reused session.
export function createTaskReader(
  defineTool: DefineTool,
  ctx: {
    generation: string;
    requestId: string;
    signal: AbortSignal;
    cutoff: number;
    inputs: MintBotInputs;
    ledger: MintBotHandoff;
    activity: TaskActivity;
    event?: MintBotMainEvent;
    user: boolean;
    seen: ReadonlyMap<string, MintBotTaskRun>;
    observe: (t: MintBotTaskRun) => void;
  },
) {
  const { generation, requestId, signal, cutoff, inputs, ledger, event, user, seen, observe } = ctx;
  const { currentTasks, latest } = ctx.activity;
  const readScopes = new Map<string, number>();
  const readFinalThrough = new Map<string, number>();
  const replyDeliveries = new Map<string, { version: number; text: string }>();
  function visibleDelivery(receipt?: MintBotDeliveryReceipt) {
    const { state, noticeId, replyEntryId } = receipt ?? { state: "none" as const };
    return { state, noticeId, ...(replyEntryId ? { replyRef: generation + ":pi/" + replyEntryId } : {}) };
  }

  function readTaskFiles(sources: readonly { runId: string; version: number }[]) {
    const refs = ledger.fileRefs(sources);
    const index = inputs.deliveryIndex(refs);
    return refs.flatMap((ref) => index.get(ref.owner + "/" + ref.version) ?? []);
  }

  function readPublishedNoticeFiles(notice: ReturnType<typeof ledger.notices>[number]) {
    const copies = notice.withFiles ? readTaskFiles(notice.sources) : [];
    for (const owner of new Set([notice.mainEventId, notice.adoptedBy])) {
      if (owner) copies.push(...inputs.deliveredFiles(owner, 1));
    }
    return [...new Map(copies.map((file) => [file.id, file])).values()];
  }

  function deliveryEvidenceResult(
    value: unknown,
    sources?: unknown,
    notice?: ReturnType<typeof ledger.notices>[number],
  ) {
    const receipt = taskReadScope(generation, ledger.all(), sources, notice);
    return { ...toolResult(value), details: { mintbotTaskRead: receipt } };
  }

  function recordReplyDelivery(session: AgentSession, reply: { id: string; text: string } | undefined) {
    if (signal.aborted || !reply) return;
    const verified: { start: number; end: number }[] = [];
    // A shorter report printed only inside a longer one is not an
    // independently published result; reserve distinct occurrences.
    for (const [runId, planned] of [...replyDeliveries].sort((a, b) => b[1].text.length - a[1].text.length)) {
      const body = planned.text.trim();
      if (!body || (readFinalThrough.get(runId) ?? 0) < planned.text.length) continue;
      let start = reply.text.indexOf(body);
      while (start >= 0 && verified.some((r) => start < r.end && start + body.length > r.start))
        start = reply.text.indexOf(body, start + 1);
      if (start >= 0 && ledger.presentFinal(runId, planned.version, requestId, undefined, undefined, reply.id)) {
        verified.push({ start, end: start + body.length });
        const refs = ledger.fileRefs([{ runId, version: planned.version }]);
        if (refs.length) session.sessionManager.appendCustomEntry("mintbot-file-refs", { requestId, refs });
      }
    }
  }

  const tool: ToolDefinition = defineTool({
    name: "read_mintbot_tasks",
    label: "查看本对话安排的任务",
    description:
      "查询任务、执行轮次、报告原文和交付状态。省略 ID 列全部匹配任务。reportedResult 是待核对原报告，delivery.replyRef 指向已发布答复，publishedFiles 是当前页已发附件。默认完整返回，读取不会重发。",
    parameters: {
      type: "object",
      properties: {
        runId: { description: "指定任务的历史执行轮次", type: "string" },
        deliverInReply: {
          description: "原样交付待发终稿时设 true，只有最终答复包含完整正文才计为交付",
          type: "boolean",
        },
        openOnly: { description: "回顾未完工作，仅列执行中、等待、需核实、待交付的任务及其相关回报", type: "boolean" },
        noticeId: { description: "已发布回报的 ID", type: "string" },
        taskId: { type: "string" },
        projectId: { type: "string" },
        offset: { description: "跳过的任务数", type: "integer", minimum: 0 },
        resultOffset: { description: "结果正文起始偏移", type: "integer", minimum: 0 },
        reportIndex: { description: "报告序号，从 0 起", type: "integer", minimum: 0 },
        reportTextOffset: { description: "所选报告正文起始偏移", type: "integer", minimum: 0 },
        errorOffset: { description: "错误正文起始偏移", type: "integer", minimum: 0 },
      },
    },
    async execute(
      _callId: string,
      input: {
        noticeId?: string;
        taskId?: string;
        runId?: string;
        projectId?: string;
        offset?: number;
        resultOffset?: number;
        reportIndex?: number;
        reportTextOffset?: number;
        errorOffset?: number;
        deliverInReply?: boolean;
        openOnly?: boolean;
      },
    ) {
      const authorizedTask = (id: string) =>
        !event || !!user || event.taskId === id || event.sources.some((ref) => ref.id === id);
      if (input.noticeId) {
        const notice = ledger.notices().find((item) => item.id === input.noticeId && item.sequence <= cutoff);
        if (!notice || !notice.refs.every(authorizedTask)) return deliveryEvidenceResult({ error: "找不到这条回报。" });
        const offset = input.resultOffset ?? 0;
        const files = readPublishedNoticeFiles(notice);
        return deliveryEvidenceResult(
          { tasks: notice.refs, files, result: notice.text.slice(offset) },
          undefined,
          notice,
        );
      }
      if (!input.taskId) {
        const offset = input.offset ?? 0;
        const pendingFinalRuns = input.openOnly ? ledger.unpublishedFinalRuns() : undefined;
        const records = currentTasks().filter(
          (task) =>
            authorizedTask(task.id) &&
            (!input.projectId || task.projectId === input.projectId) &&
            (!input.openOnly ||
              [
                "recorded",
                "submitted",
                "received",
                "running",
                "queued",
                "stopping",
                "waiting",
                "attention",
                "uncertain",
                "interrupted",
              ].includes(task.state) ||
              pendingFinalRuns?.has(task.runId)),
        );
        const page = records.slice(offset);
        page.forEach(observe);
        const openIds = input.openOnly ? new Set(page.map(task => task.id)) : undefined;
        const recentReports = ledger
          .notices()
          .filter((notice) => notice.sequence <= cutoff && notice.refs.every(authorizedTask) &&
            (!openIds || notice.refs.some(id => openIds.has(id))))
          .reverse()
          .map((notice) => ({
            noticeId: notice.id,
            timestamp: notice.timestamp,
            topics: notice.refs.map((id) => seen.get(id)?.title).filter(Boolean),
          }));
        const delivery = ledger.deliveryReceipts(
          page.map((task) => task.runId),
          cutoff,
        );
        return deliveryEvidenceResult({
          total: records.length,
          recentReports,
          tasks: page.map((task) => ({
            ...taskLabel(task),
            runId: task.runId,
            paused: task.paused,
            project: task.projectName ?? task.projectId,
            projectId: task.projectId,
            sessionId: task.sessionId,
            delivery: visibleDelivery(delivery.get(task.runId)),
          })),
        });
      }
      if (!authorizedTask(input.taskId)) throw new Error("该回报只关联原任务的资料。");
      const task = latest(input.taskId);
      if (!task) return deliveryEvidenceResult({ error: "找不到该任务。" });
      const details = ledger.details(task.id);
      if (input.runId && task.kind !== "dialogue") throw Error("此历史轮次查询仅适用于通用会话任务。");
      const record = input.runId ? details.find((r) => r.runId === input.runId) : details[0];
      if (!record) return deliveryEvidenceResult({ error: "找不到该任务。" });
      const delivered = ledger
        .notices({ taskIds: new Set([task.id]) })
        .filter((item) => item.sequence <= cutoff)
        .reverse();
      const noticeOffset = input.offset ?? 0;
      const notices = delivered
        .slice(noticeOffset)
        .map((n) => ({ noticeId: n.id, timestamp: n.timestamp, files: readPublishedNoticeFiles(n) }));
      const publishedFiles = [
        ...new Map(notices.flatMap((n) => n.files.map((file) => [file.id, file] as const))).values(),
      ];
      observe(task);
      if (ownedTask(record) || task.trackedSession) readScopes.set(record.runId, record.scopeVersion ?? 1);
      const offset = input.resultOffset ?? 0;
      const files = readTaskFiles([{ runId: record.runId, version: record.scopeVersion ?? 1 }]);
      const reportedResult = record.result === undefined ? ledger.finalReport(record.runId)?.text : undefined;
      const fullText = record.result ?? reportedResult;
      const matchingNotice =
        record.kind === "parent"
          ? delivered.find((notice) => notice.id === record.id && notice.text === fullText)
          : undefined;
      if (record.result && offset >= 0 && offset <= (readFinalThrough.get(record.runId) ?? 0)) {
        readFinalThrough.set(record.runId, Math.max(readFinalThrough.get(record.runId) ?? 0, record.result.length));
      }
      const reports =
        record.reports?.filter((r) => (r.kind !== "final" && r.kind !== "incomplete") || r.text !== fullText) ?? [];
      const reportIndex = input.reportIndex;
      const report = reportIndex === undefined ? undefined : reports[reportIndex];
      const reportStart = input.reportTextOffset ?? 0;
      const errorStart = input.errorOffset ?? 0;
      const pendingFinal = ledger.hasUnpublishedFinal(record.runId);
      if (!event && input.deliverInReply === true && pendingFinal && record.result && readScopes.has(record.runId)) {
        replyDeliveries.set(record.runId, { version: record.scopeVersion ?? 1, text: record.result });
      }
      const delivery = visibleDelivery(ledger.deliveryReceipts([record.runId], cutoff).get(record.runId));
      return deliveryEvidenceResult(
        {
          ...taskLabel(record),
          runId: record.runId,
          ...(record.kind === "dialogue"
            ? {
                runs: details.map((r) => ({
                  runId: r.runId,
                  revision: r.revision,
                  state: r.state,
                  sessionId: r.sessionId,
                })),
                activity: record.reports?.map(({ id, kind, sessionId, executionId, recordedAt, refs }) => ({
                  id,
                  kind,
                  sessionId,
                  executionId,
                  recordedAt,
                  refs,
                })),
              }
            : {}),
          delivery,
          pendingFinal,
          notices,
          nextNoticeOffset: undefined,
          files,
          publishedFiles,
          executionRole: record.executionRole,
          executionMode: record.executionMode,
          executionTools: record.executionTools,
          projectId: record.projectId,
          sessionId: record.sessionId,
          paused: record.paused,
          instruction: record.effectiveInstruction ?? record.instruction,
          receivedDay: record.effectiveDay ?? record.receivedDay,
          condition: record.condition,
          muted: !!record.muted,
          error: record.error?.slice(errorStart),
          legacyCoverage: record.legacyCoverage,
          scopeVersion: record.scopeVersion,
          requiredScopeVersion: record.requiredScopeVersion,
          inbox: record.inbox?.map(({ text, status, version, kind, sender, answerTo }) => ({
            text,
            status,
            version,
            kind,
            sender,
            answerTo,
          })),
          mainReview: record.mainReview,
          pendingDecisions: ledger.openDecisions(record.runId),
          reportCount: reports.length,
          report: report && { ...report, index: reportIndex, text: report.text.slice(reportStart) },
          reports:
            reportIndex === undefined
              ? reports.map(({ text, kind, version, sender, decision, command }, i) => ({
                  index: i,
                  text,
                  kind,
                  version,
                  sender,
                  decision,
                  command,
                }))
              : undefined,
          result: record.result?.slice(offset),
          reportedResult: reportedResult?.slice(offset),
        },
        [{ id: record.id, runId: record.runId, version: record.scopeVersion ?? 1 }],
        matchingNotice,
      );
    },
  });
  return { tool, recordReplyDelivery, hasPending: () => replyDeliveries.size > 0 };
}
