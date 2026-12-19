import { Archive, Clock, LoaderCircle, Pin } from "lucide-react";
import { toast } from "./ui/Toast";
import { appMessage } from "../lib/i18n";
import { formatDate } from "../lib/locale-format";
import { appText } from "../lib/i18n";
import { uiText, useUiLocale } from "../lib/i18n";
import { useState, useEffect, useCallback, useRef } from "react";
import { getWorkspaceDir } from "../lib/getWorkspaceDir";
import { sessionListActions } from "../stores/session-list-actions";
import { useDelegationStore } from "../stores/delegation-store";
import { useTabStore } from "../stores/tab-store";
import { Modal } from "./ui/Modal";


interface SessionItem {
  sessionId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  pinnedAt?: number;
  archivedAt?: number;
}

interface SessionHistoryProps {
  projectPath: string;
  activeSessionId?: string;
  onSessionClick?: (sessionId: string) => void;
  onSessionDelete?: (sessionId: string) => void;
  /** 会话归档成功回调(触发归档列表刷新) */
  onArchived?: () => void;
  refreshKey?: number;
}

interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  sessionId: string;
  title: string;
  pinned: boolean;
}

export function SessionHistory({
  projectPath,
  activeSessionId,
  onSessionClick,
  onSessionDelete,
  onArchived,
  refreshKey,
}: SessionHistoryProps): JSX.Element {
  useUiLocale();
  useEffect(() => {
    if (!activeSessionId) return;
    const acknowledge = () => useTabStore.getState().setSessionCompleted(activeSessionId, false);
    acknowledge();
    // Capture before another tab or sidebar row can change the current session.
    document.addEventListener("click", acknowledge, true);
    return () => document.removeEventListener("click", acknowledge, true);
  }, [activeSessionId]);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [menu, setMenu] = useState<ContextMenuState>({ visible: false, x: 0, y: 0, sessionId: "", title: "", pinned: false });

  const initialLoadDone = useRef(false);
  const loadVersion = useRef(0);
  const renamingRef = useRef(false);

  const load = useCallback(() => {
    const request = ++loadVersion.current;
    const path = projectPath || getWorkspaceDir();
    if (!initialLoadDone.current) setLoading(true);
    setError(null);
    window.electronAPI.conv.list(path)
      .then((data) => {
        if (request !== loadVersion.current) return;
        setSessions(data);
        initialLoadDone.current = true;
      })
      .catch((e: unknown) => {
        if (request === loadVersion.current) setError(e instanceof Error ? e.message : uiText("ui.SessionHistory.couldNotLoad"));
      })
      .finally(() => {
        if (request === loadVersion.current) setLoading(false);
      });
  }, [projectPath]);

  useEffect(() => {
    load();
    return () => { loadVersion.current++; };
  }, [load]);
  useEffect(() => window.electronAPI.conv.onCreated?.(({projectPath: target}) => {
    if (target === (projectPath || getWorkspaceDir())) load();
  }), [load,projectPath]);
  useEffect(() => { if (refreshKey) load(); }, [refreshKey, load]);
  // 允许其他组件（如 askWorkspace 后台删会话）触发本列表刷新；改名广播就地改标题
  useEffect(() => {
    sessionListActions.register(load);
    sessionListActions.registerTitle((sessionId, title) => {
      // 就地改标题，不重读磁盘：重读会按文件 mtime 重排，把刚改名的会话顶到列表最前
      setSessions((prev) => prev.map((s) => (s.sessionId === sessionId ? { ...s, title } : s)));
    });
    return () => { sessionListActions.unregister(); sessionListActions.unregisterTitle(); };
  }, [load]);
  useEffect(() => {
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  // Close context menu on click outside or Escape
  useEffect(() => {
    const close = () => setMenu((m) => ({ ...m, visible: false }));
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  const handleContextMenu = (e: React.MouseEvent, s: SessionItem) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ visible: true, x: e.clientX, y: e.clientY, sessionId: s.sessionId, title: s.title, pinned: !!s.pinnedAt });
  };

  const handleRename = () => {
    if (!menu.sessionId) return;
    setEditingId(menu.sessionId);
    setEditTitle(menu.title);
    setMenu((m) => ({ ...m, visible: false }));
  };

  const handlePin = async () => {
    if (!menu.sessionId) return;
    const nowPinned = await window.electronAPI.conv.togglePin(menu.sessionId);
    setSessions((prev) => prev.map((s) => s.sessionId === menu.sessionId ? { ...s, pinnedAt: nowPinned ? Date.now() : undefined } : s));
    setMenu((m) => ({ ...m, visible: false }));
  };

  // 删除前先弹确认(自定义弹窗,与项目弹层风格一致)——直接删除不可恢复
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const handleDelete = () => {
    if (!menu.sessionId) return;
    setPendingDelete(menu.sessionId);
    setMenu((m) => ({ ...m, visible: false }));
  };
  const doDelete = async (sessionId: string) => {
    try {
    // 先结束内存会话(若活跃)——否则删除记录后会话还在后台跑(委派/shell 继续),列表消失无法管理
    await window.electronAPI.agent.killSession(sessionId);
    const path = projectPath || getWorkspaceDir();
    await window.electronAPI.conv.delete(sessionId, path);
    onSessionDelete?.(sessionId);
    setSessions((prev) => prev.filter((s) => s.sessionId !== sessionId));
    setPendingDelete(null);
    } catch(error) { toast(appText(String(error))); }
  };

  // 关闭该会话的 tab(归档/结束会话时:会话从列表移除,tab 不应残留)
  const closeTabBySession = (sessionId: string) => {
    const ts = useTabStore.getState();
    const tab = ts.tabs.find((t) => t.sessionId === sessionId);
    if (tab) ts.closeTab(tab.id);
  };

  // 右键「归档」:从列表移除,会话文件保留(archived-sessions.json 标记,SDK 无自动清理)
  const handleArchive = async () => {
    if (!menu.sessionId) return;
    await window.electronAPI.conv.archiveSession(menu.sessionId);
    setSessions((prev) => prev.filter((s) => s.sessionId !== menu.sessionId));
    closeTabBySession(menu.sessionId);
    setMenu((m) => ({ ...m, visible: false }));
    onArchived?.();
  };

  const commitRename = async () => {
    if (!editingId || renamingRef.current) return;
    renamingRef.current = true;
    try {
      const title = editTitle.trim();
      if (title) {
        const path = projectPath || getWorkspaceDir();
        try {
          await window.electronAPI.conv.rename(editingId, title, path);
          setRenameError(null);
        } catch (e) {
          setRenameError(uiText("ui.SessionHistory.couldNotRename", { v0: appMessage(e instanceof Error ? e.message : String(e)) }));
          return;
        }
        // 主进程已广播改名事件（列表项 + tab 标题由 sessionListActions.applyTitle 统一更新），
        // 这两句保留为兜底：广播丢失时本次操作仍立即生效
        setSessions((prev) => prev.map((s) => (s.sessionId === editingId ? { ...s, title } : s)));
        // 同步更新已打开的 Tab 标题
        const ts = useTabStore.getState();
        const tab = ts.tabs.find((t) => t.sessionId === editingId);
        if (tab) ts.updateTab(tab.id, { title });
      }
      setEditingId(null);
    } finally {
      renamingRef.current = false;
    }
  };

  const pinned = sessions.filter((s) => s.pinnedAt && !s.archivedAt);
  const unpinned = sessions.filter((s) => !s.pinnedAt && !s.archivedAt);

  // 日期分组：今天 / 之前（7 天内）/ 更早（7 天前）
  const todayStart = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const today = unpinned.filter((s) => s.updatedAt >= todayStart);
  const recent = unpinned.filter((s) => s.updatedAt < todayStart && s.updatedAt >= weekAgo);
  const older = unpinned.filter((s) => s.updatedAt < weekAgo);

  return (
    <div className="flex flex-col h-full">
      {renameError && <p role="alert" className="px-3 py-2 text-danger text-xs">{appText(renameError)}</p>}
      {loading ? (
        <div className="flex-1 flex items-center justify-center text-text-secondary text-sm">{uiText("ui.AgentTemplateSettings.loading")}</div>
      ) : error ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2">
          <p className="text-danger text-sm">{appText(error)}</p>
          <button className="px-3 py-1 text-xs btn-accent rounded-[var(--radius-lg)]" onClick={load}>{uiText("ui.ChatPanel.retry")}</button>
        </div>
      ) : sessions.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-text-secondary text-sm">{uiText("ui.SessionHistory.noConversations")}</div>
      ) : (
        <div className="flex-1 overflow-y-auto">
          {pinned.length > 0 && (
            <div>
              <div className="px-3 py-1.5 text-[length:var(--text-11)] sb-group-title font-medium">{uiText("ui.SessionHistory.pinned")}</div>
              {pinned.map((s) => (
                <SessionItemRow key={s.sessionId} session={s} active={activeSessionId === s.sessionId} editingId={editingId} editTitle={editTitle} onSelect={onSessionClick} onContextMenu={handleContextMenu} onEditTitle={setEditTitle} onCommitRename={commitRename} onCancelEdit={() => setEditingId(null)} />
              ))}
            </div>
          )}
          {today.length > 0 && (
            <div>
              <div className="px-3 py-1.5 text-[length:var(--text-11)] sb-group-title font-medium">{uiText("ui.SessionHistory.today")}</div>
              {today.map((s) => (
                <SessionItemRow key={s.sessionId} session={s} active={activeSessionId === s.sessionId} editingId={editingId} editTitle={editTitle} onSelect={onSessionClick} onContextMenu={handleContextMenu} onEditTitle={setEditTitle} onCommitRename={commitRename} onCancelEdit={() => setEditingId(null)} />
              ))}
            </div>
          )}
          {recent.length > 0 && (
            <div>
              <div className="px-3 py-1.5 text-[length:var(--text-11)] sb-group-title font-medium">{uiText("ui.SessionHistory.earlier")}</div>
              {recent.map((s) => (
                <SessionItemRow key={s.sessionId} session={s} active={activeSessionId === s.sessionId} editingId={editingId} editTitle={editTitle} onSelect={onSessionClick} onContextMenu={handleContextMenu} onEditTitle={setEditTitle} onCommitRename={commitRename} onCancelEdit={() => setEditingId(null)} />
              ))}
            </div>
          )}
          {older.length > 0 && (
            <div>
              <div className="px-3 py-1.5 text-[length:var(--text-11)] sb-group-title font-medium">{uiText("ui.SessionHistory.older")}</div>
              {older.map((s) => (
                <SessionItemRow key={s.sessionId} session={s} active={activeSessionId === s.sessionId} editingId={editingId} editTitle={editTitle} onSelect={onSessionClick} onContextMenu={handleContextMenu} onEditTitle={setEditTitle} onCommitRename={commitRename} onCancelEdit={() => setEditingId(null)} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Context menu —— hover 项内缩圆角(圆角外不露尖角),无分隔线 */}
      {menu.visible && (
        <div className="fixed z-dropdown bg-surface-elevated border border-border rounded-[var(--radius-lg)] shadow-xl py-1 px-1 min-w-[96px]" style={{ left: menu.x, top: menu.y }}
          ref={(el) => {
            if (!el) return;
            const h = el.offsetHeight;
            if (menu.y + h > window.innerHeight) {
              el.style.top = "auto";
              el.style.bottom = `${window.innerHeight - menu.y}px`;
            }
          }}>
          <button className="w-full text-left px-1.5 py-1 text-sm text-text-primary hover:bg-surface-hover rounded-[var(--radius-lg)] transition-colors flex items-center gap-1.5" onClick={handlePin}>
            <Pin className="w-3 h-3 shrink-0" aria-hidden="true" />
            {menu.pinned ? uiText("ui.SessionHistory.unpin") : uiText("ui.SessionHistory.pinned")}
          </button>
          <button className="w-full text-left px-1.5 py-1 text-sm text-text-primary hover:bg-surface-hover rounded-[var(--radius-lg)] transition-colors flex items-center gap-1.5" onClick={handleRename}>
            <svg className="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            {uiText("ui.SessionHistory.rename")}</button>
          <button className="w-full text-left px-1.5 py-1 text-sm text-text-primary hover:bg-surface-hover rounded-[var(--radius-lg)] transition-colors flex items-center gap-1.5" onClick={handleArchive}>
            <Archive className="w-3 h-3 shrink-0" aria-hidden="true" />
            {uiText("ui.SessionHistory.archive")}</button>
          <button className="w-full text-left px-1.5 py-1 text-sm text-danger hover:bg-danger-bg rounded-[var(--radius-lg)] transition-colors flex items-center gap-1.5" onClick={handleDelete}>
            <svg className="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>
            {uiText("ui.AgentTemplateSettings.delete")}</button>
        </div>
      )}

      {/* 删除确认弹窗 */}
      {pendingDelete && (
        <Modal tier="modal" overlayClassName="bg-black/40" onClose={() => setPendingDelete(null)}>
          <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] p-5 max-w-sm w-full shadow-2xl mx-4">
            <div className="text-sm font-medium text-text-primary mb-2">{uiText("ui.SessionHistory.deleteSession")}</div>
            <p className="text-xs text-text-secondary mb-4">
              {uiText("ui.SessionHistory.delete")}{sessions.find((s) => s.sessionId === pendingDelete)?.title ?? uiText("ui.SessionHistory.thisSession")}{uiText("ui.SessionHistory.sessionRecordsWillBePermanentlyDeletedThis")}</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                className="px-4 py-1.5 rounded-[var(--radius-lg)] bg-surface-alt text-text-secondary text-xs hover:bg-surface-hover hover:text-text-primary transition-colors"
              >
                {uiText("common.cancel")}</button>
              <button
                type="button"
                onClick={() => doDelete(pendingDelete)}
                className="px-4 py-1.5 rounded-[var(--radius-lg)] bg-danger text-text-inverse text-xs font-medium hover:opacity-90 transition-colors"
              >
                {uiText("ui.AgentTemplateSettings.delete")}</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ── Row component ──

interface RowProps {
  session: SessionItem;
  active: boolean;
  editingId: string | null;
  editTitle: string;
  onSelect?: (sessionId: string) => void;
  onContextMenu: (e: React.MouseEvent, s: SessionItem) => void;
  onEditTitle: (v: string) => void;
  onCommitRename: () => void;
  onCancelEdit: () => void;
}

function SessionItemRow({ session, active, editingId, editTitle, onSelect, onContextMenu, onEditTitle, onCommitRename, onCancelEdit }: RowProps): JSX.Element {
  const running = useTabStore(s => s.runningSessions.has(session.sessionId));
  const completed = useTabStore(s => s.completedSessions.has(session.sessionId));
  const background = useDelegationStore(s =>
    s.agentTasks.some(task => task.sessionId === session.sessionId) ||
    s.shellTasks.some(task => task.sessionId === session.sessionId));
  if (editingId === session.sessionId) {
    return (
      <div className="px-3 py-1 flex gap-1">
        <input
          autoFocus
          className="flex-1 px-2 py-1 text-xs bg-surface border border-border rounded-[var(--radius-lg)] outline-none text-text-primary"
          value={editTitle}
          onChange={(e) => onEditTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") onCommitRename(); if (e.key === "Escape") onCancelEdit(); }}
          onBlur={onCommitRename}
        />
      </div>
    );
  }

  const isArchived = !!session.archivedAt;

  return (
    <div
      className={`sb-item session-item ${active ? "active" : ""} ${isArchived ? "opacity-70" : ""}`}
      onClick={() => {
        useTabStore.getState().setSessionCompleted(session.sessionId, false);
        onSelect?.(session.sessionId);
      }}
      onContextMenu={(e) => onContextMenu(e, session)}
    >
      {isArchived && (
        <Clock className="w-3.5 h-3.5 shrink-0 mr-2 text-text-muted" aria-hidden="true" />
      )}
      <span className="flex-1 min-w-0 truncate">{session.title}</span>
      {running || background ? <LoaderCircle role="img" aria-label={uiText("ui.SessionHistory.running")}
        className="w-3.5 h-3.5 shrink-0 text-accent motion-safe:animate-spin" /> : completed && (
        <span className="grid w-3.5 h-3.5 shrink-0 place-items-center" role="img" aria-label={uiText("ui.SessionHistory.completed")} data-em-tooltip={uiText("ui.SessionHistory.completed")}>
          <span className="sb-session-completed" />
        </span>
      )}
      <span className="sb-item-meta">{fmtDate(session.updatedAt)}</span>
    </div>
  );
}

// ── Helpers ──

function fmtDate(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    // 今天组内直接显示时分
    return formatDate(d, { hour: "2-digit", minute: "2-digit" });
  }
  return formatDate(d, { month: "short", day: "numeric" });
}
