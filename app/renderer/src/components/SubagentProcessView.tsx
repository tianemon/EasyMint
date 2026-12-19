import { ArrowDown, ChevronLeft, LoaderCircle } from "lucide-react";
import { uiText, useUiLocale } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChatMessage, mapSessionMessages, followDecision, USER_INPUT_WINDOW_MS } from "./chat-utils";
import { useDelegationStore } from "../stores/delegation-store";
import { thinkingLevelLabel } from "../lib/thinking-options";
import { QueuedChatMessages } from "./QueuedChatMessages";
import { SubagentComposer } from "./SubagentComposer";
import type { SubagentUpload } from "@shared/subagent-history";
import { Modal } from "./ui/Modal";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { SubagentTranscript } from "./SubagentTranscript";
import { applySubagentEvent, mergeSubagentHistory, updateSubagentActivity, type SubagentActivity } from "./subagent-transcript";

/**
 * 子 Agent 过程查看弹层 — 历史记录与续聊。
 * 数据三层(对齐规划):
 *  1. 打开时加载已落盘 jsonl 历史(mapSessionMessages)
 *  2. 运行中订阅 agent:subagent-stream 实时追加(executor 转发子会话事件)
 *  3. 每 3s 重载磁盘兜底(防流丢帧),终态停止
 */
