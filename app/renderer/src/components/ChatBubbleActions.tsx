import { Check, Copy, File as FileIcon, FileCode, FileCog, FileSpreadsheet, FileText, Pencil, RefreshCw } from "lucide-react";
import { uiText, useUiLocale } from "../lib/i18n";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PinIcon } from "./PinLayer";
import { usePinStore } from "../stores/pin-store";
import { formatDate } from "../lib/locale-format";
import { formatTokenCount } from "../lib/token-format";
import { validMessageTimestamp, type ChatMessage } from "./chat-utils";

export function useBubbleActions() {
  // 操作条显隐：hover 消息立即显示；离开消息后 1s 缓冲（期间鼠标移到按钮上则继续显示）
  const [actionsVisible, setActionsVisible] = useState(false);
  const hideTimerRef = useRef<number | null>(null);
  const [actionsFocused, setActionsFocused] = useState(false);
  const actionFocusProps = {
    tabIndex: 0,
    onFocusCapture: () => setActionsFocused(true),
    onBlurCapture: (event: React.FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setActionsFocused(false);
    },
  };
  const showActions = useCallback(() => {
    if (hideTimerRef.current) { clearTimeout(hideTimerRef.current); hideTimerRef.current = null; }
    setActionsVisible(true);
  }, []);
  const scheduleHideActions = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setActionsVisible(false), 1000);
  }, []);
  useEffect(() => () => { if (hideTimerRef.current) clearTimeout(hideTimerRef.current); }, []);
  return { visible: actionsVisible || actionsFocused,
    events: { ...actionFocusProps, onMouseEnter: showActions, onMouseLeave: scheduleHideActions } };
}

export function MessageUsage({ usage }: { usage: NonNullable<ChatMessage["usage"]> }) {
  const read = usage.cacheReadTokens || 0;
  const total = (usage.inputTokens || 0) + read + (usage.cacheWriteTokens || 0);
  const rate = Math.round(usage.outputTokensPerSecond ?? 0);
  return <div className="msg-output-meta flex flex-wrap items-center gap-x-2 text-[length:var(--text-2xs)] text-text-muted tabular-nums">
    <span className="break-words">
      {uiText("ui.ChatPanel.input")}{formatTokenCount(total)}
      {" · "}{uiText("ui.ChatPanel.output")}{formatTokenCount(usage.outputTokens || 0)}
      {/* Keep 0% distinct from missing usage. */}
      {total > 0 ? uiText("ui.ChatPanel.cacheHit", { v0: ((read / total) * 100).toFixed(2) }) : ""}
      {rate > 0 && Number.isFinite(rate) ? uiText("ui.ChatPanel.outputRate", { v0: String(rate) }) : ""}
    </span>
  </div>;
}

export function BubbleActionCheck(): JSX.Element {
  return <Check size={11} aria-hidden="true" />;
}

