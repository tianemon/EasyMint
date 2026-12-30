import {ComposerCommands} from "./project-plugins/Dock";
import { composerEnterMode } from "./chat-utils";
import { chatDocumentAccept, chatImageAccept } from "@shared/chat-upload-types";
import type { OutputMode } from "@shared/collaboration";
import { Check, ChevronDown, LoaderCircle, ShieldAlert, ShieldCheck, ShieldLock, Square } from "lucide-react";
import { ChatAttachmentChip } from "./ChatAttachmentChip";
import { ChatInputCard, ChatSendButton, ChatTextarea } from "./ChatInputCard";
import { VoiceInputButton, type DictationSendControl, type VoicePhase } from "./VoiceInputButton";
import { ChatModelPicker } from "./ChatModelPicker";
import { uiText, useUiLocale } from "../lib/i18n";
import { memo, useRef, useState, useCallback, useEffect, useId, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { useSettingsStore } from "../stores/settings-store";
import { useStatusStore } from "../stores/status-store";
import { useDelegationStore } from "../stores/delegation-store";
import { Tooltip } from "./ui/Tooltip";
import { PlanUsageButton } from "./PlanUsageButton";
import { PromptOptimizationButton } from "./PromptOptimizationButton";
import { QueuedChatMessages } from "./QueuedChatMessages";
import type { ChatQueueAction, ChatQueueDraft, ChatQueueItem } from "@shared/chat-message-queue";
import { toast } from "./ui/Toast";
import { TodoButton } from "./TodoButton";
import { ChatAttachmentMenu } from "./ui/ChatAttachmentMenu";
import { ProjectMenuIcon } from "./ui/ProjectMenuIcon";
import { AgentBar } from "./AgentBar";
import { ShellBar } from "./ShellBar";
import { ComposerActivityGlow } from "./ComposerActivityGlow";
import { formatTokenWindow } from "../lib/token-format";
import { useVoiceInsertion } from "../lib/use-voice-insertion";
import { useComposerDraft } from "../lib/use-composer-draft";
import { clipboardFiles } from "../lib/clipboard-files";
import { isLargePastedText, restorePastedText } from "@shared/pasted-text";
import { useAssets } from "./chat-assets/asset-context";
import { AssetIcon } from "./chat-assets/AssetIcon";
import { AssetGlyph } from "../lib/asset-glyph";
import { useEnvironment } from "./env/useEnvironment";

interface AttachItem { name: string; path: string; dataUrl?: string; kind: "image" | "doc"; }

interface ChatInputProps {
  projectPath: string;
  projectId?: string;
  draftKey: string;
  newConversationDraftKey?: string;
  active?: boolean;
  busy: boolean;
  attaches: AttachItem[];
  setAttaches: (a: AttachItem[] | ((prev: AttachItem[]) => AttachItem[])) => void;
  onRemoveAttachment?: (attachment: AttachItem) => Promise<void>;
  pastedDraftStatus?: "loading" | "failed";
  onRetryPastedDraft?: () => void;
  onSend: (text: string, options?: { queueWhenBusy?: boolean }) => void | Promise<boolean | void>;
  queueItems?: ChatQueueItem[];
  onQueueAction?: (id: string, action: ChatQueueAction) => Promise<ChatQueueDraft | boolean>;
  onOptimizePrompt: (draft: string, signal: AbortSignal) => Promise<string>;
  onStop: () => void;
  onPaste: (e: React.ClipboardEvent) => void;
  imgInputRef: React.RefObject<HTMLInputElement | null>;
  docInputRef: React.RefObject<HTMLInputElement | null>;
  onImgChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onDocChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /** 点击附件缩略图查看原图(ImageViewer 挂载在页面层，状态在 viewer-store) */
  onPreviewImage?: (src: string, name: string) => void;
  permissionMode: PermissionMode;
  onPermissionModeChange: (v: PermissionMode) => void;
  chatModel: string;
  onModelChange: (model: string, thinkingLevel?: string) => Promise<void> | void;
  thinkingLevel: string;
  /** 当前模型支持的思考等级，其他模型在悬停时按需读取。 */
  outputMode?: OutputMode;
  onOutputModeChange?: (mode: OutputMode) => void;
  thinkingLevels?: string[] | null;
}

/** 权限三档（主进程 PermissionMode 在渲染层的副本；三档定义见 permission/execution-context.ts） */
export type PermissionMode = "readonly" | "standard" | "full";


/** 档位文案：下拉菜单展示每档边界，避免用户把“标准”与“完全访问”混为一谈。 */
const PERMISSION_LABEL: Record<PermissionMode, { text: string; tip: string; description: string }> = {
  readonly: {
    get text() { return uiText("ui.ChatInput.readOnly"); },
    get tip() { return uiText("ui.ChatInput.readOnlyInspectOrdinaryProjectContentExcluding"); },
    get description() { return uiText("ui.ChatInput.readProjectContentWithoutCommandsChangesOr"); },
  },
  standard: {
    get text() { return uiText("ui.ChatInput.standard"); },
    get tip() { return uiText("ui.ChatInput.standardRunInTheOsSandboxWrites"); },
    get description() { return uiText("ui.ChatInput.recommendedDevelopInsideTheOsSandbox"); },
  },
  full: {
    get text() { return uiText("ui.ChatInput.fullAccess"); },
    get tip() { return uiText("ui.ChatInput.fullAccessNoSandboxOrWorkspaceRestriction"); },
    get description() { return uiText("ui.ChatInput.noSandboxOrWorkspaceRestrictionForOrdinary"); },
  },
};

const PERMISSION_MODES: PermissionMode[] = ["readonly", "standard", "full"];

function PermissionShieldIcon({ mode, className }: { mode: PermissionMode; className?: string }): JSX.Element {
  const ShieldIcon = mode === "full" ? ShieldAlert : mode === "readonly" ? ShieldLock : ShieldCheck;
  return (
    <ShieldIcon size={15} className={className} aria-hidden="true" />
  );
}

/** 输入栏权限选择器：用清晰的三项菜单替代循环开关，且固定定位避免被聊天容器裁切。 */
function PermissionModePicker({ value, onChange }: { value: PermissionMode; onChange: (mode: PermissionMode) => void }): JSX.Element {
  useUiLocale();
  const isWindows = window.electronAPI?.platform === "win32";
  const { report, checking, probeFailed } = useEnvironment({ enabled: isWindows });
  const sandbox = report?.items.find(item => item.id === "winSandbox");
  const label = (mode: PermissionMode) => {
    if (mode !== "standard" || !isWindows || sandbox?.status === "ok") return PERMISSION_LABEL[mode];
    const text = uiText(checking ? "permission.windowsStandardChecking"
      : !report && !probeFailed ? "permission.windowsStandardUnchecked" : "permission.windowsStandardUnavailable");
    const description = sandbox?.detail ?? uiText("permission.windowsStandardNeedsMxc");
    return { text, tip: description, description };
  };
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number; above: boolean } | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setPosition(null);
  }, []);

  const openMenu = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    // 与模型选择器一致：默认向下展开；只有贴近窗口底部时才翻到上方。
    // left 保存触发器中心点，菜单通过 translateX(-50%) 与它水平居中。
    setPosition({ left: rect.left + rect.width / 2, top: rect.bottom + 4, above: false });
    setOpen(true);
  }, []);

  const toggle = useCallback(() => {
    if (open) close();
    else openMenu();
  }, [close, open, openMenu]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [close, open]);

  // 菜单实际尺寸只在挂载后可得：钳制左右边距，窗口底部空间不足时改为向上展开。
  useEffect(() => {
    if (!open || !position || !panelRef.current || !triggerRef.current) return;
    const panel = panelRef.current.getBoundingClientRect();
    const trigger = triggerRef.current.getBoundingClientRect();
    const enoughRoomBelow = trigger.bottom + panel.height + 4 <= window.innerHeight;
    const nextAbove = !enoughRoomBelow;
    const nextLeft = Math.max(panel.width / 2 + 8, Math.min(trigger.left + trigger.width / 2, window.innerWidth - panel.width / 2 - 8));
    const nextTop = nextAbove ? trigger.top - 4 : trigger.bottom + 4;
    if (nextLeft !== position.left || nextTop !== position.top || nextAbove !== position.above) {
      setPosition({ left: nextLeft, top: nextTop, above: nextAbove });
    }
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const selectedIndex = PERMISSION_MODES.indexOf(value);
    requestAnimationFrame(() => optionRefs.current[selectedIndex]?.focus());
  }, [open, value]);

  const moveFocus = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const count = PERMISSION_MODES.length;
    const next = (index + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
    optionRefs.current[next]?.focus();
  };

  const current = label(value);
  const unisolated = (mode: PermissionMode) => mode === "full";
  const iconMode = (mode: PermissionMode) => mode === "standard" && isWindows && sandbox?.status !== "ok" ? "readonly" : mode;
  const color = unisolated(value) ? "text-[var(--color-permission-on)]" : "text-text-secondary";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) openMenu();
          }
        }}
        className={`permission-mode-trigger ${color}`}
        aria-label={uiText("ui.ChatInput.permissionMode", { v0: current.text })}
        data-em-tooltip={value === "standard" && isWindows ? current.tip : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <PermissionShieldIcon mode={iconMode(value)} />
        <span className="permission-mode-trigger-label">{current.text}</span>
        <ChevronDown size={12} className={`permission-mode-chevron ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      {open && position && createPortal(
        <div
          ref={panelRef}
          role="menu"
          aria-label={uiText("ui.ChatInput.choosePermissionMode")}
          className="permission-mode-menu"
          style={{ left: position.left, top: position.top, transform: position.above ? "translate(-50%, -100%)" : "translateX(-50%)" }}
        >
          {PERMISSION_MODES.map((mode, index) => {
            const item = label(mode);
            const selected = mode === value;
            return (
              <button
                key={mode}
                ref={(node) => { optionRefs.current[index] = node; }}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className={`permission-mode-option ${selected ? "is-selected" : ""} ${mode === "full" ? "is-full" : ""}`}
                onClick={() => { onChange(mode); close(); }}
                onKeyDown={(event) => moveFocus(event, index)}
              >
                <span className={`permission-mode-option-icon ${unisolated(mode) ? "text-[var(--color-permission-on)]" : "text-text-secondary"}`}><PermissionShieldIcon mode={iconMode(mode)} /></span>
                <span className="min-w-0 flex-1 text-left">
                  <span className="permission-mode-option-title">{item.text}</span>
                  <span className="permission-mode-option-description">{item.description}</span>
                </span>
                {selected && <Check size={14} strokeWidth={2.4} className="shrink-0 text-accent" aria-label={uiText("ui.ChatInput.selected")} />}
              </button>
            );
          })}

        </div>,
        document.body,
      )}
    </>
  );
}

// 档位值与顺序共用；显示名称由当前界面语言解析。

interface AttachPreviewProps {
  attaches: AttachItem[];
  setAttaches: (a: AttachItem[] | ((prev: AttachItem[]) => AttachItem[])) => void;
  /** 点击图片缩略图查看原图(自实现 ImageViewer,非系统预览);不传则缩略图不可点 */
  onPreview?: (src: string, name: string) => void;
  onRemoveAttachment?: (attachment: AttachItem) => Promise<void>;
}

function AttachPreview_({ attaches, setAttaches, onPreview, onRemoveAttachment }: AttachPreviewProps): JSX.Element {
  return <div className="flex flex-wrap items-end gap-1.5">
    {attaches.map((item,index) => <ChatAttachmentChip key={item.path || index} name={item.name} path={item.path}
      image={item.kind === "image" ? item.dataUrl : undefined} onPreview={onPreview}
      onRemove={() => { void Promise.resolve().then(() => onRemoveAttachment?.(item)).then(() => {
        setAttaches(previous => previous.filter(file => file !== item));
      }).catch(() => toast(uiText("ui.ChatInput.draftSaveFailed"))); }} />)}
  </div>;
}
export const AttachPreview = memo(AttachPreview_);

/** 使用率环的悬浮文案：始终带上当前模型的实际窗口，改参数后一眼能看出是否生效 */
function ctxTip(pct: number | null, windowTokens: number | null): string {
  if (windowTokens === null) return pct === null ? uiText("ui.ChatInput.contextUsage") : uiText("ui.ChatInput.contextUsage2", { v0: Math.round(pct) });
  return pct === null
    ? uiText("ui.ChatInput.contextWindow", { v0: formatTokenWindow(windowTokens) })
    : uiText("ui.ChatInput.contextWindowUsed", { v0: formatTokenWindow(windowTokens), v1: Math.round(pct) });
}

export const ChatInput = memo(function ChatInput({
  projectPath, projectId, active = true, busy, attaches, setAttaches, onRemoveAttachment, pastedDraftStatus, onRetryPastedDraft, onSend, onOptimizePrompt, onStop, onPaste,
  queueItems, onQueueAction,
  imgInputRef, docInputRef, onImgChange, onDocChange, onPreviewImage,
  permissionMode, onPermissionModeChange, chatModel, onModelChange,
  thinkingLevel, thinkingLevels, outputMode, onOutputModeChange,
  sessionId, onStatsClick, draftKey, newConversationDraftKey,
}: ChatInputProps & { sessionId: string; onStatsClick: (anchor: HTMLButtonElement) => void }): JSX.Element {
  useUiLocale();
  const dictationControl=useRef<DictationSendControl>(null);
  const [voicePhase, setVoicePhase] = useState<VoicePhase>("idle");
  const dictationPending = voicePhase !== "idle";
  const [input, setInput, getInput] = useComposerDraft(draftKey, newConversationDraftKey);
  const currentDraft = useRef({ key: draftKey, setInput });
  currentDraft.current = { key: draftKey, setInput };
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const voiceInsertion = useVoiceInsertion(textareaRef, input, getInput, setInput);
  const pendingQueueSend = useRef(false);
  const pendingPastes = useRef(0);
  const pendingRestores = useRef<string[]>([]);
  const [preparingPaste, setPreparingPaste] = useState(false);
  useLayoutEffect(() => { pendingRestores.current = pendingRestores.current.filter(text => !input.includes(text)); }, [input]);
  const assets = useAssets();
  const reference = active ? assets?.selection : null;
  const referenceId = useId();
  const referenceTitle = reference && !reference.messageOnly && "assetId" in reference.target
    ? `${reference.name} · V${reference.target.version}`
    : reference?.name;
  useEffect(() => {
    if (reference && assets?.focusComposer) textareaRef.current?.focus({ preventScroll: true });
  }, [reference, assets?.focusComposer]);
  const providerId = useSettingsStore(s => s.apiProviders?.current);
  // 上下文窗口是模型静态属性(无需会话/网络):打开页面或切模型时主动查一次并填上,
  // 这样即使没有会话、也没有 usage 广播,圆环 hover 也能显示窗口
  useEffect(() => {
    if (!chatModel || !sessionId) return;
    let alive = true;
    window.electronAPI?.agent?.getModelInfo?.(chatModel)
      .then((info) => {
        if (alive && info?.contextWindow) {
          useStatusStore.getState().setCtxPct(sessionId, undefined, info.contextWindow);
        }
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [chatModel, sessionId, providerId]);
  // 附件菜单（回形针按钮弹出：图片/文档二选一）
  const [attachExpanded, setAttachMenuOpen] = useState(false);
  const attachMenuOpen = active && attachExpanded;
  useEffect(() => { if (!active) setAttachMenuOpen(false); }, [active]);
  const attachMenuId = useId();
  const attachTrigger = useRef<HTMLButtonElement>(null);
  const availableModels = useSettingsStore((s) => s.availableModels);
  // 自添加模型用名称展示(值 = 请求标识),官方模型显示目录 name
  const modelLabels = useSettingsStore((s) => s.modelLabels);
  const indicatorOrder = useDelegationStore((s) => s.order);
  const ctxPct = useStatusStore((s) => s.bySession[sessionId]?.ctxPct ?? null);
  const ctxWindow = useStatusStore((s) => s.bySession[sessionId]?.ctxWindow ?? null);
  const compacting = useStatusStore((s) => s.bySession[sessionId]?.compacting ?? false);
  const inputDisabled = compacting;
  const instructionPlaceholder = uiText(projectId ? "ui.ChatInput.projectPlaceholder" : "ui.ChatInput.instructionPlaceholder");
  // 流光环绕动画活跃:回合进行 ∪ 子 Agent 运行 ∪ 后台 shell 运行(替代状态栏常驻符号动画)
  const agentActive = useDelegationStore((s) => s.agentTasks.some((t) => !t.sessionId || t.sessionId === sessionId));
  const shellActive = useDelegationStore((s) => s.shellTasks.some((t) => !t.sessionId || t.sessionId === sessionId));
  const glowActive = active && (busy || agentActive || shellActive);

  // 输入历史导航
  const HISTORY_KEY = "easymint_input_history";
  const inputHistoryRef = useRef<string[]>(
    (() => { try { const v = localStorage.getItem(HISTORY_KEY); return v ? JSON.parse(v) : []; } catch { return []; } })()
  );
  const historyPosRef = useRef(-1);
  const savedInputRef = useRef("");

  const handleInputChange = useCallback((value: string) => {
    setInput(value);
  }, [setInput]);
  const handleComposerPaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (clipboardFiles(event.clipboardData).length) { onPaste(event); return; }
    const text = event.clipboardData.getData?.("text/plain") ?? "";
    if (!isLargePastedText(text)) { onPaste(event); return; }
    event.preventDefault();
    const original = getInput();
    const start = event.currentTarget.selectionStart;
    const end = event.currentTarget.selectionEnd;
    pendingPastes.current++;
    setPreparingPaste(true);
    void Promise.resolve().then(() => window.electronAPI.file.savePastedText(text, draftKey)).then(file => {
      const latest = currentDraft.current.key;
      const moved = draftKey === newConversationDraftKey && latest.startsWith("session:");
      if (mounted.current && (latest === draftKey || moved)) {
        setAttaches(current => current.some(item => item.path === file.path) ? current : [...current, { name: file.name, path: file.path, kind: "doc" }]);
      }
    }).catch(() => {
      const latest = currentDraft.current;
      const moved = draftKey === newConversationDraftKey && latest.key.startsWith("session:");
      const owner = latest.key === draftKey || moved ? latest.key : draftKey;
      if (mounted.current && (latest.key === draftKey || moved)) {
        pendingRestores.current.push(text);
        latest.setInput(current => restorePastedText(current, original, text, start, end));
      }
      else void window.electronAPI.composerDrafts?.recoverPasted?.(owner, original, text, start, end).catch(() => toast(uiText("ui.ChatInput.draftSaveFailed")));
      toast(uiText("ui.ChatInput.pastedTextSaveFailed"));
    }).finally(() => {
      if (--pendingPastes.current === 0) setPreparingPaste(false);
    });
  }, [draftKey, getInput, newConversationDraftKey, onPaste, setAttaches]);
  const applyOptimizedPrompt = useCallback((original: string, result: string) => {
    setInput(current => current === original ? result : current);
    textareaRef.current?.focus({ preventScroll: true });
  }, [setInput]);

  function actOnQueue(id: string, action: ChatQueueAction) {
    void onQueueAction?.(id, action).then(result => {
      if (action !== "edit" || !result || typeof result !== "object") return;
      setInput(current => [current, result.text].filter(Boolean).join("\n\n"));
      setAttaches(current => [...current, ...result.attaches.filter(file => !current.some(item => item.path === file.path))]);
      if (result.reference) assets?.select(result.reference, { focusComposer: true });
      textareaRef.current?.focus({ preventScroll: true });
    }).catch(() => toast(uiText("ui.ChatInput.queueActionFailed")));
  }

  const rememberInput = useCallback((text: string) => {
    const message = text.trim();
    if (!message) return;
    const history = inputHistoryRef.current;
    if (message !== history[0]) { history.unshift(message); if (history.length > 100) history.pop(); }
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch { /* Storage can be disabled. */ }
    historyPosRef.current = -1;
  }, []);

  const enqueueInput = useCallback(async () => {
    if (pendingQueueSend.current) return;
    pendingQueueSend.current = true;
    const text = getInput();
    try {
      if (await onSend(text, { queueWhenBusy: true })) {
        rememberInput(text);
        setInput(current => current === text ? "" : current);
      }
    } catch {
      toast(uiText("ui.ChatInput.queueSendFailed"));
    } finally {
      pendingQueueSend.current = false;
    }
  }, [getInput, onSend, rememberInput, setInput]);

  const sendComposer=()=>{
    if(inputDisabled || pendingQueueSend.current || pendingPastes.current || pendingRestores.current.length || pastedDraftStatus)return;
    const text=getInput();
    if(!text.trim()&&!attaches.length)return;
    rememberInput(text);void onSend(text);setInput("");textareaRef.current?.focus();
  };
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    const enterMode = composerEnterMode({
      key: e.key, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey,
      composing: e.nativeEvent.isComposing, busy, platform: window.electronAPI.platform,
    });
    // ↑↓ 历史导航
    if (e.key === "ArrowUp" && !e.shiftKey) {
      e.preventDefault();
      const hist = inputHistoryRef.current;
      if (hist.length === 0) return;
      if (historyPosRef.current === -1) savedInputRef.current = input;
      const next = historyPosRef.current + 1;
      if (next < hist.length) {
        historyPosRef.current = next;
        setInput(hist[next]!);
      }
    } else if (e.key === "ArrowDown" && !e.shiftKey) {
      e.preventDefault();
      const prev = historyPosRef.current - 1;
      if (prev >= 0) {
        historyPosRef.current = prev;
        setInput(inputHistoryRef.current[prev]!);
      } else if (prev === -1) {
        historyPosRef.current = -1;
        setInput(savedInputRef.current);
      }
    } else if (enterMode) {
      e.preventDefault();
      // busy 时允许发送 = 插话打断（走 steer,对齐 cc interrupt 语义）；仅 inputDisabled 拦截
      if (inputDisabled || pendingQueueSend.current || pendingPastes.current || pendingRestores.current.length || pastedDraftStatus) return;
      if(dictationControl.current?.finishForSend())return;
      const text = getInput();
      if (text.trim() || attaches.length > 0) {
        if (enterMode === "followUp") {
          void enqueueInput();
        } else {
          rememberInput(text);
          void onSend(text);
          setInput("");
        }
        textareaRef.current?.focus();
      }
    }
  }, [input, attaches, onSend, busy, inputDisabled, pastedDraftStatus, getInput, setInput, enqueueInput, rememberInput]);

  const queueModifier = window.electronAPI?.platform === "darwin" ? "⌘" : "Ctrl";
  return <>
    {!!queueItems?.length && <QueuedChatMessages items={queueItems} onAction={actOnQueue} />}
    <ChatInputCard>
      <ComposerActivityGlow active={glowActive} />
      {/* Compact 蒙版 */}
      {compacting && (
        <div className="absolute inset-0 z-float rounded-[var(--radius-lg)] bg-surface/70 backdrop-blur-[2px] flex items-center justify-center">
          <div className="flex items-center gap-2">
            <LoaderCircle className="w-4 h-4 text-accent animate-spin" aria-hidden="true" />
            <span className="text-sm text-text-secondary font-medium">{uiText("ui.ChatInput.compactingContextPleaseWait")}</span>
          </div>
        </div>
      )}
      {/* 上半：输入框 */}
      <div className="input-top">
        {!busy && attaches.length > 0 && <AttachPreview attaches={attaches} setAttaches={setAttaches} onPreview={onPreviewImage} onRemoveAttachment={onRemoveAttachment} />}
        {preparingPaste && <div role="status" className="text-xs text-text-muted">{uiText("ui.ChatInput.preparingPastedText")}</div>}
        {pastedDraftStatus === "loading" && <div role="status" className="text-xs text-text-muted">{uiText("ui.ChatInput.restoringPastedText")}</div>}
        {pastedDraftStatus === "failed" && <div role="alert" className="text-xs text-text-muted">
          {uiText("ui.ChatInput.pastedDraftReadFailed")} <button type="button" className="underline" onClick={onRetryPastedDraft}>{uiText("ui.ChatPanel.retry")}</button>
        </div>}
        {reference && (
          <div className="em-composer-reference" data-em-tooltip={referenceTitle}>
            <AssetGlyph filename={reference.name} kind={reference.stamp?.kind} />
            <span id={referenceId} aria-label={referenceTitle}>{reference.name}</span>
            <button type="button" aria-label={uiText("assets.clear")} data-em-tooltip={uiText("assets.clear")}
              onClick={() => {
                assets?.select(null);
                textareaRef.current?.focus({ preventScroll: true });
              }}>
              <AssetIcon name="close" />
            </button>
          </div>
        )}
        <div className="chat-input-field">
          <ChatTextarea
            ref={textareaRef}
            value={input}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handleComposerPaste}
            placeholder={compacting ? undefined : instructionPlaceholder}
            aria-describedby={reference ? referenceId : undefined}
            rows={4}
            disabled={inputDisabled}
          />
          {!input && !compacting && (
            <div className="chat-input-placeholder" aria-hidden="true">
              {instructionPlaceholder.split(/(☰)/u).map((part, index) =>
                part === "☰" ? <span key={index} className="sb-menu-btn chat-input-menu-symbol"><ProjectMenuIcon /></span> : part
              )}
            </div>
          )}
        </div>
      </div>
      {/* 下半：工具栏 */}
      <div className="input-bar">
        <input ref={imgInputRef} type="file" accept={chatImageAccept} multiple className="hidden" onChange={onImgChange} />
        <input ref={docInputRef} type="file" multiple className="hidden" onChange={onDocChange} accept={chatDocumentAccept} />
        <div className="shrink-0">
          <button
            ref={attachTrigger}
            type="button"
            className="inp-icon-btn"
            disabled={!active}
            aria-label={uiText("ui.ChatInput.attachments")}
            aria-haspopup="dialog"
            aria-expanded={attachMenuOpen}
            aria-controls={attachMenuOpen ? attachMenuId : undefined}
            onClick={() => setAttachMenuOpen((v) => !v)}
          >
            {/* 回形针 */}
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/></svg>
          </button>
          {active&&<ComposerCommands project={projectPath} text={getInput}/>}
          {attachMenuOpen && (
            <ChatAttachmentMenu appearance="balance" anchor={attachTrigger} id={attachMenuId}
              imageLabel={uiText("ui.ChatInput.image")} fileLabel={uiText("ui.ChatInput.document")}
              onClose={() => setAttachMenuOpen(false)}
              onChoose={kind => (kind === "image" ? imgInputRef : docInputRef).current?.click()} />
          )}
        </div>
        {/* 用户待办：想法与计划清单（.easymint/todos.json） */}
        <TodoButton projectPath={projectPath} active={active} />
        <div className="shrink-0 ps-1.5"><PermissionModePicker value={permissionMode} onChange={onPermissionModeChange} /></div>
        {/* 后台指示器胶囊:agent/shell 按出现顺序排列,谁先出现谁靠左;按会话过滤(委派是主会话发起的) */}
        {indicatorOrder.length > 0 && <div className="flex items-center gap-3 shrink-0">
          {indicatorOrder.map((k) => (k === "agent" ? <AgentBar key="agent" sessionId={sessionId} /> : <ShellBar key="shell" sessionId={sessionId} />))}
        </div>}
        <span className="inp-gap" />
        <div className="composer-settings">
          <div className="flex min-w-0 items-center gap-2">
            <PromptOptimizationButton owner={sessionId} active={active && !inputDisabled} draft={input}
              onOptimize={onOptimizePrompt} onOptimized={applyOptimizedPrompt} />
            <PlanUsageButton />
            <Tooltip tip={ctxTip(ctxPct, ctxWindow)} className="shrink-0">
              <button type="button" className="ctx-ring cursor-pointer" aria-label={ctxTip(ctxPct, ctxWindow)} aria-haspopup="dialog" onClick={(event) => onStatsClick(event.currentTarget)}>
                <svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true">
                  <circle className="ctx-ring-track" cx="10" cy="10" r="8"/>
                  <circle className="ctx-ring-fill" cx="10" cy="10" r="8"
                    strokeDasharray="50.27" strokeDashoffset={ctxPct === null ? 50.27 : 50.27 * (1 - ctxPct / 100)}/>
                </svg>
              </button>
            </Tooltip>
            <ChatModelPicker key={providerId} active={active} model={chatModel} models={availableModels} labels={modelLabels}
              thinkingLevel={thinkingLevel} thinkingLevels={thinkingLevels} onSelect={onModelChange}
              outputMode={outputMode} onOutputModeChange={onOutputModeChange} />
          </div>
          <div className="composer-send-controls flex shrink-0 items-center gap-2">
            <VoiceInputButton active={active && !inputDisabled} owner={draftKey} onStart={voiceInsertion.begin} onText={voiceInsertion.insert} control={dictationControl} onPhaseChange={setVoicePhase} onReadyToSend={sendComposer} />
            {inputDisabled ? (
              <ChatSendButton disabled />
            ) : busy && !dictationPending && !input.trim() && attaches.length === 0 ? (
              // 忙碌且无输入 → 打断按钮；有输入 → 发送按钮（插话打断）
              <button type="button" onClick={onStop} className="stop-btn" aria-label={uiText("ui.AgentBar.stop")}><Square fill="currentColor" stroke="none" className="w-4 h-4" aria-hidden="true" /></button>
            ) : (
              <Tooltip tip={<span className="queue-shortcut-tip">
                {uiText("ui.ChatInput.queueShortcut")}
                <span className="queue-shortcut-keys"><kbd>{queueModifier}</kbd><kbd>Enter</kbd></span>
              </span>}>
                <ChatSendButton
                  transcribing={voicePhase === "transcribing"}
                  disabled={preparingPaste || !!pastedDraftStatus || (!dictationPending && !input.trim() && attaches.length === 0)}
                  onClick={() => {
                    if (pendingQueueSend.current || pendingPastes.current || pendingRestores.current.length || pastedDraftStatus) return;
                    if(!dictationControl.current?.finishForSend())sendComposer();
                  }}
                />
              </Tooltip>
            )}
          </div>
        </div>
      </div>
    </ChatInputCard>
  </>;
});
