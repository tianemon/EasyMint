import { useState, useEffect } from "react";
import { Forward, Send } from "lucide-react";
import { isImagePath } from "@shared/image-files";
import { uiText, useUiLocale } from "../lib/i18n";
import { readChatAttachmentImage, type AttachItem, type ChatMessage } from "./chat-utils";
import { UserMessageText } from "./UserMessageText";
import { SentChatAttachments } from "./SentChatAttachments";
import { BubbleActions } from "./ChatBubbleActions";

/** 「已退出上下文」标记（状态标签徽章·胶囊规格）：单条移出上下文后仍显示历史气泡，用它显式说明
 *  这条已不在模型视野里；重开会话后仍会按磁盘 context_edit 条目显示此标记。
 *  默认样式压住 .msg-from 的继承（大写 + 字间距是那个标题栏的，不是徽章的）。 */
export function OutOfContextTag({ className = "" }: { className?: string }): JSX.Element {
  useUiLocale();
  return (
    <span className={`inline-block shrink-0 px-1.5 py-0.5 rounded-full bg-surface-alt text-text-secondary text-[length:var(--text-3xs)] font-normal normal-case tracking-normal align-middle ${className}`}>
      {uiText("ui.ChatPanel.removedFromContext")}</span>
  );
}

export function ImageStrippedTag({ className = "" }: { className?: string }): JSX.Element {
  useUiLocale();
  return <span className={`inline-block shrink-0 px-1.5 py-0.5 rounded-full bg-surface-alt text-text-secondary text-[length:var(--text-3xs)] font-normal normal-case tracking-normal align-middle ${className}`}>{uiText("ui.ChatPanel.historicalImagesCleanedUp")}</span>;
}

function ImagePathOnlyTag(): JSX.Element {
  useUiLocale();
  return <span className="inline-block shrink-0 px-1.5 py-0.5 rounded-full bg-surface-alt text-text-secondary text-[length:var(--text-3xs)] font-normal normal-case tracking-normal align-middle">{uiText("ui.ChatPanel.imagesSentAsPathsOnly")}</span>;
}

// 用户消息气泡(模块级稳定组件——嵌套定义每次渲染重建类型会致整棵 remount,输入/按钮事件丢失)
export interface UserBubbleActionProps {
  text: string;
  onPin?: (text: string,entryId?:string) => void;
  sid: string;
  visible: boolean;
}

function isChatImageAttachment(attachment: AttachItem) {
  return attachment.kind === "image" || isImagePath(attachment.name);
}

function UserMessageAttachments({ files, onPreview }: { files: readonly AttachItem[]; onPreview?: (src: string) => void }) {
  const [loaded, setLoaded] = useState<{ files: readonly AttachItem[]; byPath: Map<string, string | null> }>();
  useEffect(() => {
    const paths = new Set(files.filter(file => isChatImageAttachment(file) && !file.dataUrl && file.path).map(file => file.path));
    if (!paths.size) return;
    let cancelled = false;
    void Promise.all(Array.from(paths, async path => [path, await readChatAttachmentImage(path)] as const)).then(images => {
      if (!cancelled) setLoaded({ files, byPath: new Map(images) });
    });
    return () => { cancelled = true; };
  }, [files]);

  const byPath = loaded?.files === files ? loaded.byPath : undefined;
  const documents = files.filter(file => !isChatImageAttachment(file));
  return <SentChatAttachments
    images={files.filter(isChatImageAttachment).map(file => ({
      name: file.name, src: file.dataUrl || (file.path ? byPath?.get(file.path) : null),
    }))}
    fileNames={documents.map(file => file.name)} filePaths={documents.map(file => file.path)}
    onPreview={onPreview}
  />;
}

