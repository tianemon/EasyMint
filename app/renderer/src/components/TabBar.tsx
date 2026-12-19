import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { t } from "../lib/i18n";
import { useTabStore } from "../stores/tab-store";
import { useDelegationStore } from "../stores/delegation-store";
import { WindowControls } from "./WindowControls";
import { confirmDialog } from "./ui/ConfirmDialog";

/** 关闭提醒判定:回合流式 ∪ 委派运行中 ∪ 后台 shell 运行中(按 sessionId 过滤) */
function isTabRunning(
  tab: { type: string; sessionId?: string },
  runningSessions: Set<string>,
  agentTasks: Array<{ sessionId?: string }>,
  shellTasks: Array<{ sessionId?: string }>,
): boolean {
  if (tab.type !== "chat" || !tab.sessionId) return false;
  const sid = tab.sessionId;
  return runningSessions.has(sid)
    || agentTasks.some((t) => !t.sessionId || t.sessionId === sid)
    || shellTasks.some((t) => !t.sessionId || t.sessionId === sid);
}

/** 提醒文案:按当前活跃事件区分(用户友好话术,不用开发术语) */
function runningHint(
  sid: string,
  runningSessions: Set<string>,
  agentTasks: Array<{ sessionId?: string }>,
  shellTasks: Array<{ sessionId?: string }>,
): string {
  if (runningSessions.has(sid)) return t("tabs.closeThinking");
  if (agentTasks.some((t) => !t.sessionId || t.sessionId === sid)) return t("tabs.closeTasks");
  if (shellTasks.some((t) => !t.sessionId || t.sessionId === sid)) return t("tabs.closeShell");
  return t("tabs.closeConfirm");
}

export function TabBar(): JSX.Element | null {
  const { t } = useTranslation();
  const tabs = useTabStore((s) => s.tabs);
  const activeTabId = useTabStore((s) => s.activeTabId);
  const setActiveTab = useTabStore((s) => s.setActiveTab);
  const closeTab = useTabStore((s) => s.closeTab);
  const runningSessions = useTabStore((s) => s.runningSessions);
  // 委派/后台 shell 实时状态(关闭提醒用:委派运行中回合可能已结束,runningSessions 覆盖不到)
  const agentTasks = useDelegationStore((s) => s.agentTasks);
  const shellTasks = useDelegationStore((s) => s.shellTasks);

  // 无"真实 tab"(chat 已有 sessionId 或 file tab)时隐藏 tab 条:
  // 初始空会话 tab 无 sessionId——它是一个特殊会话页,但此时不显示标签是刻意设计(避免空壳标签)；
  // 发送后 sessionId 绑定,标签自动出现。
  // 空 tab 时仍渲染空拖拽条（min-height 40px）：窗口顶部需要可拖拽区域
  const hasRealTabs = useTabStore((s) => s.tabs.some((t) => (t.type === "chat" && t.sessionId) || t.type === "file"));
  if (!hasRealTabs) return (
    <div className="tabbar-v3">
      <WindowControls />
    </div>
  );

  return (
    <div className="tabbar-v3">
      <WindowControls />
      {tabs.map((tab, i) => {
        const isActive = tab.id === activeTabId;
        return (
          <div key={tab.id} className="flex items-center min-w-0">
            {i > 0 && <div className="tab-divider-v3" />}
            <button
              onClick={() => {
                // 切到真实会话 tab → 关闭空会话 tab(与点击会话列表行为一致)
                if (tab.type === "chat" && tab.sessionId) {
                  useTabStore.getState().closeEmptyTab();
                }
                setActiveTab(tab.id);
              }}
              className={`tab-v3 ${isActive ? "active" : ""}`}
            >
              {(tab as { dirty?: boolean }).dirty && (
                <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0 mr-1.5" />
              )}
              <span className="tab-text-v3"><span className="tab-text-inner">{tab.titleKey ? t(tab.titleKey) : tab.title}</span></span>
              <span
                className="tab-close-v3" aria-label={t("common.close")}
                onClick={async (e) => {
                  e.stopPropagation();
                  if (tab.type === "chat" && tab.sessionId && isTabRunning(tab, runningSessions, agentTasks, shellTasks)) {
                    const ok = await confirmDialog({
                      title: t("tabs.closeSession"),
                      message: runningHint(tab.sessionId, runningSessions, agentTasks, shellTasks),
                      confirmText: t("common.close"),
                    });
                    if (!ok) return;
                  }
                  closeTab(tab.id);
                }}
              >
                <X size={12} aria-hidden />
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