export function SubagentProcessView({
  delegationId,
  index,
  title,
  running: active,
  resolvedModel,
  liveDelegation,
  followUps,
  parentId,
  recordId,
  archived,
  onBack,
  onRefresh,
  onClose,
  sessionFile: reference,
  fallback,
  navigation,
}: {
  delegationId: string;
  index: number;
  title: string;
  running: boolean;
  resolvedModel?: string;
  liveDelegation?: boolean;
  followUps?: import("@shared/subagent-history").SubagentRecord["followUps"];
  parentId?: string;
  recordId?: string;
  archived?: boolean;
  onBack?: () => void;
  onRefresh?: () => void;
  onClose: () => void;
  sessionFile?: string;
  fallback?: string;
  navigation?: ReactNode;
}): JSX.Element {
  useUiLocale();
  const cachedFile = useDelegationStore(s => s.sessionFiles[`${delegationId}:${index}`]);
  const sessionFile = reference || (delegationId ? cachedFile : undefined);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const running = active || sending;
  const hasHistory = !!(parentId && recordId) || !!sessionFile;
  const [retry, setRetry] = useState(0);
  const [msgs, setMsgs] = useState<ChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [activity, setActivity] = useState<SubagentActivity>({ tools: [] });
  const nextIdRef = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef(true); // 流式输出是否自动贴底(用户滚动时停止)
  const lastUserInputRef = useRef(0); // 最近一次用户输入时间(滚动意图判定窗口)
  /** 内容高度观察器（实例复用；观察目标每帧重挂，见下方贴底 effect） */
  const roRef = useRef<ResizeObserver | null>(null);
  const [awayFromBottom, setAwayFromBottom] = useState(false); // 回底按钮显示开关

  const pinToBottom = (): void => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  // 用户输入(wheel/touch/mousedown)标记——500ms 内的 scroll 变化视为用户滚动意图
  const handleUserInput = (): void => { lastUserInputRef.current = Date.now(); };
  const handleScroll = (): void => {
    const el = scrollRef.current; if (!el) return;
    // 判定与聊天页 ChatPanel 完全一致：只看「用户输入后 500ms 内的变化」
    // （详见 chat-utils 的 followDecision 注释——别再加"自己贴底"的保护窗口，那会吞掉用户滚动）
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const decision = followDecision({
      distFromBottom,
      msSinceUserInput: Date.now() - lastUserInputRef.current,
    });
    if (decision === undefined) return;
    autoScrollRef.current = decision; // 滚回底部恢复跟随,滚离底部停止
    setAwayFromBottom(!decision);
  };
  const scrollToBottom = (): void => {
    pinToBottom();
    autoScrollRef.current = true;
    setAwayFromBottom(false);
  };

  const displayMessages = useMemo(() => running ? msgs : msgs.map(message => ({ ...message, streaming: false })), [msgs, running]);
  // The parent's current selection is not evidence of which model answered this child.
  const {model, thinkingLevel} = useMemo(() => {
    for (let i = msgs.length - 1; i >= 0; i--) {
      const message = msgs[i]!;
      if (message.role === "ai" && message.model) return message;
    }
    return {model: resolvedModel, thinkingLevel: undefined};
  }, [msgs, resolvedModel]);
  const childId = recordId ? `subagent:${parentId}:${recordId}` : `subagent:${delegationId}:${index}`;

  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const acceptPrompt = useRef<(() => void) | undefined>(undefined);
  async function send(text: string, files: SubagentUpload[], followUp: boolean) {
    if (!parentId || !recordId || stopping) throw new Error(uiText("ui.SubagentDrawer.missing"));
    setActionError(undefined);scrollToBottom();
    const task = window.electronAPI.task;
    if (running) {
      try { await task.followUpSubagent(parentId, recordId, text, files, followUp ? "followUp" : "steer"); }
      finally { onRefresh?.(); }
      return;
    }
    setSending(true);
    // The idle IPC owns the whole run. Unlock the composer when Pi consumes
    // this prompt, so the same live child can accept more input while it runs.
    await new Promise<void>((resolve, reject) => {
      acceptPrompt.current = resolve;
      const result = files.length ? task.followUpSubagent(parentId, recordId, text, files)
        : task.followUpSubagent(parentId, recordId, text);
      onRefresh?.();
      void Promise.resolve(result).then(resolve, cause => {
        if (acceptPrompt.current) reject(cause);
        else setActionError(cause instanceof Error ? cause.message : String(cause));
      }).finally(() => {
        acceptPrompt.current = undefined;
        setSending(false);onRefresh?.();setRetry(value => value + 1);
      });
    });
  }

  async function stop() {
    if (!parentId || !recordId || !running || stopping) return;
    setStopping(true);setActionError(undefined);
    try {
      if (liveDelegation && !sending) await window.electronAPI.agent.stopDelegation(delegationId, index);
      else await window.electronAPI.task.stopSubagentFollowUp(parentId, recordId);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStopping(false);onRefresh?.();setRetry(value => value + 1);
    }
  }

  useEffect(() => {
    setMsgs([]); setLoaded(false); setLoadError(undefined); setActivity({ tools: [] });
    nextIdRef.current = 1;
    autoScrollRef.current = true;
    setAwayFromBottom(false);
  }, [delegationId, index]);

  // Subscribe before the asynchronous disk read settles; reconcile by SDK timestamp instead of replacing live output.
  useEffect(() => (recordId || (running && delegationId)) ? window.electronAPI.agent.onSubagentStream(data => {
    if (data.recordId) {
      if (data.parentId !== parentId || data.recordId !== recordId) return;
      if (data.ev.type === "user_message") {
        refreshRef.current?.();
        acceptPrompt.current?.();
        acceptPrompt.current = undefined;
      }
    } else if (!running || !delegationId || data.delegationId !== delegationId || data.index !== index) return;
    if (data.sessionFile && !sessionFile) useDelegationStore.getState().setSessionFile(delegationId, index, data.sessionFile);
    setActivity(previous => updateSubagentActivity(previous, data.ev));
    setMsgs(previous => applySubagentEvent(previous, data.ev, () => -nextIdRef.current++));
    if (data.ev.blocks?.length || data.ev.type === "custom_event" || data.ev.type === "error") setLoaded(true);
  }) : undefined, [parentId, recordId, delegationId, index, running, sessionFile]);

  // Reads are serialized and cancelled on identity/terminal changes. A terminal reload captures the final SDK record.
  useEffect(() => {
    let cancelled = false, pending = false;
    const load = async () => {
      if (!hasHistory || pending) return;
      pending = true;
      try {
        const raw = parentId && recordId
          ? await window.electronAPI.task.getSubagentHistory(parentId, recordId)
          : await window.electronAPI.task.getSubagentMessages(sessionFile!);
        if (cancelled) return;
        const disk = mapSessionMessages(raw);
        setMsgs(previous => mergeSubagentHistory(disk, previous));
        setLoaded(true); setLoadError(undefined);
      } catch (error) {
        if (!cancelled) { setLoadError(error instanceof Error ? error.message : String(error)); setLoaded(true); }
      } finally { pending = false; }
    };
    void load();
    const timer = running && hasHistory ? setInterval(() => { void load(); }, 3000) : undefined;
    return () => { cancelled = true; if (timer) clearInterval(timer); };
  }, [parentId, recordId, hasHistory, sessionFile, delegationId, index, running, retry]);

  // 滚动贴底(仅用户没滚离底部时跟随——流式输出时用户可自由滚动查看历史)。
  // 除内容变更外还挂 ResizeObserver 观察各消息行：思考块/文本块的展开过渡(200ms)、
  // Markdown 重排、图片解码都会在本次 commit **之后**继续长高——只按 msgs 贴底会越跟越远。
  // 观察器实例只建一次（回调读的都是 ref，不随渲染变化），每帧只重挂观察目标。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (!roRef.current) {
      roRef.current = new ResizeObserver(() => {
        if (!autoScrollRef.current) return;
        // 用户正在操作（500ms 内有输入）时不抢滚动位置——比聊天页多这一道：
        // 内容长高的补贴晚一帧没有代价，被用户滚动拖回来才是问题
        if (Date.now() - lastUserInputRef.current <= USER_INPUT_WINDOW_MS) return;
        pinToBottom();
      });
    }
    const ro = roRef.current;
    ro.disconnect();
    for (const child of Array.from(el.children)) ro.observe(child);
  }, [msgs, running]);
  useEffect(() => () => { roRef.current?.disconnect(); }, []);

  useEffect(() => {
    if (!autoScrollRef.current) return;
    pinToBottom();
  }, [msgs, running]);

  // Modal 经 createPortal 挂 body:弹窗渲染在输入卡片内,空态时气泡锚点容器有 transform
  // (translateY(-200px)) 会劫持 fixed 定位——弹窗被推到窗口底部被遮挡(对齐 LogOverlay 的处理)
  return (
    <Modal overlayClassName="bg-black/20" onClose={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title || uiText("ui.SubagentProcessView.aiAssistant")}
        onDrop={event=>{event.stopPropagation();event.preventDefault();}} onDragOver={event=>{event.stopPropagation();event.preventDefault();}}
        className="em-chat-drawer em-glass relative ml-auto flex flex-col w-[min(860px,100vw)] max-w-full h-full rounded-l-[var(--radius-lg)] shadow-2xl overflow-hidden"
      >
        <header className="em-asset-panel-header" style={{minHeight:35,paddingBlock:0}}>
          {onBack && <button type="button" className="chat-corner-action shrink-0" aria-label={uiText("ui.SubagentDrawer.back")} onClick={onBack}>
            <ChevronLeft size={17} aria-hidden="true" />
          </button>}
          {running && <LoaderCircle size={13} className="animate-spin text-accent shrink-0" aria-hidden="true" />}
          <span className="text-sm font-medium text-text-primary truncate flex-1">{title || uiText("ui.SubagentProcessView.aiAssistant")}</span>
          {model && <div className="flex max-w-[48%] min-w-0 items-center gap-1.5 text-xs text-text-secondary">
            <span className="truncate" data-em-tooltip={model} data-subagent-model="">{model}</span>
            {thinkingLevel && <span className="composer-thinking-level" data-em-tooltip={uiText("ui.ChatInput.thinkingLevel")}>
              {thinkingLevelLabel(thinkingLevel)}
            </span>}
          </div>}
          <DialogCloseButton onClick={onClose} />
        </header>

        {navigation}
        <div className="relative flex min-h-0 flex-1 flex-col">
        {/* 消息区：复用主会话的分段、实时状态与完成折叠 */}
        {/* 阅读型内容区:字号随「阅读字体」缩放(与聊天区 .chat-messages 同思路) */}
        <div ref={scrollRef} onScroll={handleScroll} onWheel={handleUserInput} onTouchStart={handleUserInput} onMouseDown={handleUserInput} className="subagent-output flex-1 overflow-y-auto px-4 py-3" style={{ fontSize: "var(--text-body)" }}>
          {!msgs.length && fallback && <div className="whitespace-pre-wrap break-words text-text-primary">{fallback}</div>}
          {!msgs.length && !loadError && (
            <div role="status" className="text-center text-text-secondary py-8">
              {!loaded && hasHistory ? uiText("ui.EditorPanel.loading") : running
                ? uiText("ui.SubagentProcessView.preparingTask") : uiText("ui.SubagentProcessView.noMessages")}
            </div>
          )}
          {loadError && <div role="alert" className="text-danger break-words py-3">{loadError}
            <button type="button" className="ml-2 text-accent hover:underline" onClick={() => {
              setLoadError(undefined); setLoaded(false); setRetry(value => value + 1);
            }}>{uiText("ui.ChatPanel.retry")}</button>
          </div>}
          <SubagentTranscript messages={displayMessages} running={running} sessionId={childId} title={title || uiText("ui.SubagentProcessView.aiAssistant")} activity={activity} />
        </div>

        {/* 回底按钮:滚离底部时显示,点击贴底并恢复自动跟随 */}
        {awayFromBottom && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute right-4 bottom-4 w-8 h-8 rounded-full bg-accent text-text-inverse shadow-lg flex items-center justify-center hover:bg-accent-hover transition-colors"
          >
            <ArrowDown size={15} aria-hidden="true" />
          </button>
        )}
        </div>
        {parentId && recordId && !archived && <footer className="shrink-0 px-4 pb-4 pt-2">
          {actionError && <div role="alert" className="pb-2 text-xs text-danger break-words">{actionError}</div>}
          {running && followUps?.length ? <QueuedChatMessages items={followUps} onAction={()=>{}} /> : null}
          <SubagentComposer key={childId} owner={childId} running={running} stopping={stopping} onSend={send} onStop={()=>void stop()} />
        </footer>}
      </div>
    </Modal>
  );
}
