/**
 * 委派记录表 — task 工具异步执行的核心
 *
 * tool.execute 创建委派记录后立即返回（不阻塞 Mint 模型循环），
 * executor 后台执行子 Agent，完成后 resolve completion，
 * agent-service 订阅 completion 向主会话注入结果。
 *
 * 纯模块：不依赖 agent-service / 前端，只依赖 types。
 */

import { randomUUID } from "node:crypto";
import type { BatchResult, DelegationRecord, DelegationStatus, TaskItem, TaskStatus, TaskStopSource } from "./types";

const delegations = new Map<string, DelegationRecord>();

/** 保留最近 N 条已完成记录（供查询/调试），超出清理 */
const MAX_KEEP = 50;

/** 创建委派记录：立即返回，后台执行器随后启动 */
export function createDelegation(
  parentSessionId: string,
  tasks: TaskItem[],
  /** 原始 ID（新会话 = 临时 UUID;缺省同 parentSessionId）。steer/abort 按它双匹配 */
  rawParentSessionId?: string,
  projectPath?: string,
): DelegationRecord {
  const abortController = new AbortController();
  let resolveCompletion!: (result: BatchResult) => void;
  const completion = new Promise<BatchResult>((resolve) => { resolveCompletion = resolve; });

  const taskAbortControllers = tasks.map(() => new AbortController());

  const record: DelegationRecord = {
    delegationId: randomUUID(),
    parentSessionId,
    tempParentSessionId: rawParentSessionId ?? parentSessionId,
    projectPath,
    childSessionIds: [],
    childSessionFiles: [],
    status: "running",
    tasks,
    startedAt: Date.now(),
    completion,
    resolveCompletion,
    abortController,
    taskAbortControllers,
    taskStopSources: tasks.map(() => undefined),
    taskStatuses: tasks.map(() => "pending" as const),
    taskCurrentTools: tasks.map(() => undefined),
    taskToolCounts: tasks.map(() => 0),
    abort: (source) => {
      if (record.status !== "running") return;
      // 记录停止来源(整体中止的停止通知文案按此区分;先于 abort,保证回调读到)
      if (source) record.stopSource = source;
      abortController.abort();
      taskAbortControllers.forEach((c) => c.abort());
      // 等执行器把 status 更新为 aborted 并 resolve
    },
  };

  delegations.set(record.delegationId, record);
  prune();
  return record;
}

// Independent turns share the parent's revocation boundary, never its task lifecycle.
export const activeFollowUps = new Map<string, {
  parentId: string; file: string; controller: AbortController;
}>();

export function hasRunningProjectDelegations(matches: (directory: string) => boolean): boolean {
  return [...delegations.values()].some(record =>
    record.status === "running" && record.projectPath !== undefined && matches(record.projectPath));
}

export function getDelegation(delegationId: string): DelegationRecord | undefined {
  return delegations.get(delegationId);
}

/** 临时 ID → 真实 ID 映射（createPiSession 返回后注册；委派创建时解析） */
const tempIdToRealId = new Map<string, string>();

/** createPiSession 返回后注册映射（新会话:临时 UUID → Pi 真实 ID） */
export function registerSessionIdMapping(tempId: string, realId: string): void {
  if (tempId === realId) return;
  tempIdToRealId.set(tempId, realId);
}

/** 解析为真实主会话 ID（无映射则原样返回,如恢复会话直接是真实 ID） */
export function resolveParentSessionId(id: string): string {
  return tempIdToRealId.get(id) ?? id;
}

/** 某主会话名下所有运行中的委派（用户 steer 打断时用；临时/真实 ID 双匹配） */
export function getRunningDelegations(sessionId: string): DelegationRecord[] {
  const out: DelegationRecord[] = [];
  for (const r of delegations.values()) {
    if (r.status !== "running") continue;
    if (r.parentSessionId === sessionId || r.tempParentSessionId === sessionId) out.push(r);
  }
  return out;
}

/** 主会话拥有自己及其创建的子会话；子会话不会反向获得父会话或兄弟会话的控制权。 */
export function getOwnedSessionIds(sessionId: string): Set<string> {
  const resolved = resolveParentSessionId(sessionId);
  const owned = new Set<string>([sessionId, resolved]);
  for (const record of delegations.values()) {
    if (record.parentSessionId !== resolved && record.tempParentSessionId !== sessionId) continue;
    for (const childId of record.childSessionIds) {
      if (childId) owned.add(childId);
    }
  }
  for (const [id, run] of activeFollowUps) if (run.parentId === resolved) owned.add(id);
  return owned;
}

