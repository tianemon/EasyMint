/**
 * task 工具 — Mint 的子 Agent 执行引擎
 *
 * 对标 Claude Code 的 Task 工具。Mint 自主决定子 Agent 的任务描述和工具范围，
 * 不依赖预定义模板。agent-templates.ts 中的模板（如 builder）是可选捷径。
 */

import path from "node:path";
import { resolveHome } from "../../utils/paths";
import type { ToolDefinition } from "../pi-sdk";
import { getDefineToolFn } from "../pi-sdk";
import { Store } from "../store";
import { bindProjectDirectory } from "../project-directory";
import { callableTemplates, prepareTemplate } from "../agent-templates";
import { bindWorkerMemory, workerMemoryParameter, workerMemoryScopes } from "../memory/worker-read";
import { runSubagents } from "./executor";
import { createDelegation, resolveParentSessionId, getRunningSummary, setTaskStatus } from "./registry";
import { writeTaskStatus } from "./task-file";
import { broadcast } from "../ipc-broadcast";
import { beginDelegatedFileChanges, finishDelegatedFileChanges, type TurnFileChangeRun } from "../turn-file-changes";
import type { TaskItem, BatchResult, AgentProgress, TaskStopSource } from "./types";

export interface TaskToolContext {
  cwd: string;
  agentDir: string;
  store: Store;
  /** 发起委派的主会话 ID（buildExtraTools 创建工具时绑定；steer 打断时按它 abort） */
  parentSessionId: string;
  getParentSessionFile?: () => string | undefined;
  /** 会话 chatId（进度广播按它过滤,前端只显示当前窗口的委派） */
  chatId?: string;
  /** 懒取主会话当前生效的思考等级——子 Agent 等级的**唯一来源** */
  getParentThinkingLevel?: () => string | undefined;
  /** 懒取主会话当前模型——子 Agent 模型的**唯一来源**（委派方不再能指定模型） */
  getParentModel?: () => { model?: string; provider?: string } | undefined;
  getParentPermissionMode?: () => string | undefined;
  createWorkerPermission?: import("./executor").DelegationRuntime["createWorkerPermission"];
  /** 主会话权限回调（子 Agent 跟随主会话权限模式 standard/full + 绝对禁区） */
  canUseTool?: import("../pi-session").PiSessionOptions["canUseTool"];
  /** 委派完成回调：结果注入主会话（agent-service 提供） */
  onComplete?: (parentSessionId: string, text: string) => void;
  onFileChanges?: (parentSessionId: string, changes: TurnFileChangeRun, anchorEntryId?: string) => Promise<void>;
  /** 单任务被用户停止回调：立即注入中止通知（不等整个委派完成）。
      triggerTurn: 单任务委派被停止时 true(无后续,开回合让 Mint 回应);批量中停止单个 false */
  onTaskAborted?: (parentSessionId: string, text: string, triggerTurn?: boolean) => void;
  /** 单任务提前完成回调：委派还有任务在跑时立即注入完成通知(对齐 cc 逐个通知) */
  onTaskCompleted?: (parentSessionId: string, text: string) => void;
}

/** 停止状态文案：按触发来源区分（用户 UI / Mint stop_agent / 权限切换）。
 *  来源缺失（未标记路径）回落中性「中止」——不冒充用户。
 *  无论哪种都表「主动停止」：Mint 读到不可误判为意外失败自动重启 */
function abortStatusLabel(source: TaskStopSource | undefined): string {
  if (source === "revoke") return "已随权限切换中止";
  if (source === "mint") return "已中止";
  if (source === "user") return "已由用户中止";
  return "中止";
}

