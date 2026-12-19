import { LoaderCircle } from "lucide-react";
import { uiText, useUiLocale } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDelegationStore, type RunningTaskInfo } from "../stores/delegation-store";
import { useOpenSubagent } from "./SubagentDrawer";
import { ToolIcon } from "./ChatBlocks";

/**
 * Agent 胶囊:显示「图标•N」(输入卡片会话统计右侧),点击展开运行中的子 Agent 任务列表,
 * 每个任务可点击查看执行过程(弹层)、单独停止;点击胶囊外部区域收起菜单(document 级 mousedown 判断)
 */
export function AgentBar({ sessionId }: { sessionId?: string }): JSX.Element | null {
  useUiLocale();
  // selector 返回原始数组(稳定引用)——filter 产生新数组会导致 zustand 无限重渲染
  const allTasks = useDelegationStore((s) => s.agentTasks);
  // 按发起会话过滤——委派是主会话发起的,其他会话 tab 不显示委派胶囊(跨会话污染)
  const agentTasks = useMemo(
    () => allTasks.filter((t) => !t.sessionId || t.sessionId === sessionId),
    [allTasks, sessionId],
  );
  const [expanded, setExpanded] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const open = useOpenSubagent();

  // 任务全部结束时收起浮层,避免下次展开时残留
  useEffect(() => {
    if (agentTasks.length === 0) setExpanded(false);
  }, [agentTasks.length]);

  // 点击胶囊外部区域收起菜单(点击穿透正常,不拦截其它按钮)
  useEffect(() => {
    if (!expanded) return;
    const handler = (e: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setExpanded(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [expanded]);

  // 仅在存在运行中的子 Agent 时显示
  if (agentTasks.length === 0) return null;

  const stopTask = (task: RunningTaskInfo): void => {
    window.electronAPI.agent.stopDelegation(task.delegationId, task.index).catch(() => {});
  };
  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="agent-breath info-glow flex items-center gap-1 rounded-[var(--radius-lg)] bg-info-soft px-2 py-0.5 text-[length:var(--text-11)] font-bold text-info cursor-pointer hover:bg-info-high"
       
      >
        <span className="agent-pill-icon"><ToolIcon name="subAgent" /></span>
        {"• "}{agentTasks.length}
      </button>

      {/* 任务列表浮层(向上展开,覆盖输入卡片上方;最多显示 5 行,超出滚动) */}
      {expanded && (
        <div className="absolute bottom-full left-0 mb-1 w-72 max-h-[210px] overflow-y-auto rounded-[var(--radius-lg)] border border-border bg-surface-elevated shadow-xl z-dropdown text-xs">
          <div className="px-3 py-1.5 bg-accent-bg text-text-secondary font-medium">
            {uiText("ui.AgentBar.runningAgents")}{agentTasks.length})
          </div>
          <div className="divide-y divide-border/60">
            {agentTasks.map((task) => (
              <div key={`${task.delegationId}-${task.index}`} className="flex items-center gap-2 px-3 py-2">
                <LoaderCircle size={11} className="animate-spin text-accent shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => { open?.({ live: task }); setExpanded(false); }}
                  className="truncate flex-1 text-left text-text-primary hover:text-accent transition-colors cursor-pointer"
                  
                >
                  {task.title}
                </button>
                <button
                  type="button"
                  onClick={() => stopTask(task)}
                  className="shrink-0 px-2 py-0.5 rounded-[var(--radius-lg)] border border-danger-border text-danger hover:bg-danger-soft transition-colors"
                 
                >
                  {uiText("ui.AgentBar.stop")}</button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
