import { deliveryRows, useDeliveryTimeline } from "./chat-assets/delivery-timeline";
import { TurnFileChangesCard, turnFileChangeRows, useTurnFileChanges } from "./TurnFileChanges";
import { createPageOriginMapper } from "./chat-assets/reply-page-origins";
import { InspectInlinePage, ReplyAssetLinks } from "./chat-assets/asset-context";
import { selectionContext, stripSelectionContext } from "@shared/page-state";
import { InlineAsset, AssetChatVisible, ReplyTimeline } from "./chat-assets/InlineAsset";
import { AssetCard } from "./chat-assets/AssetWorkspace";
import { useAssets } from "./chat-assets/asset-context";
import { messageFileCards } from "../lib/chat-markdown";
import type { MemoryMode } from "@shared/memory";
import { useProcessDisclosure } from "./chat-process-disclosure";
import { useSandboxDraftPrewarm } from "./use-sandbox-draft-prewarm";
import { acceptSandboxPreparation, type ActiveSandboxPreparation } from "./sandbox-preparation-status";
import { buildTurnPresentations, buildFinalAnswerEntries, buildTurnTimings, runningTurnPosition, executionLabel } from "./chat-turn-presentation";
import { applyPiRunStatus, clearPiRunSignals, restorePiRunStatus } from "../lib/pi-run-status";
import { formatTokenCount } from "../lib/token-format";
import { uiText, useUiLocale, appText, appMessage } from "../lib/i18n";
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, memo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AttachItem, ChatMessage, PendingUserBubble, displayCompactionSummary, piBlocksToEntries, mergeConsecutiveText, mergeAssistantSnapshot, piEventToEntries, displayToolAction, applyNestedToolEvent, toolResultEntry, toolResultTarget, mergeToolResultImages, mapChatHistory, projectUserChatText, readChatAttachmentImage, validMessageTimestamp, getMsgCopyText, acceptStreamEvent, claimEntryBubble, CLAIM_WINDOW_MS, needsEditConfirm, rewindUnavailableReason, contextEditAction, retryStatusText, BUSY_PROBE_INTERVAL_MS, BUSY_PROBE_CLEAR_STREAK, stepBusyProbe, stopTarget, needsDeferredStop, shouldSteerSend, resolveSendSessionId } from "./chat-utils";
import { confirmDialog } from "./ui/ConfirmDialog";
import { toast } from "./ui/Toast";
import { confirmFullAccess } from "./permission-confirmation";
import { resolveThinkingLevel } from "@shared/thinking-levels";
import { sessionOverrides } from "@shared/session-resume-policy";
import { useSettingsStore } from "../stores/settings-store";
import { useTabStore } from "../stores/tab-store";
import { useChatStore, type FlowErrorCard } from "../stores/chat-store";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";

import { useStatusStore } from "../stores/status-store";
import { StatusBar } from "./StatusBar";
import { useDelegationStore } from "../stores/delegation-store";
import { classifyApiError, type ErrorTone } from "../../../shared/api-errors";
import { clipboardFiles } from "../lib/clipboard-files";
import { ChatInput, AttachPreview, type PermissionMode } from "./ChatInput";
import { TodoStrip } from "./TodoStrip";
import { DroppedSteerNotice } from "./DroppedSteerNotice";
import { SessionStatsPopup } from "./SessionStatsPopup";
import { CompactionDialog } from "./CompactionDialog";
import { getWorkspaceDir } from "../lib/getWorkspaceDir";
import { blocksToMarkdown, selectionToBlocks } from "../lib/selection-to-markdown";
import { PinLayer } from "./PinLayer";
import { usePinStore } from "../stores/pin-store";
import { useViewerStore } from "../stores/viewer-store";
import { DelegationProgress, type DelegationUiState, type DelegationTaskUi } from "./DelegationProgress";
import { ContextMenu, type ContextMenuData, type ContextMenuItem } from "./ContextMenu";
import { QuestionHistory } from "./QuestionHistory";
import { BubbleActions, roleColor } from "./ChatBubbleActions";
import { SentChatAttachments } from "./SentChatAttachments";
import { isImagePath } from "@shared/image-files";
import { AskUserCard } from "./AskUserCard";
import { DevelopmentPlanReviews } from "./BackgroundPlanReviews";
import { useAskStore } from "../stores/ask-store";
import { MintAvatar } from "./MintAvatar";
import { CollaborationModePicker } from "./CollaborationModePicker";
import { useConversationConfig, useConversationStore } from "../stores/conversation-store";
import { useCollaborationModes } from "../hooks/useCollaborationModes";
import { ExecutionTimer } from "./ExecutionTimer";
import type { StreamEntry } from "./StreamPanel";
import { AssistantContent } from "./AssistantContent";
import { buildRunningProcessSlices, liveProcessSlice, type RunningProcessSlice } from "./chat-running-process";
import { ExecutionProcess } from "./ExecutionProcess";
import { CompletedExecution } from "./CompletedExecution";
import { RunningAssistantContent } from "./RunningAssistantContent";
import { startsMessageIdentity } from "./chat-message-presentation";
import { UserMessageText } from "./UserMessageText";
import { ImageRecoveryDialog } from "./ImageRecoveryDialog";
import { IMAGE_PARTIAL_PATH_NOTE, IMAGE_PATH_ONLY_NOTE, encodeAttachedImages, pendingImageBase64Bytes, type ContextImageEntry } from "@shared/image-context";
import { isPastedTextPath, pastedTextIdFromPath, PASTED_TEXT_NOTE } from "@shared/pasted-text";
import type { ChatQueueAction, ChatQueueDraft, ChatQueueItem } from "@shared/chat-message-queue";
import type { Selection } from "./chat-assets/asset-context";


interface ChatPanelProps {
  projectPath: string;
  projectId?: string;
  active?: boolean;
  deferSandboxPrewarm?: boolean;
  sessionId?: string;
  /** 设计会话标记(tab 直传,避免多新 tab 反查错配导致用错 Mint-D/Mint 模板) */
  isDesigner?: boolean;
  initialPrompt?: string;
  onInitialPromptConsumed?: () => void;
  /** 所在 tab id(sendMessage 透传,onChatSession 回绑时精确锚定,防发送中切 tab/关 tab 错配) */
  tabId?: string;
  onSessionCreated?: (sessionId: string) => void;
  onActivity?: () => void;
}

/** 命令实时输出累积上限(超出保留尾部):巨型字符串会拖慢渲染,完整输出仍在模型上下文与日志 */
const MAX_LIVE_OUTPUT_CHARS = 50_000;

/** 打断丢弃插话的提示停留时长——足够读完条数与内容，又不至于赖在输入卡上方不走 */
const DROPPED_NOTICE_MS = 10_000;

function cancelChatAsks(sessionId: string) {
  const asks = useAskStore.getState().asks;
  for (const id in asks) {
    if (asks[id]!.sessionId !== sessionId) continue;
    void window.electronAPI.agent.respondAsk(id, null);
    useAskStore.getState().clearAsk(id);
  }
}

/** 气泡级动作（都会改模型上下文，失败出口共用一份）：用户看到的动作名 = 日志与错误卡片标题用词 */
type MsgAction = "修改" | "重新生成" | "移出上下文" | "恢复进上下文";

/** 各动作失败时告诉用户「这一步没生效」的后果——不写的话失败卡只有一句错误，用户得自己猜上下文变了没有 */
const MSG_ACTION_HINTS: Record<MsgAction, string> = {
  get 修改() { return uiText("ui.ChatPanel.thisMessageIsStillInContextNo"); },
  get 重新生成() { return uiText("ui.ChatPanel.thisResponseIsStillInContextNo"); },
  get 移出上下文() { return uiText("ui.ChatPanel.thisMessageIsStillInContextNo2"); },
  get 恢复进上下文() { return uiText("ui.ChatPanel.thisMessageHasNotBeenRestoredTo"); },
};

/** 系统消息 kind → 头部标签(系统卡片统一形态的辨识信息) */
const SYSTEM_KIND_LABELS: Record<string, string> = {
  delegation: "SubAgent",
  get shell() { return uiText("ui.ChatPanel.backgroundCommand"); },
  get "human-action"() { return uiText("ui.ChatPanel.commandInteraction"); },
  get "project-created"() { return uiText("ui.ChatPanel.projectInitialization"); },
  get "direct-create"() { return uiText("ui.ChatPanel.directCreation"); },
  get flow() { return uiText("ui.ChatPanel.workflowInstruction"); },
  get summary() { return uiText("ui.ChatPanel.contextSummary"); },
  get learn() { return uiText("ui.ChatPanel.experienceRetention"); },
};

/** 结果卡（委派/后台命令）正文展开时的限高：约 6 行，超出内部滚动。
 *  与摘要卡同口径（lh 随行高/字号变化自动跟随）。原来写死 calc(var(--text-detail) * 9.75 + 12px)：
 *  既按 13px 算（行文字实际是 14px 的 --text-body），又把行高 1.55 与行内边距 4px 焊进常量，
 *  改行高或字号时 cap 不跟着变、封顶行数静默漂移（失效模式见 UserMessageText 注释），
 *  且 138.75px ≈ 6.4 行——滚动边界会切出半行。
 *  ⚠ 带 ⏺ 的结果行自带 py-0.5（比纯文本行高 4px），同一 cap 下这类行少显约一行；
 *  要精确封 6 行得再加 6×4px 余量，那就把内边距又焊回常量，故意不做。 */
const RESULT_BODY_MAX_HEIGHT = "calc(6lh + 0.5px)";

/** 摘要卡正文展开时的限高：约 16 行，超出内部滚动（与「委派结果」卡同一思路）。
 *  实测一份压缩摘要 7000 字上下，不限高展开会把消息流抻得极长。
 *  用 lh 单位而非写死倍数——lh 解析的是**本元素自己**的 line-height，所以容器必须带上与
 *  正文同值的 leading（prose 是 1.625），否则算出来的是容器的行高而不是正文的行数。 */
const SUMMARY_BODY_MAX_HEIGHT = "calc(16lh + 0.5px)";

/** 摘要卡正文：内容本身就是 markdown（SDK 生成的 ## 段结构），按正文那套渲染而不是纯文本行。
 *  对象 memo 的原因同 ChatBlocks 的 MarkdownHtml——dangerouslySetInnerHTML 比的是对象身份。 */
const SystemMarkdown = memo(function SystemMarkdown({ content }: { content: string }): JSX.Element {
  const html = useMemo(() => renderMarkdownToHtml(content), [content]);
  const inner = useMemo(() => ({ __html: html }), [html]);
  return <div className={MARKDOWN_PROSE_CLASS} dangerouslySetInnerHTML={inner} />;
});

/** 档位 → 语义色。类名必须是完整字面量(Tailwind 扫描不到拼接类名)。 */
const ERROR_TONE_STYLE: Record<ErrorTone, { icon: string }> = {
  warn: { icon: "text-warning" },
  error: { icon: "text-danger" },
};

/** 消息流内持久错误卡片(3.5):灰白底 + 语义色图标 + 重试(可重试时)/关闭。
 *  2026-10-29 用户定：卡片不描边、底色用灰白（surface-alt）而不是语义色；重试/清理按钮是
 *  深灰无边框按钮（surface 底 + 主文字色，与工具栏按钮同款），只有图标保留语义色。
 *  悬停显完整文案(长错误信息不撑破气泡)。 */
function FlowErrorCardView({ card, onRetry, onRecoverImages, onDismiss }: {
  card: FlowErrorCard;
  onRetry: (c: FlowErrorCard) => void;
  onRecoverImages: (c: FlowErrorCard) => void;
  onDismiss: (c: FlowErrorCard) => void;
}): JSX.Element {
  useUiLocale();
  const retryable = card.sourceMsgId != null && card.errorKind !== "request_too_large";
  const tone = ERROR_TONE_STYLE[card.tone ?? "error"];
  return (
    <div
      className={`flex items-start gap-2 rounded-[var(--radius-lg)] bg-surface-alt px-3 py-1.5 w-fit max-w-full`}
      title={card.hint ? `${appText(card.message)}\n${appText(card.hint)}` : appText(card.message)}
    >
      {/* 警示三角(三角形路径,16 网格) */}
      <svg className={`mt-[2px] shrink-0 ${tone.icon}`} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
      </svg>
      <div className="min-w-0 flex-1">
        <div className="break-words text-text-primary leading-[1.55]" style={{ fontSize: "var(--text-detail)" }}>{appText(card.message)}</div>
        {card.hint && (
          <div className="break-words text-text-muted leading-[1.55]" style={{ fontSize: "var(--text-detail)" }}>{appText(card.hint)}</div>
        )}
      </div>
      {retryable && (
        <button
          type="button"
          onClick={() => onRetry(card)}
          className="shrink-0 rounded-[var(--radius-lg)] bg-surface px-2 py-0.5 font-medium text-text-primary hover:bg-surface-hover transition-colors cursor-pointer"
          style={{ fontSize: "var(--text-detail)" }}
        >{uiText("ui.ChatPanel.retry")}</button>
      )}
      {card.errorKind === "request_too_large" && card.sourceMsgId != null && (
        <button type="button" onClick={() => onRecoverImages(card)} className="shrink-0 rounded-[var(--radius-lg)] bg-surface px-2 py-0.5 font-medium text-text-primary hover:bg-surface-hover transition-colors cursor-pointer" style={{ fontSize: "var(--text-detail)" }}>{uiText("ui.ChatPanel.cleanUpImages")}</button>
      )}
      <button
        type="button"
        onClick={() => onDismiss(card)}
        title={uiText("common.close")}
        aria-label={uiText("ui.ChatPanel.dismissError")}
        className="shrink-0 p-0.5 rounded-[var(--radius-lg)] text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors cursor-pointer"
      >
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M3 3l10 10M13 3L3 13" />
        </svg>
      </button>
    </div>
  );
}


/** 压缩弹窗「写交接提示词」:让 Mint 总结当前会话,输出可复制的交接内容(不压缩) */
const HANDOFF_PROMPT = "请总结当前会话的全部内容，并写一份交接提示词（包含项目状态、已完成的工作、当前进度、遇到的问题、下一步计划），以便在新会话中继续工作。请直接输出交接提示词内容，使用用户所用的语言。";