export function MessageTime({ timestamp }: { timestamp?: number }): JSX.Element | null {
  useUiLocale();
  const value = validMessageTimestamp(timestamp);
  if (value === undefined) return null;
  return <time className="message-time" dateTime={new Date(value).toISOString()}
    data-em-tooltip={formatDate(value, { dateStyle: "medium", timeStyle: "short", hourCycle: "h23" })}>
    {formatDate(value, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}
  </time>;
}

/** 气泡复制按钮：复制整条文本 */
export function CopyBubbleBtn({ text }: { text: string | (() => string) }): JSX.Element {
  useUiLocale();
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard.writeText(typeof text === "function" ? text() : text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };
  return (
    <button type="button"
      onClick={handleCopy}
      aria-label={uiText("common.copy")}
      data-em-tooltip={uiText("common.copy")}

      className="flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors"
    >
      {copied ? (
        <BubbleActionCheck />
      ) : (
        <Copy size={11} aria-hidden="true" />
      )}
    </button>
  );
}

/** 气泡钉住按钮：把整条文本钉为便签；
    已钉状态由 store 驱动（同内容便签存在即显示勾，任何入口钉住/删除都联动） */
function PinBubbleBtn({ text, onPin, sid }: { text: string; onPin: (text: string) => void; sid: string }): JSX.Element {
  useUiLocale();
  const pinned = usePinStore((s) => (s.pinsBySession[sid] || []).some((p) => (p.originalContent ?? p.content) === text.trim()));
  const handlePin = () => {
    if (!text.trim()) return;
    onPin(text);
  };
  return (
    <button
      onClick={handlePin}
      aria-label={uiText("ui.ChatPanel.pin")}
      data-em-tooltip={uiText("ui.ChatPanel.pin")}

      className="flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors"
    >
      {pinned ? (
        <BubbleActionCheck />
      ) : (
        <PinIcon className="w-[11px] h-[11px]" />
      )}
    </button>
  );
}

/** 气泡重新生成按钮：撤回这条回答的提问后用原文重发（语义/顺序见 ChatPanel.handleRegenerate）；
    不可用时置灰并把原因放进 title（同 user 气泡的编辑入口） */
function RegenerateBubbleBtn({ disabledReason, onClick }: { disabledReason?: string; onClick: () => void }): JSX.Element {
  useUiLocale();
  return (
    <button
      onClick={onClick}
      disabled={!!disabledReason}
      data-em-tooltip={disabledReason ?? uiText("ui.ChatBubbleActions.regenerate")}
      aria-label={uiText("ui.ChatBubbleActions.regenerateThisResponse")}
      className={`flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary transition-colors ${disabledReason ? "opacity-40 cursor-not-allowed" : "hover:text-text-primary hover:bg-surface-hover"}`}
    >
      <RefreshCw size={11} aria-hidden="true" />
    </button>
  );
}

function EditBubbleBtn({ disabledReason, onClick }: { disabledReason?: string; onClick: () => void }): JSX.Element {
  useUiLocale();
  return <button type="button" onClick={onClick} disabled={!!disabledReason}
    data-em-tooltip={disabledReason ?? uiText("ui.ChatPanel.editAndResend")} aria-label={uiText("ui.ChatPanel.editMessage2")}
    className={`flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary transition-colors ${disabledReason ? "opacity-40 cursor-not-allowed" : "hover:text-text-primary hover:bg-surface-hover"}`}>
    <Pencil size={12} aria-hidden="true" />
  </button>;
}

/** Time, action buttons and optional usage metadata follow hover/focus together. */
export function BubbleActions({ text, onPin, sid, visible, regenerate, edit, metadata, timestamp, inline = false }: {
  text: string;
  onPin?: (text: string) => void;
  sid: string;
  visible: boolean;
  metadata?: ReactNode;
  timestamp?: number;
  /** 重新生成入口：只有 assistant 气泡传（undefined = 不渲染该按钮）；不可用时置灰 + title 说明原因 */
  regenerate?: { disabledReason?: string; onClick: () => void };
  edit?: { disabledReason?: string; onClick: () => void };
  /** 用户气泡的时间和操作与状态标签共用一行。 */
  inline?: boolean;
}): JSX.Element {
  return (
    <div className={`bubble-actions ${inline ? "bubble-actions-user shrink-0" : "mt-1 w-full"} ${metadata ? "bubble-actions-with-meta" : ""}`}>
      <div inert={!visible} className={`bubble-actions-controls transition-opacity duration-150 ${visible ? "opacity-100" : "opacity-0 pointer-events-none"}`}>
        {inline && <MessageTime timestamp={timestamp} />}
        <div className="flex items-center shrink-0">
          <CopyBubbleBtn text={text} />
          {!inline && onPin && <PinBubbleBtn text={text} onPin={onPin} sid={sid} />}
          {edit && <EditBubbleBtn disabledReason={edit.disabledReason} onClick={edit.onClick} />}
          {regenerate && <RegenerateBubbleBtn disabledReason={regenerate.disabledReason} onClick={regenerate.onClick} />}
        </div>
        {!inline && <MessageTime timestamp={timestamp} />}
      </div>
      {metadata && <div aria-hidden={!visible} className={`bubble-actions-metadata transition-opacity duration-150 ${visible ? "opacity-100" : "opacity-0"}`}>{metadata}</div>}
    </div>
  );
}

// ── 群聊角色头像色板(同一角色固定颜色,需求 4) ─────
const GROUP_AVATAR_COLORS = ["#6366f1", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4", "#ec4899", "#84cc16"];
export function roleColor(role: string): string {
  let h = 0;
  for (let i = 0; i < role.length; i++) h = (h * 31 + role.charCodeAt(i)) >>> 0;
  return GROUP_AVATAR_COLORS[h % GROUP_AVATAR_COLORS.length]!;
}

// ── Doc Icon ────────────────────────────────────────
export function DocIcon({ name }: { name: string }): JSX.Element {
  const ext = name.split(".").pop()?.toLowerCase() || "";
  const codeExts = new Set(["ts","tsx","js","jsx","py","rs","go","java","c","cpp","h","hpp","cs","rb","php","swift","kt","scala","sh","bash","zsh","vue","svelte","sql","r","dart","lua","zig","elm","hs","clj","fs","fsx","rkt","scm","ss"]);
  const dataExts = new Set(["csv","xls","xlsx","ods","tsv"]);
  const configExts = new Set(["env","gitignore","dockerfile","cfg","ini","conf","toml","yml","yaml","json","xml","makefile","cmake","gradle","lock","editorconfig","prettierrc","eslintrc"]);
  const docExts = new Set(["md","markdown","txt","pdf","doc","docx","pages","rst","tex","log"]);
  if (docExts.has(ext) || ext === "pdf") {
    return <FileText size={32} strokeWidth={1.4} className="w-8 h-8 shrink-0" aria-hidden="true" style={{ fill: "var(--color-file-doc-bg)", stroke: "var(--color-file-doc-stroke)" }} />;
  }
  if (codeExts.has(ext)) {
    return <FileCode size={32} strokeWidth={1.4} className="w-8 h-8 shrink-0" aria-hidden="true" style={{ fill: "var(--color-file-code-bg)", stroke: "var(--color-file-code-stroke)" }} />;
  }
  if (dataExts.has(ext)) {
    return <FileSpreadsheet size={32} strokeWidth={1.4} className="w-8 h-8 shrink-0" aria-hidden="true" style={{ fill: "var(--color-file-data-bg)", stroke: "var(--color-file-data-stroke)" }} />;
  }
  if (configExts.has(ext)) {
    return <FileCog size={32} strokeWidth={1.4} className="w-8 h-8 shrink-0" aria-hidden="true" style={{ fill: "var(--color-file-config-bg)", stroke: "var(--color-file-config-stroke)" }} />;
  }
  return <FileIcon size={32} strokeWidth={1.4} className="w-8 h-8 shrink-0" aria-hidden="true" style={{ fill: "var(--color-file-other-bg)", stroke: "var(--color-file-other-stroke)" }} />;
}