/** 中止某主会话的全部运行中委派（调用各子会话 abort）；source 标记真实停止来源。 */
export function abortDelegations(parentSessionId: string, source?: TaskStopSource): number {
  if (source === "revoke") {
    for (const run of activeFollowUps.values()) if (run.parentId === resolveParentSessionId(parentSessionId)) run.controller.abort();
  }
  const running = getRunningDelegations(parentSessionId);
  for (const r of running) r.abort(source);
  return running.length;
}

/** 中止委派中的单个任务(ProcessBar 单任务停止 / stop_agent 精确停止)；source 记录停止来源 */
export function abortTask(delegationId: string, taskIndex: number, source: TaskStopSource = "user"): void {
  const record = delegations.get(delegationId);
  if (!record) { console.warn(`[task] abortTask: delegation not found ${delegationId} idx=${taskIndex}`); return; }
  if (record.status !== "running") { console.warn(`[task] abortTask: delegation not running ${delegationId} idx=${taskIndex} status=${record.status}`); return; }
  console.log(`[task] abortTask ${delegationId} idx=${taskIndex} source=${source} controllers=${record.taskAbortControllers.length} tasks=${record.tasks.length}`);
  if (taskIndex >= 0 && taskIndex < record.taskStopSources.length) record.taskStopSources[taskIndex] = source;
  record.taskAbortControllers[taskIndex]?.abort();
}

/** 运行中委派摘要(ProcessBar 显示 + 停止用) */
export interface RunningTaskInfo {
  delegationId: string;
  index: number;
  title: string;
  /** 发起会话(前端按会话过滤:委派状态只显示在发起会话的 tab) */
  sessionId?: string;
}

/** 回写任务状态(executor 进度回调;AgentBar 按 running 过滤;currentTool/toolCount 供 list_agents 运行中实时状态) */
export function setTaskStatus(delegationId: string, index: number, status: TaskStatus, currentTool?: string, toolCount?: number): void {
  const record = delegations.get(delegationId);
  if (!record) return;
  if (index >= 0 && index < record.taskStatuses.length) {
    record.taskStatuses[index] = status;
    if (currentTool !== undefined) record.taskCurrentTools[index] = currentTool;
    if (toolCount !== undefined) record.taskToolCounts[index] = toolCount;
  }
}

export function getRunningSummary(): { count: number; tasks: RunningTaskInfo[] } {
  const tasks: RunningTaskInfo[] = [];
  let count = 0;
  for (const r of delegations.values()) {
    if (r.status !== "running") continue;
    count++;
    for (let i = 0; i < r.tasks.length; i++) {
      // 仅显示仍运行的任务——中止/完成的任务已不在列表(停止后立即消失)
      if (r.taskStatuses[i] !== "running" && r.taskStatuses[i] !== "pending") continue;
      const t = r.tasks[i]!;
      tasks.push({
        delegationId: r.delegationId,
        index: i,
        title: t.title || t.task.slice(0, 40),
        // 发起会话(前端按会话过滤:委派状态只显示在发起会话的 tab)
        sessionId: r.parentSessionId,
      });
    }
  }
  return { count, tasks };
}

/** 执行器完成时调用：更新状态并 resolve completion */
export function finishDelegation(
  record: DelegationRecord,
  status: Exclude<DelegationStatus, "running">,
  payload: { result?: BatchResult; error?: string } = {},
): void {
  if (record.status !== "running") return;
  record.status = status;
  record.completedAt = Date.now();
  if (payload.result) record.result = payload.result;
  if (payload.error) record.error = payload.error;
  // resolve 最终结果：aborted/failed 也返回空结果结构（或带 error）
  const result: BatchResult = payload.result ?? {
    results: [],
    totalDurationMs: (record.completedAt ?? Date.now()) - record.startedAt,
    aborted: status === "aborted",
  };
  record.resolveCompletion(result);
}

/** 清理超出上限的已完成记录（FIFO） */
function prune(): void {
  if (delegations.size <= MAX_KEEP) return;
  const finished = [...delegations.values()]
    .filter((r) => r.status !== "running")
    .sort((a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0));
  const excess = delegations.size - MAX_KEEP;
  for (const r of finished.slice(0, excess)) delegations.delete(r.delegationId);
}

/** 测试用：清空 */
export function resetRegistry(): void {
  delegations.clear();
}