export function UserBubble({ msg, editing, draft, editDisabledReason, onStartEdit, onDraftChange, onCommit, onCancel, onViewImage, actions }: {
  msg: ChatMessage;
  /** 有值 = 编辑入口置灰（原因为 title，如回合进行中 / 气泡未认领到条目 id） */
  editDisabledReason?: string;
  editing?: boolean;
  draft?: string;
  onStartEdit?: () => void;
  onDraftChange?: (v: string) => void;
  onCommit?: () => void;
  onCancel?: () => void;
  onViewImage?: (src: string) => void;
  actions: UserBubbleActionProps;
}): JSX.Element {
  useUiLocale();
  const isEditing = !!editing;
  const curDraft = draft ?? "";
  const hasAttachments = !!msg.attaches?.length;
  return (
    <div className="flex min-w-0 flex-col items-end">
      {!msg.customType && msg.details?.source === "mintbot" && (
        <span className="mb-1 inline-flex items-center gap-1 text-xs text-text-secondary select-none">
          <Forward size={13} aria-hidden="true" />{uiText("ui.ChatPanel.miboForwarded")}
        </span>
      )}
      {hasAttachments && <UserMessageAttachments files={msg.attaches!} onPreview={onViewImage} />}
      {(isEditing || msg.text) && (
        <div className={`msg-bubble-user rounded-[var(--radius-lg)] rounded-br-[4px] px-[14px] py-1.5 leading-[1.55] overflow-hidden min-w-0 max-w-full [overflow-wrap:anywhere]${hasAttachments ? " mt-2" : ""}`}>
        {isEditing ? (
          /* 编辑框宽高都跟文字走：field-sizing:content 让 textarea 按内容自撑（宽短则窄、高按实际行数），
             max-w-full 受外层 60% 钳制，高度封顶 12 行与展示态 UserMessageText 同规格 */
          <textarea
            autoFocus
            value={curDraft}
            onChange={(e) => onDraftChange?.(e.target.value)}
            onKeyDown={(e) => {
              // 中文输入法组合中回车的 keydown 不带 isComposing 保护会误提交/漏提交——组合确认键跳过
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onCommit?.(); }
              else if (e.key === "Escape") { e.preventDefault(); onCancel?.(); }
            }}
            onBlur={onCancel}
            rows={1}
            placeholder={uiText("ui.ChatPanel.editMessage")}
            className="user-message-scroll block max-w-full min-w-[3ch] bg-transparent outline-none resize-none overflow-y-auto max-h-[calc(12lh+0.5px)] [field-sizing:content]"
          />
        ) : (
          /* 封顶规格见 UserMessageText（主聊天与子 Agent 过程视图共用，避免两份实现） */
          msg.text ? <UserMessageText text={msg.text} /> : null
        )}
        </div>
      )}
        {/* Status labels may wrap, but the time and buttons stay together at the right edge. */}
        <div className="user-message-footer">
          <div className="user-message-footer-content">
          <div className="user-message-tags">
          {/* 单条移出上下文后仍显示气泡，编辑态不显示标记（即将重发它）。 */}
          {!isEditing && msg.outOfContext ? <OutOfContextTag /> : null}
          {!isEditing && msg.imageStripped && !msg.outOfContext ? <ImageStrippedTag /> : null}
          {!isEditing && msg.imagesPathOnly ? <ImagePathOnlyTag /> : null}
          </div>
          {isEditing ? (
            /* 发送按钮占编辑按钮原位（气泡下方右侧）。提交放 onMouseDown 而非 onClick：
               click 前 textarea 先 blur → onBlur 取消编辑 → 节点卸载 → click 丢失(点击无效)。
               mousedown 先于 blur 触发,提交在取消竞态前完成;preventDefault 兜底拦默认焦点转移 */
            <button
              type="button"
              data-em-tooltip={uiText("ui.AskUserCard.send")}
              aria-label={uiText("ui.ChatPanel.sendEditedMessage")}
              onMouseDown={(e) => { e.preventDefault(); onCommit?.(); }}
              className="p-[3px] text-text-muted hover:text-text-primary transition-colors"
            >
              <Send size={18} aria-hidden="true" />
            </button>
          ) : <BubbleActions text={actions.text} onPin={actions.onPin} sid={actions.sid} visible={actions.visible}
            timestamp={msg.timestampUnavailable ? undefined : msg.timestamp}
            edit={onStartEdit ? { disabledReason: editDisabledReason, onClick: onStartEdit } : undefined} inline />}
          </div>
        </div>
    </div>
  );
}