/** BatchResult → 注入主会话的文本 */
export function formatDelegationResult(result: BatchResult, stopSource?: TaskStopSource): string {
  // 摘要段:每任务一行(● 标题 — 状态 · 耗时),前端按此渲染绿色结果气泡
  const summary: string[] = [];
  if (result.aborted) summary.push(`(委派${stopSource === "revoke" ? "已随权限切换中止" : "被中止"})`);
  for (const r of result.results) {
    const status = r.error ? "失败" : (r.aborted ? (stopSource === "revoke" ? "已随权限切换中止" : "中止") : "完成");
    const title = r.title || r.task.slice(0, 40);
    const dur = r.durationMs ? ` · ${Math.round(r.durationMs / 1000)}s` : "";
    summary.push(`⏺ ${title} - ${status}${dur}`);
  }
  if (result.results.length > 1) {
    const ok = result.results.filter((r) => !r.error && !r.aborted).length;
    // 中止与失败分开计数：用户主动停止 ≠ 执行报错（此前用 length - ok 把中止也算作失败）
    const failed = result.results.filter((r) => r.error).length;
    const aborted = result.results.filter((r) => r.aborted).length;
    summary.unshift(`共 ${result.results.length} 个子任务: ${ok} 成功${failed > 0 ? `, ${failed} 失败` : ""}${aborted > 0 ? `, ${aborted} 中止` : ""}`);
  }
  // 详细段:Mint 汇报用(前端只渲染 ● 摘要行)
  const detail: string[] = [];
  for (const r of result.results) {
    const title = r.title || r.task.slice(0, 40);
    if (r.error) detail.push(`${title}: 错误 ${r.error}`);
    if (r.warning) detail.push(`${title}: 注意 ${r.warning}`);
    if (r.output) detail.push(`${title}:\n${r.output.slice(0, 2000)}`);
    if (r.structuredOutput?.status === "valid" && r.structuredOutput.data) {
      detail.push(`结构化结果: ${JSON.stringify(r.structuredOutput.data)}`);
    }
  }
  const parts = [summary.join("\n")];
  if (detail.length > 0) parts.push("详细结果:", detail.join("\n---\n"));
  return parts.join("\n").trim() || "(无输出)";
}