export function ChatPanel({ projectPath, projectId, active = true, deferSandboxPrewarm = false, sessionId: existingSid, tabId, isDesigner, initialPrompt, onInitialPromptConsumed, onSessionCreated, onActivity }: ChatPanelProps): JSX.Element {
  const locale = useUiLocale();
  const newConversationDraftKey = projectId ? `project:${projectId}` : "workspace";
  const tempSidRef = useRef<string | null>(null);
  if (!existingSid && !tempSidRef.current) tempSidRef.current = `__new_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const initialSid = existingSid ?? tempSidRef.current!;
  const assets=useAssets();
  const [sid, setSid] = useState<string>(initialSid);
  const [chatQueue, setChatQueue] = useState<{ sessionId: string; items: ChatQueueItem[] }>();
  useEffect(() => {
    if (sid.startsWith("__new_")) return;
    const agent = window.electronAPI.agent;
    if (!agent.onChatQueue || !agent.readChatQueue) return;
    let live = true, received = false;
    const unsubscribe = agent.onChatQueue(event => {
      if (event.sessionId !== sid) return;
      received = true;
      setChatQueue(event);
    });
    void agent.readChatQueue(sid).then(items => {
      if (live && !received) setChatQueue({ sessionId: sid, items });
    }).catch(console.error);
    return () => { live = false; unsubscribe(); };
  }, [sid]);
  const memoryModeRef = useRef<MemoryMode>("record");
  const memoryModeRevisionRef = useRef(0);
  const memoryHydration = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    let cancelled = false;
    const revision = memoryModeRevisionRef.current;
    const off=window.electronAPI.memory?.onChanged?.((_settings,change)=>{
      if(change && change.sessionId === (existingSid ?? initialSid)) { memoryModeRevisionRef.current++;memoryModeRef.current=change.mode; }
    });
    memoryHydration.current = window.electronAPI.memory?.sessionMode(existingSid ?? initialSid).then(mode => {
      if (!cancelled && revision === memoryModeRevisionRef.current) { memoryModeRef.current = mode; }
    }).catch(error => console.warn("[memory] 会话模式读取失败", error)) ?? Promise.resolve();
    return () => { cancelled = true; off?.(); };
  }, [existingSid, initialSid]);

  const emptyArr = useRef<ChatMessage[]>([]);
  const rawMsgs = useChatStore((s) => s.messagesBySession[sid]);
  const annotatePages = useMemo(() => createPageOriginMapper(sid), [sid]);
  const messages = useMemo(() => annotatePages(rawMsgs || (emptyArr.current as ChatMessage[])),[rawMsgs,annotatePages]);
  // 持久错误卡片(3.5):按锚定消息 id 分组,渲染在对应消息行下方
  const emptyErrorsRef = useRef<FlowErrorCard[]>([]);
  const sessionErrors = useChatStore((s) => s.errorsBySession[sid]) || emptyErrorsRef.current;
  const [imageRecovery, setImageRecovery] = useState<({ mode: "retry"; card: FlowErrorCard; candidates: ContextImageEntry[]; currentImageCount: number } | { mode: "manage"; candidates: ContextImageEntry[] }) | null>(null);
  const [contextImageBytes, setContextImageBytes] = useState(0);
  const [contextImageWarnAt, setContextImageWarnAt] = useState(32 * 1024 * 1024);
  /** 大图片提示是常驻条，用户手动关掉后本会话不再出现 */
  const [imageWarnDismissed, setImageWarnDismissed] = useState(false);
  const errorsByAnchor = useMemo(() => {
    const m = new Map<number, FlowErrorCard[]>();
    for (const c of sessionErrors) {
      const arr = m.get(c.anchorMsgId);
      if (arr) arr.push(c);
      else m.set(c.anchorMsgId, [c]);
    }
    return m;
  }, [sessionErrors]);

  const [_currentRunId, setCurrentRunId] = useState<string | null>(null);
  const currentChatRef = useRef<string | null>(null);
  // sendMessage IPC 尚未返回 chatId 时，停止动作先记在这次发送上；拿到 id 后立即补发 abort。
  // 复用旧提问气泡的发送（编辑/重新生成/重试）打断时保留提问，不走普通新消息的无输出撤回。
  const referencePreparation = useRef<Promise<void> | null>(null);
  const pendingSendRef = useRef<{ preservePromptOnStop: boolean; sourceMsgId?: number; stopRequested: boolean; abortIssued: boolean; awaitingChatId: boolean; resolvedSessionId?: string; stopSid?: string; stopVersion?: number; ready: Promise<void>; resolveReady: () => void } | null>(null);
  const stoppedRef = useRef(false);
  const busyRef = useRef(false);
  // 打断时间戳:打断后 1.5s 内的 agent:exit 是旧回合残留(abort 触发),
  // 忽略不清 busy——打断瞬间后台通知开的新回合(turn_start 已设 busy)不被误清
  const interruptAtRef = useRef(0);
  // 被打断的回合是否还没退场（exit 未到）：未退场时到达的 turn_start 一律是它的残留——
  // 不能让界面被打回 busy（SDK 在回合内每个工具批次/续跑都会 emit turn_start）
  const abortedRunPendingRef = useRef(false);
  // 会话消息加载中(打开已有会话的磁盘读取+解析耗时):显示加载提示,避免空态跳变
  const [sessionLoading, setSessionLoading] = useState(false);
  // 缓存恢复的使用率暂存:消息加载完成后再应用(避免加载期间输入卡片显示旧进度误导)
  const pendingCtxRef = useRef<number | null>(null);
  // Run boundaries and high-frequency signals guard different parts of snapshot recovery.
  const runStatusRevisionRef = useRef(0);
  const statusRevisionRef = useRef(0);
  const askStatusRevisionRef = useRef(0);
  const ctxThresholdFiredRef = useRef(0); // 已按阈值触发过主动压缩（防止同轮重复触发）
  // 压缩弹窗「下次回复完触发」:回复结束(agent:exit)后重置阈值防重 → 重新弹窗走同样流程
  const rearmAfterExitRef = useRef(false);
  // 待执行的压缩（回合中点了压缩——SDK 压缩需空闲，等 agent:exit 回合结束后执行）
  const pendingCompactRef = useRef<{ instructions?: string; operationId: number; sessionId: string } | null>(null);
  const compactOperationRef = useRef(0);
  // 手动压缩标记(context-summarizing type=compact 已广播):compacting 事件据此区分
  // 手动压缩 vs SDK 自动压缩(阈值/溢出)——自动压缩时给用户原因提示
  const manualCompactingRef = useRef(false);
  // 当前输出段块(assistant 消息)id:Pi 每条输出段消息有独立 message_start/update/end
  // 生命周期(磁盘逐条落盘);块 piTs = 消息对象创建时间戳,通知按 ts 插到块之间
  // → UI 顺序 = jsonl 顺序(不依赖广播到达顺序)
  // 新消息气泡:用户滚离底部时显示(常驻)——busy 中=圆圈箭头图标;输出结束=「新消息」胶囊带箭头;
  // 点击回底或手动滚回底部消失
  const [showNewMsg, setShowNewMsg] = useState(false); // 输出结束且不在底部的"新消息"状态
  const showNewMsgRef = useRef(false); // 与 state 同步(handleScroll 空依赖闭包读 ref)
  // 提问记录跳转高亮:跳转后给目标消息临时 tint 1.5s 渐隐
  const [locatedMessage, setLocatedMessage] = useState<{ id: number; process: boolean } | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [awayFromBottom, setAwayFromBottom] = useState(false); // 用户是否离开底部(渲染驱动)
  const awayFromBottomRef = useRef(false); // 跨阈值去重(滚动高频时只在边界变化时 setState)

  const imgInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const [attaches, setAttachesState] = useState<AttachItem[]>([]);
  const attachesRef = useRef<AttachItem[]>([]);
  const setAttaches = useCallback((value: AttachItem[] | ((current: AttachItem[]) => AttachItem[])) => {
    const next = typeof value === "function" ? value(attachesRef.current) : value;
    attachesRef.current = next;
    setAttachesState(next);
  }, []);
  const composerOwnerKey = existingSid ? `session:${existingSid}` : newConversationDraftKey;
  const [pastedRestore, setPastedRestore] = useState<{key:string;status:"loading"|"ready"|"failed"}>(() => ({
    key: composerOwnerKey, status: window.electronAPI.composerDrafts?.readPasted ? "loading" : "ready",
  }));
  const [pastedRestoreAttempt, setPastedRestoreAttempt] = useState(0);
  const pastedDraftStatus = pastedRestore.key !== composerOwnerKey ? "loading" : pastedRestore.status === "ready" ? undefined : pastedRestore.status;
  useEffect(() => {
    const read = window.electronAPI.composerDrafts?.readPasted;
    if (!read) { setPastedRestore({key:composerOwnerKey,status:"ready"}); return; }
    let active = true;
    setPastedRestore({key:composerOwnerKey,status:"loading"});
    void read(composerOwnerKey).then(files => {
      if (!active) return;
      setAttaches(current => [...current, ...files.filter(file => !current.some(item => item.path === file.path))
        .map(file => ({ name: file.name, path: file.path, kind: "doc" as const }))]);
      setPastedRestore({key:composerOwnerKey,status:"ready"});
    }).catch(() => { if (active) setPastedRestore({key:composerOwnerKey,status:"failed"}); });
    return () => { active = false; };
  }, [composerOwnerKey, pastedRestoreAttempt]);
  const removeDraftAttachment = useCallback(async (attachment: AttachItem) => {
    const id = pastedTextIdFromPath(attachment.path);
    if (id) await window.electronAPI.composerDrafts?.removePasted?.(composerOwnerKey, [id]);
  }, [composerOwnerKey]);
  const clearSentPasteDrafts = useCallback(async (items: readonly AttachItem[], sessionId?: string) => {
    const ids = items.flatMap(item => { const id = pastedTextIdFromPath(item.path); return id ? [id] : []; });
    const remove = window.electronAPI.composerDrafts?.removePasted;
    if (!ids.length || !remove) return;
    const keys = new Set([composerOwnerKey, ...(sessionId ? [`session:${sessionId}`] : []), ...(sidRef.current ? [`session:${sidRef.current}`] : [])]);
    try { await Promise.all([...keys].map(key => remove(key, ids))); }
    catch { toast(uiText("ui.ChatInput.draftSaveFailed")); }
  }, [composerOwnerKey]);
  const pendingImageBytes = useMemo(() => attaches.reduce((total, attachment) => total + pendingImageBase64Bytes(attachment.dataUrl), 0), [attaches]);
  // 点附件缩略图看原图：与聊天文件链接、文件树图片共用同一个查看器（状态在 viewer-store，查看器挂在 ProjectPage）
  const openViewer = useCallback((src: string, name: string) => useViewerStore.getState().openImage(src, name), []);
  const openSentImage = useCallback((src: string) => useViewerStore.getState().openImage(src, undefined, { fitToWindow: true }), []);
  // 权限模式:新会话默认取全局持久化值(输入条切换即更新全局——用户不需要每次重选);
  // 只读一次作初始值,不订阅全局变化(会话内以手动切换为准)
  const globalPermissionMode = useSettingsStore((s) => s.chatPermissionMode);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(globalPermissionMode || "standard");
  // 权限模式「已恢复」标记：读会话缓存是异步的，而初始值来自异步加载的全局设置——
  // 两者都未就绪时初始值会落到 fallback "standard"，若不拦一道，写缓存 effect 会把这个
  // 未就绪的值覆盖到磁盘（磁盘上的 full 被抹掉，重启后永远回 standard）
  const permissionHydratedRef = useRef(false);
  const permissionChangePendingRef = useRef<Promise<void> | null>(null);
  const pendingDefaultPermissionRef = useRef<{ sessionId: string; mode: PermissionMode } | null>(null);
  const sandboxDraftTokenRef = useRef<string | null>(null);
  const sessionHydrationRef = useRef<Promise<void>>(Promise.resolve());
  // 本会话是否有独立的持久化权限值（来自缓存恢复）——有则不跟随全局默认：
  // 新建会话无缓存，首帧读到的全局值可能还是 store 默认 standard，等真实值到达再同步
  const sessionPermissionOwnedRef = useRef(false);
  // 权限模式最新值（订阅回调里引用 state 会拿到挂载时的旧闭包，用 ref 取最新）
  const permissionModeRef = useRef(permissionMode);
  useEffect(() => { permissionModeRef.current = permissionMode; }, [permissionMode]);
  // 新会话首条消息窗口期：已发送、onChatSession 尚未回绑真实 sid。期间主进程广播已用真实 sid，
  // 而 sidRef 还是 __new_xxx——ask 等按会话过滤的订阅在此窗口放行，避免提问卡片丢失
  const pendingFirstTurnRef = useRef(false);
  const sandboxSessionStatusRef = useRef<ActiveSandboxPreparation | null>(null);
  const storeModel = useSettingsStore((s) => s.model);
  // 全局聊天思考等级:仅作为新会话的初始默认(方案 B,聊天下拉可临时改)
  const globalThinkingLevel = useSettingsStore((s) => s.chatThinkingLevel);
  const [thinkingLevel, setThinkingLevel] = useState(globalThinkingLevel || "medium");
  // 用户是否手动切过思考等级:手动切过后不再跟随全局变化(方案 B)
  const userChangedThinkingRef = useRef(false);
  // 用户选的等级(用于与模型实际生效值比对——不一致说明被模型能力裁剪)
  const desiredThinkingRef = useRef<string | null>(null);
  // 当前等级(订阅回调在 [] 依赖的 effect 里,闭包拿不到最新值,用 ref 读)
  const thinkingLevelRef = useRef(thinkingLevel);
  useEffect(() => { thinkingLevelRef.current = thinkingLevel; }, [thinkingLevel]);
  // 当前模型支持的思考等级。
  const [thinkingLevels, setThinkingLevels] = useState<string[] | null>(null);
  // 支持档位的 ref 镜像(applyLevel 在 effect 里用,闭包拿不到最新值)
  const thinkingLevelsRef = useRef<string[] | null>(null);
  useEffect(() => { thinkingLevelsRef.current = thinkingLevels; }, [thinkingLevels]);
  // 新会话创建前用户选过的等级(sid 为空时写不进缓存,等 chat-session 回来补写)
  const pendingThinkingLevelRef = useRef<string | null>(null);
  // 手动切换时所在的会话 id:null = 会话创建前的选择(属"即将创建的新会话",不被新会话重置覆盖)
  const manualThinkingSidRef = useRef<string | null>(null);
  const conversationConfig = useConversationConfig();
  const collaboration = useCollaborationModes(sid, isDesigner, {created:Boolean(existingSid)||!sid.startsWith("__new_"),blocked:pendingFirstTurnRef.current});
  const [leavingStartCard, setLeavingStartCard] = useState(false);
  // 首条消息发送:输入卡片从居中平滑下移到底部(FLIP + WAAPI)。
  // Measure the input card itself: the draft-only mode row disappears in this layout change.
  const beforeInputTop = useRef<number | null>(null);
  const startCardLeave = useCallback(() => {
    const card = inputWrapRef.current?.querySelector<HTMLElement>(".input-card");
    if (card) beforeInputTop.current = card.getBoundingClientRect().top;
    setLeavingStartCard(false); // 布局切换:容器回底部(shrink-0),消息列表出现
  }, []);

  // FLIP 反位移在 useLayoutEffect 设置(DOM 更新后、浏览器绘制前同步执行):
  // 轮询/rAF 晚 1 帧——新位置已绘制,首帧闪回起点造成"抖动一下"
  useLayoutEffect(() => {
    if (beforeInputTop.current === null) return;
    const firstTop = beforeInputTop.current;
    beforeInputTop.current = null;
    const el = inputWrapRef.current;
    const card = el?.querySelector<HTMLElement>(".input-card");
    if (!el || !card || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const dy = firstTop - card.getBoundingClientRect().top;
    if (Math.abs(dy) < 1) return;
    // 绘制前设反位移(FLIP 起点),下一帧动画滑到 0
    el.style.willChange = "transform";
    el.style.transform = `translateY(${dy}px)`;
    requestAnimationFrame(() => {
      // fill: forwards 关键——动画结束后保持终点 transform,onfinish 清理时无跳变
      const anim = el.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0px)" }],
        { duration: 700, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "forwards" },
      );
      anim.onfinish = () => { el.style.willChange = ""; el.style.transform = ""; };
    });
  });

  // 可选内容容器清单:与 index.css 的 user-select:text 白名单一致,新增内容型区域两边同步。
  // 两处使用:Ctrl+A 全选目标判定 + mousedown 记忆更新
  const CONTENT_SELECTOR = ".msg-bubble-user, .msg-bubble-agent, .msg-bubble-system, .msg-process-stack, .diff-view, .shell-output, .subagent-output, .log-overlay-output, .selectable";
  // 上次全选/点击的内容容器:点击空白处取消全选时 selection 被完全清空(无锚点),
  // 二次 Ctrl+A 无法判定目标——回退到记忆的容器,无需再点击一次容器才恢复
  const lastContainerRef = useRef<Element | null>(null);

  // Ctrl+A:焦点(最近点击/选择锚点)落在任意可选内容容器内时只全选该容器;
  // 锚点被点击空白清空时回退到 lastContainerRef;空白/UI 区域禁止全选页面;
  // 输入框/文本域保持编辑语义(全选输入内容)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "a") return;
      // 输入区编辑语义:焦点在可编辑元素内 → 放行默认(全选输入内容)
      const active = document.activeElement;
      if (active && (active.tagName === "TEXTAREA" || active.tagName === "INPUT" || (active as HTMLElement).isContentEditable)) return;
      // 非输入区:一律阻止页面全选(空白区域 selection 为空,必须提前 preventDefault)
      e.preventDefault();
      const sel = window.getSelection();
      let container: Element | null = null;
      if (sel && sel.rangeCount > 0 && sel.anchorNode) {
        const anchor = sel.anchorNode;
        const el = anchor.nodeType === Node.TEXT_NODE ? anchor.parentElement : (anchor as Element);
        container = el?.closest(CONTENT_SELECTOR) || null;
      }
      if (!container) container = lastContainerRef.current; // 锚点被清空 → 回退记忆容器
      if (!container) return; // 空白/UI 区域:不执行选择
      lastContainerRef.current = container;
      const range = document.createRange();
      range.selectNodeContents(container);
      sel?.removeAllRanges();
      sel?.addRange(range);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  // mousedown 捕获阶段:清除残留选择锚点,保证拖选从本次点击位置开始。Ctrl+A 编程式
  // 全选后,浏览器点击清除只把选择折叠为 collapsed(anchorNode 残留指向旧文本),下一次
  // 拖选从旧锚点扩展而非点击处新建——表现为必须先点击一次才能选;捕获阶段先于浏览器
  // 默认行为(建立新锚点),清除后由默认行为重建干净起点。同时更新 lastContainerRef。
  // 编辑区(输入框/文本域/可编辑元素)的 selection 由编辑器管理,不干预
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t) return;
      const container = t.closest(CONTENT_SELECTOR);
      if (container) lastContainerRef.current = container;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      if (t.closest(".chat-input, textarea, input, [contenteditable]")) return;
      sel.removeAllRanges();
    };
    document.addEventListener("mousedown", handler, true);
    return () => document.removeEventListener("mousedown", handler, true);
  }, []);

  const [chatModel, setChatModel] = useState("");
  // 恢复会话只有在缓存明确记录过选择时才向主进程传覆盖值；否则让 SDK 从 JSONL 恢复。
  const sessionModelOwnedRef = useRef(false);
  const sessionThinkingOwnedRef = useRef(false);
  // 最新值 ref：onChatSession 订阅闭包拿不到最新 state，补写缓存/判断时用 ref
  const chatModelRef = useRef("");
  useEffect(() => { chatModelRef.current = chatModel; }, [chatModel]);
  // 全局默认模型只初始化新会话；已有会话保持自己的 transcript/cache 状态。
  useEffect(() => {
    if (!existingSid && storeModel) setChatModel(storeModel);
  }, [storeModel, existingSid]);

  const modelChangePendingRef = useRef<Promise<void> | null>(null);

  /** 标准/只读 → 完全访问时说明风险并确认；切回或切到只读直接生效。模式会持久化为全局默认。 */
  const handlePermissionModeChange = useCallback(async (mode: PermissionMode) => {
    const windows = window.electronAPI.platform === "win32";
    if ((!windows && mode === permissionMode) || permissionChangePendingRef.current) return;
    if (mode === "full" && permissionMode !== "full") {
      const ok = await confirmFullAccess();
      if (!ok) return;
    }
    if (!windows) {
      setPermissionMode(mode);
      useSettingsStore.getState().setChatPermissionMode(mode);
      return;
    }
    if (permissionChangePendingRef.current) return;
    let saveDefault = mode !== permissionModeRef.current;
    let finish!: () => void;
    permissionChangePendingRef.current = new Promise<void>(resolve => { finish = resolve; });
    const statusSid = sidRef.current;
    let currentStatusSid = statusSid;
    let sessionWriteStarted = false;
    let sessionChanged = false;
    let targetSid = statusSid;
    useStatusStore.getState().pushSignal(statusSid, "sandbox-mode-change", uiText("ui.ChatPanel.switchingPermission"));
    try {
      const pending = pendingSendRef.current;
      if (pending?.awaitingChatId) await pending.ready;
      targetSid = pending?.resolvedSessionId ?? statusSid;
      if (targetSid && targetSid !== currentStatusSid) {
        useStatusStore.getState().popSignal(currentStatusSid, "sandbox-mode-change");
        currentStatusSid = targetSid;
        useStatusStore.getState().pushSignal(currentStatusSid, "sandbox-mode-change", uiText("ui.ChatPanel.switchingPermission"));
      }
      const savedSession = targetSid && !targetSid.startsWith("__new_");
      const retry = pendingDefaultPermissionRef.current;
      saveDefault ||= retry?.sessionId === targetSid && retry.mode === mode;
      // For an existing session, commit read-only before waiting on sandbox teardown.
      // The draft preparation effect cancels its separate token when the mode changes.
      if (mode !== "standard" && (!savedSession || mode === "full") && tabId && sandboxDraftTokenRef.current) {
        await window.electronAPI.agent.cancelSandboxDraft(tabId, sandboxDraftTokenRef.current);
      }
      if (sidRef.current !== statusSid && sidRef.current !== targetSid) return;
      if (savedSession) {
        sessionWriteStarted = true;
        await window.electronAPI.sessionCache.write(targetSid, { permissionMode: mode });
        sessionChanged = true;
        if (sidRef.current === statusSid || sidRef.current === targetSid) sessionPermissionOwnedRef.current = true;
      }
      if (!saveDefault) return;
      await window.electronAPI.settings.set("chatPermissionMode", mode);
      useSettingsStore.setState({ chatPermissionMode: mode });
      if (pendingDefaultPermissionRef.current?.sessionId === targetSid) pendingDefaultPermissionRef.current = null;
      if (sidRef.current !== statusSid && sidRef.current !== targetSid) return;
      permissionModeRef.current = mode;
      setPermissionMode(mode);
    } catch (error) {
      const committed = sessionWriteStarted && !sessionChanged &&
        (await window.electronAPI.sessionCache.read(targetSid).catch(() => null))?.permissionMode === mode;
      if (saveDefault && (committed || sessionChanged)) pendingDefaultPermissionRef.current = { sessionId: targetSid, mode };
      if (committed && (sidRef.current === statusSid || sidRef.current === targetSid)) {
        sessionPermissionOwnedRef.current = true;
        permissionModeRef.current = mode;
        setPermissionMode(mode);
      }
      if (sessionChanged && (sidRef.current === statusSid || sidRef.current === currentStatusSid)) {
        permissionModeRef.current = mode;
        setPermissionMode(mode);
      }
      toast(uiText(committed ? "ui.ChatPanel.permissionChangeIncomplete" : sessionChanged ? "ui.ChatPanel.defaultPermissionSaveFailed" : "ui.ChatPanel.permissionSwitchFailed", { v0: error instanceof Error ? error.message : String(error) }));
    } finally {
      useStatusStore.getState().popSignal(currentStatusSid, "sandbox-mode-change");
      permissionChangePendingRef.current = null;
      finish();
    }
  }, [permissionMode, tabId]);
  const [showStats, setShowStats] = useState(false);
  // 压缩确认弹层：auto=阈值自动触发 / manual=统计弹窗按钮
  const [compactDialog, setCompactDialog] = useState<{ source: "auto" | "manual"; threshold?: number } | null>(null);
  /** Use the newly queried levels when the previous model's support is still rendered. */
  const applyLevel = useCallback((level: string, list?: string[] | null) => {
    const adapted = resolveThinkingLevel(level, list !== undefined ? list : thinkingLevelsRef.current);
    thinkingLevelRef.current = adapted;
    setThinkingLevel(adapted);
  }, []);

  const handleThinkingLevelChange = useCallback((level: string, levels?: string[], savedWithModel = false) => {
    sessionThinkingOwnedRef.current = true;
    userChangedThinkingRef.current = true;
    manualThinkingSidRef.current = sidRef.current;
    desiredThinkingRef.current = level;
    // 持久化到会话缓存——改即写（真实会话）；新会话的真实 id 还没创建（当前是 __new_ 临时 id，
    // 写进去不会迁移到真实会话），先暂存，等 chat-session 回来补写到真实会话
    if (sidRef.current && !sidRef.current.startsWith("__new_")) {
      if (!savedWithModel) window.electronAPI.sessionCache.write(sidRef.current, { thinkingLevel: level }).catch(() => {});
    } else {
      pendingThinkingLevelRef.current = level;
    }
    applyLevel(level, levels);
    // 等级随发送应用(sendMessage 带 thinkingLevel,主进程 resume 分支应用)——不再立即 IPC,
    // 避免"切等级 IPC 与发送 IPC 并发"的 SDK 竞态窗口
  }, [applyLevel]);

  const handleModelChange = useCallback(async (model: string, level?: string) => {
    if (modelChangePendingRef.current) return;
    if (model === (chatModelRef.current || storeModel)) {
      if (level) handleThinkingLevelChange(level);
      return;
    }
    const sid = sidRef.current;
    const existing = !!sid && !sid.startsWith("__new_");
    const operation = (async () => {
      try {
        if (existing) await window.electronAPI.agent.setModel(sid, model, level);
        if (sidRef.current !== sid) return;
        sessionModelOwnedRef.current = true;
        chatModelRef.current = model;
        setChatModel(model);
        if (level) handleThinkingLevelChange(level, [level], existing);
      } catch (error) {
        if (sidRef.current === sid) toast(uiText("ui.ChatPanel.modelSwitchFailed", { v0: model, v1: error instanceof Error ? error.message : String(error) }));
      }
    })();
    modelChangePendingRef.current = operation;
    try { await operation; }
    finally { modelChangePendingRef.current = null; }
  }, [handleThinkingLevelChange, storeModel]);

  // 加固(启动竞态):store 异步加载完成前,新会话可能拿到默认 medium。
  // 全局值变化且用户未在本会话选过时,同步本地值(并按模型能力自适应);选过则不再跟随。
  useEffect(() => {
    if (!globalThinkingLevel) return;
    if (userChangedThinkingRef.current) return;
    applyLevel(globalThinkingLevel);
  }, [globalThinkingLevel, applyLevel]);

  const msgIdRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);

  /** 输入框变化处理：检测开头 / 触发命令面板（仅在输入框纯命令上下文下，不影响代码片段） */
  const autoScrollRef = useRef(true);
  // 最新回合输出块 id:thinking/tool 块归入目标(不做文本 diff,流式临时内容)
  const latestAiIdRef = useRef(0);
  // 本窗口发出去的用户气泡,按发送顺序排队(带点击时刻,供认领规则做时间窗判定与超时清理)。
  // 不能按 timestamp 精确配对:本地气泡时间戳是点击时刻,条目时间戳由 SDK 收到 prompt 时生成(两者不等);
  // 但两者差一个 IPC + 预处理抖动(同量级),而「本窗口每次发送必然先建/复用一个气泡」是确定性锚点
  // ——两者合用见 chat-utils.claimEntryBubble(只有队列里的气泡有资格被认领:系统通知/远端消息插入的
  // 气泡不在队列里,抢不走 id)。
  const pendingUserBubbleRef = useRef<PendingUserBubble[]>([]);
  // steer 打断标记
  const steeringRef = useRef(false);
  const sidRef = useRef<string>(initialSid);
  // 会话 id 的实时镜像：onStream / onChatSession 的订阅 effect 依赖数组是 []（只订阅一次），
  // 闭包里的 existingSid 会永久停在首次渲染的值。面板「挂载后才拿到 sessionId」时（新建项目流程：
  // 消息由弹窗发送，本面板没有 sendMessage 结果可绑 currentChatRef），门卫若读闭包值就会把
  // 属于它的流事件全部丢弃 → 聊天区永久空白。故门卫一律读这个 ref。
  const existingSidRef = useRef<string | undefined>(existingSid);
  useEffect(() => { existingSidRef.current = existingSid; }, [existingSid]);
  // 当前会话的 pending ask（Mint 提问卡片，聊天区内嵌）
  const pendingAsk = useAskStore((s) => Object.values(s.asks).find((a) => a.sessionId === sid)) || null;
  // 按会话读压缩状态(须在 sidRef 声明后——useStatusStore selector 渲染期执行)
  const compacting = useStatusStore((s) => s.bySession[sidRef.current]?.compacting ?? false);
  // 防御性兜底:临时 sid → 真实 sessionId 的常规迁移已由 onChatSession(698 行)同步完成,
  // 此处仅防 prop 直变(existingSid 从 undefined 一步到位)的遗漏场景,正常路径恒不命中
  useEffect(() => {
    if (existingSid && sidRef.current !== existingSid) {
      // 新建会话：临时 key → 真实 sessionId，迁移已存入的消息
      const oldKey = sidRef.current;
      const newKey = existingSid;
      sidRef.current = newKey;
      setSid(newKey);
      // 直接迁移（同一个 microtask 内完成，早于下一次渲染）
      const store = useChatStore.getState();
      const oldMsgs = store.messagesBySession[oldKey];
      if (oldMsgs && oldMsgs.length > 0) {
        useChatStore.setState((s) => {
          const next = { ...s.messagesBySession };
          next[newKey] = [...(next[newKey] || []), ...oldMsgs];
          delete next[oldKey];
          const nextId = { ...s.msgIdBySession };
          const maxId = oldMsgs.reduce((max: number, m: { id: number }) => Math.max(max, m.id), 0);
          nextId[newKey] = Math.max(nextId[newKey] || 0, maxId);
          delete nextId[oldKey];
          return { messagesBySession: next, msgIdBySession: nextId };
        });
      }
      usePinStore.getState().migrateSession(oldKey, newKey);
    }
  }, [existingSid]);
  const runningSessions = useTabStore((s) => s.runningSessions);
  const busy = runningSessions.has(sidRef.current);
  const setBusy = (v: boolean) => { busyRef.current = v; useTabStore.getState().setSessionRunning(sidRef.current, v); };

  // 新消息气泡触发(简化):回合输出完全结束(busy true→false)后,用户不在底部 → 「新消息」状态。
  // 流式中(用户滚离底部)由 awayFromBottom 驱动显示圆圈箭头(常驻)
  const prevBusyRef = useRef(false);
  useEffect(() => {
    if (prevBusyRef.current && !busy) {
      if (awayFromBottomRef.current) {
        setShowNewMsg(true);
        showNewMsgRef.current = true;
      }
    }
    prevBusyRef.current = busy;
  }, [busy]);

  // 滚动状态机(最终版:用户意图用"输入时间窗"判定):
  // - 任何用户输入(wheel/touch/mousedown)后 500ms 内的 scroll 变化 = 用户滚动意图——
  //   覆盖滚轮/触摸板/触屏/滚动条拖动;程序性贴底/测量增长(无用户输入)的 scroll 永不误判
  // - autoScrollRef=false:用户滚离底部(dist>8);恢复:滚回底部(dist<8) → 跟随 + 隐藏气泡
  const [inspectingProcess, setInspectingProcess] = useState(false);
  useEffect(() => setInspectingProcess(false), [sid]);
  const lastUserInputRef = useRef(0); // 最近一次用户输入时间(判定窗口)
  const markUserInput = useCallback(() => { lastUserInputRef.current = Date.now(); }, []);
  const handleScroll = useCallback(() => {
    // 程序性贴底/测量调整(无用户输入)不参与判定——彻底消除误判,不需要保护窗口
    if (Date.now() - lastUserInputRef.current > 500) return;
    const el = containerRef.current; if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distFromBottom < 8;
    if (atBottom) {
      setInspectingProcess(false);
      autoScrollRef.current = true; // 滚回底部 → 恢复自动跟随
      // 气泡消失(用户已看到新消息);跨阈值时更新渲染 state
      if (showNewMsgRef.current) setShowNewMsg(false);
      if (awayFromBottomRef.current) {
        awayFromBottomRef.current = false;
        setAwayFromBottom(false);
      }
    } else {
      autoScrollRef.current = false; // 用户滚离底部 → 停止跟随(气泡触发条件之一)
      if (!awayFromBottomRef.current) {
        awayFromBottomRef.current = true;
        setAwayFromBottom(true);
      }
    }
  }, []);
  // 用户输入标记(wheel/touch/mousedown——滚动条拖动/触屏都覆盖;判定统一在 handleScroll)
  const handleUserInput = useCallback(() => {
    markUserInput();
  }, [markUserInput]);

  // 按住指针期间暂停贴底（理由见下方 anchorTo）：必须用 state 而非 ref——库在每次渲染时
  // 应用 options，ref 变化不会触发重渲染，anchorTo 就换不过来
  const [holdPointer, setHoldPointer] = useState(false);
  const handlePointerDown = useCallback(() => {
    setHoldPointer(true);
    // 松手可能落在容器外（拖动到窗口边缘），所以挂在 window 上而非容器事件
    const release = (): void => {
      setHoldPointer(false);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
  }, []);

  // 消息列表虚拟化：只渲染可视区 ± overscan 的消息，长对话时 DOM 从数千节点降到 ~30
  // HMR 防御：容器元素用 state 驱动（而非 ref）——DOM 重建时 ref 回调触发 setState，
  // 强制重渲染让 virtualizer 的 _willUpdate 检测到 scrollElement 变化并重新绑定 observer
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const attachScrollRef = useCallback((el: HTMLDivElement | null) => {
    containerRef.current = el;
    setScrollEl(el);
  }, []);
  useLayoutEffect(() => {
    if (!scrollEl) return;
    const measureScrollbar = () => {
      scrollEl.style.setProperty("--chat-scrollbar-width", `${scrollEl.offsetWidth - scrollEl.clientWidth}px`);
    };
    measureScrollbar();
    const observer = new ResizeObserver(measureScrollbar);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [scrollEl]);
  // 流式渲染只落在正在增长的最后一条 AI 消息；头像由整轮执行状态独立控制。
  //  - 末尾是用户真实输入时返回 -1：新一轮还没有输出，不能把上一轮当成正在增长
  //    （否则上一轮的思考块会被自动展开、正文走流式渲染器）。steer 插话也落在这条上——发送处已重置
  //    输出段 id，下一帧会建新消息，窗口期只是短暂没有行处于流式态
  // 回合中插到末尾的系统通知行跳过继续向前找（它们不承载内容）
  const streamIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m) continue;
      if (m.role === "ai") return i;
      if (m.role === "user" && !m.customType) return -1;
    }
    return -1;
  }, [messages]);
  const expandedTurns = useProcessDisclosure(state => state.expanded);
  const toggleProcess = useProcessDisclosure(state => state.toggle);
  const closeProcess = useProcessDisclosure(state => state.close);
  const executionBusy = (busy || stoppedRef.current) && !manualCompactingRef.current;
  const turnTimings = useMemo(() => buildTurnTimings(messages, executionBusy), [messages, executionBusy]);
  // A cancelled/failed run stops its identity clock before the busy flag settles.
  const activeTurnFirst = busy ? Array.from(turnTimings.values()).find(timing => timing.active)?.first : undefined;
  const turnPresentations = useMemo(() => buildTurnPresentations(messages, executionBusy), [messages, executionBusy]);
  const deliveries=useDeliveryTimeline(projectPath || "",sid,active);
  const fileChanges = useTurnFileChanges(projectPath || "", sid, active);
  const replyTimeline = useMemo(() => ({versions: deliveries ?? [], pending: !deliveries || busy}), [deliveries,busy]);
  const deliveryCards=useMemo(()=>deliveryRows(messages,turnPresentations,deliveries ?? []),[messages,turnPresentations,deliveries]);
  const fileChangeCards = useMemo(() => turnFileChangeRows(messages, turnPresentations, fileChanges), [messages, turnPresentations, fileChanges]);
  const linksByEntry = useMemo(() => {
    const entries = new Map<string, Map<string, string>>();
    for (const asset of deliveries ?? []) {
      if (!asset.replyLinks?.length) continue;
      const links = entries.get(asset.entryId) ?? new Map<string, string>();
      for (const href of asset.replyLinks) links.set(href, asset.assetId + "/" + asset.version);
      entries.set(asset.entryId, links);
    }
    return entries;
  }, [deliveries]);
  const finalAnswerEntries = useMemo(() => buildFinalAnswerEntries(messages, executionBusy), [messages, executionBusy]);
  const runningSlices = useMemo(() => buildRunningProcessSlices(messages, turnPresentations), [messages, turnPresentations]);
  // Supplemental cards retain their source row when its live disclosure moves to the tail.
  const [delegations, setDelegations] = useState<Record<string, DelegationUiState>>({});
  const delegationList = Object.values(delegations);
  const anchorMsgId = delegationList.reduce<number | undefined>(
    (latest, d) => (d.triggerMsgId !== undefined && (latest === undefined || d.triggerMsgId > latest) ? d.triggerMsgId : latest),
    undefined,
  );
  const activeToolId = useStatusStore(state => {
    let latest: {id:string;seq:number} | undefined;
    for (const signal of state.bySession[sidRef.current]?.signals ?? []) {
      if (signal.id.startsWith("tool:") && (!latest || signal.seq > latest.seq)) latest = signal;
    }
    return latest?.id.slice("tool:".length);
  });
  const liveProcess = useMemo(() => liveProcessSlice(runningSlices, activeToolId), [runningSlices, activeToolId]);
  const activeDisclosuresRef = useRef(new Set<string>());
  useEffect(() => {
    const active = new Set(Array.from(new Set(turnPresentations.values())).filter(turn => turn.active).map(turn => `${sid}:${turn.key}`));
    for (const key of activeDisclosuresRef.current) {
      if (!active.has(key)) closeProcess(key);
    }
    activeDisclosuresRef.current = active;
  }, [turnPresentations, sid, closeProcess]);
  const hasSupplementalCard = (index: number): boolean => {
    const message = messages[index];
    return !!message && (errorsByAnchor.has(message.id) || delegationList.length > 0 &&
      (anchorMsgId === message.id || anchorMsgId === undefined && index === messages.length - 1 && message.role === "ai"));
  };
  const isProcessHidden = (index: number): boolean => {
    const turn = turnPresentations.get(index);
    if (!turn || turn.finalEntries.has(index)) return false;
    if (turn.active || turn.preserveSegments) {
      if (messages[index]?.customType === "system_message") return false;
      return !(runningSlices.get(index) ?? []).some(slice => slice.key !== liveProcess?.key || !slice.key);
    }
    return true;
  };
  const inspectProcess = useCallback(() => {
    autoScrollRef.current = false;
    setInspectingProcess(true);
  }, []);
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollEl,
    estimateSize: (index) => isProcessHidden(index) && !hasSupplementalCard(index) && turnPresentations.get(index)?.first !== index ? 0 : 100,
    overscan: 8,
    // 正规手段(替代手写贴底链):anchorTo: "end" 是库原生聊天列表机制——
    // 用户在底部时内容测量变化(流式增长)自动保持贴底;用户滚动离开自动停止跟随。
    // scrollToIndex 的 scrollState 在测量变化时持续校正对齐直到稳定(官方处理估算→实测)
    //
    // 按住指针期间暂停贴底：流式时持续贴底会把指针下的内容顶走，按下与松手之间指针下的
    // 元素换掉后浏览器就不再派发 click（气泡里的图片/文件链接、折叠箭头、复制按钮都点不动，
    // 用户 2026-09-23 反馈）。暂停后内容改为在下方增长，指针下的元素不动；松手即恢复。
    anchorTo: holdPointer || inspectingProcess ? undefined : "end",
    // measureElement 在 React commit 阶段触发 onChange，默认的 flushSync 会
    // 报 "flushSync was called from inside a lifecycle method"——改走普通调度
    useFlushSync: false,
  });
  const foldLayoutKey = Array.from(turnPresentations.entries()).map(([index, turn]) => {
    const segments = (runningSlices.get(index) ?? []).map(slice =>
      `${slice.key ?? "text"}:${slice.header}:${!!expandedTurns[`${sid}:${slice.key}`]}`).join("|");
    return `${index}:${!!expandedTurns[`${sid}:${turn.key}`]}:${isProcessHidden(index)}:${hasSupplementalCard(index)}:${segments}`;
  }).join(",");
  const hiddenProcessRowsRef = useRef(new Set<number>());
  useLayoutEffect(() => {
    const hidden = new Set(Array.from(turnPresentations.keys()).filter(index => isProcessHidden(index) && !hasSupplementalCard(index) && turnPresentations.get(index)?.first !== index));
    for (const index of hiddenProcessRowsRef.current) {
      if (hidden.has(index) || index >= messages.length) continue;
      const row = containerRef.current?.querySelector(`[data-index="${index}"]`);
      virtualizer.resizeItem(index, row?.getBoundingClientRect().height || 100);
    }
    for (const index of hidden) {
      if (!hiddenProcessRowsRef.current.has(index)) virtualizer.resizeItem(index, 0);
    }
    hiddenProcessRowsRef.current = hidden;
    // foldLayoutKey tracks visibility; streamed content is measured by ResizeObserver.
  }, [foldLayoutKey, virtualizer]);
  // 贴底(发送消息/气泡点击):virtualizer.scrollToIndex 官方 API。
  // rAF 延迟:事件处理中 virtualizer 的 count 还是旧值(React 渲染时才 setOptions 更新),
  // scrollToIndex 内部 clamp 到 count-1——发送消息同步插入用户消息后立即调用会滚到
  // 旧最后一条(AI 消息);rAF 时 React 已重渲染,count 更新,定位到用户消息
  const scrollToBottom = useCallback((_force = false) => {
    setInspectingProcess(false);
    const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
    const target = msgs.length - 1;
    if (target < 0) return;
    autoScrollRef.current = true; // 程序性回底 = 恢复自动跟随
    // 气泡立即消失:handleScroll 只在用户输入后 500ms 内判定,程序性贴底(点击/发送)不触发
    if (awayFromBottomRef.current) {
      awayFromBottomRef.current = false;
      setAwayFromBottom(false);
    }
    if (showNewMsgRef.current) {
      showNewMsgRef.current = false;
      setShowNewMsg(false);
    }
    requestAnimationFrame(() => {
      virtualizer.scrollToIndex(target, { align: "end" });
    });
  }, [virtualizer]);

  // 提问记录和资产来源共用定位。标记落在正文、提问气泡或展开后的执行标题上。
  // 跳转 = 离开底部模式:autoScrollRef 置 false 防止「内容增长跟随」effect 在测量变化时弹回底部
  // (程序性滚动不触发 handleScroll,标记不会被用户滚动逻辑清掉)。
  // pendingJumpRef:首次打开会话时 [0,idx) 大量项未实测(估算 100px/项),一次定位偏差可达数千 px;
  // 且滚过头后目标不在渲染范围、测量不再推进,库的 reconcileScroll 会带着误差提前稳定——
  // 由下方校正 effect 接管:滚动让途经项被实测(估算区间缩短,2-3 轮收敛),目标入渲染范围后按 DOM 实测对齐
  const pendingJumpRef = useRef<number | null>(null);
  const jumpStartedAtRef = useRef(0);
  const jumpToMessage = useCallback((msgId: number) => {
    let idx = messages.findIndex((m) => m.id === msgId);
    if (idx < 0) return;
    autoScrollRef.current = false;
    setInspectingProcess(true);
    const turn = turnPresentations.get(idx);
    const process = !!turn && !turn.active && !turn.finalEntries.has(idx);
    if (process) {
      if (!expandedTurns[`${sid}:${turn.key}`]) toggleProcess(`${sid}:${turn.key}`);
      idx = turn.first;
    }
    if (idx < messages.length - 1) {
      // 非末尾:显示回底按钮(用户可从历史位置一键回底);目标即末尾则保持贴底态
      awayFromBottomRef.current = true;
      setAwayFromBottom(true);
    }
    pendingJumpRef.current = idx;
    jumpStartedAtRef.current = Date.now();
    virtualizer.scrollToIndex(idx, { align: "start" });
    setLocatedMessage({ id: messages[idx]!.id, process });
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setLocatedMessage(null), 1500);
  }, [messages, virtualizer, turnPresentations, expandedTurns, sid, toggleProcess]);
  useEffect(()=>{
    const target=assets?.jump;
    if(!active || !scrollEl || !target || target.sessionId!==sid)return;
    const message=messages.find(m=>m.entryId===target.entryId) ?? messages.find(m=>!m.entryId && m.entries?.some(e=>e.kind==="tool_use" && e.id===target.callId));
    if(message){
      const turn=turnPresentations.get(messages.indexOf(message));
      const ref=target.assetId+"/"+target.version;
      const delivery=Array.from(turn?.finalEntries ?? []).find(([,entries])=>entries.some(e=>e.kind==="text" && e.text.includes(ref)));
      jumpToMessage(delivery ? messages[delivery[0]]!.id : message.id);
      assets.clearJump();
    }
  },[active,scrollEl,assets,messages,sid,jumpToMessage,turnPresentations]);

  // 跳转校正:测量推进(totalSize 变化)时重新对齐;目标进入渲染范围后按 DOM 实测位置
  // 精确对齐并结束。1.2s 超时保险(测量不再变化时 effect 不再触发,靠超时清理 pending)
  useEffect(() => {
    const idx = pendingJumpRef.current;
    if (idx == null) return;
    if (Date.now() - jumpStartedAtRef.current > 1200) {
      pendingJumpRef.current = null;
      return;
    }
    const raf = requestAnimationFrame(() => {
      if (pendingJumpRef.current == null) return;
      const items = virtualizer.getVirtualItems();
      const inRange = items.some((v) => v.index === idx);
      const c = containerRef.current;
      if (inRange && c) {
        const el = c.querySelector(`[data-index="${idx}"]`);
        if (el) {
          const delta = el.getBoundingClientRect().top - c.getBoundingClientRect().top;
          if (Math.abs(delta) > 1) c.scrollBy({ top: delta });
          pendingJumpRef.current = null;
          return;
        }
      }
      virtualizer.scrollToIndex(idx, { align: "start" });
    });
    return () => cancelAnimationFrame(raf);
  }, [virtualizer.getTotalSize(), virtualizer]);

  // 内容增长跟随:totalSize 变化(流式输出/打开会话的测量推进)时,若用户没滚离底部 → 贴底。
  // 这是 anchorTo: "end" 的替代——库的 wasAtEnd 用 totalSize-based 距离判定,与 DOM 实际
  // 高度有偏差(估算混合),贴底后内容增长时判定失效(实测 dist 0→125);本方案用
  // autoScrollRef(DOM 判定 + wheel 输入)直接控制,可靠
  useEffect(() => {
    if (autoScrollRef.current && messages.length > 0) {
      virtualizer.scrollToIndex(messages.length - 1, { align: "end" });
    }
  }, [virtualizer.getTotalSize(), messages.length, virtualizer]);

  // 容器变化时兜底重新测量（HMR 重挂后旧测量数据失效）
  useEffect(() => {
    if (scrollEl) virtualizer.measure();
  }, [scrollEl, virtualizer]);

  // ── Upload helpers ─────────────────────────────────

  const uploadFiles = useCallback(async (files: FileList | File[], kind: "image" | "doc") => {
    const items: AttachItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i]!;
      try {
        const buf = await file.arrayBuffer();
        const result = await window.electronAPI.file.saveUpload(file.name, new Uint8Array(buf));
        const ext = file.name.split(".").pop()?.toLowerCase();
        const isHeic = ext === "heic" || ext === "heif";
        const isImage = (kind === "image" || file.type.startsWith("image/")) && !isHeic;
        items.push({ name: file.name, path: result.path, dataUrl: isImage ? result.dataUrl : undefined, kind: isImage ? "image" : "doc" });
      } catch (e) { console.error("[upload]", e); }
    }
    if (items.length > 0) setAttaches((prev) => [...prev, ...items]);
  }, []);

  // ── Paste ──────────────────────────────────────────

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const files = clipboardFiles(e.clipboardData);
    if (!files.length) return;
    e.preventDefault();
    const images = files.filter(file => file.type.startsWith("image/"));
    const docs = files.filter(file => !file.type.startsWith("image/"));
    if (images.length > 0) uploadFiles(images, "image");
    if (docs.length > 0) uploadFiles(docs, "doc");
  }, [uploadFiles]);

  // 拖放上传：阻止系统默认行为（否则拖入文件会触发系统打开文件），提取文件走 uploadFiles
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);
  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    const images = files.filter((f) => f.type.startsWith("image/"));
    const docs = files.filter((f) => !f.type.startsWith("image/"));
    if (images.length > 0) uploadFiles(images, "image");
    if (docs.length > 0) uploadFiles(docs, "doc");
  }, [uploadFiles]);

  // ── File inputs ────────────────────────────────────

  const handleImgChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) { uploadFiles(e.target.files, "image"); e.target.value = ""; }
  }, [uploadFiles]);

  const handleDocChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) { uploadFiles(e.target.files, "doc"); e.target.value = ""; }
  }, [uploadFiles]);

  // ── History / stream ───────────────────────────────

  // 新挂载时重置本会话残留状态(防止窗口切换/重开后状态栏显示旧文本;按会话隔离,不影响其他 tab)
  useEffect(() => { useStatusStore.getState().reset(sidRef.current); }, []);

  // ── 消息流持久错误卡片(3.5) ────────────────────────────
  // 错误同时写入消息流(不只有状态栏 8s 提示):卡片锚定失败回合所在消息,
  // 用户可重试(重发原消息)/关闭;状态栏提示逻辑不变。
  const showFlowError = useCallback((kind: FlowErrorCard["kind"], message: string, opts?: { sourceMsgId?: number; anchorMsgId?: number; tone?: ErrorTone; hint?: string; afterRewind?: boolean; errorKind?: FlowErrorCard["errorKind"] }) => {
    const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
    if (msgs.length === 0) return; // 空会话(无消息可锚)只走状态栏
    // 锚点 = 失败发生时的消息流尾部(最后一条消息行)——错误卡片在视野内,用户立即可见;
    // 显式指定(如发送失败的用户消息)优先
    const anchor = opts?.anchorMsgId ?? msgs[msgs.length - 1]!.id;
    // 可重试性:send/round 错误取最近的真实 user 消息为重发目标;system 类(超时等)不可重试
    let source: number | undefined = opts?.sourceMsgId;
    if (source == null && kind !== "system") {
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i]!.role === "user" && !msgs[i]!.customType) { source = msgs[i]!.id; break; }
      }
    }
    useChatStore.getState().addFlowError(sidRef.current, {
      kind, message, anchorMsgId: anchor,
      ...(opts?.tone ? { tone: opts.tone } : {}),
      ...(opts?.hint ? { hint: opts.hint } : {}),
      ...(opts?.errorKind ? { errorKind: opts.errorKind } : {}),
      ...(opts?.afterRewind ? { afterRewind: true } : {}),
      ...(source != null ? { sourceMsgId: source } : {}),
    });
  }, []);

  const handleCompactFailure = useCallback((sessionId: string, operationId: number, error: unknown) => {
    console.error("[ChatPanel] 压缩上下文失败:", error);
    if (sidRef.current !== sessionId || compactOperationRef.current !== operationId) return;
    const compacting = useStatusStore.getState().bySession[sessionId]?.compacting ?? false;
    useStatusStore.getState().popSignal(sessionId, "compact");
    if (compacting || !busyRef.current) manualCompactingRef.current = false;
    if (compacting) {
      busyRef.current = false;
      setBusy(false);
      useStatusStore.getState().setCompacting(sessionId, false);
    }
    const message = uiText("ui.ChatPanel.compactionFailed", { v0: appMessage(error instanceof Error ? error.message : String(error)) });
    useStatusStore.getState().pushSignal(sessionId, "error", message, 8000);
    if (sidRef.current === sessionId) showFlowError("system", message);
  }, [showFlowError]);

  // ── 子 Agent 委派进度卡片 ─────────────────────────
  // 多委派并存：按 delegationId 索引（此前是单对象 state——新委派直接覆盖旧卡片，
  // 且旧委派的进度事件到达时按「delegationId 变了=新委派」重置任务行，卡片来回跳）
  // 事件回调内跟踪当前委派状态(副作用必须移出 useState updater——
  // updater 渲染期间执行,调用其他 store 会触发跨组件更新警告)
  const delegationsRef = useRef<Record<string, DelegationUiState>>({});
  // 收到过事件流(init/progress)的委派 id:刷新后对账只清「快照播种后事件流从未接管」的
  // 卡死记录——事件流接管的委派走自身终态/3s 收起,直接删会与终态 progress 事件竞争
  // (count 先于最后一条 progress 到达时误删刚完成的委派,破坏聚合渲染/收起逻辑)
  const liveDelegationIdsRef = useRef<Set<string>>(new Set());
  // 对账待删队列:count/快照信号「主进程已无此委派」后延迟确认再删——count 广播先于同一
  // 终态迁移的 progress 事件发出,直接删会让紧随其后的终态 progress 重建残缺卡片
  const pendingReconcileRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  // 聚合渲染锚点:任意时刻最多显示一张委派卡片(含所有委派任务行),
  // 挂在「最新的 triggerMsgId」对应消息下;全部委派缺 triggerMsgId(Mint 主动发起、
  // 消息未落盘捕获不到)时为 undefined,渲染层兜底挂最后一条 AI 消息

  // 委派完成 3s 后收起:每委派一个计时器(delegationId → timer),存在即已开始倒计时,
  // 避免每次 delegations 更新都重建计时器把已完成的委派无限期留在卡上
  const collapseTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // 委派任务清单订阅：委派创建即初始化全部任务行(pending,含并发排队未启动的)
  useEffect(() => {
    const unsubInit = window.electronAPI.agent.onDelegationInit((data: {
      chatId?: string;
      delegationId: string;
      tasks: Array<{
        index: number;
        agent: string;
        status: "pending" | "running" | "completed" | "failed" | "aborted";
        task: string;
        title?: string;
        description?: string;
        prompt?: string;
      }>;
    }) => {
      if (!currentChatRef.current) return;
      if (data.chatId && data.chatId !== currentChatRef.current) return;
      // 事件流已接管(刷新后快照播种前的实时委派)——对账不再清除它
      liveDelegationIdsRef.current.add(data.delegationId);
      // 收到实时事件 → 取消该委派的对账待删(事件流接管,终态由自身收尾)
      const pend = pendingReconcileRef.current.get(data.delegationId);
      if (pend) { clearTimeout(pend); pendingReconcileRef.current.delete(data.delegationId); }
      // 初始化:delegationId 对应的全部任务行(pending);后续 progress 事件按 index 更新
      const tasks: DelegationTaskUi[] = data.tasks.map((t) => ({
        index: t.index,
        agent: t.agent,
        task: t.task,
        title: t.description || t.title,
        detail: t.prompt,
        status: "pending",
      }));
      const next: DelegationUiState = {
        delegationId: data.delegationId,
        chatId: data.chatId,
        triggerMsgId: undefined,
        tasks,
        finished: false,
        startedAt: Date.now(),
      };
      delegationsRef.current = { ...delegationsRef.current, [data.delegationId]: next };
      setDelegations(delegationsRef.current);
    });
    return unsubInit;
  }, []);

  // Mint ask_user 提问卡片：接收广播（按会话过滤，其他会话的提问不显示）+ 关闭
  useEffect(() => {
    const offReq = window.electronAPI.agent.onAskRequest((data) => {
      // 首条消息窗口期：广播已用真实 sid 而 sidRef 还是 __new_xxx——放行避免提问卡片丢失
      if (!data || data.sessionId !== sidRef.current) {
        if (!(pendingFirstTurnRef.current && sidRef.current?.startsWith("__new_"))) return;
      }
      useAskStore.getState().setAsk(data);
      askStatusRevisionRef.current++;
      statusRevisionRef.current++;
    });
    const offClosed = window.electronAPI.agent.onAskClosed((data) => {
      if (useAskStore.getState().asks[data.requestId]?.sessionId === sidRef.current) {
        askStatusRevisionRef.current++;
        statusRevisionRef.current++;
      }
      useAskStore.getState().clearAsk(data.requestId);
    });
    return () => { offReq(); offClosed(); };
  }, []);

  // 需用户即时确认的弹出（ask 提问卡片）出现时统一贴底：卡片挂在滚动区尾部
  // 文档流、virtualizer 不感知，用户滚离底部时会等一个视口外的卡片——统一走 scrollToBottom
  // （virtualizer.scrollToIndex 原生路径，比 DOM scrollTop 可靠：单次 rAF 会被后续测量重置）
  useEffect(() => {
    if (pendingAsk) scrollToBottom();
  }, [pendingAsk, scrollToBottom]);

  useEffect(() => {
    const unsub = window.electronAPI.agent.onDelegationProgress((data: DelegationProgressEvent) => {
      // 过滤:仅显示当前窗口 chat 的委派;currentChatRef 未初始化(非主会话 tab)→ 拒绝,
      // 否则 A 会话的委派进度穿透到所有打开的会话 tab(后台任务通知跨会话显示)
      if (!currentChatRef.current) return;
      if (data.chatId && data.chatId !== currentChatRef.current) return;
      // 事件流已接管(含快照播种后的实时进度)——对账不再清除它
      liveDelegationIdsRef.current.add(data.delegationId);
      // 收到实时事件 → 取消该委派的对账待删(事件流接管,终态由自身收尾)
      const pend = pendingReconcileRef.current.get(data.delegationId);
      if (pend) { clearTimeout(pend); pendingReconcileRef.current.delete(data.delegationId); }
      // 按 delegationId 取该委派自己的上一条状态（多委派并存时互不干扰）
      const prev = delegationsRef.current[data.delegationId];
      const task: DelegationTaskUi = {
        index: data.progress.index,
        agent: data.progress.agent,
        task: data.progress.task,
        // 折叠行显示原始 description(缺失回退 task 首行),展开显示原始 prompt
        title: data.progress.description || (data.progress.task.split("\n")[0] ?? "").replace(/^##\s*任务[:：]\s*/, "").slice(0, 60),
        detail: data.progress.prompt,
        status: data.progress.status,
      };
      // 新委派(首次或 delegationId 变化):捕获触发委派的消息 id
      // (最后一条 AI 消息,含 task 工具调用),卡片固定附着在该消息下方;
      // 同一委派的进度更新沿用原 triggerMsgId(不随新气泡移动)
      const isNewDelegation = !prev;
      // triggerMsgId 缺失时补捕获(init 预初始化未设,首次 progress 补上附着点)。
      // 委派由 Mint 主动发起时消息可能未落盘——由下方 effect 监听消息流补捕获固定
      const needTriggerMsg = isNewDelegation || !prev?.triggerMsgId;
      let triggerMsgId: number | undefined;
      if (needTriggerMsg) {
        const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
        const lastAi = msgs.filter((m) => m.role === "ai").pop();
        triggerMsgId = lastAi?.id;
        if (isNewDelegation) scrollToBottom(true);
      }
      const tasks = prev ? [...prev.tasks] : [];
      const idx = tasks.findIndex((t) => t.index === task.index);
      if (idx >= 0) tasks[idx] = task; else tasks.push(task);
      const finished = tasks.length > 0 && tasks.every((t) =>
        t.status === "completed" || t.status === "failed" || t.status === "aborted");
      const next: DelegationUiState = {
        delegationId: data.delegationId,
        chatId: data.chatId,
        triggerMsgId: isNewDelegation ? triggerMsgId : prev?.triggerMsgId,
        tasks,
        finished,
        // 委派开始时间:首次事件记录,卡片计时用(同一委派沿用)
        startedAt: isNewDelegation ? Date.now() : prev?.startedAt ?? Date.now(),
      };
      // 信号按「是否还有任何进行中的委派」判断而非单个委派——多委派并存时
      // 不能因某一个结束就清掉状态栏常驻提示;按 running 的转换边沿 push/pop
      // (不是按「记录里有没有委派」——上一个委派刚完成、尚在 3s 收起窗口内时
      // 又来新委派,按记录判断会漏推常驻提示)
      const hadRunning = Object.values(delegationsRef.current).some((d) => !d.finished);
      delegationsRef.current = { ...delegationsRef.current, [data.delegationId]: next };
      const anyRunning = Object.values(delegationsRef.current).some((d) => !d.finished);
      // 副作用(事件回调内,合法):首个进行中的委派出现 → 常驻「调用 Agent」;
      // 最后一个进行中的委派结束 → 清除
      if (!hadRunning && anyRunning) {
        useStatusStore.getState().pushSignal(sidRef.current, "agent", uiText("ui.ChatPanel.callAgent"));
      } else if (hadRunning && !anyRunning) {
        useStatusStore.getState().popSignal(sidRef.current, "agent");
      }
      // taskId 关联:委派实时状态写 delegation-store(TaskPanel 行实时视图)
      if (data.progress.taskId) {
        useDelegationStore.getState().setTaskExecution(data.progress.taskId, {
          status: data.progress.status,
          durationMs: data.progress.durationMs,
        });
      }
      // 子会话 jsonl 路径回填(AgentBar 查看过程弹层定位;onDelegationCount 广播不含此字段)
      if (data.progress.sessionFile) {
        useDelegationStore.getState().setSessionFile(data.delegationId, data.progress.index, data.progress.sessionFile);
      }
      setDelegations(delegationsRef.current);
    });
    return unsub;
  }, []);

  // 委派/shell 状态订阅已移至 App.tsx 全局常驻(所有 tab 关闭时也要保持 store 新鲜);
  // 此处组件直接读 useDelegationStore 按会话过滤显示

  // 委派触发消息落盘后固定附着点：Mint 主动发起时回合未结束消息未落盘,
  // progress 事件捕获不到 triggerMsgId——消息流更新后补捕获并固定;
  // 委派完成/打断时 Mint 会追加新消息,但各委派 triggerMsgId 一旦固定不再漂移,
  // 合并卡的锚点仅在出现 triggerMsgId 更新的委派时才移动到其消息下
  useEffect(() => {
    const pending = Object.values(delegations).filter((d) => !d.triggerMsgId && !d.finished);
    if (pending.length === 0) return;
    const aiMsgs = messages.filter((m) => m.role === "ai");
    const lastAi = aiMsgs[aiMsgs.length - 1];
    if (!lastAi?.id) return;
    const next = { ...delegationsRef.current };
    for (const d of pending) next[d.delegationId] = { ...d, triggerMsgId: lastAi.id };
    delegationsRef.current = next;
    setDelegations(next);
  }, [messages, delegations]);

  // 每个委派完成后各自计时 3 秒收起（多委派并存时互不影响）：
  // 增量调度——只对「刚转 finished 且尚未开始倒计时」的委派建 timer,已有 timer 的不重置;
  // 未完成委派若带出已建的 timer(状态回跳)则取消;记录中已消失的委派清掉残留 timer
  useEffect(() => {
    const alive = new Set(Object.keys(delegations));
    const timers = collapseTimersRef.current;
    for (const [id, t] of timers) {
      if (!alive.has(id)) { clearTimeout(t); timers.delete(id); }
    }
    for (const d of Object.values(delegations)) {
      if (!d.finished) {
        const t = timers.get(d.delegationId);
        if (t) { clearTimeout(t); timers.delete(d.delegationId); }
        continue;
      }
      if (timers.has(d.delegationId)) continue;
      timers.set(d.delegationId, setTimeout(() => {
        timers.delete(d.delegationId);
        // 触发时委派可能已被其它路径清理——幂等跳过
        if (!(d.delegationId in delegationsRef.current)) return;
        const next = { ...delegationsRef.current };
        delete next[d.delegationId];
        delegationsRef.current = next;
        setDelegations(next);
      }, 3000));
    }
  }, [delegations]);

  // 组件卸载时清理未触发的收起计时器
  useEffect(() => {
    return () => {
      collapseTimersRef.current.forEach((t) => clearTimeout(t));
      collapseTimersRef.current.clear();
      pendingReconcileRef.current.forEach((t) => clearTimeout(t));
      pendingReconcileRef.current.clear();
    };
  }, []);

  // 快照播种:只补本地缺失的 delegationId(已存在的 key 以事件流为准——覆盖会把已完成
  // 委派打回 running,触发收起计时回跳/复活)。无 chatId 的委派无法按门卫过滤归属,不播种。
  // 返回快照中任一 chatId(供门卫绑定;全部已存在时也要返回以作绑定/一致性判断)
  const seedDelegationSnapshot = useCallback((snap: DelegationSnapshotItem[]): string | undefined => {
    const prevRunning = Object.values(delegationsRef.current).some((d) => !d.finished);
    const merged = { ...delegationsRef.current };
    let changed = false;
    let chatIdToBind: string | undefined;
    for (const d of snap) {
      if (!chatIdToBind && d.chatId) chatIdToBind = d.chatId;
      if (merged[d.delegationId]) continue;
      if (!d.chatId) continue;
      merged[d.delegationId] = {
        delegationId: d.delegationId,
        chatId: d.chatId,
        // 播种的委派缺 triggerMsgId:补捕获 effect 会锚到最后一条 AI 消息(非原触发消息),
        // 卡片可能漂移到历史尾部——可接受(1591e53 兜底挂载)
        triggerMsgId: undefined,
        tasks: d.tasks.map((t) => ({
          index: t.index,
          agent: t.agent,
          task: t.task,
          title: t.description || t.title,
          detail: t.prompt,
          status: t.status,
        })),
        finished: false,
        startedAt: d.startedAt || Date.now(),
      };
      changed = true;
    }
    if (changed) {
      delegationsRef.current = merged;
      setDelegations(merged);
      // 快照播种的委派未走 progress 事件,状态栏「调用 Agent」信号自行补推
      const nowRunning = Object.values(merged).some((d) => !d.finished);
      if (!prevRunning && nowRunning) useStatusStore.getState().pushSignal(sidRef.current, "agent", uiText("ui.ChatPanel.callAgent"));
    }
    return chatIdToBind;
  }, []);

  // 对账:清除本地已不存在于主进程的卡死委派记录。只清「快照播种后事件流从未接管」的
  // 委派(盲窗期完成,终态事件被丢弃)→ 事件流接管的委派走自身终态/3s 收起路径,不被删。
  // 延迟确认再删(见 pendingReconcileRef):count 广播先于同一终态迁移的 progress 事件,
  // 紧随其后的终态 progress 会标记 finished/接管事件流——待删到期复查跳过即可,
  // 不破坏 1591e53 的逐委派 3s 收起展示
  const dropReconciledDelegations = useCallback((alive: Set<string>) => {
    const local = delegationsRef.current;
    const live = liveDelegationIdsRef.current;
    const pending = pendingReconcileRef.current;
    // 委派重新出现在 count/快照(仍运行)→ 取消待删,避免误清存活委派
    for (const id of [...pending.keys()]) {
      if (!alive.has(id)) continue;
      const t = pending.get(id);
      if (t) clearTimeout(t);
      pending.delete(id);
    }
    for (const d of Object.values(local)) {
      if (d.finished) continue;
      if (alive.has(d.delegationId)) continue;
      if (live.has(d.delegationId)) continue;
      if (pending.has(d.delegationId)) continue; // 已在待删队列
      pending.set(d.delegationId, setTimeout(() => {
        pending.delete(d.delegationId);
        const cur = delegationsRef.current[d.delegationId];
        // 到期复查:期间收到终态 progress(finished/事件流接管)或卡片已被其它路径移除 → 跳过
        if (!cur || cur.finished) return;
        if (liveDelegationIdsRef.current.has(d.delegationId)) return;
        const prevRunning = Object.values(delegationsRef.current).some((x) => !x.finished);
        const next = { ...delegationsRef.current };
        delete next[d.delegationId];
        delegationsRef.current = next;
        setDelegations(next);
        // 卡死委派被清后若已无运行中委派,补弹状态栏常驻信号(与 progress 事件路径对齐)
        const nowRunning = Object.values(next).some((x) => !x.finished);
        if (prevRunning && !nowRunning) useStatusStore.getState().popSignal(sidRef.current, "agent");
      }, 1500));
    }
  }, []);

  // ── 刷新后委派恢复(#18) ─────────────────────────
  // 委派卡片状态只靠流式事件(onDelegationInit/Progress)实时构建,Cmd+R 后事件流断开即
  // 丢失(主进程任务仍在跑)——先订阅事件(上面已注册)、再拉主进程快照播种缺失卡片。
  // resume 不重播 agent:chat-session → 刷新后 currentChatRef 恒 null,委派事件全被 chatId
  // 门卫丢弃(只拉快照会得到永不更新的静态卡片)——快照 join 回 chatId,播种后回填绑定
  // 门卫,事件流恢复实时更新。2.5s 后复拉一次:兜住「拉取与绑定之间完成」的委派
  // (终态事件被门卫丢弃 → 卡死常驻),对账清除
  useEffect(() => {
    if (!existingSid) return;
    let cancelled = false;
    const pull = async (allowDrop: boolean) => {
      const s = sidRef.current;
      if (!s || cancelled) return;
      let snap: DelegationSnapshotItem[] = [];
      try {
        snap = await window.electronAPI.agent.getDelegations(s);
      } catch (e) {
        console.error("[ChatPanel] 拉取运行中委派快照失败:", e);
        return;
      }
      if (cancelled) return;
      const chatIdToBind = seedDelegationSnapshot(snap);
      if (chatIdToBind && !currentChatRef.current) {
        currentChatRef.current = chatIdToBind;
        setCurrentRunId(chatIdToBind);
      }
      if (allowDrop) dropReconciledDelegations(new Set(snap.map((d) => d.delegationId)));
    };
    void pull(true);
    const verify = setTimeout(() => { void pull(true); }, 2500);
    return () => { cancelled = true; clearTimeout(verify); };
  }, [existingSid, seedDelegationSnapshot, dropReconciledDelegations]);

  // 对账兜底(agent:delegation-count 全局常驻、不受 chatId 门卫限制):主进程每个委派
  // 状态迁移都广播——快照播种的卡死委派从计数中消失(主进程已无它)即清掉
  useEffect(() => {
    const unsub = window.electronAPI.agent.onDelegationCount((data: { count: number; tasks: Array<{ delegationId: string; index: number; title: string }> }) => {
      dropReconciledDelegations(new Set(data.tasks.map((t) => t.delegationId)));
    });
    return unsub;
  }, [dropReconciledDelegations]);

  useEffect(() => {
    if (!existingSid) return; let cancelled = false;
    setSessionLoading(true);
    const projectDir = projectPath || getWorkspaceDir();
    (async () => {
        const buffered = await window.electronAPI.agent.getBufferedStream(existingSid);
        if (!cancelled && buffered.length > 0) {
          // 缓冲事件：仅全量替换临时显示（streaming 标记）；缓冲内容随后被 conv.messages 覆盖
          for (const raw of buffered) {
            const ev = raw as StreamEvent;
            const entries = mergeConsecutiveText(piEventToEntries(ev));
            if (entries.length > 0) {
              useChatStore.getState().replaceAiEntries(sidRef.current, entries);
            }
          }
        }
      if (cancelled) return; const snapshot = msgIdRef.current;
        let msgs = await window.electronAPI.conv.messages(existingSid, projectDir);
        // 历史为空 → 最多补 3 次（退避 400/800/1200ms）。新建项目/新建会话刚落盘时
        // 会话列表可能还没看到该会话，一次 500ms 重试不够就永久空白（本 effect 不会自行重跑）
        for (let attempt = 0; !cancelled && msgs.length === 0 && attempt < 3; attempt++) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          if (cancelled) return;
          msgs = await window.electronAPI.conv.messages(existingSid, projectDir);
        }
        if (!cancelled && msgs.length > 0 && msgIdRef.current <= snapshot) {
          const mapped = await mapChatHistory(msgs);
          // 写入 key 用 existingSid（本 effect 的入参，恒为真值），**不能用 `sid` 状态**：
          // 面板挂载后才拿到 sessionId 时（新建项目流程），effect 601 的 setSid 还没重渲染，
          // 此刻 `sid` 仍是临时 `__new_*` key —— 历史会被写进一个随后没人读的 key，
          // 聊天区永久空白（tab 有会话、有标题，却是空态）
          if (!cancelled && msgIdRef.current <= snapshot && mapped.length > 0) { useChatStore.getState().loadSession(existingSid, mapped); msgIdRef.current = Math.max(...mapped.map((m) => m.id)); }
          // 加载完成 → 恢复会话缓存的使用率（延迟到此时：避免加载期间输入卡片显示旧进度误导）
          if (!cancelled && pendingCtxRef.current) {
            useStatusStore.getState().setCtxPct(existingSid, pendingCtxRef.current);
            pendingCtxRef.current = null;
          }
        }
        if (!cancelled) setSessionLoading(false);
    })();
    return () => { cancelled = true; };
  }, [existingSid, projectPath]);

  // 打断丢弃插话的提示（queue_dropped 事件）——输入卡片上沿，10s 自动消失。
  // 为什么需要它：插话气泡已乐观留在界面上，不提示的话用户会以为那几句还在队列里等着投递（实际已丢）。
  const [droppedQueue, setDroppedQueue] = useState<string[] | null>(null);
  const droppedQueueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (droppedQueueTimerRef.current) clearTimeout(droppedQueueTimerRef.current); }, []);

  useEffect(() => {
    if (!existingSid) return;
    let cancelled = false;
    void (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const runRevision = runStatusRevisionRef.current;
        const signalRevision = statusRevisionRef.current;
        const askRevision = askStatusRevisionRef.current;
        const state = await window.electronAPI.agent.busyState(existingSid);
        if (cancelled || sidRef.current !== existingSid) return;
        if (runStatusRevisionRef.current !== runRevision) continue;
        if (state.chatId) { currentChatRef.current = state.chatId; setCurrentRunId(state.chatId); }
        busyRef.current = state.busy;
        setBusy(state.busy);
        manualCompactingRef.current = state.compacting && !state.running;
        // Content/tool events only guard their own signal class; pending asks recover independently.
        restorePiRunStatus(existingSid, state, {
          signals: statusRevisionRef.current === signalRevision,
          asks: askStatusRevisionRef.current === askRevision,
        });
        return;
      }
      console.warn("[chat] 会话状态连续变化，保留实时事件状态");
    })().catch(error => { console.error("[chat] 恢复会话状态失败:", error); });
    return () => { cancelled = true; };
  }, [existingSid]);

  useEffect(() => {
    // Another window may announce its user bubble just after the SDK entry
    // arrives. Keep a small, short-lived buffer only for image reconciliation.
    const pendingImageEntries: Array<{ event: StreamEvent; receivedAt: number }> = [];
    let imageReceiptTimer: ReturnType<typeof setTimeout> | undefined;
    const applyUnclaimedImages = (event: StreamEvent): boolean => {
      if (!event.images?.length || event.sessionId !== sidRef.current) return false;
      const messages: ChatMessage[] = useChatStore.getState().messagesBySession[sidRef.current] || [];
      const exact = messages.find(message => message.role === "user" && message.entryId === event.entryId);
      const candidates = messages.filter(message => message.role === "user" && !message.entryId && !message.customType
        && !message.inputImages?.length && message.attaches?.some(attachment => attachment.kind === "image")
        && (event.timestamp === undefined || Math.abs(message.timestamp - event.timestamp) <= CLAIM_WINDOW_MS));
      const target = exact ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (!target) return false;
      useChatStore.getState().setInputImages(sidRef.current, target.id, event.images);
      return true;
    };
    const unsub = window.electronAPI.agent.onStream((event: StreamEvent) => {
      if (event.source === "worker") return;
      // 用户消息由主进程确认后广播给其它终端。发送它的 tab 已做乐观追加，按 sourceTabId 跳过；
      // 其它窗口/手机发来的消息在这里补入，保证同一会话多终端一致。
      if (event.type === "user_message" && event.sessionId === sidRef.current) {
        runStatusRevisionRef.current++;
        statusRevisionRef.current++;
        if (typeof event.details?.sourceTabId === "string" && event.details.sourceTabId === tabId) return;
        const messageId = typeof event.details?.messageId === "string" ? event.details.messageId : undefined;
        const existing = useChatStore.getState().messagesBySession[sidRef.current] || [];
        if (messageId && existing.some((message) => message.sourceMessageId === messageId)) return;
        const queued = event.details?.queuedDraft as Pick<ChatQueueDraft, "attaches" | "assetContext"> | undefined;
        const declared = Array.isArray(event.details?.attachments) ? event.details.attachments as AttachItem[] : undefined;
        const projected = queued || declared ? undefined : projectUserChatText(event.text ?? "");
        const timestamp = event.timestamp ?? Date.now();
        const id = useChatStore.getState().insertUserMsgAt(sidRef.current, {
          role: "user",
          text: projected?.text ?? stripSelectionContext(event.text ?? ""),
          attaches: queued?.attaches ?? declared ?? projected?.attaches,
          assetContext: queued?.assetContext ?? projected?.assetContext,
          imagesPathOnly: projected?.imagesPathOnly || undefined,
          timestamp,
          streaming: true,
          sourceMessageId: messageId,
        }, timestamp);
        if (queued) pendingUserBubbleRef.current.push({ id, ts: timestamp });
        for (let i = pendingImageEntries.length - 1; i >= 0; i--) {
          const item = pendingImageEntries[i]!;
          if (Date.now() - item.receivedAt > CLAIM_WINDOW_MS || applyUnclaimedImages(item.event)) pendingImageEntries.splice(i, 1);
        }
        latestAiIdRef.current = 0;
        busyRef.current = true;
        setBusy(true);
        useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.waitingForModel"));
        onActivity?.();
        return;
      }
      // 门卫读实时值（见 existingSidRef 声明处的说明），不看订阅时捕获的 existingSid
      if (!acceptStreamEvent({
        currentChatId: currentChatRef.current,
        ownSessionId: existingSidRef.current,
        eventRunId: event.runId,
        eventChatId: event.chatId,
        eventSessionId: event.sessionId,
      })) return;
      if (["turn_start", "turn_end", "compacting", "compaction_finished", "error"].includes(event.type)) {
        runStatusRevisionRef.current++;
        statusRevisionRef.current++;
      } else if (["waiting_user", "message_start", "message", "tool_progress", "tool_done", "retry_state"].includes(event.type)) statusRevisionRef.current++;
      if (event.type === "waiting_user" || event.type === "turn_end") applyPiRunStatus(sidRef.current, event, stoppedRef.current);
      if (event.type === "turn_end" && event.outcome) {
        const currentMessages = useChatStore.getState().messagesBySession[sidRef.current] ?? [];
        const tail = currentMessages.slice().reverse();
        const boundary = tail.findIndex(m => m.role === "user" && (!m.customType || m.details?.startsExecution === true));
        const latest = (boundary < 0 ? tail : tail.slice(0, boundary)).find(m => m.role === "ai");
        const startedAt = event.outcome === "cancelled" ? runningTurnPosition(currentMessages)?.startedAt : undefined;
        const turnDurationMs = startedAt !== undefined ? Math.max(0, (event.timestamp ?? Date.now()) - startedAt) : undefined;
        if (latest) useChatStore.getState().setMessageUsage(sidRef.current, latest.id, latest.usage, { turnOutcome: event.outcome, turnDurationMs });
      }
      // 打断后:只丢弃被打断回合的残留帧;通知(新注入)正常渲染,新回合(turn_start)开始 → 恢复渲染。
      // (原实现 return 丢弃一切——打断通知/总结回合全被吞,磁盘有而 UI 无)
      // 但打断后 1.5s 内到的 turn_start 是**被打断回合自己的残留**(SDK 在回合内每个工具批次/续跑
      // 都会 emit turn_start)——不能让它把界面打回 busy「等待模型响应」
      if (stoppedRef.current) {
        if (event.type === "turn_start") {
          if (abortedRunPendingRef.current || Date.now() - interruptAtRef.current < 1500) return;
          stoppedRef.current = false;
        } else if (event.type !== "custom_event" && event.type !== "queue_dropped" && event.type !== "entry_appended" && event.type !== "compaction_finished") {
          // queue_dropped 放行:打断就是丢弃的触发者(session.abort 里先 clearQueue 再 abort),
          // 这条事件紧跟打断到达——被门卫丢掉就等于「丢弃提示永远不出现」
          // entry_appended 放行:重新生成后的提问即使立即打断也已落盘，气泡必须认领新条目 id。
          return;
        }
      }
      if (!currentChatRef.current) {
        const cid = event.chatId || event.runId;
        if (cid) { currentChatRef.current = cid; setCurrentRunId(cid); }
      }
      if (event.type !== "waiting_user" && event.type !== "turn_end") applyPiRunStatus(sidRef.current, event);
      // Only an actual run boundary can start a run. Late content/tool/metadata
      // events may still render, but cannot resurrect a settled or cancelled run.
      if (event.type === "turn_start") setBusy(true);
      // 输出段块(assistant 消息)内容帧处理:无当前块 → 按消息对象创建时间戳插入新块,
      // 有当前块 → 全量替换内容(帧是累计全文快照)。块 piTs 固定于创建时刻,通知按
      // 各自 ts 插到块之间,UI 顺序 = jsonl 落盘顺序(不依赖广播到达顺序)
      const handleBlocks = (blocks: Array<{ type: string; text?: string; name?: string; id?: string; input?: Record<string, unknown>; content?: unknown; thinking?: string; phase?: "commentary" | "final_answer" }>, frameTs: number) => {
        const rawEntries = piBlocksToEntries(blocks);
        if (rawEntries.length === 0) return;
        const tail = rawEntries.at(-1);
        const activity = event.activity ?? (tail?.kind === "thinking" ? "thinking" : tail?.kind === "text" ? "text" : undefined);
        // 仅实际文本输出时结束「思考中」;thinking 流式帧保持「思考中」活跃——
        // 思考块还在增长说明 Mint 仍在思考,若信号曾被 tool 等路径 pop,这里恢复
        if (activity === "text") {
          if (busyRef.current) useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("pi.responding"));
        } else if (activity === "thinking" && busyRef.current) {
          useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.thinking"));
        } else if (activity === "tool" && busyRef.current) {
          useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.processing"));
        }
        const entries = mergeConsecutiveText(rawEntries);
        if (latestAiIdRef.current) {
          const previous = (useChatStore.getState().messagesBySession[sidRef.current] || []).find(m => m.id === latestAiIdRef.current);
          const previousEntries = previous?.role === "ai" && previous.streaming ? previous.entries ?? [] : [];
          latestAiIdRef.current = useChatStore.getState().replaceAiEntriesById(sidRef.current, latestAiIdRef.current,
            mergeAssistantSnapshot(previousEntries, entries), {
              piTs: frameTs, agentRole: event.agentRole, forwarded: event.forwarded, forwardedFrom: event.forwardedFrom,
            });
        } else {
          latestAiIdRef.current = useChatStore.getState().insertUserMsgAt(sidRef.current, {
            role: "ai" as const, entries, timestamp: Date.now(), streaming: true, piTs: frameTs,
            agentRole: event.agentRole, forwarded: event.forwarded, forwardedFrom: event.forwardedFrom,
          }, frameTs);
        }
        // 贴底跟随由 virtualizer anchorTo: "end" 原生处理(在底部时测量变化自动保持)
      };
      // Pi 新 assistant turn 开始 → 重置输出段块状态
      // (turn_start 不创建消息——磁盘上无空消息;首个内容帧才创建块)
      if (event.type === "turn_start") {
        manualCompactingRef.current = false;
        useStatusStore.getState().popSignal(sidRef.current, "outcome");
        // 重试退避等待结束(新一次尝试真跑起来了) → 清重试态:退避窗口已过,
        // 留着会让「正在重试 1/3（约 2 秒后）」挂到本次尝试结束(甚至重试成功后)
        useStatusStore.getState().popSignal(sidRef.current, "retry");
        // 回合开始 → 保持「等待模型响应」(同 id 更新)——turn_start 在 SDK 发起 API 请求前 emit,
        // 至首个响应块到达前状态栏语义 = 等待 API 返回;收到 thinking 块才转「正在思考」
        useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.waitingForModel"));
        latestAiIdRef.current = 0;
        steeringRef.current = false;
        // 不在此关闭压缩弹窗:turn_start 在回合内每个工具批次都会发,Mint 输出中触发弹窗会被
        // 下一批次秒关(一闪即逝)。关闭逻辑在 sendText(用户真实发起新消息)处
      }
      // message_start = 新输出段消息(磁盘逐条 assistant)开始:下个内容帧创建新块;
      // 非流式消息(message_start 携带完整内容)直接渲染
      if (event.type === "message_start") {
        latestAiIdRef.current = 0;
        if (Array.isArray(event.blocks) && event.blocks.length > 0) {
          handleBlocks(event.blocks, validMessageTimestamp(event.timestamp) ?? Date.now());
        }
      }
      // Pi SDK message_update/end:帧 = 当前输出段消息的累计全文快照(替换不拼接)。
      // 块 piTs = 消息对象创建时间戳 → 通知按 ts 插到块之间,UI 顺序 = jsonl 顺序
      if (event.type === "message" && Array.isArray(event.blocks)) {
        handleBlocks(event.blocks, validMessageTimestamp(event.timestamp) ?? Date.now());
        // 回合完整消息（message_end，partial=false）携带 usage → 挂到本回合 AI 消息
        if (!event.partial && latestAiIdRef.current) {
          useChatStore.getState().setMessageUsage(sidRef.current, latestAiIdRef.current, event.usage, { durationMs: event.durationMs, provider: event.provider, model: event.model, stopReason: event.stopReason });
        }
      }
      // entry_appended — 条目 id 回填(气泡 ↔ 会话条目 id 贯通):
      // 主进程在条目落盘后发出(SDK 不对普通 message 条目 emit entry_appended,见 event-bridge)。
      // assistant 气泡的 piTs 与落盘消息时间戳同源 → 精确匹配;
      // 本窗口发出去的 user 气泡时间戳是点击时刻(与落盘不等)→ 按发送队列认领(见 claimEntryBubble)。
      // 匹配不到就是正常降级(旧数据/其它终端发的消息/事件丢失):留空即可,由编辑入口置灰,
      // 不报错也不猜(猜错会让编辑撤回到错误的节点)
      if (event.type === "entry_appended" && event.entryId) {
        const store = useChatStore.getState();
        const msgs: ChatMessage[] = store.messagesBySession[sidRef.current] || [];
        const target = claimEntryBubble(msgs, event, pendingUserBubbleRef.current);
        if (target) {
          store.setMessageEntryId(sidRef.current, target.id, event.entryId, { persistedAt: validMessageTimestamp(event.persistedAt) });
          if (event.entryRole === "user") store.setInputImages(sidRef.current, target.id, event.images ?? []);
        }
        else {
          if (event.entryRole === "user" && event.images?.length && !applyUnclaimedImages(event)) {
            pendingImageEntries.push({ event, receivedAt: Date.now() });
            if (pendingImageEntries.length > 8) pendingImageEntries.shift();
            if (imageReceiptTimer) clearTimeout(imageReceiptTimer);
            imageReceiptTimer = setTimeout(() => { pendingImageEntries.length = 0; imageReceiptTimer = undefined; }, CLAIM_WINDOW_MS);
          }
          console.warn(`[chat] entry_appended 未认领到气泡(entry=${event.entryId} role=${event.entryRole} ts=${event.timestamp})——本窗口没发过这条消息(远端终端/旧数据)时属正常降级,该气泡入口置灰`);
        }
      }
      // tool progress — 状态栏工具信号;shell 计数由后台命令事件驱动(agent:shell-count),
      // 不再按工具事件累加(前台瞬时工具不计入 shell•N)
      if (event.type === "tool_progress" && event.toolName) {
        const label = displayToolAction(event.toolName, event.toolArgs);
        // 开始执行工具 → 思考信号结束(否则 tool pop 后回退显示「正在思考」);
        // 按 toolCallId 区分信号——连续工具互不干扰(前一个 tool_done 不误 pop 后一个)
        useStatusStore.getState().popSignal(sidRef.current, "request");
        useStatusStore.getState().pushSignal(sidRef.current, `tool:${event.toolCallId ?? "?"}`, label, undefined, { name: event.toolName, args: event.toolArgs });
        // 命令实时输出(bash 增量):按 toolCallId 累积成 tool_output 条目,展开区显示
        if (event.toolCallId && event.deltaText) {
          const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
          const target = msgs.find((m) => m.id === latestAiIdRef.current);
          if (target && target.role === "ai") {
            const idx = target.entries.findIndex((e: { kind: string; toolUseId?: string }) => e.kind === "tool_output" && e.toolUseId === event.toolCallId);
            const prev = idx >= 0 ? String((target.entries[idx] as { text?: string }).text ?? "") : "";
            // 超长输出只留尾部:避免巨型字符串拖慢渲染(完整输出仍在模型上下文与日志)
            const text = (prev + event.deltaText).slice(-MAX_LIVE_OUTPUT_CHARS);
            const entry = { kind: "tool_output" as const, toolUseId: event.toolCallId, text, timestamp: event.timestamp ?? Date.now(), source: "chat" as const };
            const merged = idx >= 0
              ? target.entries.map((e: { kind: string; toolUseId?: string }, i: number) => (i === idx ? entry : e))
              : [...target.entries, entry];
            useChatStore.getState().replaceAiEntriesById(sidRef.current, target.id, merged);
          }
        }
      }
      // tool done — 工具执行结束,pop 自己的工具信号;
      // 回合仍在 → 显示「正在处理」(中性等待态,消除状态栏空档;
      // 下一步 turn_start 转「等待模型响应」/ thinking 帧转「正在思考」/ 文本帧 pop)
      if (event.type === "tool_done") {
        useStatusStore.getState().popSignal(sidRef.current, `tool:${event.toolCallId ?? "?"}`);
        useStatusStore.getState().popSignalsByPrefix(sidRef.current, `tool:${event.toolCallId ?? "?"}/`);
        if (busyRef.current) useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.processing"));
      }
      if (event.type === "nested_tool" && event.parentToolCallId) {
        const signalId = `tool:${event.parentToolCallId}/${event.toolCallId ?? "?"}`;
        if (event.nestedPhase === "end") useStatusStore.getState().popSignal(sidRef.current, signalId);
        else if (event.toolName) useStatusStore.getState().pushSignal(sidRef.current, signalId, displayToolAction(event.toolName, event.toolArgs), undefined, { name: event.toolName, args: event.toolArgs });
        const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
        for (const msg of msgs) {
          if (msg.role !== "ai" || !msg.entries) continue;
          const entries = applyNestedToolEvent(msg.entries, event);
          if (entries.some((entry, i) => entry !== msg.entries[i])) useChatStore.getState().replaceAiEntriesById(sidRef.current, msg.id, entries);
        }
      }
      // tool_result — 工具执行结果(主进程 event-bridge 转发 toolResult 消息):
      // 按 toolCallId 追加 tool_result entry,渲染时关联到对应工具块显示结果
      if (event.type === "tool_result" && event.toolCallId) {
        const resultEntry = toolResultEntry(event, "chat");
        const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
        // A tool may finish after a steer or a session reload has reset latestAiIdRef.
        // Its call ID remains attached to the original assistant message in either case.
        const target = toolResultTarget(msgs, event.toolCallId, latestAiIdRef.current);
        if (target && target.role === "ai") {
          // 幂等:同 toolUseId 已存在则替换(防重复到达导致重复追加)
          const entries = target.entries ?? [];
          const existingIdx = entries.findIndex((e: { kind: string; toolUseId?: string }) => e.kind === "tool_result" && e.toolUseId === event.toolCallId);
          const merged = existingIdx >= 0
            ? entries.map((e: StreamEntry, i: number) => i === existingIdx && e.kind === "tool_result" ? mergeToolResultImages(e, resultEntry) : e)
            : [...entries, resultEntry];
          useChatStore.getState().replaceAiEntriesById(sidRef.current, target.id, merged);
        }
      }
      // compaction UI — compacting 事件 = SDK compaction_start = 压缩真实开始（显示蒙版）
      // 手动/自动统一在此显示：手动路径的 type=compact 只标记来源,不预显示
      if (event.type === "compacting") {
        useTabStore.getState().setSessionRunning(sidRef.current, true);
        busyRef.current = true; // 同步 busyRef(doCompact/steer 按它判断;压缩期间再点压缩应拦截)
        useStatusStore.getState().setCompacting(sidRef.current, true);
        useStatusStore.getState().pushSignal(sidRef.current, "compact",
          manualCompactingRef.current ? uiText("ui.ChatPanel.compactingSession") : uiText("ui.ChatPanel.contextNeedsCompactionCompacting"));
      }
      // compaction_finished = 压缩完成；压缩蒙版由 applyPiRunStatus 清理。
      // 手动压缩需恢复 busy，自动压缩仍属于正在执行的回合。
      if (event.type === "compaction_finished") {
        // Automatic compaction belongs to an active prompt; its end is not the end of that prompt.
        if (manualCompactingRef.current) setBusy(false);
        manualCompactingRef.current = false;
        // 压缩后 Pi 重发的帧是摘要内容 → 作为新输出段块处理
        latestAiIdRef.current = 0;
      }
      // error — 回合级错误(agent_error / stopReason=error):回合已结束 → 清 busy
      // (否则 SDK 错误回合 turn_start 设的 busy 残留,如打断抛 AbortError 后 Mint 无输出、按钮卡打断态);
      // 后续新回合 turn_start 会重新设 busy。插播错误信号 8s 后自动消失
      if (event.type === "error") {
        if (event.operation !== "compaction") setBusy(false);
        useStatusStore.getState().popSignal(sidRef.current, "request");
        // 清重试态:重试耗尽的最终失败会同时带来 error(错误卡)与 auto_retry_end(SDK 源码里
        // agent_end 先于 auto_retry_end),两条都清一遍,别让"正在重试"留在信号栈里等到下一回合冒出来
        useStatusStore.getState().popSignal(sidRef.current, "retry");
        // 清工具信号:打断时 bash 工具执行信号("sleep 90" 等)残留栈里,
        // 不清理则提示消失后回退显示残留的工具信号
        useStatusStore.getState().popSignalsByPrefix(sidRef.current, "tool:");
        // 打断(abort)是主动操作,按钮状态变化即反馈——不显示提示;
        // 真实错误(503/429/超时)归一化后停留 8s(状态栏);同时写入消息流持久卡片可重试
        // 主进程有的路径已把 AbortError 归一化为「已停止」；按分类结果判定，
        // 否则英文原文被改写后反而会出现一张「已停止」错误卡。
        const info = classifyApiError(event.message);
        if (info.code !== "stopped") {
          useStatusStore.getState().pushSignal(sidRef.current, "error", info.message, 8000);
          showFlowError(event.operation === "compaction" ? "system" : "round", info.message, { tone: info.tone, ...(info.hint ? { hint: info.hint } : {}), ...(event.operation !== "compaction" && info.kind ? { errorKind: info.kind } : {}) });
        }
      }
      // retry_state — SDK 自动重试(退避等待)的状态显示:
      // 重试期间**不出失败卡**(那不是最终失败),状态栏显「正在重试 N/M（约 X 秒后）」;
      //   start → 入栈重试信号(同一 id 反复 push 只换文本,不堆叠);
      //   end → 出栈:成功回「正在处理…」(回合仍在,后续 turn_start 会接上「等待模型响应」);
      //         重试耗尽失败时 agent_end 已出错误卡(带错误原文),此处只清态不重复出卡;
      //         被用户打断取消(Retry cancelled)只清态——打断是主动操作,不出卡
      if (event.type === "retry_state") {
        if (event.retryPhase === "start") {
          useStatusStore.getState().pushSignal(sidRef.current, "retry",
            retryStatusText(event.retryAttempt ?? 1, event.retryMaxAttempts ?? 1, event.retryDelayMs ?? 0));
        } else {
          useStatusStore.getState().popSignal(sidRef.current, "retry");
          if (event.retrySuccess && busyRef.current) {
            useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.processing"));
          }
        }
      }
      // queue_dropped — 打断丢弃未投递插话：此前只有主进程日志，用户看到气泡还在界面上，
      // 会以为那些话还在队列里等着投递（实际已丢）→ 在这里出可见提示，说清几条、内容是什么
      if (event.type === "queue_dropped") {
        const dropped = event.queueDropped ?? [];
        setDroppedQueue(dropped.length > 0 ? dropped : null);
        if (droppedQueueTimerRef.current) clearTimeout(droppedQueueTimerRef.current);
        if (dropped.length > 0) {
          droppedQueueTimerRef.current = setTimeout(() => setDroppedQueue(null), DROPPED_NOTICE_MS);
        }
      }
      // custom 系统消息(委派完成/后台 shell/流程指令)→ 独立即时显示:
      // triggerTurn: false 注入,立即落盘 + 立即事件(带 streaming 标记,
      // loadSession 时被磁盘版本替代,不重复)
      // compacted 带 text（摘要卡）走同一条插入路径：实时显示这一张，重开会话时由磁盘的 compaction
      // 条目重建（见主进程 session-service）——摘要卡不再注入进模型上下文，两处显示同一份摘要
      if ((event.type === "custom_event" || event.type === "compacted") && event.text) {
        // 幂等:多 tab 的 ChatPanel 同时挂载都处理此事件——同一条通知
        // (同 Pi 落盘时间戳 + 同文本)只插入一次,防重复渲染
        const sysTs = event.timestamp ?? Date.now();
        const msgs = useChatStore.getState().messagesBySession[sidRef.current] || [];
        const dup = msgs.some((m) => m.customType === event.customType && m.text === event.text && m.sysTs === sysTs);
        if (!dup) {
          // 通知不开回合:仅当没有进行中的回合(无输出块)时恢复 idle——
          // 回合内到达的通知(用户消息触发的回合)保持 busy 不打断
          // A notification may arrive while the model is waiting for its first byte.
          // It carries no run boundary and must not clear the active prompt.
          // 按 Pi 落盘时间戳有序插入:通知插到其时间点之后的第一条消息前,
          // 与 jsonl 落盘顺序一致(广播到达顺序 ≠ 落盘顺序,不能 append)
          useChatStore.getState().insertUserMsgAt(sidRef.current, {
            role: "user" as const, text: event.text, timestamp: Date.now(), streaming: true,
            customType: event.customType, details: event.details, sysTs,
          }, sysTs);
        }
        // 贴底跟随由 virtualizer anchorTo: "end" 原生处理
      }
      // context usage update
      if (event.type === "context_usage") {
        useStatusStore.getState().setCtxPct(sidRef.current, event.percentage || 0);
      }
    });
    const unsubExit = window.electronAPI.agent.onExit(({ runId }: { runId: string }) => {
      if (pendingSendRef.current?.awaitingChatId) {
        // 同一会话不同回合会复用 chatId；回包前的 exit 可能属于旧回合，不能据此取消待补发的停止。
        return;
      }
      if (!currentChatRef.current) {
        return;
      }
      if (runId !== currentChatRef.current) return;
      runStatusRevisionRef.current++;
      statusRevisionRef.current++;
      // 被打断的回合已退场 → 后续事件按新回合对待（防 stoppedRef 卡住把真正的
      // 后续回合全吞掉）；下面的 1.5s 过滤只管「不重复清理界面状态」
      abortedRunPendingRef.current = false;
      stoppedRef.current = false;
      if (pendingSendRef.current && !pendingSendRef.current.awaitingChatId) pendingSendRef.current = null;
      if (Date.now() - interruptAtRef.current < 1500) return;
      clearPiRunSignals(sidRef.current);
      latestAiIdRef.current = 0;
      busyRef.current = false; setBusy(false);
      useStatusStore.getState().popSignal(sidRef.current, "request");
      // 重试信号同样不能留给下一回合:回合异常收尾(如 launchPrompt 的兜底 error/exit)时
      // auto_retry_end 可能不再到达,残留文本会在下次 busy 时冒出来
      useStatusStore.getState().popSignal(sidRef.current, "retry");
      useStatusStore.getState().popSignal(sidRef.current, "dialog");
      useStatusStore.getState().popSignalsByPrefix(sidRef.current, "tool:");
      onActivity?.();
      if (rearmAfterExitRef.current) { rearmAfterExitRef.current = false; ctxThresholdFiredRef.current = 0; }
      // 回合中点了压缩 → 回合已结束（空闲），现在执行待压压缩
      const pend = pendingCompactRef.current;
      if (pend) {
        pendingCompactRef.current = null;
        useStatusStore.getState().pushSignal(sidRef.current, "compact", uiText("ui.ChatPanel.turnFinishedCompactingContext"));
        window.electronAPI.agent.compact(pend.sessionId, pend.instructions || undefined).catch(error => handleCompactFailure(pend.sessionId, pend.operationId, error));
      }
    });
    let sandboxStatusRevision = 0;
    let sandboxSubscribed = true;
    const applySandboxStatus = (data: Parameters<Parameters<typeof window.electronAPI.agent.onSandboxPreparation>[0]>[0]) => {
      const result = acceptSandboxPreparation(sandboxSessionStatusRef.current, data, sidRef.current, tabId, pendingFirstTurnRef.current);
      if (!result.accepted) return;
      sandboxStatusRevision++;
      sandboxSessionStatusRef.current = result.current;
      if (data.state === "preparing" || data.state === "stopping") {
        useStatusStore.getState().pushSignal(sidRef.current, "sandbox-session", uiText(data.state === "preparing" ? "ui.ChatPanel.preparingSandbox" : "ui.ChatPanel.finishingSandbox"));
      } else {
        useStatusStore.getState().popSignal(sidRef.current, "sandbox-session");
        if (data.state === "failed") useStatusStore.getState().pushSignal(sidRef.current, "error", uiText("ui.ChatPanel.sandboxPreparationFailed", { v0: data.error ?? "" }), 8000);
      }
    };
    const unsubSandbox = window.electronAPI.agent.onSandboxPreparation?.(applySandboxStatus) ?? (() => {});
    if (existingSid && window.electronAPI.agent.getSandboxPreparation) {
      const revision = sandboxStatusRevision;
      void window.electronAPI.agent.getSandboxPreparation(existingSid).then(snapshot => {
        if (!sandboxSubscribed || sandboxStatusRevision !== revision || sidRef.current !== existingSid || !snapshot) return;
        if (snapshot.state === "preparing" || snapshot.state === "stopping") {
          applySandboxStatus({ ...snapshot, sessionId: existingSid, state: "preparing" });
          if (snapshot.state === "stopping") applySandboxStatus({ ...snapshot, sessionId: existingSid });
        }
      }).catch(() => {});
    }
    const unsubSid = window.electronAPI.agent.onChatSession(({ sessionId: realSid, chatId: eventChatId }) => {
      if (currentChatRef.current && eventChatId !== currentChatRef.current) return;
      if (!currentChatRef.current && (!existingSid || realSid !== existingSid)) return;
      if (sidRef.current && sidRef.current !== realSid) {
        // Migrate messages from temp ID to real session ID, then evict temp
        const tempMsgs = useChatStore.getState().messagesBySession[sidRef.current];
        if (tempMsgs) {
          useChatStore.getState().loadSession(realSid, tempMsgs);
          useChatStore.getState().evictSession(sidRef.current);
        }
        // 便签跟随迁移（临时 sid → 真实 sid）；须在 sidRef.current 更新前调用
        usePinStore.getState().migrateSession(sidRef.current, realSid);
        // 状态信号跟随临时 sid 迁移：清掉旧 key，真实 key 先恢复等待模型，后续实时事件再精确更新。
        useStatusStore.getState().reset(sidRef.current);
        // 清掉临时 sid 的 busy 标记(发送时按 temp 设置),再挂到真实 sid
        useTabStore.getState().setSessionRunning(sidRef.current, false);
        setSid(realSid);
        sidRef.current = realSid;
        useTabStore.getState().setSessionRunning(realSid, true);
        useStatusStore.getState().pushSignal(realSid, "request", uiText("ui.ChatPanel.waitingForModel"));
        if (sandboxSessionStatusRef.current?.sessionId === realSid) {
          useStatusStore.getState().pushSignal(realSid, "sandbox-session", uiText(sandboxSessionStatusRef.current.state === "preparing" ? "ui.ChatPanel.preparingSandbox" : "ui.ChatPanel.finishingSandbox"));
        }
        // 会话切换重置阈值防重标记(组件实例复用,不重置会残留上个会话的 threshold → 新会话不弹窗)
        ctxThresholdFiredRef.current = 0;
        // 新会话创建前的等级选择(sid 为空时写不进缓存)→ 现在补写持久化
        if (pendingThinkingLevelRef.current) {
          window.electronAPI.sessionCache.write(realSid, { thinkingLevel: pendingThinkingLevelRef.current }).catch(() => {});
          pendingThinkingLevelRef.current = null;
        }
        // 权限模式同样补写真实 sid（临时 sid 阶段切换只进了 state/临时缓存，主进程 canUseTool
        // 按真实 sid 读——不补写则重启后恢复不到、会话内切换也读不到）
        if (window.electronAPI.platform !== "win32") window.electronAPI.sessionCache.write(realSid, { permissionMode: permissionModeRef.current }).catch(() => {});
        // 会话级模型补写（同类缺口）：首条消息前选的模型只写进了 __new_xxx 临时 key，
        // 不补写则重启恢复会话时缓存读不到 → 回落全局默认模型，会话级模型绑定丢失
        if (chatModelRef.current) {
          window.electronAPI.sessionCache.write(realSid, { model: chatModelRef.current }).catch(() => {});
        }
        // 新会话重新跟随全局默认思考等级:"手动切过不再跟随"只限本会话生命周期,
        // 否则长驻 tab 实例一旦手动改过,设置里更新全局默认永远不生效。
        // 会话创建前的选择(manualThinkingSidRef=null)属本会话,不覆盖。
        if (userChangedThinkingRef.current && manualThinkingSidRef.current !== null && manualThinkingSidRef.current !== realSid) {
          userChangedThinkingRef.current = false;
          const g = useSettingsStore.getState().chatThinkingLevel;
          if (g) applyLevel(g);
        }
        onSessionCreated?.(realSid);
      } else if (!sidRef.current) {
        sidRef.current = realSid;
        setSid(realSid);
        useTabStore.getState().setSessionRunning(realSid, true);
        if (pendingThinkingLevelRef.current) {
          window.electronAPI.sessionCache.write(realSid, { thinkingLevel: pendingThinkingLevelRef.current }).catch(() => {});
          pendingThinkingLevelRef.current = null;
        }
        // 补写权限模式与会话级模型（与分支 1 对齐，防 sidRef 为空路径的同类缺口）
        if (window.electronAPI.platform !== "win32") window.electronAPI.sessionCache.write(realSid, { permissionMode: permissionModeRef.current }).catch(() => {});
        if (chatModelRef.current) {
          window.electronAPI.sessionCache.write(realSid, { model: chatModelRef.current }).catch(() => {});
        }
        if (userChangedThinkingRef.current && manualThinkingSidRef.current !== null && manualThinkingSidRef.current !== realSid) {
          userChangedThinkingRef.current = false;
          const g2 = useSettingsStore.getState().chatThinkingLevel;
          if (g2) applyLevel(g2);
        }
        onSessionCreated?.(realSid);
      }
      // 首条消息会话已建立 → 关闭首轮窗口（ask 广播按真实 sid 过滤即可，见订阅处）
      pendingFirstTurnRef.current = false;
    });
    // 主进程侧模型切换（skill frontmatter model 字段触发）→ 会话级显示跟随；
    // 只更新本会话 chatModel（触发既有 effect 写 session-cache 持久化），不动全局默认模型
    const unsubModel = window.electronAPI.agent.onModelChanged(({ sessionId: modelSid, model }) => {
      if (sidRef.current && sidRef.current !== modelSid) return;
      if (!sidRef.current && existingSid && modelSid !== existingSid) return;
      if (model) { chatModelRef.current = model; setChatModel((prev) => (model !== prev ? model : prev)); }
    });
    // 主进程回传实际生效的思考等级（切模型后 SDK 会按模型能力推导/clamp）→
    // 界面按真实值显示，避免"下拉显示最高、实际 off"
    const unsubLevel = window.electronAPI.agent.onThinkingLevelChanged(({ sessionId: lvlSid, level, available }) => {
      if (sidRef.current && sidRef.current !== lvlSid) return;
      if (!sidRef.current && existingSid && lvlSid !== existingSid) return;
      if (!level) return;
      if (available && available.length > 0) setThinkingLevels(available);
      thinkingLevelRef.current = level;
      setThinkingLevel((prev) => (prev === level ? prev : level));
    });
    const unsubPermission = window.electronAPI.agent.onPermissionModeChanged(({ sessionId: permissionSid, mode }) => {
      if (sidRef.current && sidRef.current !== permissionSid) return;
      if (!sidRef.current && existingSid && permissionSid !== existingSid) return;
      if (window.electronAPI.platform === "win32") {
        sessionPermissionOwnedRef.current = true;
        permissionModeRef.current = mode;
      }
      setPermissionMode(mode);
    });
    // Manual compaction lifecycle — filter by chatId
    const unsubCtxSum = window.electronAPI.agent.onContextSummarizing(({ chatId: ctxChatId, type }: { chatId: string; type?: string }) => {
      if (!currentChatRef.current) return;
      if (ctxChatId !== currentChatRef.current) return;
      if (type === "done") {
        // 压缩结束兜底:清除压缩蒙版(compacted 可能因中止不广播),
        // 并恢复 busy(压缩置位后此处兜底清——防 compacted 未达时残留)
        useStatusStore.getState().setCompacting(sidRef.current, false);
        useStatusStore.getState().popSignal(sidRef.current, "compact");
        useTabStore.getState().setSessionRunning(sidRef.current, false);
        busyRef.current = false;
        manualCompactingRef.current = false;
        // 压缩完成 = 新周期,重置阈值防重标记——不依赖 pct<55 兜底
        // (压缩失败/跳过/弹窗关闭等残留都会导致 ref 卡在 threshold,75% 后不再弹窗)
        ctxThresholdFiredRef.current = 0;
        return;
      }
      if (type === "compact") {
        // 手动压缩:仅标记手动来源(compacting 事件据此区分文案);
        // 不预显示蒙版——显示跟随 SDK compaction_start(compacting 事件),
        // SDK 未真正开始压缩(如 abort 挂起)则不显示,避免误导用户
        manualCompactingRef.current = true;
        return;
      }
    });
    const unsubCtxUsage = window.electronAPI.agent.onContextUsage(({ chatId: ctxChatId, percentage, maxTokens }) => {
      if (!currentChatRef.current) return;
      if (ctxChatId !== currentChatRef.current) return;
      // percentage: null = 压缩后尚无新回复(显示"—");undefined = 仅更新窗口,百分比保持原值
      const pct = percentage === undefined ? undefined : percentage === null ? null : Math.round(percentage);
      // maxTokens = 当前模型的上下文窗口(改模型参数后随之变化,hover 显示)
      useStatusStore.getState().setCtxPct(sidRef.current, pct, maxTokens ?? undefined);
      if (sidRef.current && !sidRef.current.startsWith("__new_")) {
        window.electronAPI.sessionCache.write(sidRef.current, { contextUsage: pct }).catch(() => {});
      }
      // 主动压缩：使用率达到设置阈值就弹窗询问（不直接压缩——用户可跳过或带命令压缩）。
      // 回合中(busy)不弹——SDK 压缩需会话空闲,输出中点击会导致 abort 后压缩竞态失败;
      // 回合结束的强制上报(成功/错误路径)会再次触发此判断,届时空闲自然弹窗
      const threshold = useSettingsStore.getState().contextThreshold || 75;
      const sid = sidRef.current;
      const st = useStatusStore.getState().bySession[sid];
      const runningNow = useTabStore.getState().runningSessions.has(sid);
      if (
        pct != null &&
        pct >= threshold &&
        !runningNow &&
        !st?.compacting &&
        ctxThresholdFiredRef.current !== threshold &&
        currentChatRef.current
      ) {
        ctxThresholdFiredRef.current = threshold;
        console.log(`[ChatPanel] ctx ${pct}% ≥ ${threshold}% → 弹窗询问压缩`);
        setCompactDialog({ source: "auto", threshold });
      }
      // 使用率显著回落（压缩完成）后允许再次触发
      if (pct != null && pct < threshold - 20) ctxThresholdFiredRef.current = 0;
    });
    return () => { if (imageReceiptTimer) clearTimeout(imageReceiptTimer); sandboxSubscribed = false; unsub(); unsubExit(); unsubSid(); unsubSandbox(); unsubModel(); unsubLevel(); unsubPermission(); unsubCtxSum(); unsubCtxUsage(); if (sidRef.current) useTabStore.getState().setSessionRunning(sidRef.current, false); useStatusStore.getState().reset(sidRef.current); };
  }, []);

  // Compacting timeout — 120s safety net:压缩状态异常(summarization 调用挂起)时恢复界面。
  // 只恢复显示,不中断 SDK 压缩(压缩可能仍在后台,完成后 compacted 事件会清状态)
  useEffect(() => {
    if (!compacting) return;
    const timer = setTimeout(() => {
      useStatusStore.getState().setCompacting(sidRef.current, false);
      useStatusStore.getState().popSignal(sidRef.current, "compact");
      const msg = uiText("ui.ChatPanel.compactionStatusWasInconsistentTheInterfaceHas");
      useStatusStore.getState().pushSignal(sidRef.current, "error", msg, 8000);
      showFlowError("system", msg);
      console.error("[ChatPanel] compaction timed out after 120s");
    }, 120_000);
    return () => clearTimeout(timer);
  }, [compacting]);

  // 忙碌态兜底（O3）：busy 为真时每 5s 问一次主进程「这个会话还在占着吗」，连续 2 次报空闲才清
  //（≈10s 宽限，见 chat-utils.stepBusyProbe）。为什么需要它：界面 busy 全靠事件推演，丢一条
  // turn_end / agent_end 就卡在忙碌态（历史多次），而事件是没法补发的——只能拿主进程的登记去对账。
  // 清理动作与打断路径一致（busyRef + store + 回合信号）；**只清忙碌态这一项**，
  // abortedRunPendingRef/stoppedRef 等状态机字段各有主人，不在兜底职责内。
  // 临时 __new_* 会话不探测：主进程查不到这个 id（真实 id 在 SDK 侧生成），探测恒为空闲，
  // 查两次就会把「新会话首条消息正在跑」误清。退出条件是三个：非 busy（依赖变化即清理）、
  // 组件卸载、会话切换（sid 变化 → 依赖变化 → 清理重开，计数从头数）。
  useEffect(() => {
    if (!busy || sid.startsWith("__new_")) return;
    let consecutiveIdle = 0;
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => { stopped = true; if (timer !== null) clearInterval(timer); };
    // sdkIdle 只用于排查、不参与判定：主进程报忙而 SDK 报空闲的**持续**错配，是「本进程回合登记未清」
    // 那类的签名——本兜底清不了它（判定只看 busy），但至少让它在日志里看得见，而不是无声卡住。
    let mismatchStreak = 0;
    let mismatchLogged = false;
    const probe = async () => {
      let state: { busy: boolean; sdkIdle: boolean };
      try {
        state = await window.electronAPI.agent.busyState(sid);
      } catch (e) {
        // 查询失败不推进计数：IPC 异常不该被当成「主进程说空闲」
        console.error("[ChatPanel] 忙碌态兜底查询失败:", e);
        return;
      }
      if (stopped) return;
      const step = stepBusyProbe(consecutiveIdle, state.busy);
      consecutiveIdle = step.consecutiveIdle;
      // 同一个「连续 2 次」口径：单次错配可能只是状态切换的瞬间（主进程先登记、SDK 后置运行标志）
      mismatchStreak = state.busy && state.sdkIdle ? mismatchStreak + 1 : 0;
      if (!mismatchLogged && mismatchStreak >= BUSY_PROBE_CLEAR_STREAK) {
        mismatchLogged = true;
        console.warn(`[chat] 忙碌态错配：主进程报忙、SDK 报空闲（连续 ${mismatchStreak} 次探测）session=${sid}——回合登记未清那类，本兜底不清它（判定只看 busy），留日志供排查`);
      }
      if (!step.clear) return;
      // 清完立刻停：不等 busy 变假后依赖触发的清理，避免 "清理还没渲染、定时器又探一次" 重复记账
      stop();
      console.warn(`[chat] 忙碌态兜底触发：主进程连续 ${BUSY_PROBE_CLEAR_STREAK} 次报会话空闲，已清理界面忙碌态（session=${sid} sdkIdle=${state.sdkIdle}）——若频繁出现，说明有事件在丢失`);
      busyRef.current = false;
      setBusy(false);
      clearPiRunSignals(sid);
    };
    timer = setInterval(() => { void probe(); }, BUSY_PROBE_INTERVAL_MS);
    return stop;
  }, [busy, sid]);

  // 打开会话（0 → N 条）贴底：virtualizer.scrollToIndex 官方 API——
  // scrollState 在测量变化时持续校正对齐直到稳定(库原生处理估算→实测,正规手段)。
  // 流式跟随由 anchorTo: "end" 自动处理(在底部时内容增长保持贴底),不再手动贴底。
  // 依赖 scrollEl:首次渲染时 scrollEl 为 null,scrollToIndex 会 no-op(找不到滚动元素),
  // 等 attachScrollRef 绑定后(state 更新触发重渲染)再贴
  const prevMsgCountRef = useRef(0);
  useEffect(() => {
    if (messages.length > 0 && prevMsgCountRef.current === 0 && scrollEl) {
      // 打开会话:先滚到估算底,后续测量推进由上方 totalSize effect 自动贴底跟进
      // (每次 totalSize 变化都贴,测量多久都最终精确——不再等收敛/多点贴底)
      // A source-message jump may already have positioned this newly opened tab.
      if (pendingJumpRef.current === null && autoScrollRef.current)
        virtualizer.scrollToIndex(messages.length - 1, { align: "end" });
      prevMsgCountRef.current = messages.length;
    }
    // scrollEl 未就绪时不更新 prevMsgCountRef——等就绪后 effect 重跑再贴底
  }, [messages, virtualizer, scrollEl]);

  // ── Session cache ────────────────────────────────
  useEffect(() => {
    // 切换会话：两个标记都重置——恢复完成前不写缓存（防未就绪值覆盖）、也不跟随全局
    permissionHydratedRef.current = false;
    sessionPermissionOwnedRef.current = false;
    sessionModelOwnedRef.current = !existingSid;
    sessionThinkingOwnedRef.current = !existingSid;
    if (!existingSid) { permissionHydratedRef.current = true; sessionHydrationRef.current = Promise.resolve(); return; }
    const hydration = window.electronAPI.sessionCache.read(existingSid).then((cache) => {
      if (cache) {
        // 恢复权限模式（旧四档值 auto/plan/acceptEdits/bypassPermissions 归一化为两档，
        // 避免开关拿到未知值显示异常——主进程 normalizeMode 同样映射）
        if (cache.permissionMode) {
          sessionPermissionOwnedRef.current = true;
          const m = cache.permissionMode;
          setPermissionMode(
            m === "full" || m === "bypassPermissions" ? "full"
              : m === "readonly" || m === "restricted" || m === "sandbox" ? "readonly"
                : "standard",
          );
        }
        if (cache.model) {
          chatModelRef.current = cache.model;
          setChatModel(cache.model);
        }
        // 缓存里记过模型 = 用户在本会话显式选过，允许覆盖 transcript 恢复出来的值
        if (cache.model) sessionModelOwnedRef.current = true;
        if (cache.contextUsage !== null && cache.contextUsage > 0) pendingCtxRef.current = cache.contextUsage; // 暂存,消息加载完成后再应用
        // 会话的模型绑定在活跃会话上热切应用；供应商不再按会话区分（恒为全局 current，2026-10-29）
        if (cache.model) {
          window.electronAPI.agent.setModel(existingSid, cache.model).catch(() => {});
        }
        // 恢复本会话持久化的思考等级:标为"已选过",全局设置不再覆盖;并按模型能力自适应显示
        if (cache.thinkingLevel) {
          sessionThinkingOwnedRef.current = true;
          userChangedThinkingRef.current = true;
          desiredThinkingRef.current = cache.thinkingLevel;
          applyLevel(cache.thinkingLevel);
        }
      }
    }).catch(() => {}).finally(() => { permissionHydratedRef.current = true; });
    sessionHydrationRef.current = hydration;
    // 打开会话即同步「该模型支持的思考等级 + 当前生效等级」——广播只在切模型/发消息时触发,
    // 只靠广播的话刚打开会话、还没发消息前下拉仍是完整 7 档
    window.electronAPI.agent.getThinkingLevels(existingSid).then((info) => {
      if (!info) return;
      if (info.available && info.available.length > 0) setThinkingLevels(info.available);
      if (info.level) setThinkingLevel((prev) => (prev === info.level ? prev : info.level!));
    }).catch(() => {});
  }, [existingSid]);

  useEffect(() => {
    permissionModeRef.current = permissionMode;
    if (window.electronAPI.platform === "win32") return;
    // 恢复完成前不写：否则未就绪的初始值会把磁盘上的会话级权限覆盖掉（见 permissionHydratedRef）
    if (!permissionHydratedRef.current) return;
    // 仅真实会话 id 才写缓存：新会话在发首条消息前的 sid 是 __new_xxx 临时 id，
    // 写入临时 key 主进程读不到（真实 id 由 onChatSession 回绑时补写，见下）
    if (sidRef.current && !sidRef.current.startsWith("__new_")) {
      window.electronAPI.sessionCache.write(sidRef.current, { permissionMode }).catch(() => {});
    }
  }, [permissionMode]);

  // 全局默认权限模式异步到达后，若本会话没有自己的持久化值则跟随（新建会话场景：
  // 首帧的 globalPermissionMode 可能还是 store 默认 standard，真实值到达后同步一次）
  useEffect(() => {
    if (!permissionHydratedRef.current) return;
    if (sessionPermissionOwnedRef.current) return;
    if (!globalPermissionMode) return;
    setPermissionMode(globalPermissionMode);
  }, [globalPermissionMode, existingSid]);

  useSandboxDraftPrewarm({ active: active && !deferSandboxPrewarm, projectPath, tabId, permissionMode, existingSid, sidRef, permissionModeRef, pendingFirstTurnRef, sessionHydrationRef, sandboxDraftTokenRef, permissionChangePendingRef });

  // 按当前模型同步「支持的思考等级」——不依赖会话是否创建(会话要等首条消息才存在),
  // 所以直接按模型 ID 查:新建会话、恢复会话、下拉切模型三种场景都能立即收敛档位列表
  const supportModelId = chatModel || storeModel;
  useEffect(() => {
    if (!supportModelId) return;
    let cancelled = false;
    window.electronAPI.agent.getModelThinkingSupport(supportModelId).then((levels) => {
      if (cancelled) return;
      const supported = levels && levels.length > 0 ? levels : null;
      setThinkingLevels(supported);
      if (!supported) return;
      // 关键：不只收敛选项，选中值也要自适应——否则全局设了模型不支持的档位时，
      // 下拉找不到对应中文名会直接显示英文原名（如 "minimal"）
      // 显式传入 supported：ref 此时还是旧值，传了才能保证页面加载时就完成自适应
      applyLevel(desiredThinkingRef.current ?? thinkingLevelRef.current, supported);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [supportModelId, applyLevel]);

  useEffect(() => {
    if (existingSid && (!permissionHydratedRef.current || !sessionModelOwnedRef.current)) return;
    if (sidRef.current && !sidRef.current.startsWith("__new_") && chatModel) {
      // 只持久化会话级模型：供应商恒为全局 current（2026-10-29），不再随会话记录
      window.electronAPI.sessionCache.write(sidRef.current, { model: chatModel }).catch(() => {});
    }
  }, [chatModel]);

  // ── Send ───────────────────────────────────────────

  const optimizePrompt = useCallback(async (prompt: string, signal: AbortSignal): Promise<string> => {
    const sid = sidRef.current;
    await sessionHydrationRef.current;
    await modelChangePendingRef.current;
    signal.throwIfAborted();
    if (sidRef.current !== sid) return "";

    const agent = window.electronAPI.agent;
    const requestId = crypto.randomUUID();
    const cancel = () => { void agent.cancelPromptOptimization(requestId).catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await agent.optimizePrompt({
        requestId, prompt,
        model: chatModelRef.current || useSettingsStore.getState().model || undefined,
        thinkingLevel: thinkingLevelRef.current,
      });
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }, []);

  /** 主进程确认无产出撤回后，把页面同步到该分支；新消息已开始时不覆盖它的乐观气泡。 */
  const applyStopRewind = useCallback(async (
    result: { rewound: boolean; stopTimedOut?: boolean },
    sourceMsgId: number | undefined,
    stoppedSid: string,
    stopVersion: number,
  ) => {
    if (sidRef.current !== stoppedSid) return;
    if (result.stopTimedOut) {
      useStatusStore.getState().popSignal(stoppedSid, "stopping");
      busyRef.current = true;
      setBusy(true);
      useStatusStore.getState().pushSignal(stoppedSid, "error", uiText("ui.ChatPanel.stoppingIsNotCompleteThisSessionIs"), 10000);
      return;
    }
    if (useStatusStore.getState().bySession[stoppedSid]?.signals.some(signal => signal.id === "stopping")) {
      applyPiRunStatus(stoppedSid, { type: "turn_end", outcome: "cancelled" });
    }
    if (!result.rewound) return;
    const store = useChatStore.getState();
    if ((store.msgIdBySession[stoppedSid] ?? 0) > stopVersion) return;
    if (sourceMsgId != null) {
      store.truncateFrom(stoppedSid, sourceMsgId);
      pendingUserBubbleRef.current = pendingUserBubbleRef.current.filter((item) => item.id < sourceMsgId);
      return;
    }
    // 本窗口没有发送气泡（例如恢复运行中的会话后按停止）：从磁盘读取真实分支。
    try {
      const history = await mapChatHistory(await window.electronAPI.conv.messages(stoppedSid, projectPath || getWorkspaceDir()));
      if (sidRef.current !== stoppedSid || (useChatStore.getState().msgIdBySession[stoppedSid] ?? 0) > stopVersion) return;
      useChatStore.getState().evictSession(stoppedSid);
      useChatStore.getState().loadSession(stoppedSid, history);
    } catch (e) {
      console.error("[chat] 打断撤回后重载页面失败:", e);
    }
  }, [projectPath]);

  const sendText = useCallback(async (text: string, opts?: { skipAppend?: boolean; sourceMsgId?: number; afterRewind?: boolean; forceNewTurn?: boolean; omitImages?: boolean; queueWhenBusy?: boolean; standalone?:boolean; onSubmitting?:()=>void }) => {
    // 上一次发送尚未拿到 chatId（或正补发停止）时先排队；回包后按实时 busyRef 决定插话/新回合。
    // 直接 return 会吞掉用户刚发的消息。
    const initialSid = sidRef.current;
    // Preserve send order while resolving a saved file or page selection.
    if (referencePreparation.current) await referencePreparation.current;
    const previousPending = pendingSendRef.current;
    if (previousPending?.awaitingChatId) await previousPending.ready;
    // The host orders existing-session sends against the permission commit. Only a
    // draft needs the renderer's choice saved before sending its first message.
    if (!resolveSendSessionId(existingSid, previousPending?.resolvedSessionId, sidRef.current)) {
      while (permissionChangePendingRef.current) await permissionChangePendingRef.current;
    }
    if (modelChangePendingRef.current) await modelChangePendingRef.current;
    if (sidRef.current !== initialSid && sidRef.current !== previousPending?.resolvedSessionId) return;
    const sendSessionId = resolveSendSessionId(existingSid, previousPending?.resolvedSessionId, sidRef.current);
    // 错误卡片重试(sourceMsgId):原文与附件以失败消息气泡为准——此时输入框可能已清空/改写,
    // 重发必须还原当时的附件(图片 dataUrl 等)
    let retryMsg: ChatMessage | null = null;
    if (opts?.sourceMsgId != null) {
      const stored = useChatStore.getState().messagesBySession[sidRef.current] || [];
      retryMsg = stored.find((m) => m.id === opts.sourceMsgId && m.role === "user") || null;
      if (!retryMsg) {
        // 气泡已被会话切换/裁剪移除；不能误用当前输入框的内容与附件。
        useStatusStore.getState().pushSignal(sidRef.current, "error", uiText("ui.ChatPanel.theOriginalPromptChangedReopenThisSession"), 8000);
        return;
      }
    }
    const msg = (retryMsg ? (retryMsg.text ?? "") : text).trim();
    const activeAttaches = opts?.standalone ? [] : retryMsg ? (retryMsg.attaches ?? []) : attachesRef.current;
    if (!msg && activeAttaches.length === 0) return;
    // 用户发新消息 → 关闭压缩询问(继续对话 = 弹窗作废;选项 1/4 会 abort 新回合,不能误打断)。
    // 关闭动作放发送入口而非 turn_start——turn_start 回合内每工具批次都发,会误关 Mint 输出中
    // 刚弹出的自动压缩弹窗(一闪即逝)
    if (!opts?.queueWhenBusy) {
      setCompactDialog(null);
      cancelChatAsks(sidRef.current);
    }
    // learn 已改为模型自主入库（无审阅卡片），发新消息不再需要取消挂起
    // 重入保护:新会话首条消息在途(onChatSession 绑定真实 sid 前)时再发送 → 丢弃。
    // 否则会再建第二个会话、首回合回复丢失;已有会话时走下方 steer 插话分支,不受影响
    if (busyRef.current && !sendSessionId) return;

    // 只有成功编码的图片才作为图像传给模型；其余图片保留路径并明确提示模型按需读取。
    // SVG 的 image/svg+xml 不符合当前图像编码格式，不能只显示路径标签却漏掉读取提示。
    const { images, imageCount } = encodeAttachedImages(activeAttaches, opts?.omitImages);
    const hasPathOnlyImage = imageCount > images.length && activeAttaches.some(item => item.kind === "image" && item.path);

    // Build agent message with numbered markers
    const parts: string[] = [];
    activeAttaches.forEach((a, i) => {
      if (!a.path) return;
      const tag = a.kind === "image" ? "Image" : "File";
      parts.push(`[${tag} #${i + 1}: ${a.path}]`);
    });
    if (activeAttaches.some(attachment => isPastedTextPath(attachment.path))) parts.push(PASTED_TEXT_NOTE);
    if (hasPathOnlyImage) {
      parts.push(images.length === 0 ? IMAGE_PATH_ONLY_NOTE : IMAGE_PARTIAL_PATH_NOTE);
    }
    if (msg) parts.push(msg);
    const selection = assets?.selection;
    const selected = selection?.target;
    const placement = selection?.at;
    let selectedContext = retryMsg?.assetContext;
    let queuedReference: Selection | undefined;
    let referenceRevision: number | undefined;
    if (!opts?.standalone && !retryMsg && active && assets && selection && assets.session === sendSessionId && selected && assets.takeSelection(selection)) {
      queuedReference = selection;
      referenceRevision = assets.selectionRevision();
      function trackReference(lookup: Promise<unknown>) {
        const barrier = lookup.then(() => {});
        referencePreparation.current = barrier;
        return () => {
          if (referencePreparation.current === barrier) referencePreparation.current = null;
        };
      }
      if (!placement) {
        if ("path" in selected) selectedContext = selectionContext(selected);
        else {
          const lookup = window.electronAPI.assets.referencePath(assets.root, selected).catch(() => null);
          const done = trackReference(lookup);
          const file = await lookup;
          done();
          if (sidRef.current !== initialSid && sidRef.current !== sendSessionId) return;
          if (file) selectedContext = selectionContext({ path: file });
          else toast(uiText("assets.unavailable"));
        }
      }
      else if (placement.sessionId === sendSessionId) {
        const visible = useChatStore.getState().messagesBySession[sidRef.current]
          ?.some(m => m.entryId === placement.entryId && !m.outOfContext);
        if (visible && selection.modelContent !== undefined) {
          selectedContext = selectionContext(selected, selection.modelContent);
        } else if (visible) {
          const lookup = window.electronAPI.assets.pageContext(assets.root, selected, placement).catch(() => null);
          const done = trackReference(lookup);
          const state = await lookup;
          done();
          if (sidRef.current !== initialSid && sidRef.current !== sendSessionId) return;
          selectedContext = selectionContext(selected,state);
        }
      }
    }
    if (selectedContext) parts.push(selectedContext);
    const agentText = parts.join("\n");

    if (opts?.queueWhenBusy) {
      if (sendSessionId && busyRef.current) {
        try {
          opts.onSubmitting?.();
          const accepted = await window.electronAPI.agent.queueMessage(sendSessionId, {
            text, prompt: agentText, attaches: activeAttaches,
            images: images.length ? images : undefined, assetContext: selectedContext, reference: queuedReference,
          });
          if (accepted) {
            await clearSentPasteDrafts(activeAttaches, sendSessionId);
            setAttaches(current => current.filter(file => !activeAttaches.includes(file)));
            return true;
          }
        } catch {
          if (queuedReference) assets?.select(queuedReference, { expectedRevision: referenceRevision });
          toast(uiText("ui.ChatInput.queueSendFailed"));
          return false;
        }
      }
      setCompactDialog(null);
      cancelChatAsks(sidRef.current);
    }

    const ts = Date.now();
    // 编辑重发/错误重试(skipAppend):气泡已存在,不再 append 新气泡
    let sentMsgId: number | null = null;
    if (!opts?.skipAppend) {
      sentMsgId = useChatStore.getState().appendUserMsg(sidRef.current, { role: "user", text: msg || undefined, assetContext:selectedContext, attaches: [...activeAttaches], timestamp: ts });
    } else if (retryMsg) {
      sentMsgId = retryMsg.id;
    }
    // 入队 + 清旧 id:复用的气泡(编辑重发/错误重试)身上可能挂着**上一条**条目的 id——
    // 那条条目随重发已失效(被撤回、或重发后不在当前分支上),留着会让第二次编辑撤到旧节点而报
    // 「目标消息不在当前对话分支上」。清空后气泡回到「未认领」,本次新条目落盘后重新认领它
    // (见 chat-utils.claimEntryBubble)。
    if (sentMsgId != null) {
      if (opts?.skipAppend) useChatStore.getState().setMessageEntryId(sidRef.current, sentMsgId, undefined, { resendAt: ts });
      pendingUserBubbleRef.current.push({ id: sentMsgId, ts });
    }
    // 首条消息:输入卡片从居中平滑下移到底部(FLIP)
    if (!messages.length && !sendSessionId) {
      startCardLeave();
    }
    // 新用户消息 → 重置输出段块状态(steer 插话不触发 turn_start 时兜底)
    latestAiIdRef.current = 0;
    if (!opts?.skipAppend && !opts?.standalone) {
      setAttaches([]);
    }
    // 复用旧提问气泡（编辑、重新生成、错误重试）也是真实的新发送：解除上轮停止门卫、
    // 更新会话活动时间并滚到新回答位置，随后走同一套 busy/状态栏/流式事件流程。
    onActivity?.();
    stoppedRef.current = false; autoScrollRef.current = true; scrollToBottom(true);

    if (sentMsgId != null && imageCount > 0) {
      useChatStore.getState().setImagesPathOnly(sidRef.current, sentMsgId, hasPathOnlyImage && images.length === 0);
    }
    // Clear a reused bubble until the persisted, SDK-normalized image blocks arrive.
    if (sentMsgId != null) useChatStore.getState().setInputImages(sidRef.current, sentMsgId, []);

    // Mint 输出期间发送消息 → steer 插话，不需新建会话
    if (sendSessionId && shouldSteerSend({ forceNewTurn: opts?.afterRewind || opts?.forceNewTurn || opts?.queueWhenBusy, busy: busyRef.current, chatId: currentChatRef.current, existingSession: true })) {
      steeringRef.current = true;
      try {
        await window.electronAPI.agent.steer(sendSessionId, agentText, images.length > 0 ? images : undefined, tabId);
        await clearSentPasteDrafts(activeAttaches, sendSessionId);
      } catch { /* steer 失败不影响 UI */ }
      return;
    }

    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
    const pendingSend: NonNullable<typeof pendingSendRef.current> = {
      preservePromptOnStop: opts?.skipAppend === true,
      sourceMsgId: sentMsgId ?? undefined,
      stopRequested: false,
      abortIssued: false,
      awaitingChatId: true,
      ready,
      resolveReady,
    };
    pendingSendRef.current = pendingSend;
    if (!useStatusStore.getState().bySession[sidRef.current]?.compacting) useStatusStore.getState().popSignal(sidRef.current, "compact");
    pendingCompactRef.current = null;
    compactOperationRef.current++;
    runStatusRevisionRef.current++;
    statusRevisionRef.current++;
    if (!busyRef.current) applyPiRunStatus(sidRef.current, { type: "turn_start" });
    busyRef.current = true; setBusy(true); useStatusStore.getState().pushSignal(sidRef.current, "request", uiText("ui.ChatPanel.waitingForModel"));
    // 新会话首条消息窗口开启：onChatSession 回绑真实 sid 后关闭（见订阅处）
    if (!sendSessionId) pendingFirstTurnRef.current = true;

    try {
      currentChatRef.current = null;
      const effectivePath = projectPath || getWorkspaceDir();
      // Cache ownership decides whether values may override the transcript. Wait for that small
      // local read so a very fast first send cannot race hydration and discard an explicit choice.
      await sessionHydrationRef.current;
      await memoryHydration.current;
      const collaborationModeIds = sendSessionId ? undefined : await collaboration.getIds();
      const overrides = sessionOverrides({
        existingSession: !!sendSessionId,
        modelOwned: sessionModelOwnedRef.current,
        thinkingOwned: sessionThinkingOwnedRef.current,
        model: chatModelRef.current || undefined,
        thinkingLevel: thinkingLevelRef.current,
      });
      const mode = window.electronAPI.platform === "win32" ? permissionModeRef.current : permissionMode;
      opts?.onSubmitting?.();
      const result = await window.electronAPI.agent.sendMessage(effectivePath, agentText, { sessionId: sendSessionId, permissionMode: mode ?? "standard", collaborationModeIds, memoryMode: memoryModeRef.current, images: images.length > 0 ? images : undefined, thinkingLevel: overrides.thinkingLevel, model: overrides.model, tabId });
      await clearSentPasteDrafts(activeAttaches, result.sessionId);
      pendingSend.resolvedSessionId = result.sessionId;
      setCurrentRunId(result.chatId); currentChatRef.current = result.chatId;
      if (needsDeferredStop(pendingSend)) {
        pendingSend.abortIssued = true;
        void window.electronAPI.agent.abort(result.chatId, { clearQueue: true, rewind: !pendingSend.preservePromptOnStop })
          .then((result) => applyStopRewind(result, pendingSend.sourceMsgId, pendingSend.stopSid ?? sidRef.current, pendingSend.stopVersion ?? 0))
          .catch((e) => { console.error("[chat] 延迟打断失败:", e); })
          .finally(() => {
            pendingSend.awaitingChatId = false;
            pendingSend.resolveReady();
            if (pendingSendRef.current !== pendingSend) return;
            pendingSendRef.current = null;
            abortedRunPendingRef.current = false;
            stoppedRef.current = false;
          });
      } else {
        pendingSend.awaitingChatId = false;
        pendingSend.resolveReady();
      }
      return true;
    } catch {
      pendingSend.awaitingChatId = false;
      pendingSend.resolveReady();
      if (pendingSendRef.current === pendingSend) pendingSendRef.current = null;
      abortedRunPendingRef.current = false;
      collaboration.cancelCreation();
      pendingFirstTurnRef.current = false; busyRef.current = false; setBusy(false); currentChatRef.current = null;
      const errText = uiText("ui.ChatPanel.sendFailedCheckYourConnectionAndTry");
      useStatusStore.getState().pushSignal(sidRef.current, "error", errText, 8000);
      // 同步写入消息流持久错误卡片(锚定刚追加/重试的用户消息,可点重试重新发送)。
      // afterRewind（编辑重发 / 重新生成）：撤回已经生效——这条（新）消息还没进上下文，重试就是把它发进去；
      // 不说这一句的话用户只看到「发送失败」，不知道上下文已经被截断了
      if (sentMsgId != null) showFlowError("send", errText, { sourceMsgId: sentMsgId, anchorMsgId: sentMsgId, tone: "warn", ...(opts?.afterRewind ? { hint: uiText("ui.ChatPanel.thisMessageHasLeftTheContextSelect"), afterRewind: true } : {}) });
    }
  }, [active, assets?.session, assets?.selection, busy, attaches, projectPath, permissionMode, collaboration.getIds, collaboration.cancelCreation, tabId, applyStopRewind, clearSentPasteDrafts]);

  const initialPromptSent = useRef(false);
  useEffect(() => {
    if (!active || !initialPrompt || existingSid || initialPromptSent.current || (projectId && !projectPath)) return;
    initialPromptSent.current = true;
    onInitialPromptConsumed?.();
    void sendText(initialPrompt);
  }, [active, initialPrompt, existingSid, onInitialPromptConsumed, projectId, projectPath, sendText]);

  const handleQueuedMessage = useCallback(async (id: string, action: ChatQueueAction) => {
    const sessionId = sidRef.current;
    const result = await window.electronAPI.agent.actOnChatQueue(sessionId, id, action);
    if (result === true && action === "guide") {
      setCompactDialog(null);
      cancelChatAsks(sessionId);
    }
    return result;
  }, []);

  // ── 消息流错误卡片操作(3.5) ──────────────────────────
  const handleDismissError = useCallback((card: FlowErrorCard) => {
    useChatStore.getState().dismissFlowError(sidRef.current, card.id);
  }, []);
  // 重试 = 重发卡片锚定的用户消息(原文本+附件;skipAppend 不新增气泡);
  // 卡片先移除——重发若再次失败,showFlowError 会重新落一张卡
  const handleRetryError = useCallback((card: FlowErrorCard) => {
    useChatStore.getState().dismissFlowError(sidRef.current, card.id);
    if (card.sourceMsgId == null) return;
    sendText("", { skipAppend: true, sourceMsgId: card.sourceMsgId, forceNewTurn: true, afterRewind: card.afterRewind });
  }, [sendText]);

  const handleRecoverImages = useCallback(async (card: FlowErrorCard) => {
    const source = (useChatStore.getState().messagesBySession[sidRef.current] || []).find((msg) => msg.id === card.sourceMsgId && msg.role === "user");
    if (!source?.entryId) {
      showFlowError("system", uiText("ui.ChatPanel.couldNotLocateTheFailedPromptReopen"), { anchorMsgId: card.anchorMsgId });
      return;
    }
    try {
      const result = await window.electronAPI.agent.imageRetryCandidates(sidRef.current, source.entryId, projectPath || getWorkspaceDir());
      if (!result.ok) throw new Error(result.error || uiText("ui.ChatPanel.couldNotReadHistoricalImages"));
      const currentImageCount = (source.attaches ?? []).filter((attachment: AttachItem) => attachment.kind === "image").length;
      if (!result.candidates?.length && currentImageCount === 0) {
        showFlowError("system", uiText("ui.ChatPanel.noHistoricalImagesToCleanUpReduce"), { anchorMsgId: card.anchorMsgId });
        return;
      }
      setImageRecovery({ mode: "retry", card, candidates: result.candidates ?? [], currentImageCount });
    } catch (error) {
      showFlowError("system", error instanceof Error ? error.message : uiText("ui.ChatPanel.couldNotReadHistoricalImages"), { anchorMsgId: card.anchorMsgId });
    }
  }, [projectPath, showFlowError]);

  const reloadAfterImageMutationFailure = useCallback(async (message: string): Promise<null> => {
    const activeSid = sidRef.current;
    try {
      const history = await mapChatHistory(await window.electronAPI.conv.messages(activeSid, projectPath || getWorkspaceDir()));
      if (sidRef.current === activeSid && history.length > 0) {
        useChatStore.getState().evictSession(activeSid);
        useChatStore.getState().loadSession(activeSid, history);
      }
    } catch (error) {
      console.error("[chat] 图片整理失败后重新加载会话也失败:", error);
    }
    setImageRecovery(null);
    useStatusStore.getState().pushSignal(activeSid, "error", uiText("ui.ChatPanel.reopenThisSessionBeforeSendingAgain", { v0: appMessage(message) }), 10000);
    return null;
  }, [projectPath]);

  const confirmImageRecovery = useCallback(async (entryIds: string[], omitCurrentImages: boolean): Promise<string | null> => {
    const recovery = imageRecovery;
    if (!recovery) return uiText("ui.ChatPanel.imageCleanupDialogClosed");
    if (recovery.mode === "manage") {
      const result = await window.electronAPI.agent.removeContextImages(sidRef.current, entryIds, projectPath || getWorkspaceDir());
      if (!result.ok) return result.reloadRequired ? reloadAfterImageMutationFailure(result.error || uiText("ui.ChatPanel.cleanupFailed")) : result.error || uiText("ui.ChatPanel.cleanupFailedTryAgain");
      useChatStore.getState().markImagesStripped(sidRef.current, entryIds);
      setContextImageBytes((previous) => Math.max(0, previous - (result.removedBytes ?? 0)));
      setImageRecovery(null);
      return null;
    }
    const source = (useChatStore.getState().messagesBySession[sidRef.current] || []).find((msg) => msg.id === recovery.card.sourceMsgId && msg.role === "user");
    if (!source?.entryId) return uiText("ui.ChatPanel.theFailedPromptChangedReopenThisSession");
    const result = await window.electronAPI.agent.prepareImageRetry(sidRef.current, source.entryId, entryIds, omitCurrentImages, projectPath || getWorkspaceDir());
    if (!result.ok) return result.reloadRequired ? reloadAfterImageMutationFailure(result.error || uiText("ui.ChatPanel.cleanupFailed")) : result.error || uiText("ui.ChatPanel.cleanupFailedTryAgain");
    useChatStore.getState().markImagesStripped(sidRef.current, entryIds);
    useChatStore.getState().truncateAfter(sidRef.current, source.id);
    useChatStore.getState().dismissFlowError(sidRef.current, recovery.card.id);
    setImageRecovery(null);
    void sendText("", { skipAppend: true, sourceMsgId: source.id, forceNewTurn: true, afterRewind: true, omitImages: omitCurrentImages });
    return null;
  }, [imageRecovery, projectPath, reloadAfterImageMutationFailure, sendText]);

  useEffect(() => {
    if (sid.startsWith("__new_") || busy || sessionLoading) return;
    let cancelled = false;
    void window.electronAPI.agent.contextImageStats(sid, projectPath || getWorkspaceDir()).then((result) => {
      if (!cancelled && result.ok) {
        setContextImageBytes(result.encodedBytes ?? 0);
        setContextImageWarnAt(result.maxRequestBytes ? Math.min(32 * 1024 * 1024, result.maxRequestBytes * 0.75) : 32 * 1024 * 1024);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [sid, busy, sessionLoading, messages.length, projectPath]);

  const manageContextImages = useCallback(async () => {
    const result = await window.electronAPI.agent.contextImageStats(sidRef.current, projectPath || getWorkspaceDir());
    if (!result.ok || !result.candidates?.length) return;
    setImageRecovery({ mode: "manage", candidates: result.candidates });
  }, [projectPath]);

  const hasMessages = messages.length > 0;

  // ── 用户消息编辑重发(任意一条 user 气泡 → 级联撤回后重发) ──────────────
  // 铅笔常驻在每条 user 气泡下(用户已确认);可用性判据见 chat-utils.editUnavailableReason
  // (回合进行中 / 该气泡没认领到条目 id)——不可用时置灰并把原因放进 title
  // 编辑态状态(提升到 ChatPanel:嵌套 UserBubble 无 hooks,避免重挂载丢状态)
  const [editingMsg, setEditingMsg] = useState<{ id: number; draft: string } | null>(null);
  const startEdit = useCallback((msg: ChatMessage) => {
    setEditingMsg({ id: msg.id, draft: msg.text ?? "" });
  }, []);
  const cancelEdit = useCallback(() => setEditingMsg(null), []);
  /** 气泡级动作失败的统一出口（撤回链路与「移出/恢复上下文」共用）：状态栏提示 + 锚在操作位置的错误
   *  卡片，hint 说明「这一步没生效」的后果——四个动作都是「改上下文失败」，失败可见性完全同构。 */
  const reportMsgActionFailure = useCallback((msg: ChatMessage, action: MsgAction, detail: string) => {
    console.error(`[chat] ${action}失败：session=${sidRef.current} entry=${msg.entryId ?? "?"} ${detail}`);
    const errText = detail ? uiText("ui.ChatPanel.failed", { v0: appMessage(action), v1: appMessage(detail) }) : uiText("ui.ChatPanel.failedTryAgain", { v0: appMessage(action) });
    useStatusStore.getState().pushSignal(sidRef.current, "error", errText, 8000);
    showFlowError("system", errText, { anchorMsgId: msg.id, hint: MSG_ACTION_HINTS[action] });
  }, [showFlowError]);
  /**
   * 调 main 侧撤回（编辑 / 重新生成共用）：失败（返回 ok:false 或 IPC 抛错）走同一条可见提示并返回 null。
   *
   * IPC 这一层必须 try/catch——它抛错以前是静默 unhandled rejection（编辑框已关、无任何提示，
   * 用户只看到「点了发送没反应」）。
   */
  const rewindNode = useCallback(async (
    entryId: string,
    msg: ChatMessage,
    action: "修改" | "重新生成",
    target?: "prompt",
  ): Promise<{ promptEntryId?: string } | null> => {
    let res: { ok: boolean; error?: string; promptEntryId?: string };
    try {
      res = await window.electronAPI.agent.rewindToNode(sidRef.current, entryId, target, projectPath || getWorkspaceDir());
    } catch (e) {
      reportMsgActionFailure(msg, action, e instanceof Error ? e.message : String(e));
      return null;
    }
    if (!res.ok) {
      reportMsgActionFailure(msg, action, res.error ?? "");
      return null;
    }
    return res;
  }, [reportMsgActionFailure, projectPath]);
  /**
   * 单条消息移出 / 恢复模型上下文（轻档，消息右键菜单入口）。
   *
   * 与「修改」的差别（菜单文案点明）：轻档只把这一条从模型视野里拿掉，**不重来它之后的对话**——
   * main 侧只追加一条 context_edit（不截断分支、不裁剪本地列表），所以不弹确认框；而「修改」是级联撤回。
   * 两者都常驻同一个右键菜单，靠 contextEditAction 决定给哪个入口（没条目 id / 已被撤回掉就不给）。
   *
   * 失败可见（同撤回链路，不静默）：状态栏提示 + 锚在这条消息下方的错误卡片；IPC 抛错也走同一条。
   * 成功后只改这一个气泡的标记：摘掉→打「已退出上下文」（可恢复），恢复→清掉这组标记。
   */
  const setEntryInContext = useCallback(async (msg: ChatMessage, inContext: boolean) => {
    const entryId = msg.entryId;
    if (!entryId) return; // 没条目 id 时菜单根本不出入口（见 contextEditAction），兜底
    const action: MsgAction = inContext ? "恢复进上下文" : "移出上下文";
    let res: { ok: boolean; error?: string };
    try {
      res = await window.electronAPI.agent.setEntryInContext(sidRef.current, entryId, inContext, projectPath || getWorkspaceDir());
    } catch (e) {
      reportMsgActionFailure(msg, action, e instanceof Error ? e.message : String(e));
      return;
    }
    if (!res.ok) {
      reportMsgActionFailure(msg, action, res.error ?? "");
      return;
    }
    const store = useChatStore.getState();
    if (inContext) store.restoreIntoContext(sidRef.current, msg.id);
    else store.markDroppedFromContext(sidRef.current, msg.id);
  }, [reportMsgActionFailure, projectPath]);
  /**
   * 编辑重发:**级联撤回 → 本地替换气泡文本 → 用新文本重发**。
   *
   * 撤回目标是这条消息**自身**的条目 id——SDK 对 user 目标会把 leaf 落到它的父节点,于是这条消息
   * 及其之后的全部内容都退出上下文。不提供「只改这一条、后面留着」的行为(那是单条移出上下文的轻量档)。
   * 因此它之后还有内容时先确认(判据见 chat-utils.needsEditConfirm)。
   *
   * 顺序:撤回落点用的是**清空前**的条目 id,所以必须「先撤回、后 sendText」——sendText 复用气泡时
   * 会清掉旧 id 并重新入队(见 sendText 内注释),先发就会拿不到撤回目标。
   * 撤回失败:提示且**不发**新文本(否则旧版仍在上下文里、新版又发出去,两版并存);
   * 本地气泡文本也不动——就地改成新文本会让人以为已经生效。
   * 确认框取消:草稿放回编辑态(编辑框重新打开),不静默丢掉用户刚写的字。
   * 注意:原文未修改也照常发送(不改字重发 = 重新触发回复,不静默吞)。
   */
  const handleEditSubmit = useCallback(async (msg: ChatMessage, newText: string) => {
    const entryId = msg.entryId;
    if (!entryId) return; // 入口已置灰,兜底
    setEditingMsg(null);
    const stored = useChatStore.getState().messagesBySession[sidRef.current] || [];
    if (needsEditConfirm(stored, msg.id)) {
      const ok = await confirmDialog({
        title: uiText("ui.ChatPanel.resendThisMessage"),
        message: uiText("ui.ChatPanel.laterResponsesSystemCardsAndDelegatedResults"),
        confirmText: uiText("ui.ChatPanel.resend"),
      });
      // 取消 = 什么都没发生（包括刚才关掉的编辑框）：草稿放回去，用户接着改
      if (!ok) { setEditingMsg({ id: msg.id, draft: newText }); return; }
    }
    const res = await rewindNode(entryId, msg, "修改");
    if (!res) return;
    // 磁盘分支已经截断：同步裁掉页面上的后续旧气泡，仅保留将复用重发的提问。
    useChatStore.getState().truncateAfter(sidRef.current, msg.id);
    // 本地替换该气泡文本(不新增气泡;未修改时文本不变,无副作用)
    useChatStore.getState().updateUserMsgText(sidRef.current, msg.id, newText);
    // 委托 sendText 重发:传 sourceMsgId → 走「复用气泡」路径(跳过 append + 清旧条目 id + 重新入队),
    // 本次新条目落盘后回填新 id。不传则这条消息认领不到新条目(气泡带着已失效的旧 id,
    // 第二次编辑直接报「不在当前分支」)。sendText 有 sourceMsgId 时以 store 里的气泡文本为准,
    // 所以上一步的本地替换必须先做。
    sendText(newText, { skipAppend: true, sourceMsgId: msg.id, afterRewind: true });
  }, [sendText, rewindNode]);

  // ── 重新生成某条回答（撤回它的提问 → 用原文重发） ───────────────
  /**
   * 重新生成：先撤回这条回答**所属的提问**（沿 parentId 向上找的第一条 user 条目），再用原文重发。
   * 会话树只有 main 侧有，所以定位由 main 完成（rewindToNode 的 target:"prompt"），返回 promptEntryId。
   *
   * 语义与编辑同为级联：提问及其之后的全部内容退出上下文（这条回答本身也被新回答替掉）。
   * 因此回答之后还有内容时先确认（判据同编辑），它就是最后一条时无需确认。
   * 顺序同编辑：**先撤回、成功后才发送**——撤回失败就不发（否则新旧两版答案并存），只给可见提示。
   *
   * 重发复用那条提问的气泡（skipAppend + sourceMsgId）：气泡里就是原文与附件，不必再读一次会话
   * 记录；sendText 的复用路径会清掉气泡上已失效的旧条目 id，本次新条目落盘后重新认领（见 chat-utils）。
   * 本窗口找不到那条提问的气泡（提问来自手机/其他窗口，或它没认领到条目 id）时不重发：拿不到原件
   * 就重发等于猜——附件会丢、暂存在输入框里的附件会被错带，只给可见提示。
   */
  const handleRegenerate = useCallback(async (msg: ChatMessage) => {
    const entryId = msg.entryId;
    if (!entryId) return; // 入口已置灰,兜底
    const stored = useChatStore.getState().messagesBySession[sidRef.current] || [];
    if (needsEditConfirm(stored, msg.id)) {
      const ok = await confirmDialog({
        title: uiText("ui.ChatPanel.regenerateThisResponse"),
        message: uiText("ui.ChatPanel.laterResponsesSystemCardsAndDelegatedResults2"),
        confirmText: uiText("ui.ChatBubbleActions.regenerate"),
      });
      if (!ok) return;
    }
    // 撤回成功后提问本身也不在上下文里了，所以才能用「原文重发」——撤回前发就是两版并存
    const res = await rewindNode(entryId, msg, "重新生成", "prompt");
    if (!res) return;
    const promptBubble = stored.find((m) => m.role === "user" && m.entryId != null && m.entryId === res.promptEntryId);
    if (!promptBubble) {
      console.error(`[chat] 重新生成未重发：本窗口没有这条提问的气泡（session=${sidRef.current} prompt=${res.promptEntryId ?? "?"}）`);
      // 撤回已经落盘，不能继续展示已退出分支的旧回答。此分支没有可复用的提问气泡，
      // 因而不存在发送队列/条目认领竞态；直接从磁盘重建页面与当前分支同步。
      const rewindSid = sidRef.current;
      try {
        const history = await mapChatHistory(await window.electronAPI.conv.messages(rewindSid, projectPath || getWorkspaceDir()));
        if (sidRef.current === rewindSid) {
          useChatStore.getState().evictSession(rewindSid);
          useChatStore.getState().loadSession(rewindSid, history);
        }
      } catch (e) {
        console.error("[chat] 撤回后重载会话历史失败:", e);
        if (sidRef.current === rewindSid) useChatStore.getState().evictSession(rewindSid);
      }
      if (sidRef.current !== rewindSid) return;
      const errText = uiText("ui.ChatPanel.couldNotResendThePrompt");
      useStatusStore.getState().pushSignal(sidRef.current, "error", errText, 8000);
      showFlowError("system", errText, { hint: uiText("ui.ChatPanel.thisWindowHasNoRecordOfThat") });
      return;
    }
    // 与磁盘撤回后的当前分支同步；旧回答立即从页面消失，重发进入普通发送状态机。
    useChatStore.getState().truncateAfter(sidRef.current, promptBubble.id);
    // 文本与附件以那条提问气泡为准（sendText 有 sourceMsgId 时以此为准，同编辑路径；附件只在这里能保住）
    sendText(promptBubble.text ?? "", { skipAppend: true, sourceMsgId: promptBubble.id, afterRewind: true });
  }, [sendText, rewindNode, projectPath, showFlowError]);

  // ── Render user bubble ─────────────────────────────

  const userBubble = useCallback((msg: ChatMessage, actions: UserBubbleActionProps) => {
    const isEditingThis = editingMsg?.id === msg.id;
    return (
      <UserBubble
        msg={msg}
        editDisabledReason={rewindUnavailableReason(msg, busy, "修改")}
        editing={isEditingThis}
        draft={isEditingThis ? editingMsg!.draft : undefined}
        onStartEdit={() => startEdit(msg)}
        onDraftChange={(v) => setEditingMsg((cur) => (cur ? { ...cur, draft: v } : cur))}
        onCommit={() => { const d = editingMsg?.draft.trim(); if (d) void handleEditSubmit(msg, d); }}
        onCancel={cancelEdit}
        onViewImage={openSentImage}
        actions={actions}
      />
    );
  }, [busy, editingMsg, startEdit, cancelEdit, handleEditSubmit, openSentImage]);



  const [ctxMenu, setCtxMenu] = useState<ContextMenuData | null>(null);
  const closeMenu = useCallback(() => setCtxMenu(null), []);
  // 钉住重复提示（2 秒自动消失）
  const [pinToast, setPinToast] = useState<string | null>(null);
  const showPinToast = useCallback((text: string) => {
    setPinToast(text);
    setTimeout(() => setPinToast(null), 2000);
  }, []);

  const handlePin = useCallback((text:string,entryId?:string,excerpt?:string)=>{
    if(!entryId)return;
    void window.electronAPI.pin.reply(sid,projectPath||getWorkspaceDir(),entryId,text,excerpt)
      .then(({alreadyPinned})=>{if(alreadyPinned)showPinToast(uiText("ui.ChatPanel.thisContentIsAlreadyPinned"));})
      .catch(e=>showPinToast(String(e?.message||e)));
  },[sid,projectPath,showPinToast]);

  // 消息右键菜单：有选区时复制/钉住选区（markdown 还原），无选区时复制/钉住全文
  const handleMsgContextMenu = useCallback((msg: ChatMessage, e: React.MouseEvent) => {
    // Only actual content opens a menu. Process rows retain context controls; text actions belong to conclusions.
    if (!(e.target as HTMLElement).closest(".msg-bubble-user, .msg-conclusion, .msg-process-stack")) return;
    const textActions = !msg.customType && !!(e.target as HTMLElement).closest(".msg-bubble-user, .msg-conclusion");
    e.preventDefault();
    const container = e.currentTarget as HTMLElement;
    const sel = window.getSelection();
    const hasSel = !!sel && !sel.isCollapsed && !!sel.toString().trim();
    const textContainer = (e.target as HTMLElement).closest(".msg-conclusion, .msg-bubble-user") ?? container;
    const selInMsg = hasSel && sel.rangeCount > 0 && textContainer.contains(sel.getRangeAt(0).commonAncestorContainer);
    const selText = selInMsg ? sel!.toString() : "";
    const copyText = getMsgCopyText(msg);
    // 选区快照：菜单打开期间用户可能改变选区（如 Ctrl+A），钉住用快照而非重读 live Selection
    const pinRange = selInMsg ? sel.getRangeAt(0).cloneRange() : null;

    const items: ContextMenuItem[] = textActions ? [
      { label: uiText("common.copy"), onClick: () => { navigator.clipboard.writeText(selInMsg ? selText : copyText).catch((err: unknown) => console.error("[copy]", err)); } },
      { label: uiText("ui.ChatPanel.selectAll"), onClick: () => {
        const bubbleEl = container.querySelector(".msg-bubble-agent, .msg-bubble-user");
        if (!bubbleEl) return;
        const range = document.createRange();
        range.selectNodeContents(bubbleEl);
        const s = window.getSelection();
        s?.removeAllRanges();
        s?.addRange(range);
      } },
      ...(msg.role === "ai" && msg.entryId ? [{ label: uiText("ui.ChatPanel.pin"), onClick: () => {
        handlePin(copyText,msg.entryId,pinRange ? blocksToMarkdown(selectionToBlocks(pinRange)) : undefined);
        if(pinRange)window.getSelection()?.removeAllRanges();
      } }] : []),
    ] : [];
    // 轻档入口（与「修改」的级联重推同级不同档）：只把这一条从模型视野里拿掉，它之后的对话照旧——
    // 文案必须点明这条差别，否则与铅笔的「修改」看着是一件事而实际差很多（那个会把后面的对话全部重来）。
    // 已摘掉的给「恢复」：再追加一条带原内容的编辑（见 main 的 setEntryInContext），等于撤销。
    // 两者都不弹确认框：虽然会落盘（重开会话仍生效），但随时可恢复，不构成不可逆操作。
    const ctxAction = contextEditAction(msg);
    if (ctxAction === "drop") {
      items.push({ label: uiText("ui.ChatPanel.removeFromContextKeepLaterConversation"), onClick: () => { void setEntryInContext(msg, false); } });
    } else if (ctxAction === "restore") {
      items.push({ label: uiText("ui.ChatPanel.restoreToContext"), onClick: () => { void setEntryInContext(msg, true); } });
    }
    if (msg.imageStripped && msg.entryId && !msg.outOfContext) {
      items.push({ label: uiText("ui.ChatPanel.restoreOriginalImageToContext"), onClick: () => { void setEntryInContext(msg, true); } });
    }
    if (items.length) setCtxMenu({ x: e.clientX, y: e.clientY, items });
  }, [setEntryInContext,handlePin]);

  // 输入卡片(空态与非空态共用同一实例,仅外层容器不同)——包裹层做 FLIP 位移测量
  const inputWrapRef = useRef<HTMLDivElement>(null);
  const renderChatInput = (
    <div ref={inputWrapRef}>
      {collaboration.showPicker && <div className="mx-[var(--chat-content-inset)] mb-2 flex items-center gap-2">
        <CollaborationModePicker modes={conversationConfig?.modes ?? []} selected={collaboration.ids}
          active={active}
          disabled={!conversationConfig || !collaboration.ready || !collaboration.editable} onChange={ids => { void collaboration.change(ids); }} />
      </div>}
      {/* 执行步骤条（Mint 执行追踪，用户只读）——todo_write 广播实时更新 */}
      <TodoStrip sessionId={sidRef.current} />
      {/* 打断丢弃插话的提示——紧贴输入卡：「我刚发出去那条到底发没发出去」与输入动作同一视线区域 */}
      <DroppedSteerNotice dropped={droppedQueue} />
      {contextImageBytes + pendingImageBytes >= contextImageWarnAt && !busy && !imageWarnDismissed && (
        <div className="mx-[var(--chat-content-inset)] mb-2 px-3 py-2 rounded-[var(--radius-lg)] border border-warning-border bg-surface-elevated text-xs text-text-secondary flex items-center justify-between gap-3">
          <span>
            {uiText("ui.ChatPanel.largeImagePayload")}{contextImageBytes > 0 ? uiText("ui.ChatPanel.aboutMbInHistory", { v0: (contextImageBytes / (1024 * 1024)).toFixed(1) }) : ""}{pendingImageBytes > 0 ? uiText("ui.ChatPanel.aboutMbOfNewlyEncodedImages", { v0: (pendingImageBytes / (1024 * 1024)).toFixed(1) }) : ""}{uiText("ui.ChatPanel.newImagesWillBeResizedButThe")}</span>
          <span className="flex shrink-0 items-center gap-2">
            {contextImageBytes > 0 && <button type="button" className="text-text-primary underline cursor-pointer" onClick={() => { void manageContextImages(); }}>{uiText("ui.ChatPanel.cleanUpHistoricalImages")}</button>}
            {/* 手动关闭：这是常驻提示，用户看过一次就该能收起（本会话内不再出现） */}
            <button type="button" onClick={() => setImageWarnDismissed(true)} title={uiText("common.close")} aria-label={uiText("common.close")}
              className="p-0.5 rounded-[var(--radius-lg)] text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors cursor-pointer">
              <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path d="M3 3l10 10M13 3L3 13" />
              </svg>
            </button>
          </span>
        </div>
      )}
      <ChatInput
        active={active}
        projectPath={projectPath}
        projectId={projectId}
        draftKey={composerOwnerKey}
        newConversationDraftKey={newConversationDraftKey}
        busy={busy}
        attaches={attaches}
        setAttaches={setAttaches}
        onRemoveAttachment={removeDraftAttachment}
        pastedDraftStatus={pastedDraftStatus}
        onRetryPastedDraft={() => setPastedRestoreAttempt(value => value + 1)}
        onSend={sendText}
        queueItems={chatQueue?.sessionId === sid ? chatQueue.items : undefined}
        onQueueAction={handleQueuedMessage}
        onOptimizePrompt={optimizePrompt}
        onStop={() => {
          runStatusRevisionRef.current++;
          statusRevisionRef.current++;
          stoppedRef.current = true;
          busyRef.current = false;
          interruptAtRef.current = Date.now();
          const stoppedSid = sidRef.current;
          const stopVersion = useChatStore.getState().msgIdBySession[stoppedSid] ?? 0;
          const pendingSend = pendingSendRef.current;
          const target = stopTarget(currentChatRef.current, pendingSend);
          const rid = target.chatId;
          if (pendingSend) {
            pendingSend.stopRequested = true;
            pendingSend.stopSid = stoppedSid;
            pendingSend.stopVersion = stopVersion;
          }
          if (rid) {
            // 普通新消息无输出时撤回；复用提问的编辑/重新生成则保留提问，只停止回答。
            if (pendingSend) pendingSend.abortIssued = true;
            void window.electronAPI.agent.abort(rid, { clearQueue: true, rewind: target.rewind })
              .then((result) => applyStopRewind(result, pendingSend?.sourceMsgId, stoppedSid, stopVersion))
              .catch((e) => {
                console.error("[chat] 打断失败:", e);
                if (sidRef.current !== stoppedSid) return;
                useStatusStore.getState().popSignal(stoppedSid, "stopping");
                setBusy(true);
                useStatusStore.getState().pushSignal(stoppedSid, "error", uiText("ui.ChatPanel.stoppingIsNotCompleteThisSessionIs"), 10000);
              })
              .finally(() => {
                if (pendingSendRef.current !== pendingSend) return;
                pendingSendRef.current = null;
                abortedRunPendingRef.current = false;
                stoppedRef.current = false;
              });
          }
          setBusy(false);
          if (pendingCompactRef.current) useStatusStore.getState().popSignal(stoppedSid, "compact");
          compactOperationRef.current++;
          pendingCompactRef.current = null;
          abortedRunPendingRef.current = !!(rid || pendingSend); // 无 chatId 时回包后补 abort
          clearPiRunSignals(stoppedSid);
          useStatusStore.getState().popSignal(stoppedSid, "outcome");
          if (rid || pendingSend) useStatusStore.getState().pushSignal(stoppedSid, "stopping", uiText("pi.stopping"));
        }}
        onPaste={handlePaste}
        imgInputRef={imgInputRef}
        docInputRef={docInputRef}
        onImgChange={handleImgChange}
        onDocChange={handleDocChange}
        onPreviewImage={openViewer}
        permissionMode={permissionMode}
        onPermissionModeChange={handlePermissionModeChange}
        chatModel={chatModel || storeModel}
        onModelChange={handleModelChange}
        thinkingLevel={thinkingLevel}
        thinkingLevels={thinkingLevels}
        sessionId={sidRef.current}
        onStatsClick={() => setShowStats(true)}
      />
    </div>
  );

  // 立即压缩：手动点选项①与 auto 倒计时到点(onExpire)共用同一动作。
  // 不预置 compacting——蒙版显示完全跟随 SDK 真实状态(compacting 事件);
  // SDK 未真正开始压缩(如 abort 挂起)则不显示,避免误导。
  // 回合中(busy)不直接调 SDK——compact() 会先 abort 当前回合,输出中触发存在压缩竞态;
  // 挂到 pendingCompactRef,agent:exit(回合结束空闲)后再执行
  const doCompact = useCallback(async (instructions?: string) => {
    // 压缩进行中(compacting):忽略重复触发——等当前压缩结束(其完成事件清 busy 后用户可再触发)
    if (useStatusStore.getState().bySession[sidRef.current]?.compacting) return;
    const operationId = ++compactOperationRef.current;
    const sessionId = sidRef.current;
    if (busyRef.current) {
      pendingCompactRef.current = { instructions, operationId, sessionId };
      useStatusStore.getState().pushSignal(sessionId, "compact", uiText("ui.ChatPanel.contextWillCompactAfterTheCurrentTurn"));
      return;
    }
    // 重启后会话未激活（未发过消息）：主进程 activeChats 里没有它，压缩会直接失败。
    // 先按需激活（加载历史）拿 chatId——后续 compacted/usage 广播也按它匹配
    if (!currentChatRef.current) {
      try {
        const cid = await window.electronAPI.agent.activate(sessionId, projectPath);
        if (sidRef.current !== sessionId || compactOperationRef.current !== operationId) return;
        if (cid) { currentChatRef.current = cid; setCurrentRunId(cid); }
      } catch (e) { console.error("[ChatPanel] 激活会话失败:", e); }
    }
    if (sidRef.current !== sessionId || compactOperationRef.current !== operationId) return;
    window.electronAPI.agent.compact(sessionId, instructions).catch(error => handleCompactFailure(sessionId, operationId, error));
  }, [projectPath, handleCompactFailure]);
  const handleImmediateCompact = useCallback(() => {
    doCompact();
    setCompactDialog(null);
  }, [doCompact]);

  const renderSystemMessage = (message: ChatMessage) => (
    <MemoChatMessage msg={message} streaming={false} busy={busy} userBubble={userBubble}
      onPin={handlePin} onRegenerate={handleRegenerate} onContextMenu={handleMsgContextMenu} sid={sid} />
  );

  return (
    <AssetChatVisible.Provider value={active}><ReplyTimeline.Provider value={replyTimeline}><InspectInlinePage.Provider value={inspectProcess}><div className="absolute inset-0 flex flex-col" data-chat-active={active || undefined} onDragOver={handleDragOver} onDrop={handleDrop}>
      <div
        ref={attachScrollRef}
        onScroll={handleScroll}
        onWheel={handleUserInput}
        onTouchStart={handleUserInput}
        onTouchMove={handleUserInput}
        onMouseDown={handleUserInput}
        onPointerDown={handlePointerDown}
        className="chat-messages flex-1 overflow-y-auto overflow-x-hidden pb-2"
        style={{ fontSize: "var(--text-body)" }}
      >
        {!hasMessages ? (
          // 空态:消息区留白(角色选择在输入卡片左上角)
          sessionLoading ? (
            <div className="flex items-center justify-center h-full text-xs text-text-muted gap-2">
              <svg className="animate-spin text-text-muted" width="14" height="14" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" opacity="0.25" />
                <path d="M14 8a6 6 0 00-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
              {uiText("ui.ChatPanel.loadingSession")}</div>
          ) : (
            <div />
          )
        ) : (
          <div className="chat-message-content">
            {/* 虚拟化消息列表：absolute 定位 + translateY，测量高度撑起滚动空间 */}
            <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
              {virtualizer.getVirtualItems().map((vi) => {
                const originalMsg = messages[vi.index]!;
                const turn = turnPresentations.get(vi.index);
                const hidden = isProcessHidden(vi.index);
                const msg = turn ? { ...originalMsg, entries: turn.active || turn.preserveSegments ? originalMsg.entries : turn.finalEntries.get(vi.index) ?? [] } : originalMsg;
                const header = turn?.first === vi.index;
                const located = active && locatedMessage?.id === msg.id ? locatedMessage : null;
                return (
                  <ReplyAssetLinks.Provider key={vi.key} value={originalMsg.entryId ? linksByEntry.get(originalMsg.entryId) : undefined}>
                  <div
                    data-index={vi.index}
                    ref={virtualizer.measureElement}
                    style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${vi.start}px)` }}
                    // Identity owns animation lifetime independently of this virtual row.
                    className={!hidden || header ? "chat-flow-row" : undefined}
                  >
                    {originalMsg.role === "ai" && (header || !turn && !hidden && !!originalMsg.entries?.length && startsMessageIdentity(messages, vi.index)) && (
                      <AssistantIdentity msg={originalMsg} live={vi.index === activeTurnFirst} />
                    )}
                    {vi.index === activeTurnFirst && (
                      <div className="execution-time-heading"><ExecutionTimer startedAt={turnTimings.get(vi.index)!.startedAt} /></div>
                    )}
                    {header && turn?.preserveSegments && !turn.active && (
                      <div className="execution-time-heading">{turn.durationMs !== undefined ? executionLabel(turn.durationMs, locale.startsWith("en"), true) : uiText("ui.ChatPanel.elapsedUnknown")}</div>
                    )}
                    {header && turn && !turn.active && !turn.preserveSegments && (
                      <div className="execution-process-completed">
                        <CompletedExecution id={`${sid}:${turn.key}`} sessionId={sid} durationMs={turn.durationMs} interrupted={turn.interrupted} messages={messages} turn={turn} renderSystemMessage={renderSystemMessage} onInspect={inspectProcess} onContextMenu={handleMsgContextMenu} located={located?.process} />
                      </div>
                    )}
                    {!turn && !executionBusy && turnTimings.get(vi.index)?.first === vi.index && (
                      <div className="execution-process-completed"><CompletedExecution id={`${sid}:plain:${originalMsg.id}`} sessionId={sid} durationMs={turnTimings.get(vi.index)?.durationMs} messages={messages} renderSystemMessage={renderSystemMessage} /></div>
                    )}
                    {!hidden && <MemoChatMessage
                      msg={msg}
                      located={!!located && !located.process}
                      runningSlices={turn?.active || turn?.preserveSegments ? runningSlices.get(vi.index) : undefined}
                      omitProcessKey={liveProcess?.key}
                      processActive={!!turn?.active}
                      processInterrupted={!!turn?.interrupted}
                      onInspectProcess={inspectProcess}
                      conclusions={finalAnswerEntries.get(vi.index)}
                      streaming={busy && vi.index === streamIndex}
                      userBubble={userBubble}
                      onPin={handlePin}
                      onRegenerate={handleRegenerate}
                      busy={busy}
                      onContextMenu={handleMsgContextMenu}
                      sid={sid}
                    />}
                    {deliveryCards.get(vi.index)?.map(v=><div className="em-delivery-footer" key={v.assetId+"/"+v.version}>
                      {v.inlineOnly || v.display==="inline" ? <InlineAsset content={v.assetId+"/"+v.version+"\n"+v.title} at={{sessionId:v.sessionId,entryId:v.entryId,slot:-1}}/> :
                        <AssetCard item={{target:{assetId:v.assetId,version:v.version},name:v.filename}}/>}
                    </div>)}
                    {fileChangeCards.get(vi.index)?.map(record => <TurnFileChangesCard key={record.id} root={projectPath} sessionId={sid} record={record} busy={executionBusy} />)}
                    {/* 委派进度卡片：任意时刻最多一张(跨批次合并,含所有委派的任务行),
                        固定在「最新 triggerMsgId」对应消息下方(左对齐气泡)；全部委派缺
                        triggerMsgId(委派由 Mint 主动发起,消息未落盘时捕获不到)时
                        挂在最后一条 AI 消息下兜底 */}
                    {delegationList.length > 0
                      && (anchorMsgId === msg.id
                        || (anchorMsgId === undefined && vi.index === messages.length - 1 && msg.role === "ai")) ? (
                      <div className="flex gap-4 items-start px-[var(--chat-assistant-padding)]">
                        <DelegationProgress delegations={delegationList} />
                      </div>
                    ) : null}
                    {/* 持久错误卡片(3.5):锚定消息行下方;可重试(重发原消息)/手动关闭,
                        不随状态栏 8s 提示消失 */}
                    {(() => {
                      const cards = errorsByAnchor.get(msg.id);
                      if (!cards || cards.length === 0) return null;
                      return (
                        <div className="flex gap-4 items-start mt-1 px-[var(--chat-assistant-padding)]">
                            <div className="min-w-0 space-y-1">
                            {cards.map((card) => (
                              <FlowErrorCardView key={`flow-err-${card.id}`} card={card} onRetry={handleRetryError} onRecoverImages={(item) => { void handleRecoverImages(item); }} onDismiss={handleDismissError} />
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                  </ReplyAssetLinks.Provider>
                );
              })}
            </div>
          </div>
        )}
        {/* Mint 提问卡片：独立于消息列表（空态也显示），渲染在滚动区尾部；宽度与输入卡片一致。
            key=requestId：同一时刻可能有多条挂起请求排队（模型一批并行调用），一次只显示第一条；
            前一条被响应后组件若被复用（无 key），后一条会继承前一条的本地 state——已置 true 的
            submitting 让确认/取消永久点不动，编辑中的正文也会串到下一条上。key 保证换请求即重挂载。 */}
        {pendingAsk && (
          <div className="mx-[var(--chat-content-inset)] pt-1 pb-2">
            <AskUserCard key={pendingAsk.requestId} request={pendingAsk} />
          </div>
        )}
        <div className="mx-[var(--chat-content-inset)]"><DevelopmentPlanReviews sessionId={sid} /></div>
        {liveProcess ? <div className="execution-live-process">
          <ExecutionProcess key={liveProcess.key} id={`${sid}:${liveProcess.key}`} chunks={liveProcess.chunks!} active liveStatusSessionId={sidRef.current} onInspect={inspectProcess} onContextMenu={handleMsgContextMenu} />
        </div> : <StatusBar sessionId={sidRef.current} showCompletedOutcome={false} />}
      </div>

      {/* Attach preview — above thinking when busy;左右边距与输入卡片(--chat-content-inset)一致,条与卡片同宽,内部 px-4 对齐 input-top 的 --s4 内边距;
          复用 ChatInput 胶囊式组件(busy/非 busy 视觉一致,不再有 64px 放大缩略图) */}
      {busy && attaches.length > 0 && (
        <div className="mx-[var(--chat-content-inset)] px-4 py-2 bg-surface-alt/30 border-t border-border/50 shrink-0"><AttachPreview attaches={attaches} setAttaches={setAttaches} onPreview={openViewer} onRemoveAttachment={removeDraftAttachment} /></div>
      )}

      {/* 气泡锚点容器:仅用于气泡悬浮定位(独立于输入卡片 DOM,悬浮在卡片上方)。
          空态时 flex-1 垂直居中基础上再上移 195px(视觉重心偏上;补偿输入卡片底部间距 +10px 后内容变高、居中位上移的 5px),有消息后回底部(shrink-0);
          首条消息发送时输入卡片包裹层 FLIP 动画平滑下移 */}
      <div
        className={`relative ${(!hasMessages || leavingStartCard) ? "flex-1 flex flex-col justify-center" : "shrink-0"}`}
        style={!hasMessages && !leavingStartCard ? {
          transform: window.electronAPI?.platform === "win32"
            ? "translateY(calc(-195px - clamp(0px, 6vh - 43.2px, 24px) - var(--chat-composer-lift) / 2))"
            : "translateY(-195px)",
        } : undefined}
      >
        {renderChatInput}
        {/* 回底/新消息气泡:悬浮在输入卡片上方居中,不属于卡片 DOM。
            只要滚离底部就常驻显示(正常浏览历史也显示)——圆圈箭头=回底部;
            输出结束且有新内容时=「新消息」胶囊带箭头 */}
        {awayFromBottom && (
          <button
            className={`new-msg-bubble${showNewMsg ? "" : " new-msg-bubble--icon"}`}
            onClick={() => {
              autoScrollRef.current = true;
              setShowNewMsg(false);
              showNewMsgRef.current = false;
              scrollToBottom();
            }}
            
          >
            {showNewMsg && <span>{uiText("ui.ChatPanel.newMessages")}</span>}
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3v9M4.5 8.5L8 12l3.5-3.5"/></svg>
          </button>
        )}
      </div>
      {showStats && (
        <SessionStatsPopup
          sessionId={sidRef.current}
          projectPath={projectPath || getWorkspaceDir()}
          onClose={() => setShowStats(false)}
          onCompress={() => { setShowStats(false); setCompactDialog({ source: "manual" }); }}
        />
      )}
      {compactDialog && (
        <CompactionDialog
          title={compactDialog.source === "auto"
            ? uiText("ui.ChatPanel.thisSessionReachedTheCompactionThresholdWhat", { v0: compactDialog.threshold ?? 75 })
            : uiText("ui.ChatPanel.compactThisSessionSContext")}
          countdown={compactDialog.source === "auto"
            ? { total: 60, onExpire: handleImmediateCompact }
            : undefined}
          onImmediate={handleImmediateCompact}
          onWithInstructions={(instructions) => {
            doCompact(instructions || undefined);
            setCompactDialog(null);
          }}
          onWriteHandoff={() => {
            sendText(HANDOFF_PROMPT);
            setCompactDialog(null);
          }}
          onDefer={() => {
            // 下次回复完(agent:exit)重置阈值防重 → 重新弹窗走同样流程
            rearmAfterExitRef.current = true;
            setCompactDialog(null);
          }}
          onClose={() => {
            // 直接关闭同「稍后」:下次回复完重置阈值防重,再涨到阈值会重新询问
            rearmAfterExitRef.current = true;
            setCompactDialog(null);
          }}
        />
      )}
      {imageRecovery && (
        <ImageRecoveryDialog
          key={imageRecovery.mode === "retry" ? imageRecovery.card.id : "manage"}
          mode={imageRecovery.mode}
          candidates={imageRecovery.candidates}
          currentImageCount={imageRecovery.mode === "retry" ? imageRecovery.currentImageCount : 0}
          onCancel={() => setImageRecovery(null)}
          onConfirm={confirmImageRecovery}
        />
      )}
      {/* 内容便签悬浮层：仅当前会话可见，随 tab 显隐 */}
      <PinLayer sessionId={sid} messages={messages} sendResult={active?async(_,text)=>{
        if(sid!==sidRef.current)return false;
        let submitted=false;
        const accepted=await sendText(text,{standalone:true,queueWhenBusy:true,onSubmitting:()=>{submitted=true;}});
        // Project send IPC has no idempotency key: never submit a second turn for a missing receipt.
        return accepted===true?true:submitted?"unknown":false;
      }:undefined} onJump={jumpToMessage} onMissing={()=>showPinToast(uiText("pin.sourceUnavailable"))}/>
      {/* 用户历史提问：右上角按钮 + 右侧抽屉（跳转消息顶部对齐并高亮） */}
      {active && <QuestionHistory sessionId={sid} messages={messages} onJump={jumpToMessage} />}
      <ContextMenu menu={ctxMenu} onClose={closeMenu} />
      {/* 钉住提示 */}
      {pinToast && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-50 px-3 py-1.5 rounded-[var(--radius-lg)] bg-surface-elevated shadow-lg text-xs text-text-primary pointer-events-none">
          {pinToast}
        </div>
      )}
    </div></InspectInlinePage.Provider></ReplyTimeline.Provider></AssetChatVisible.Provider>
  );
}

/** 「已退出上下文」标记（状态标签徽章·胶囊规格）：单条移出上下文后仍显示历史气泡，用它显式说明
 *  这条已不在模型视野里；重开会话后仍会按磁盘 context_edit 条目显示此标记。
 *  默认样式压住 .msg-from 的继承（大写 + 字间距是那个标题栏的，不是徽章的）。 */
function OutOfContextTag({ className = "" }: { className?: string }): JSX.Element {
  useUiLocale();
  return (
    <span className={`inline-block shrink-0 px-1.5 py-0.5 rounded-full bg-surface-alt text-text-secondary text-[length:var(--text-3xs)] font-normal normal-case tracking-normal align-middle ${className}`}>
      {uiText("ui.ChatPanel.removedFromContext")}</span>
  );
}

function ImageStrippedTag({ className = "" }: { className?: string }): JSX.Element {
  useUiLocale();
  return <span className={`inline-block shrink-0 px-1.5 py-0.5 rounded-full bg-surface-alt text-text-secondary text-[length:var(--text-3xs)] font-normal normal-case tracking-normal align-middle ${className}`}>{uiText("ui.ChatPanel.historicalImagesCleanedUp")}</span>;
}

function ImagePathOnlyTag(): JSX.Element {
  useUiLocale();
  return <span className="inline-block shrink-0 px-1.5 py-0.5 rounded-full bg-surface-alt text-text-secondary text-[length:var(--text-3xs)] font-normal normal-case tracking-normal align-middle">{uiText("ui.ChatPanel.imagesSentAsPathsOnly")}</span>;
}

export function AssistantIdentity({ msg, live }: { msg: ChatMessage; live: boolean }): JSX.Element {
  useUiLocale();
  const role = msg.agentRole;
  const profile = useConversationStore(state => state.config?.main);
  return <div className={`msg-in msg-assistant-identity${live ? " mint-live" : ""}`}>
    {role ? <div className="msg-avatar agent" style={{ backgroundColor: roleColor(role), color: "#fff" }}>{role.charAt(0).toUpperCase()}</div>
      : profile?.avatar ? <img src={profile.avatar} alt={profile.nickname} className="w-7 h-7 rounded-[var(--radius-lg)] object-cover" /> : <MintAvatar size={28} className="mint-avatar" />}
    <span>{role ?? profile?.nickname ?? "Mint"}</span>
    {msg.outOfContext && <OutOfContextTag />}
    {msg.imageStripped && !msg.outOfContext && <ImageStrippedTag />}
    {role && msg.forwarded && <span className="text-text-secondary">{msg.forwardedFrom ? uiText("ui.ChatPanel.from", { v0: msg.forwardedFrom }) : uiText("ui.ChatPanel.forwarded")}</span>}
  </div>;
}

// ── Memo message item: avoids re-rendering all messages on each stream event ──

interface MemoChatMessageProps {
  msg: ChatMessage;
  located?: boolean;
  runningSlices?: RunningProcessSlice[];
  omitProcessKey?: string;
  onInspectProcess?: () => void;
  processActive?: boolean;
  processInterrupted?: boolean;
  conclusions?: StreamEntry[];
  /** 本条消息是否正在增长（只有末尾那条为真）——驱动流式 markdown 与思考块的流式态 */
  streaming: boolean;
  /** 本会话是否处于回合中（重新生成入口的临时不可用判据，与编辑入口同一套） */
  busy: boolean;
  userBubble: (msg: ChatMessage, actions: UserBubbleActionProps) => JSX.Element;
  onPin: (text: string,entryId?:string) => void;
  /** 重新生成这条回答（撤回它的提问后用原文重发） */
  onRegenerate: (msg: ChatMessage) => void;
  onContextMenu: (msg: ChatMessage, e: React.MouseEvent) => void;
  sid: string;
}

export const MemoChatMessage = memo(function MemoChatMessage({ msg, located, runningSlices, omitProcessKey, onInspectProcess, processActive, processInterrupted, conclusions, streaming, busy, userBubble, onPin, onRegenerate, onContextMenu, sid }: MemoChatMessageProps) {
  useUiLocale();
  const mainNickname = useConversationStore(state => state.config?.main.nickname ?? "Mint");
  // 指令型系统消息的展开/收起（事件型不折叠——无此 state 参与）
  const [sysExpanded, setSysExpanded] = useState(false);
  // 思考/工具固定显示(无显示开关)——全部 entries 参与建块
  const visible = msg.entries ?? [];

  // 工具 input 查找表(toolUseId → input):隐藏工具调用时,tool-result-only 块仍能取 file_path 做语言高亮
  const toolInputs = useMemo(() => {
    const m = new Map<string, Record<string, unknown>>();
    for (const e of msg.entries ?? []) {
      if (e.kind === "tool_use" && e.id) {
        const input = typeof e.input === "object" && e.input !== null ? e.input as Record<string, unknown> : undefined;
        if (input) m.set(e.id, input);
      }
    }
    return m;
  }, [msg.entries]);

  const hasConclusion = !!conclusions?.length;
  const conclusionMessage = useMemo(() => ({ ...msg, entries: conclusions ?? [] }), [msg, conclusions]);
  const copyText = useMemo(() => getMsgCopyText(msg.role === "ai" ? conclusionMessage : msg), [msg, conclusionMessage]);

  // 操作条显隐：hover 消息立即显示；离开消息后 1s 缓冲（期间鼠标移到按钮上则继续显示）
  const [actionsVisible, setActionsVisible] = useState(false);
  const hideTimerRef = useRef<number | null>(null);
  const [actionsFocused, setActionsFocused] = useState(false);
  const cards = useMemo(() => messageFileCards((conclusions ?? []).filter(e => e.kind === "text").map(e => e.text).join("\n")), [conclusions]);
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

  if (msg.role === "user") {
    // 系统消息:统一左侧系统卡片(系统图标 + kind 标签 + 内容),
    // 区别于 assistant(Mint 头像气泡)与 user(右侧气泡)
    const text = typeof msg.text === "string" ? msg.text : "";
    const kind = msg.customType === "system_message" ? String(msg.details?.kind || "unknown") : undefined;
    if (kind) {
      const body = text
        .replace(/^\[系统消息\](-\[[^\]]*\])?\s*/, "");
      // 委派/后台 shell 结果:状态/时长上标题栏,默认折叠,展开看完整内容(6 行封顶滚动);
      // 摘要:内容是 markdown,展开时走 prose 渲染 + 限高滚动;其他 kind:纯文本
      const isResult = kind === "delegation" || kind === "shell" || kind === "human-action";
      const isSummary = kind === "summary";
      const lines = isResult ? body.split("\n") : [];
      const rows = lines.filter((l) => l.startsWith("⏺ "));
      // 标题栏状态取首个 ⏺ 行(多子任务时各任务状态在展开区看全貌)
      const first = rows[0]?.match(/^⏺ (.+?) [-—] (完成|失败|中止|已由用户中断|已由用户中止|已中止|已随权限切换中止|等待你操作)(?: · (\d+)s)?$/);
      const headStatus = first?.[2];
      const headDur = first?.[3];
      // 首个 ⏺ 行的状态/时长已上标题栏,展开内容里跳过该行避免重复
      const firstDotIdx = lines.findIndex((l) => l.startsWith("⏺ "));
      // 主动中止=黄,失败=意外中断(红),完成=绿;「等待你操作」同为黄——它不是结果,只是等人
      const statusColor = (s?: string): string =>
        (s === "中止" || s === "已由用户中断" || s === "已由用户中止" || s === "已中止" || s === "已随权限切换中止" || s === "等待你操作") ? "text-interrupt" : s === "失败" ? "text-fail" : s ? "text-done" : "";
      // 结果型(委派/后台命令)与指令型一样默认折叠——完整内容展开看
      // Every system type is collapsed, including future/legacy kinds.
      const collapsible = true;
      const collapsed = collapsible && !sysExpanded;
      return (
        <div
          className="msg-system-row"
          onContextMenu={(e) => onContextMenu(msg, e)}
        >
          <div className="relative min-w-0 my-1" {...actionFocusProps} onMouseEnter={showActions} onMouseLeave={scheduleHideActions}>
            {/* 无描边(用户 2026-09-15):本气泡无投影,靠 bg-surface-elevated 与聊天区底色的层差分区 */}
            <div className="msg-system-flow msg-bubble-system overflow-hidden">
              {/* 头部:系统图标 + kind 标签(区别于 assistant 的 Mint 头像气泡);指令型整行可点展开/收起 */}
              <button
                type="button"
                className={`flex items-center gap-1.5 px-[14px] pt-1.5 pb-2 w-full text-left text-[length:var(--text-11)] text-text-secondary transition-colors ${collapsible ? "group cursor-pointer select-none hover:text-text-primary" : ""}`}
                onClick={collapsible ? () => setSysExpanded((v) => !v) : undefined}
                aria-expanded={!collapsed}
                
              >
                {/* 头部图标按 kind:委派=bot、后台命令=终端,其余保持感叹号;颜色对齐工具标题(中性灰,不用蓝) */}
                {kind === "delegation" ? (
                  <svg className="shrink-0 text-[var(--color-tool-title)]" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M15 13v2" /><path d="M9 13v2" />
                  </svg>
                ) : kind === "shell" ? (
                  <svg className="shrink-0 text-[var(--color-tool-title)]" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m7 11 2-2-2-2" /><path d="M11 13h4" /><rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
                  </svg>
                ) : (
                  <svg className="shrink-0 text-[var(--color-tool-title)]" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                    <circle cx="8" cy="8" r="6.5" />
                    <path d="M8 7.5V11" />
                    <path d="M8 5h.01" />
                  </svg>
                )}
                {/* ⏺ 圆点入标题(着状态色,与原生摘要行一致) */}
                {headStatus && (
                  <span className={statusColor(headStatus)} style={{ fontSize: "var(--text-11)" }}>⏺</span>
                )}
                <span>{SYSTEM_KIND_LABELS[kind] ?? uiText("ui.ChatPanel.systemMessage")}</span>
                {/* 系统卡片（委派结果 / 后台命令 / 摘要）也会随撤回一并退出上下文 */}
                {msg.outOfContext ? <OutOfContextTag /> : null}
                {msg.imageStripped && !msg.outOfContext ? <ImageStrippedTag /> : null}
                {/* 状态 + 时长上标题栏(取首个 ⏺ 行);只有 ⏺ 与状态文字着色,横线/时间保持中性 */}
                {headStatus && (
                  <span className="font-semibold" style={{ fontSize: "var(--text-11)" }}>
                    - <span className={statusColor(headStatus)}>{appText(headStatus)}</span>
                    {headDur ? ` · ${headDur}s` : ""}
                  </span>
                )}
                {collapsible && (
                  /* 折叠符号与工具卡一致:右箭头,折叠态 hover 才出现,展开态旋转 90° 常显 */
                  <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={`w-2.5 h-2.5 shrink-0 transition-all duration-150 ${collapsed ? "opacity-0 group-hover:opacity-100" : "rotate-90 opacity-100"}`}>
                    <path d="M3.5 2l3 3-3 3" />
                  </svg>
                )}
              </button>
              {/* 内容区（折叠时省略;结果型展开后限高滚动,⏺ 行着色、其余行原文;min-h 兜底空内容也有一行高） */}
              {!collapsed && <div className="px-[14px] pb-1.5 leading-[1.55] min-h-[1.625em]">
                {isResult ? (
                  <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: RESULT_BODY_MAX_HEIGHT }}>
                    {lines.map((row, i) => {
                      if (i === firstDotIdx) return null; // 已上标题栏,不重复显示
                      if (!row.startsWith("⏺ ")) {
                        // 后台命令的日志路径行 → 可点击在文件夹中显示(全量输出按需查看)
                        const logMatch = /^完整输出:\s*(\S.*)$/.exec(row);
                        if (logMatch) {
                          const logPath = logMatch[1]!.trim();
                          return (
                            <button
                              key={i}
                              type="button"
                              onClick={(e) => { e.stopPropagation(); window.electronAPI.shell.revealInFolder(logPath); }}
                              title={uiText("ui.ChatPanel.showInFolder")}
                              className="flex items-center gap-1 max-w-full text-left text-[var(--color-link)] hover:underline transition-colors"
                            >
                              <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" /></svg>
                              <span className="truncate font-mono">{logPath}</span>
                            </button>
                          );
                        }
                        // 「等待你操作」卡片里的授权链接 → 与正文链接同一形制（蓝链 + 新窗口），
                        // 点击由主进程 setWindowOpenHandler 转系统浏览器。不另开 IPC：
                        // 外链通道只该有一条（markdown.ts 的 safeHref 白名单 + 窗口拦截）。
                        // 只认这一种行，不把卡片里所有 URL 都变成链接。
                        const authLink = /^(授权链接|可能相关的链接):\s*(https?:\/\/\S+)$/.exec(row);
                        if (authLink) {
                          const url = authLink[2]!;
                          return (
                            <div key={i} className="flex items-start gap-1 py-0.5">
                              <span className="text-text-secondary shrink-0">{authLink[1]}: </span>
                              <a
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                                title={url}
                                className="flex items-center gap-1 min-w-0 text-[var(--color-link)] hover:underline transition-colors"
                              >
                                <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><path d="M15 3h6v6" /><path d="M10 14 21 3" /></svg>
                                <span className="truncate">{url}</span>
                              </a>
                            </div>
                          );
                        }
                        return row.trim() === "" ? null : (
                          <div key={i} className="text-text-secondary whitespace-pre-wrap [overflow-wrap:anywhere]">{row}</div>
                        );
                      }
                      // 兼容新旧分隔符:新数据用连字符 `-`,存量/旧版主进程仍发 em-dash `—`——两者都解析
                      const m = row.match(/^⏺ (.+?) [-—] (完成|失败|中止|已由用户中断|已由用户中止|已中止|等待你操作)(?: · (\d+)s)?$/);
                      const dotColor = statusColor(m?.[2]);
                      return (
                        // 普通文本流而非 flex:flex 项间的源码换行在选择复制时会作为真实换行保留
                        // (复制结果断行);inline 布局换行折叠为空格,复制文本与视觉一致
                        <div key={i} className="py-0.5 leading-[1.55]">
                          <span className={`${dotColor} text-[length:var(--text-caption)] align-baseline`}>⏺ </span>
                          {m ? (
                            <><span className="text-text-primary">{m[1]}</span><span className="text-[length:var(--text-caption)] font-semibold"> - <span className={dotColor}>{appText(m[2])}</span></span>{m[3] && <span className="text-text-secondary/70 text-[length:var(--text-caption)] tabular-nums"> • {m[3]}s</span>}</>
                          ) : (
                            <span className="text-text-secondary">{row.slice(2)}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : isSummary ? (
                  /* leading-relaxed 必须与 prose 同值：上面 maxHeight 的 lh 以本元素行高为准 */
                  <div className="overflow-y-auto overscroll-contain leading-relaxed" style={{ maxHeight: SUMMARY_BODY_MAX_HEIGHT }}>
                    <SystemMarkdown content={displayCompactionSummary(body)} />
                  </div>
                ) : (
                  <div className="whitespace-pre-wrap [overflow-wrap:anywhere] text-text-primary">{body}</div>
                )}
              </div>}
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="msg-in msg-in-user" onContextMenu={(e) => onContextMenu(msg, e)}>
        <div className="flex justify-end">
          {/* The bubble follows its content; the footer can extend left without widening it. */}
          <div className="user-message-shell relative shrink-0 min-w-0" data-location-edge="end" data-chat-located={located || undefined} {...actionFocusProps} onMouseEnter={showActions} onMouseLeave={scheduleHideActions}>
            {userBubble(msg, { text: copyText, onPin, sid, visible: actionsVisible || actionsFocused })}
          </div>
        </div>
      </div>
    );
  }

  if (visible.length === 0) return null;

  // 群聊消息:按 agentRole 标注角色(头像首字符 + 角色名 + 转发来源标记)
  const role = msg.agentRole;
  const displayName = role ?? mainNickname;

  return (
    <div className={`msg-in msg-ai-flow${hasConclusion && (msg.durationMs !== undefined || msg.usage) ? " msg-with-output-meta" : ""}`} onContextMenu={(e) => onContextMenu((e.target as HTMLElement).closest(".msg-conclusion") ? conclusionMessage : msg, e)} aria-label={displayName}>
      <div className="msg-agent-row">
        <div className="msg-agent-content min-w-0 relative" data-location-edge={runningSlices ? "start" : undefined} data-chat-located={runningSlices && located || undefined}>
          {runningSlices ? <RunningAssistantContent slices={runningSlices} omitProcessKey={omitProcessKey} sessionId={sid} messageId={String(msg.id)} toolInputs={toolInputs} streaming={streaming} active={processActive} interrupted={processInterrupted} onInspect={onInspectProcess} onContextMenu={onContextMenu} /> : <AssistantContent entries={visible} conclusions={conclusions ?? []} messageId={String(msg.id)} toolInputs={toolInputs}
            streaming={streaming}
            located={located}
            actionEvents={{ ...actionFocusProps, onMouseEnter: showActions, onMouseLeave: scheduleHideActions }}
            actions={hasConclusion && <BubbleActions
            text={copyText}
            onPin={msg.entryId ? text=>onPin(text,msg.entryId) : undefined}
            sid={sid}
            visible={actionsVisible || actionsFocused}
            timestamp={msg.completedAt}
            metadata={(msg.durationMs !== undefined || msg.usage) && (
              <div className="msg-output-meta flex flex-wrap items-center gap-x-2 text-[length:var(--text-2xs)] text-text-muted tabular-nums">
                {msg.durationMs !== undefined && <span>{(msg.durationMs / 1000).toFixed(1)}s</span>}
                {msg.usage && (() => {
                  const total = (msg.usage.inputTokens || 0) + (msg.usage.cacheReadTokens || 0) + (msg.usage.cacheWriteTokens || 0);
                  const read = msg.usage.cacheReadTokens || 0;
                  return <span className="break-words">
                    {uiText("ui.ChatPanel.input")}{formatTokenCount(total)}
                    {" · "}{uiText("ui.ChatPanel.output")}{formatTokenCount(msg.usage.outputTokens || 0)}
                    {/* 0% 也要显示：这一行是用户找「哪一轮没命中缓存」的唯一入口，
                        隐藏 0 会让最该看的那几行凭空消失，还会被当成数据缺失
                        （2026-10-30 用户按 41.28% 的平均值反查时正是卡在这里） */}
                    {total > 0 ? uiText("ui.ChatPanel.cacheHit", { v0: ((read / total) * 100).toFixed(2) }) : ""}
                  </span>;
                })()}
              </div>
            )}
            regenerate={{ disabledReason: rewindUnavailableReason(msg, busy, "重新生成"), onClick: () => onRegenerate(msg) }}
          />} />}
        </div>
        {cards.map(card => <AssetCard key={JSON.stringify(card.target)} item={card} />)}
      </div>
    </div>
  );
});

// 用户消息气泡(模块级稳定组件——嵌套定义每次渲染重建类型会致整棵 remount,输入/按钮事件丢失)
interface UserBubbleActionProps {
  text: string;
  onPin: (text: string,entryId?:string) => void;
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
  return <SentChatAttachments
    images={files.filter(isChatImageAttachment).map(file => ({
      name: file.name, src: file.dataUrl || (file.path ? byPath?.get(file.path) : null),
    }))}
    fileNames={files.filter(file => !isChatImageAttachment(file)).map(file => file.name)}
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
              title={uiText("ui.AskUserCard.send")}
              aria-label={uiText("ui.ChatPanel.sendEditedMessage")}
              onMouseDown={(e) => { e.preventDefault(); onCommit?.(); }}
              className="p-[3px] text-text-muted hover:text-text-primary transition-colors"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/></svg>
            </button>
          ) : <BubbleActions text={actions.text} onPin={actions.onPin} sid={actions.sid} visible={actions.visible}
            timestamp={msg.timestampUnavailable ? undefined : msg.timestamp}
            edit={{ disabledReason: editDisabledReason, onClick: () => onStartEdit?.() }} inline />}
          </div>
        </div>
    </div>
  );
}
