import { ChevronDown, Circle, CircleCheck, CircleDot, CircleX, LoaderCircle } from "lucide-react";
import { uiText, useUiLocale } from "../lib/i18n";
import { useState, useRef, useEffect, useCallback } from "react";
import { useTaskStore } from "../stores/task-store";
import { useProjectStatusStore } from "../stores/project-status-store";
import { useDelegationStore } from "../stores/delegation-store";

interface TaskPanelProps {
  onCollapse: () => void;
}

const STATUS_ICON: Record<string, JSX.Element> = {
  done: <CircleCheck size={12} aria-hidden="true" className="shrink-0 fill-success stroke-success [&>path]:stroke-text-inverse" />,
  building: <CircleDot size={12} aria-hidden="true" className="shrink-0 stroke-warning [&>circle:first-child]:fill-warning [&>circle:first-child]:animate-pulse [&>circle:first-child]:[r:3px]" />,
  evaluating: <CircleDot size={12} aria-hidden="true" className="shrink-0 stroke-accent [&>circle:first-child]:fill-accent [&>circle:first-child]:animate-pulse [&>circle:first-child]:[r:3px]" />,
  failed: <CircleX size={12} aria-hidden="true" className="shrink-0 fill-danger stroke-danger [&>path]:stroke-text-inverse" />,
  pending: <Circle size={12} aria-hidden="true" className="shrink-0 text-text-muted" />,
};

// ── Task Row (hover to expand) ──────────────────────

function TaskRow({ task, runningExec }: { task: { id: string; title: string; description?: string; status: string; completedAt?: number }; runningExec?: { status: string; durationMs: number } }): JSX.Element {
  useUiLocale();
  const [expanded, setExpanded] = useState(false);
  const hasDesc = !!task.description;
  // 委派实时执行覆盖静态 building/evaluating 心跳:显示「运行中 · Ns」
  const isRunning = runningExec?.status === "running";
  const displayStatus = isRunning ? "running" : task.status;
  const durText = isRunning ? uiText("ui.TaskPanel.runningS", { v0: Math.max(1, Math.round(runningExec.durationMs / 1000)) }) : undefined;

  return (
    <div
      className={`group rounded-[var(--radius-lg)] transition-all ${displayStatus === "building" || displayStatus === "running" || displayStatus === "evaluating" ? "bg-accent-bg" : displayStatus === "failed" ? "bg-danger-soft" : "em-hover-control"} ${displayStatus === "done" ? "opacity-60 hover:opacity-100" : ""}`}
    >
      <div
        className={`flex items-center gap-2.5 px-2.5 py-2 ${hasDesc ? "cursor-pointer" : "cursor-default"}`}
        onClick={() => hasDesc && setExpanded(!expanded)}
        
      >
        {isRunning ? (
          <LoaderCircle className="w-3.5 h-3.5 shrink-0 animate-spin text-accent" aria-hidden="true" />
        ) : (
          <span className="shrink-0">{STATUS_ICON[task.status]}</span>
        )}
        <span className={`text-[length:var(--text-11)] truncate flex-1 leading-snug ${displayStatus === "done" ? "text-text-secondary" : (displayStatus === "building" || displayStatus === "running" || displayStatus === "evaluating") ? "text-text-primary font-medium" : displayStatus === "failed" ? "text-danger" : "text-text-secondary"}`}>
          {task.title}
          {durText && <span className="ml-1.5 text-[length:var(--text-2xs)] text-accent tabular-nums">{durText}</span>}
        </span>
        {hasDesc && (
          <ChevronDown className={`w-3 h-3 shrink-0 text-text-muted transition-transform duration-200 ${expanded ? "rotate-180" : ""}`} aria-hidden="true" />
        )}
      </div>
      {expanded && hasDesc && (
        <div className="px-2.5 pb-2 pl-8">
          <p className="text-[length:var(--text-2xs)] text-text-secondary leading-relaxed">{task.description}</p>
        </div>
      )}
    </div>
  );
}

// ── Main Panel ──────────────────────────────────────

export function TaskPanel(_props: TaskPanelProps): JSX.Element {
  useUiLocale();
  const { tasks } = useTaskStore();
  const { doneCount, taskCount } = useProjectStatusStore();
  const taskExecutions = useDelegationStore((s) => s.taskExecutions);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [userScrolled, setUserScrolled] = useState(false);

  // 倒序渲染:最新的任务在最前(原 task.json 顺序为任务 1 在顶)
  const reversedTasks = [...tasks].reverse();

  const runningIdx = reversedTasks.findIndex((t) => t.status === "building" || t.status === "evaluating");

  const centerRunning = useCallback(() => {
    if (runningIdx < 0 || !listRef.current) return;
    const el = listRef.current;
    if (runningIdx >= el.children.length) return;
    const row = el.children[runningIdx] as HTMLElement;
    el.scrollTo({ top: row.offsetTop - el.clientHeight / 2 + row.clientHeight / 2, behavior: "smooth" });
  }, [runningIdx]);

  useEffect(() => {
    if (!userScrolled) centerRunning();
  }, [runningIdx, userScrolled, centerRunning]);

  const handleScroll = useCallback(() => {
    setUserScrolled(true);
    if (scrollTimeout.current) clearTimeout(scrollTimeout.current);
    scrollTimeout.current = setTimeout(() => {
      setUserScrolled(false);
      centerRunning();
    }, 5000);
  }, [centerRunning]);

  return (
    <div className="h-full flex flex-col">
      {/* Header:标题 + 进度条 */}
      <div className="flex items-center gap-2 h-9 px-3 shrink-0">
        <span className="text-[length:var(--text-11)] font-semibold tracking-[0.04em] uppercase text-text-secondary">{uiText("nav.tasks")}</span>
        {taskCount > 0 && (
          <span className="ml-auto text-[length:var(--text-2xs)] text-text-secondary tabular-nums">{doneCount}/{taskCount} {uiText("ui.TaskPanel.completed")}</span>
        )}
      </div>

      {/* Task list — mint container always visible, fixed area */}
      <div className="flex-1 min-h-0 flex flex-col px-2.5 pt-[3px] pb-2">
        <div ref={listRef} onScroll={handleScroll} className="flex-1 min-h-0 overflow-y-auto space-y-1.5">
          {reversedTasks.length > 0 ? (
            reversedTasks.map((task) => (
              <TaskRow key={task.id} task={task} runningExec={taskExecutions[task.id]} />
            ))
          ) : (
            <div className="flex items-center justify-center flex-1 py-8 text-[length:var(--text-2xs)] text-text-secondary">{uiText("ui.TaskPanel.noTasks")}</div>
          )}
        </div>
      </div>
    </div>
  );
}
