import { uiText, useUiLocale } from "../lib/i18n";
import { useState, type ReactNode } from "react";
import { PinIcon } from "./PinLayer";
import { usePinStore } from "../stores/pin-store";
import { formatDate } from "../lib/locale-format";
import { validMessageTimestamp } from "./chat-utils";

export function MessageTime({ timestamp }: { timestamp?: number }): JSX.Element | null {
  useUiLocale();
  const value = validMessageTimestamp(timestamp);
  if (value === undefined) return null;
  return <time className="message-time" dateTime={new Date(value).toISOString()}
    title={formatDate(value, { dateStyle: "medium", timeStyle: "short", hourCycle: "h23" })}>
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
      title={uiText("common.copy")}

      className="flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors"
    >
      {copied ? (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5l3.5 3.5L13 5.5"/></svg>
      ) : (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2a1 1 0 00-1-1h-6a1 1 0 00-1 1v6a1 1 0 001 1h2"/></svg>
      )}
    </button>
  );
}

/** 气泡钉住按钮：把整条文本钉为便签；
    已钉状态由 store 驱动（同内容便签存在即显示勾，任何入口钉住/删除都联动） */
function PinBubbleBtn({ text, onPin, sid }: { text: string; onPin: (text: string) => void; sid: string }): JSX.Element {
  useUiLocale();
  const pinned = usePinStore((s) => (s.pinsBySession[sid] || []).some((p) => p.content === text));
  const handlePin = () => {
    if (!text.trim()) return;
    onPin(text);
  };
  return (
    <button
      onClick={handlePin}
      aria-label={uiText("ui.ChatPanel.pin")}
      title={uiText("ui.ChatPanel.pin")}

      className="flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary hover:text-text-primary hover:bg-surface-hover transition-colors"
    >
      {pinned ? (
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5l3.5 3.5L13 5.5"/></svg>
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
      title={disabledReason ?? uiText("ui.ChatBubbleActions.regenerate")}
      aria-label={uiText("ui.ChatBubbleActions.regenerateThisResponse")}
      className={`flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary transition-colors ${disabledReason ? "opacity-40 cursor-not-allowed" : "hover:text-text-primary hover:bg-surface-hover"}`}
    >
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M3 21v-5h5"/></svg>
    </button>
  );
}

function EditBubbleBtn({ disabledReason, onClick }: { disabledReason?: string; onClick: () => void }): JSX.Element {
  useUiLocale();
  return <button type="button" onClick={onClick} disabled={!!disabledReason}
    title={disabledReason ?? uiText("ui.ChatPanel.editAndResend")} aria-label={uiText("ui.ChatPanel.editMessage2")}
    className={`flex items-center justify-center w-6 h-6 rounded-[var(--radius-lg)] text-text-secondary transition-colors ${disabledReason ? "opacity-40 cursor-not-allowed" : "hover:text-text-primary hover:bg-surface-hover"}`}>
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></svg>
  </button>;
}

/** Time, action buttons and optional usage metadata follow hover/focus together. */
export function BubbleActions({ text, onPin, sid, visible, regenerate, edit, metadata, timestamp, inline = false }: {
  text: string;
  onPin: (text: string) => void;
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
          <PinBubbleBtn text={text} onPin={onPin} sid={sid} />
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
    return <svg viewBox="0 0 24 24" fill="none" className="w-8 h-8 shrink-0"><rect x="3" y="2" width="18" height="20" rx="2" className="fill-file-doc stroke-file-doc" strokeWidth="1.2" style={{ fill: 'var(--color-file-doc-bg)', stroke: 'var(--color-file-doc-stroke)' }}/><text x="12" y="17" textAnchor="middle" fill="var(--color-file-doc-stroke)" style={{ fontSize: "var(--text-4xs)" }} fontWeight="600" fontFamily="system-ui">{ext === "pdf" ? "PDF" : "DOC"}</text></svg>;
  }
  if (codeExts.has(ext)) {
    return <svg viewBox="0 0 24 24" fill="none" className="w-8 h-8 shrink-0"><rect x="3" y="2" width="18" height="20" rx="2" className="fill-file-code stroke-file-code" strokeWidth="1.2" style={{ fill: 'var(--color-file-code-bg)', stroke: 'var(--color-file-code-stroke)' }}/><path d="M8 9h8M8 13h6M8 17h4" className="stroke-file-code" strokeWidth="1.3" strokeLinecap="round"/></svg>;
  }
  if (dataExts.has(ext)) {
    return <svg viewBox="0 0 24 24" fill="none" className="w-8 h-8 shrink-0"><rect x="3" y="2" width="18" height="20" rx="2" className="fill-file-data stroke-file-data" strokeWidth="1.2" style={{ fill: 'var(--color-file-data-bg)', stroke: 'var(--color-file-data-stroke)' }}/><path d="M7 9h10M7 13h10M7 17h10" className="stroke-file-data" strokeWidth="1.3" strokeLinecap="round"/></svg>;
  }
  if (configExts.has(ext)) {
    return <svg viewBox="0 0 24 24" fill="none" className="w-8 h-8 shrink-0"><rect x="3" y="2" width="18" height="20" rx="2" className="fill-file-config stroke-file-config" strokeWidth="1.2" style={{ fill: 'var(--color-file-config-bg)', stroke: 'var(--color-file-config-stroke)' }}/><circle cx="12" cy="11" r="3" className="stroke-file-config" strokeWidth="1.3"/><path d="M12 14v3M10 8l2-3 2 3" className="stroke-file-config" strokeWidth="1.3" strokeLinecap="round"/></svg>;
  }
  return <svg viewBox="0 0 24 24" fill="none" className="w-8 h-8 shrink-0"><rect x="3" y="2" width="18" height="20" rx="2" className="fill-file-other stroke-file-other" strokeWidth="1.2" style={{ fill: 'var(--color-file-other-bg)', stroke: 'var(--color-file-other-stroke)' }}/><path d="M8 9h8M8 13h8M8 17h5" className="stroke-file-other" strokeWidth="1.3" strokeLinecap="round"/></svg>;
}
