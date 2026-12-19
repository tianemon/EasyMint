import { ChevronRight, Circle, CircleCheck, CirclePause, CircleX, Clock, LoaderCircle } from "lucide-react";
import { uiText, useUiLocale } from "../lib/i18n";
import { useOpenSubagent } from "./SubagentDrawer";
import { useEffect, useState } from "react";

/** 委派任务 UI 态（与 AgentProgress 对应,裁剪为渲染所需字段） */
export interface DelegationTaskUi {
  index: number;
  /** 任务输入（不含子代理的系统提示） */
  task: string;
  /** 任务简述(原始 description,折叠行显示) */
  title?: string;
  /** 任务详情(原始 prompt,展开显示) */
  detail?: string;
  resolvedModel?: string;
  status: "pending" | "running" | "completed" | "failed" | "aborted";
}

export interface DelegationUiState {
  delegationId: string;
  chatId?: string;
  /** 触发委派的消息 id（跨批次合并卡以各委派中最新的 triggerMsgId 为锚点,挂在其消息下方） */
  triggerMsgId?: number;
  tasks: DelegationTaskUi[];
  /** 全部任务进入终态 */
  finished: boolean;
  /** 委派开始时间戳(首次进度事件到达时记录,卡片计时用) */
  startedAt: number;
}

/** 耗时格式化:超过 60s 显示「X分Y秒」,否则「Xs」 */
function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? uiText("ui.DelegationProgress.mS", { v0: m, v1: s }) : uiText("ui.DelegationProgress.m", { v0: m });
}

/** 运行、成功、失败、取消与等待分别显示。 */
function StatusIcon({ status }: { status: DelegationTaskUi["status"] }): JSX.Element {
  switch (status) {
    case "running":
      return (
        <LoaderCircle size={13} className="animate-spin text-accent shrink-0" aria-hidden="true" />
      );
    case "completed":
      return (
        <CircleCheck size={13} className="text-success shrink-0" aria-hidden="true" />
      );
    case "failed":
      return (
        <CircleX size={13} className="text-danger shrink-0" aria-hidden="true" />
      );
    // 中止：双竖线（停止符）——不能用 failed 的红叉（主动停止 ≠ 执行报错），
    // 也不能落到 default 的灰色空心圈（会与 pending 混淆，看起来像没跑过）
    case "aborted":
      return (
        <CirclePause size={13} className="text-text-secondary shrink-0" aria-hidden="true" />
      );
    default:
      return (
        <Circle size={13} className="text-text-secondary/60 shrink-0" aria-hidden="true" />
      );
  }
}

/** 子 Agent 委派进度卡片：标题行 + 每任务一行（仅状态图标 + 任务标题,对齐 cc TUI）
 *  接收全部活动委派(跨批次合并)——任务行聚合成一张卡,由调用方负责把卡挂在最新 triggerMsgId 下 */
export function DelegationProgress({ delegations }: { delegations: DelegationUiState[] }): JSX.Element | null {
  useUiLocale();
  const open = useOpenSubagent();
  const tasks = delegations.flatMap((d) => d.tasks);
  if (tasks.length === 0) return null;

  // 全批完成 = 所有委派都结束(任一委派仍在跑 → 整卡保持「执行中」)
  const finished = delegations.every((d) => d.finished);
  const done = tasks.filter((t) => t.status === "completed").length;
  const failed = tasks.filter((t) => t.status === "failed").length;
  // 中止与失败分开计数：主动停止 ≠ 执行报错。逐委派汇总——中止 = 明确 aborted + 该委派
  // 结束时仍未跑完的 running 残留（被 stop_agent 中断时任务来不及回写 aborted 就会停在这个状态）
  const aborted = delegations.reduce((sum, d) => sum
    + d.tasks.filter((t) => t.status === "aborted").length
    + (d.finished ? d.tasks.filter((t) => t.status === "running").length : 0), 0);

  // 计时:每秒刷新已耗时(执行中实时走动,完成后定格总耗时)
  // 批计时起点 = 最早委派的 startedAt(新委派并入不重置起点);旧数据/HMR 残留缺字段兜底当前时间
  const startedAt = Math.min(...delegations.map((d) => d.startedAt || Date.now()));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // 全批完成 → 定格总耗时(now 不再更新);执行中每秒走动
    if (finished) {
      setNow(Date.now());
      return;
    }
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [startedAt, finished]);

  return (
    <div className="w-[420px] my-2 rounded-[var(--radius-lg)] border border-border bg-surface-elevated overflow-hidden text-xs">
      {/* 标题行 */}
      <div className="flex items-center gap-2 px-3 py-1.5 bg-accent-bg">
        {finished ? (
          <>
            <CircleCheck size={13} className="text-success shrink-0" aria-hidden="true" />
            <span className="font-medium text-text-primary">{uiText("ui.DelegationProgress.delegationComplete")}{done} {uiText("ui.DelegationProgress.succeeded")}{failed > 0 ? uiText("ui.DelegationProgress.failed", { v0: failed }) : ""}{aborted > 0 ? uiText("ui.DelegationProgress.aborted", { v0: aborted }) : ""}</span>
            <span className="ml-auto flex items-center gap-1 text-text-secondary tabular-nums">
              <Clock size={11} className="shrink-0" aria-hidden="true" />
              {formatElapsed(now - startedAt)}
            </span>
          </>
        ) : (
          <>
            <LoaderCircle size={13} className="animate-spin text-accent shrink-0" aria-hidden="true" />
            <span className="font-medium text-text-primary">{uiText("ui.DelegationProgress.delegatedAgentsRunning")}</span>
            <span className="ml-auto flex items-center gap-1 text-accent tabular-nums">
              <Clock size={11} className="shrink-0" aria-hidden="true" />
              {formatElapsed(now - startedAt)}
            </span>
          </>
        )}
      </div>
      {/* 任务列表(点击查看执行过程) */}
      <div className="py-1">
        {/* key 含 delegationId:不同委派的 index 均为 0/1/2,跨批次合并到同一张卡后必须唯一 */}
        {delegations.map((d) => d.tasks.map((t) => (
          <TitleRow key={`${d.delegationId}-${t.index}`} task={t} onOpen={title => open?.({ live: { delegationId: d.delegationId, index: t.index, title }, detail: t.detail || t.task })} />
        )))}
      </div>
    </div>
  );
}

function TitleRow({ task, onOpen }: { task: DelegationTaskUi; onOpen: (title: string) => void }): JSX.Element {
  const title = task.title || (task.task.split("\n")[0] ?? "").replace(/^##\s*任务[:：]\s*/, "").slice(0, 60) || uiText("ui.SubagentDrawer.untitled");
  return (
    <button type="button" aria-haspopup="dialog" onClick={() => onOpen(title)}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-surface-alt transition-colors">
      <StatusIcon status={task.status} />
      <span className={`flex-1 min-w-0 truncate font-medium ${task.status === "completed" ? "text-text-secondary" : "text-text-primary"}`}>
        {title}
      </span>
      <ChevronRight className="w-3 h-3 shrink-0 text-text-muted" aria-hidden="true" />
    </button>
  );
}