export async function createTaskTool(ctx: TaskToolContext): Promise<ToolDefinition> {
  const defineTool = await getDefineToolFn(true);

  const catalog = callableTemplates("em");
  const agentDesc = "可省略 agent 以使用通用执行。需要选择角色时通过 list_agent_templates 获取当前可调用的 ID。";

  return defineTool({
    name: "task",
    label: "委派子 Agent",
    description:
      "创建一个独立的子 Agent 来完成指定任务。子 Agent 拥有独立的会话上下文和工具集，"
      + "发起后立即返回启动信息，子任务在后台执行，完成结果异步送回主会话，由 Mint 核实并汇总。"
      + "主要用途是**长任务的上下文隔离**：大量阅读、探索或实验的中间过程留在独立会话，返回有边界的结论与证据。"
      + "也可用 tasks 数组**异步并行**搜集不同资料或探索互不依赖的方向，或对指定范围做**独立复核**。"
      + "子 Agent 看不到主对话历史，须在任务输入里补齐必要背景；深度为1，不再委派。模型与思考级别跟随主会话，task没有model/provider覆盖参数。启动信息不是完成，完成结果由异步通知提供，不重复派遣或空转轮询。"
      + "已有正式任务时传taskId关联；任务状态由宿主按结果回写，子Agent不直接编辑task.json。已完成委派后的临时复核不倒退原任务终态；需维护正式状态时使用实际状态入口和ui-sync技能的references/task-execution.md。"
      + agentDesc,
    promptSnippet: "委派子 Agent 执行任务，可选择内置角色",
    // 通过显式适配将已核对指南送入工具description。
    promptGuidelines: [
      "用途：长任务上下文隔离（主要）、独立方向异步并行、指定范围独立复核；是否采用由主会话的任务执行规则决定",
      "按任务需要选用目录中的内置角色；省略 agent 使用通用执行者。",
      "已有正式 task.json 任务时传 taskId 关联，完成/失败自动回写状态；临时研究或复核不要求创建 task.json",
    ],
    parameters: {
      type: "object" as const,
      properties: {
        memoryScopes: workerMemoryParameter,
        agent: {
          type: "string" as const,
          description: "可选的内置角色 ID，省略时使用通用执行者。",
        },
        description: {
          type: "string" as const,
          description: "任务简述（单任务模式），如「实现用户注册功能」",
        },
        prompt: {
          type: "string" as const,
          description: "详细任务指令（单任务模式），作为子 Agent 的任务消息，不覆盖其系统契约",
        },
        taskId: {
          type: "string" as const,
          description: "关联的 task.json 任务 id——委派完成/中止时自动回写该任务状态(done/failed),任务面板实时同步",
        },
        outputSchema: {
          type: "object" as const,
          description: "子 Agent 结构化输出格式，如 { files_changed: [\"string\"], test_results: \"string\" }。子 Agent 必须调 yield 工具按此格式返回结果",
        },
        tasks: {
          type: "array" as const,
          items: {
            type: "object" as const,
            properties: {
              description: { type: "string" as const },
              prompt: { type: "string" as const },
              agent: { type: "string" as const },
              memoryScopes: workerMemoryParameter,
              taskId: { type: "string" as const, description: "关联的 task.json 任务 id(完成/中止自动回写状态)" },
              outputSchema: { type: "object" as const },
            },
            required: ["description"],
          },
          description: "批量任务列表（批量模式），每个任务可指定不同的 Agent 模板和详细指令",
        },
        readOnly: {
          type: "boolean" as const,
          description: "是否为只读模式（用于验收/审查场景），默认 false",
        },
        disableWeb: { type: "boolean" as const, description: "本轮禁止联网。需离线的项目命令应先确认有受支持的执行方式。" },
        concurrency: {
          type: "number" as const,
          description: "批量模式的并发数，默认 4",
        },
      },
    },
    async execute(
      _toolCallId: string,
      params: Record<string, unknown>,
      _signal: AbortSignal | undefined,
      _onUpdate: any,
      _ctx: any,
    ) {
      const readOnly = params.readOnly === true;
      // agent 模板名(task 工具参数)
      const agentName = params.agent as string | undefined;
      const tasks: TaskItem[] = [];
      const memoryScopes = workerMemoryScopes.optional().parse(params.memoryScopes);
      const batch = Array.isArray(params.tasks) ? params.tasks as Array<Record<string, unknown>> : [];

      if (batch.length > 0) {
        for (const t of batch) {
          const taskAgent = (t.agent as string) || agentName;
          const prompt = buildPrompt(
            (t.description as string) || "",
            (t.prompt as string) || "",
          );
          tasks.push({
            agent: taskAgent,
            task: prompt,
            title: (t.description as string) || undefined,
            description: (t.description as string) || undefined,
            prompt: (t.prompt as string) || undefined,
            taskId: (t.taskId as string) || undefined,
            readOnly,
            outputSchema: (t.outputSchema as unknown) || undefined,
          });
        }
      } else {
        const desc = (params.description as string) || (params.prompt as string) || "";
        if (!desc) {
          return { content: [{ type: "text" as const, text: "请提供 description 或 prompt 描述子 Agent 的任务" }], details: undefined };
        }
        tasks.push({
          agent: agentName,
          task: buildPrompt(desc, (params.prompt as string) || ""),
          title: desc,
          description: desc,
          prompt: (params.prompt as string) || undefined,
          taskId: (params.taskId as string) || undefined,
          readOnly,
          outputSchema: (params.outputSchema as unknown) || undefined,
        });
      }

      const cwd = path.resolve(resolveHome(ctx.cwd));
      const registered = ctx.store.getProjects?.().filter(p => path.resolve(resolveHome(p.path)) === cwd) ?? [];
      const projectId = registered.length === 1 ? registered[0].id : undefined;
      for (const [index, task] of tasks.entries()) {
        try {
          if (task.taskId) task.directory = bindProjectDirectory(ctx.cwd);
          const role = prepareTemplate(catalog, task.agent, { readOnly, disableWeb: params.disableWeb === true });
          const override = batch[index]?.memoryScopes;
          task.preparedRole = bindWorkerMemory(role, override === undefined ? memoryScopes : workerMemoryScopes.parse(override),
            resolveParentSessionId(ctx.parentSessionId), projectId);
          if (!task.directory) task.directory = bindProjectDirectory(ctx.cwd);
        } catch (error) {
          task.templateError = error instanceof Error ? error.message : String(error);
        }
      }

      // 异步委派（对齐 cc 实测行为）：execute 立即返回,子 Agent 后台执行,
      // 完成结果经 onComplete 回调注入主会话(agent-service → injectSystemMessage)
      // 新会话工具绑定的可能是临时 UUID——解析为 Pi 真实 ID，供委派/取消定位。
      // rawParentSessionId 保留原始 ID(steer/abort 双匹配)
      const record = createDelegation(
        resolveParentSessionId(ctx.parentSessionId),
        tasks,
        ctx.parentSessionId,
        ctx.cwd,
      );
      const captureChanges = !!ctx.onFileChanges && beginDelegatedFileChanges(record.parentSessionId, record.delegationId);
      let captureFinished = false;
      const finishCapture = () => {
        if (!captureChanges || captureFinished) return;
        captureFinished = true;
        try {
          const late = finishDelegatedFileChanges(record.delegationId);
          if (late) void ctx.onFileChanges?.(record.parentSessionId, late.run, late.anchorEntryId)
            .catch(error => console.error("[task] 无法保存子 Agent 文件变更:", error));
        } catch (error) { console.error("[task] 无法整理子 Agent 文件变更:", error); }
      };

      // 委派创建即广播任务清单(全部任务,含并发排队中未启动的):
      // 前端进度卡片按此初始化全部行(pending),后续 progress 按 index 更新状态——
      // 否则并发受限(默认 4)时初始只显示前 N 个,排队的任务要等启动才出现
      broadcast("agent:delegation-init", {
        chatId: ctx.chatId,
        sessionId: record.parentSessionId,
        delegationId: record.delegationId,
        tasks: record.tasks.map((t, i) => ({
          index: i,
          agent: t.agent || "coder",
          status: "pending" as const,
          task: t.task,
          title: t.title || (t.task.split("\n")[0] ?? "").replace(/^##\s*任务[:：]\s*/, "").slice(0, 60),
          description: t.description,
          prompt: t.prompt,
        })),
      });

      // 打断（Pi abort 当前回合）只停主回合，委派继续后台跑：
      // execute 已立即返回（异步委派），子 Agent 用 record.abortController 独立控制，
      // 完成结果经 onComplete 注入主会话。要单独停某个委派：ProcessBar / Mint 的 stop_agent。
      // （历史：这里曾监听 signal.abort → record.abort("user")，导致打断顺手杀掉整批委派）

      // 终态通知去重:节流定时器二次触发时 progress 已是终态,防重复注入
      const notifiedTerminal = new Set<string>();
      const broadcastCount = (): void => {
        broadcast("agent:delegation-count", getRunningSummary());
      };

      // 进度广播：executor 每 200ms 节流回调 → 前端委派进度卡片实时更新
      const broadcastProgress = (progress: AgentProgress): void => {
        // 回写任务状态(AgentBar 列表按 running 过滤——停止后立即消失);
        // currentTool/toolCount 实时回写(list_agents 运行中显示"当前工具")
        setTaskStatus(record.delegationId, progress.index, progress.status, progress.currentTool, progress.toolCount);
        // 逐任务即时回写 task.json:任务一进入终态立即 done/failed,
        // 不等委派整体收尾(TaskPanel 单行即时变绿)
        if (progress.taskId && progress.status !== "running" && progress.status !== "pending") {
          const ok = progress.status === "completed" && !progress.retryFailure;
          const directory = record.tasks[progress.index]?.directory;
          if (directory) writeTaskStatus(ctx.cwd, progress.taskId, ok ? "done" : "failed", directory);
        }
        // 任务离开 running(完成/中止/失败)→ 同步刷新 AgentBar 运行中列表
        if (progress.status !== "running") broadcastCount();
        // 单任务被用户停止(非整体中止)→ 立即注入中止通知,不等委派收尾
        if (progress.status === "aborted" && !record.abortController.signal.aborted) {
          const key = `${progress.index}-aborted`;
          if (!notifiedTerminal.has(key)) {
            notifiedTerminal.add(key);
            const title = record.tasks[progress.index]?.title || progress.task.slice(0, 40);
            const dur = Math.max(0, Math.round(progress.durationMs / 1000));
            // 单任务委派被停止:无后续通知,开回合让 Mint 回应;批量中停止单个不开回合。
            // 文本按停止来源区分(用户→已由用户中止;Mint stop_agent→已中止)——
            // 但都明确是主动停止,Mint 不要误判为意外失败自动重启
            const stopLabel = abortStatusLabel(record.taskStopSources[progress.index] ?? record.stopSource);
            ctx.onTaskAborted?.(record.parentSessionId, `⏺ ${title} - ${stopLabel}${dur > 0 ? ` · ${dur}s` : ""}`, record.tasks.length === 1);
          }
        }
        // 单任务提前完成(委派还有任务在跑)→ 立即注入完成通知,Mint 判断继续等待
        if (progress.status === "completed" && !record.abortController.signal.aborted) {
          const stillRunning = record.taskStatuses.some((s) => s === "running" || s === "pending");
          if (stillRunning) {
            const key = `${progress.index}-completed`;
            if (!notifiedTerminal.has(key)) {
              notifiedTerminal.add(key);
              const title = record.tasks[progress.index]?.title || progress.task.slice(0, 40);
              const dur = Math.max(0, Math.round(progress.durationMs / 1000));
              ctx.onTaskCompleted?.(record.parentSessionId, `⏺ ${title} - 完成${dur > 0 ? ` · ${dur}s` : ""}`);
            }
          }
        }
        broadcast("agent:delegation-progress", {
          chatId: ctx.chatId,
          sessionId: record.parentSessionId,
          delegationId: record.delegationId,
          progress,
        });
      };

      const parentModel = ctx.getParentModel?.();
      runSubagents(record, {
        cwd: ctx.cwd,
        agentDir: ctx.agentDir,
        store: ctx.store,
        parentSessionFile: ctx.getParentSessionFile?.(),
        concurrency: (params.concurrency as number) || undefined,
        parentThinkingLevel: ctx.getParentThinkingLevel?.(),
        parentModel: parentModel?.model,
        parentProvider: parentModel?.provider,
        parentPermissionMode: ctx.getParentPermissionMode?.(), createWorkerPermission: ctx.createWorkerPermission, getPermissionMode: ctx.getParentPermissionMode,
        canUseTool: ctx.canUseTool,
        onProgress: broadcastProgress,
      }).catch(() => { finishCapture(); });

      // 完成回调：结果注入主会话(不阻塞本工具)
      record.completion.then((result) => {
        finishCapture();
        // 单任务委派被用户停止:即时中止通知已发,汇总无增量信息,跳过(避免重复)
        const singleTaskAborted = record.tasks.length === 1
          && result.results[0]?.aborted
          && !record.abortController.signal.aborted; // 整体中止无即时通知,汇总必须发
        if (!singleTaskAborted) {
          ctx.onComplete?.(record.parentSessionId, formatDelegationResult(result, record.stopSource));
        }
      }).catch(() => {});

      // 委派计数广播(ProcessBar 显示 agent·N)——创建和结束时各广播一次
      broadcastCount();
      record.completion.then(broadcastCount).catch(() => {});

      const n = tasks.length;
      return {
        content: [{ type: "text" as const, text: `已启动 ${n} 个子 Agent 执行。委派 ID: ${record.delegationId}。本条仅为启动回执，不是完成证据；完成后结果将注入会话，再据结果核实任务。` }],
        details: { phase: "accepted", delegationId: record.delegationId, taskCount: n, completionEvidence: false },
      };
    },
  });
}

function buildPrompt(description: string, prompt: string): string {
  const parts: string[] = [];
  parts.push(`## 任务: ${description}`);
  if (prompt) {
    parts.push("");
    parts.push(prompt);
  }
  return parts.join("\n");
}
