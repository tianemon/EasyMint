import { AssetIcon } from "./chat-assets/AssetIcon";
import { AssetList } from "./chat-assets/AssetList";
import { useAssets } from "./chat-assets/asset-context";
import { formatDate } from "../lib/locale-format";
import { uiText, useUiLocale } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatMessage } from "./chat-utils";

interface QuestionHistoryProps {
  sessionId?: string;
  messages: ChatMessage[];
  /** 点击提问记录：滚动到对应消息（顶部对齐）并高亮 */
  onJump: (msgId: number) => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return formatDate(d, { hour: "2-digit", minute: "2-digit" });
  }
  return formatDate(d, { month: "2-digit", day: "2-digit" });
}

type Drawer = "history" | "outputs";

/** 聊天右上角的两个列表共用浮层，文件预览由工作区的分栏承载。 */
export function QuestionHistory({ sessionId, messages, onJump }: QuestionHistoryProps): JSX.Element {
  useUiLocale();
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const assets = useAssets();
  const drawerRef = useRef<HTMLElement>(null);
  const triggersRef = useRef<HTMLDivElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const outputsButton = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDrawer(null);
  }, [sessionId]);
  useEffect(() => {
    if (!drawer) return;
    const trigger = drawer === "history" ? historyButton : outputsButton;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        (e.target instanceof Element && e.target.closest("[data-context-menu]"))
      )
        return;
      setDrawer(null);
      if (drawerRef.current?.contains(document.activeElement))
        trigger.current?.focus({ preventScroll: true });
    };
    const onDown = (e: MouseEvent) => {
      if (
        !(e.target instanceof Node) ||
        drawerRef.current?.contains(e.target) ||
        triggersRef.current?.contains(e.target)
      )
        return;
      if (e.target instanceof Element && e.target.closest("[data-context-menu]")) return;
      setDrawer(null);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [drawer]);

  useEffect(() => {
    if (drawer === "history") inputRef.current?.focus();
    if (drawer === "outputs")
      drawerRef.current
        ?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
        ?.focus({ preventScroll: true });
  }, [drawer]);

  const toggleDrawer = (next: Drawer) => setDrawer((current) => (current === next ? null : next));
  const dismissOutputs = () => {
    setDrawer(null);
    outputsButton.current?.focus({ preventScroll: true });
  };

  // 搜索关键词（历史输入过滤）
  const [query, setQuery] = useState("");

  // 用户提问：role=user 且有正文、非系统消息（customType 是系统卡片，不算提问）
  const questions = useMemo(
    () => messages.filter((m) => m.role === "user" && m.text && !m.customType),
    [messages],
  );
  // 最新在上（回顾历史提问从最近开始）；有搜索词时按正文过滤（大小写不敏感）
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = [...questions].reverse();
    if (!q) return base;
    return base.filter((m) => (m.text || "").toLowerCase().includes(q));
  }, [questions, query]);

  return (
    <>
      <div ref={triggersRef} className="chat-corner-actions no-drag absolute top-1 right-[18px] z-float">
        <button
          ref={historyButton}
          type="button"
          aria-label={uiText("assets.questionHistory")}
          title={uiText("assets.questionHistory")}
          aria-expanded={drawer === "history"}
          aria-controls={drawer === "history" ? "em-question-history" : undefined}
          onClick={() => toggleDrawer("history")}
          className="chat-corner-action"
        >
          {/* 图标：气泡 + 时钟指针（fill 填充式，用户 2026-09-15 指定） */}
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
            <path d="M12 2C17.5228 2 22 6.47715 22 12C22 17.5228 17.5228 22 12 22C10.298 22 8.69525 21.5748 7.29229 20.8248L2 22L3.17629 16.7097C2.42562 15.3063 2 13.7028 2 12C2 6.47715 6.47715 2 12 2ZM12 4C7.58172 4 4 7.58172 4 12C4 13.3347 4.32563 14.6181 4.93987 15.7664L5.28952 16.4201L4.63445 19.3663L7.58189 18.7118L8.23518 19.061C9.38315 19.6747 10.6659 20 12 20C16.4183 20 20 16.4183 20 12C20 7.58172 16.4183 4 12 4ZM13 7V12H17V14H11V7H13Z" />
          </svg>
        </button>
        {assets?.root && (
          <button
            ref={outputsButton}
            id="em-session-outputs-trigger"
            type="button"
            className="chat-corner-action"
            title={uiText("assets.session")}
            aria-label={uiText("assets.session")}
            aria-expanded={drawer === "outputs"}
            aria-controls={drawer === "outputs" ? "em-session-outputs" : undefined}
            onClick={() => toggleDrawer("outputs")}
          >
            <AssetIcon name="collection" />
          </button>
        )}
      </div>

      {drawer &&
        createPortal(
          <aside
            id={drawer === "history" ? "em-question-history" : "em-session-outputs"}
            aria-label={uiText(drawer === "history" ? "assets.questionHistory" : "assets.session")}
            ref={drawerRef}
            className="em-chat-drawer em-glass no-drag fixed right-0 top-0 bottom-0 w-[300px] max-w-full z-dialog flex flex-col rounded-l-[var(--radius-lg)] shadow-2xl animate-[drawer-in_200ms_ease-out]"
          >
            {drawer === "outputs" ? (
              <>
                <header className="em-asset-panel-header">
                  <strong>{uiText("assets.session")}</strong>
                  <button
                    className="chat-corner-action"
                    type="button"
                    aria-label={uiText("assets.collapseSession")}
                    title={uiText("assets.collapseSession")}
                    onClick={dismissOutputs}
                  >
                    <AssetIcon name="collapse" />
                  </button>
                </header>
                <AssetList scope="session" onBrowse={dismissOutputs} />
              </>
            ) : (
              <>
                {/* 搜索框（标准胶囊样式）：input 绝对定位铺满容器——外观即输入框本体，
                无嵌套矩形；图标/清空按钮 absolute 定位 + pointer-events-none 不挡点击 */}
                <div className="shrink-0 px-3 pt-[20px] pb-2">
                  {/* 容器 onMouseDown 强制聚焦:输入框命中区域异常(用户环境实测点击占位符位置无反应)时,
                  容器内任意位置点击都能聚焦——不依赖 input 盒子位置 */}
                  <div
                    className="relative h-10 rounded-[var(--radius-lg)] border border-border/60 bg-surface/70 overflow-hidden"
                    onMouseDown={() => inputRef.current?.focus()}
                  >
                    <svg
                      viewBox="0 0 24 24"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
                    >
                      <circle cx="11" cy="11" r="7" />
                      <path d="M21 21l-4.3-4.3" />
                    </svg>
                    <input
                      ref={inputRef}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={uiText("ui.QuestionHistory.searchInputHistory")}
                      onMouseDown={() => inputRef.current?.focus()}
                      // 上下各留 2px:输入框实际高度略小于胶囊外形,避免顶满边框
                      className="absolute left-0 right-0 top-0.5 bottom-0.5 w-full h-full pl-9 pr-8 bg-transparent border-none outline-none appearance-none text-xs text-text-primary placeholder:text-text-muted"
                    />
                    {query && (
                      <button
                        type="button"
                        onClick={() => setQuery("")}
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center rounded-full text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
                      >
                        <svg
                          viewBox="0 0 14 14"
                          width="10"
                          height="10"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        >
                          <path d="M3 3l8 8M11 3L3 11" />
                        </svg>
                      </button>
                    )}
                  </div>
                </div>
                {/* 提问列表:底部 mask 渐隐(24px 内文字渐隐淡出,贴近边缘的条目变淡) */}
                <div className="em-chat-drawer-scroll space-y-1">
                  {list.length === 0 ? (
                    <div className="flex items-center justify-center h-full text-xs text-text-muted">
                      {query.trim()
                        ? uiText("ui.QuestionHistory.noMatchingResults")
                        : uiText("ui.QuestionHistory.noInputHistory")}
                    </div>
                  ) : (
                    list.map((q) => (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => {
                          setDrawer(null);
                          onJump(q.id);
                        }}
                        className="em-chat-drawer-item"
                      >
                        <div className="text-[length:var(--text-2xs)] text-text-secondary mb-0.5 tabular-nums">
                          {!q.timestampUnavailable && formatTime(q.timestamp)}
                        </div>
                        <div className="text-xs text-text-primary leading-snug line-clamp-2 break-words">
                          {q.text}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
          </aside>,
          document.body,
        )}
    </>
  );
}
