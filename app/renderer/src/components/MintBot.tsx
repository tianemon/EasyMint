import type { MintBotMessage } from "@shared/mintbot";
import { MiBoAvatar } from "./MiBoAvatar";
import { MintBotSettings } from "./settings/MintBotSettings";
import { ContextMenu, type ContextMenuData } from "./ContextMenu";
import { setCharacterHidden, useMintBotLauncherLayout } from "../stores/mintbot-launcher-layout";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { DEFAULT_MINTBOT_NAME, MINTBOT_NAP_STYLE, type MintBotAttachment, type MintBotCachedHistory, type MintBotProfile, type MintBotView } from "@shared/mintbot";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { attachmentFormat, checkAttachmentCount, checkAttachmentSize } from "@shared/mintbot-attachments";
import { clipboardFiles } from "../lib/clipboard-files";
import { isLargePastedText, restorePastedText } from "@shared/pasted-text";
import { ChatAttachmentChip } from "./ChatAttachmentChip";
import { ImageViewer, type ImageViewerState } from "./ImageViewer";
import { ChatInputCard, ChatSendButton, ChatTextarea } from "./ChatInputCard";
import { VoiceInputButton } from "./VoiceInputButton";
import { appendVoiceTranscript } from "../lib/voice-capture";
import { useComposerDraft } from "../lib/use-composer-draft";
import { TextBlockView } from "./ChatBlocks";
import { CopyBubbleBtn } from "./ChatBubbleActions";
import { SentChatAttachments } from "./SentChatAttachments";
import { UserMessageText } from "./UserMessageText";
import { ChatAttachmentMenu } from "./ui/ChatAttachmentMenu";
import { useMintBotLauncherDrag } from "./useMintBotLauncherDrag";
import { WindowControls } from "./WindowControls";
import { MintBotTasks } from "./MintBotTasks";
import { MintBotSetup } from "./MintBotSetup";
import { toast } from "./ui/Toast";
import "./mintbot.css";

export function MintBotLauncher({ sessionId }: { sessionId?: string }): JSX.Element | null {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [profile, setProfile] = useState<MintBotProfile>();
  const [unread, setUnread] = useState(0);
  const [activation, setActivation] = useState(0);
  const [enabled,setEnabled]=useState(false);
  const layout = useMintBotLauncherLayout();
  const appearance = layout.style ?? profile?.style;
  const drag = useMintBotLauncherDrag(layout.position, enabled && !layout.hidden, () => toast(uiText("mintbot.layoutSaveFailed")));
  const launcher = useRef<HTMLButtonElement>(null);
  const floating = useRef<HTMLButtonElement>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuData | null>(null);
  const report = (error: unknown) => toast(appText(error instanceof Error ? error.message : String(error)));

  useEffect(() => {
    if (!api) return;
    let revision=0;
    const refresh = () => {
      const token=++revision;
      void api.availability().then(async state => {
        const [nextProfile, count] = state.enabled
          ? await Promise.all([api.profile(), api.unread?.().catch(error => { console.error(error); return 0; }) ?? 0])
          : [undefined,0] as const;
        if (token !== revision) return;
        if (!state.enabled) {
          if (document.activeElement === launcher.current || document.activeElement === floating.current) {
            launcher.current?.closest(".shell-v3")?.querySelector("main")?.focus({preventScroll:true});
          }
          setContextMenu(null);
        }
        setEnabled(state.enabled);
        setProfile(nextProfile);
        setUnread(count);
      }).catch(console.error);
    };
    const off = api.onChange(refresh);
    refresh();
    return () => { ++revision; off(); };
  }, [api]);

  if (!enabled)return null;
  const name = profile?.name ?? DEFAULT_MINTBOT_NAME;
  const label = unread ? name + " · " + uiText("ui.MintBot.unread", { count: unread }) : name;
  const unreadLabel = unread > 99 ? "99+" : unread;
  const floatingTitle = uiText("mintbot.floatingHint", {name});
  const floatingBadge = unread > 0 ? <svg className="mintbot-floating-unread" viewBox="0 0 32 32" aria-hidden="true">
    <circle cx="16" cy="14" r="13" />
    <path d="M11 23h10l-4.3 6a.85.85 0 0 1-1.4 0z" />
    <text x="16" y="14" textAnchor="middle" dominantBaseline="central">{unreadLabel}</text>
  </svg> : null;

  function openChat() {
    if (appearance === MINTBOT_NAP_STYLE) setActivation(value => value + 1);
    void api.open(sessionId).catch(report);
  }

  function showMenu(button: HTMLButtonElement, x: number, y: number, anchor?: HTMLElement) {
    const items: ContextMenuData["items"] = [
      { id: "settings", label: uiText("environment.settings"), onClick: () => { void api.open(sessionId, true).catch(report); } },
    ];
    if (button === floating.current) {
      items.unshift({ id: "hide", label: uiText("mintbot.hide"), onClick: () => {
        try {
          setCharacterHidden(true);
          launcher.current?.focus({ preventScroll: true });
        } catch { toast(uiText("mintbot.layoutSaveFailed")); }
      } });
    }
    setContextMenu({ x, y, anchor, items });
  }

  function onContextMenu(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    showMenu(event.currentTarget, event.clientX, event.clientY);
  }

  function onContextKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      showMenu(event.currentTarget, 0, 0, event.currentTarget);
    }
  }

  return (
    <>
      <button
        type="button"
        className="sb-action mintbot-launcher"
        ref={launcher}
        aria-label={label}
        title={uiText("mintbot.launcherHint", {name})}
        aria-haspopup="menu"
        onClick={openChat}
        onContextMenu={onContextMenu}
        onKeyDown={onContextKey}
      >
        <span className="sb-action-icon" aria-hidden="true">
          <MiBoAvatar style={appearance} size={24} />
        </span>
        <span className="sb-action-label">{name}</span>
        {unread > 0 && <span className="mintbot-unread" aria-hidden="true">{unreadLabel}</span>}
      </button>
      {!layout.hidden && createPortal(
        <div className="mintbot-dock" ref={drag.area}>
          <button type="button" className="mintbot-floating-companion" ref={floating}
            style={drag.style} data-dragging={drag.dragging || undefined} {...drag.handlers}
            aria-label={uiText("mintbot.floatingHint", {name: label})} title={floatingTitle} aria-haspopup="menu"
            onClick={openChat} onContextMenu={onContextMenu} onKeyDown={onContextKey}>
            <MiBoAvatar style={appearance} size={layout.size} companion badge={floatingBadge} activation={activation} />
          </button>
        </div>,
        document.body,
      )}
      {contextMenu && <ContextMenu keyboard borderless menu={contextMenu} onClose={() => setContextMenu(null)} />}
    </>
  );
}

// Keep only the retry identity and a digest of the original request across window recreation.
const retryStorage = "mintbot.pending-request";
const sendTimeout = 10_000;
const readReceiptDuration = 1_000;

type SendAttempt = { id: symbol; finish: (error?: string) => void };
type PendingDelivery = { instanceId?: string; generation: string; accept: () => void };
type SendFailure = { attemptId?: symbol; topicId?: string; message: string };
type TopicSend = { topicId: string; text: string; clearDraft: () => boolean };

async function requestKey(text: string, project?: string, session?: string, fingerprints: string[] = []) {
  const bytes = new TextEncoder().encode(JSON.stringify([text, project, session, ...fingerprints]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function MessageReaction({emoji}: {emoji:string}) {
  return <span className="mintbot-reaction" role="img" aria-label={uiText("ui.MintBot.reaction",{emoji})}>{emoji}</span>;
}

function SentAttachments({ messageRef, imageCount, fileNames, reaction, onPreview, available }: {
  messageRef: string; imageCount: number; fileNames: string[]; reaction?: string; onPreview: (src:string)=>void; available: boolean;
}) {
  const container=useRef<HTMLDivElement>(null);
  const [images,setImages]=useState<string[]>([]);
  const [reservedHeight,setReservedHeight]=useState(0);

  useEffect(() => {
    if(!available || !imageCount)return;
    let revision=0;
    const load=()=>{
      const request=++revision;
      void window.electronAPI.mintBot.sentAttachmentImages(messageRef).then(next=>{
        if(request!==revision)return;
        setImages(next);
        setReservedHeight(0);
      }).catch(error=>console.warn("[mintbot] Sent attachments unavailable:",error));
    };
    const element=container.current;
    if(!element || typeof IntersectionObserver==="undefined"){
      load();
      return ()=>{revision++;};
    }
    const observer=new IntersectionObserver(([entry])=>{
      if(entry?.isIntersecting) load();
      else{
        revision++;
        // Reserve the attachment row while releasing offscreen image data.
        setReservedHeight(element.getBoundingClientRect().height);
        setImages([]);
      }
    });
    observer.observe(element);
    return ()=>{revision++;observer.disconnect();};
  },[available,imageCount,messageRef]);

  return <SentChatAttachments anchor={container} reservedHeight={reservedHeight}
    images={Array.from({length:imageCount}, (_, index) => available
      ? {src:images[index]} : {src:null,name:uiText("mintbot.historyImage")})}
    fileNames={fileNames} onPreview={onPreview}>
    {reaction && <MessageReaction emoji={reaction}/>}
  </SentChatAttachments>;
}

const ChatLine = memo(function ChatLine({ role, text, reaction, attachments, attachedFileNames, imageCount=0, messageRef, issue, files, noticeId, replyTopic, profile, onChooseStyle, onReply, onOpenTopic, onPreview, readReceipt, live = true }: MintBotMessage & {
  messageRef: string; profile?: MintBotProfile; onChooseStyle: () => void; onReply?:(id:string,text:string)=>void; live?: boolean;
  onOpenTopic?:(id:string)=>void; onPreview:(src:string)=>void;
  readReceipt?: boolean;
}) {
  const [error,setError] = useState("");
  const [copyVisible, setCopyVisible] = useState(false);
  const replyBody = useRef<HTMLDivElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  function revealCopy() {
    clearTimeout(copyTimer.current);
    setCopyVisible(true);
    copyTimer.current = setTimeout(() => setCopyVisible(false), 2000);
  }

  function hideCopy() {
    clearTimeout(copyTimer.current);
    setCopyVisible(false);
  }

  function copyText() {
    const body = replyBody.current;
    if (!body) return "";
    // Chromium serializes rendered line breaks and skips collapsed text. Hide Markdown controls during the read.
    body.dataset.copying = "";
    try { return body.innerText; }
    finally { delete body.dataset.copying; }
  }
  const deliveries = files?.map(file => <button key={file.id} type="button" className="settings-action"
    disabled={!live} title={file.path} onClick={() => { void window.electronAPI.mintBot.openDelivery(file.id).catch(e => setError(appText(String(e)))); }}>
    {file.path.split(/[/\\]/u).at(-1)}</button>);
  if (role === "user") {
    const fileNames=attachedFileNames ?? (!imageCount && attachments ? [attachments] : []);
    const showBubble=!!(text || deliveries?.length || issue || error);
    return <div className="mintbot-user-row">
      {replyTopic && onOpenTopic && <button type="button" className="mintbot-topic-caption" title={replyTopic.title}
        onClick={()=>onOpenTopic(replyTopic.id)}><span aria-hidden="true">↪</span><span>{replyTopic.title}</span></button>}
      {(imageCount>0 || fileNames.length>0) && <SentAttachments messageRef={messageRef}
        imageCount={imageCount} fileNames={fileNames} reaction={showBubble ? undefined : reaction} onPreview={onPreview} available={live} />}
      {showBubble && (
        <div className="msg-bubble-user rounded-[var(--radius-lg)] rounded-br-[4px] px-[14px] py-1.5 leading-[1.55] min-w-0">
          {reaction && <MessageReaction emoji={reaction}/>}
          {text && <UserMessageText text={text} />}
          {deliveries}
          {(issue || error) && <p role="alert">{appText(issue || error)}</p>}
        </div>
      )}
      {readReceipt && <small className="mintbot-read-receipt" role="status">{uiText("mintbot.messageRead")}</small>}
    </div>;
  }
  return <div className="mintbot-reply">
    <div className="msg-assistant-identity mintbot-reply-identity">
      <button type="button" className="mintbot-chat-avatar" aria-label={uiText("mintbot.appearance")} onClick={onChooseStyle} disabled={!live}>
        <MiBoAvatar style={profile?.style} size={32} />
      </button>
      <span>{profile?.name ?? DEFAULT_MINTBOT_NAME}</span>
    </div>
    <div className="mintbot-reply-row" onPointerLeave={hideCopy}>
      <div className="mintbot-reply-bubble msg-bubble-agent" onPointerEnter={revealCopy} tabIndex={text ? 0 : undefined}>
        <div className="mintbot-reply-body msg-conclusion" ref={replyBody}>
          <TextBlockView block={{ kind: "text", text }} />
        </div>
        {deliveries}
        {error && <p role="alert">{error}</p>}
      </div>
      {text && <div className="mintbot-reply-actions">
        <div className="mintbot-copy-action" data-visible={copyVisible}><CopyBubbleBtn text={copyText} /></div>
        {noticeId && onReply && <button type="button" className="settings-action" onClick={()=>onReply(noticeId,text)}>{uiText("ui.MintBot.replyToReport")}</button>}
      </div>}
    </div>
  </div>;
});

function DraftAttachment({file,disabled,onRemove,onPreview,onError}:{
  file:MintBotAttachment; disabled:boolean; onRemove:()=>void;
  onPreview:(src:string,name:string)=>void; onError:(message:string)=>void;
}) {
  const [image,setImage] = useState<string>();
  useEffect(() => {
    if (!file.isImage) return;
    let mounted=true;
    void window.electronAPI.mintBot.attachmentImage(file.id)
      .then(src => { if (mounted) setImage(src); })
      .catch(error => { if (mounted) onError(appText(error instanceof Error ? error.message : String(error))); });
    return () => { mounted=false; };
  },[file.id,file.isImage,onError]);
  return <ChatAttachmentChip name={file.name} image={image} onPreview={onPreview} onRemove={onRemove} disabled={disabled}/>;
}

export function MintBotWindow(): JSX.Element {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [view, setView] = useState<MintBotView>();
  const [cached, setCached] = useState<MintBotCachedHistory>();
  const displayed = view ?? cached;
  const [link, setLink] = useState<import("@shared/mibo-runtime").MiBoLinkStatus>();
  const appearance = useMintBotLauncherLayout().style;
  const miboDraftKey = link?.instanceId ? "mibo:" + link.instanceId : "mibo";
  const [input, setInput, getInput] = useComposerDraft(miboDraftKey, link?.mode === "local" ? "mibo" : undefined);
  const currentDraft = useRef({ key:miboDraftKey, setInput, local:link?.mode === "local" });
  currentDraft.current = { key:miboDraftKey, setInput, local:link?.mode === "local" };
  const mounted = useRef(true);
  const instance = useRef<string | undefined>(undefined);
  const liveGeneration = useRef<string | undefined>(undefined);
  const [quoted,setQuoted] = useState<{id:string;text:string;generation:string}>();
  const currentQuote = useRef(quoted);
  currentQuote.current = quoted;
  const replyTo = quoted?.generation === view?.generation ? quoted : undefined;
  function quoteReport(id:string,text:string) {
    if (!view) return;
    setQuoted({id,text,generation:view.generation});
    textarea.current?.focus();
  }
  const textarea = useRef<HTMLTextAreaElement>(null);
  const lastActivity = useRef(0);
  function noteActivity(){
    if(!link || link.state === "offline" || link.state === "unconfigured" || Date.now()-lastActivity.current<1000)return;
    lastActivity.current=Date.now();
    void api.activity().catch(console.error);
  }
  const [sending, setSending] = useState(false);
  const [sendFailure, setSendFailure] = useState<SendFailure>();
  const activeSend = useRef<SendAttempt | undefined>(undefined);
  const latestSend = useRef<symbol | undefined>(undefined);
  const pendingDeliveries = useRef(new Map<string, PendingDelivery>());
  const confirmedDeliveries = useRef(new Set<string>());
  const [readReceipts, setReadReceipts] = useState<ReadonlySet<string>>(() => new Set());
  const receiptTimers = useRef(new Map<string, number>());
  const clearReceiptTimers = useCallback(() => {
    for (const timer of receiptTimers.current.values()) window.clearTimeout(timer);
    receiptTimers.current.clear();
  }, []);
  const resetDelivery = useCallback(() => {
    pendingDeliveries.current.clear();
    confirmedDeliveries.current.clear();
    clearReceiptTimers();
    setReadReceipts(new Set());
    setSendFailure(undefined);
    activeSend.current?.finish(uiText("mintbot.historySendRetry"));
  }, [clearReceiptTimers]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeSend.current?.finish();
      pendingDeliveries.current.clear();
      clearReceiptTimers();
    };
  }, [clearReceiptTimers]);
  const confirmDelivery = useCallback((requestId: string, generation: string) => {
    const receipt = pendingDeliveries.current.get(requestId);
    if (!mounted.current || !receipt || receipt.instanceId !== instance.current ||
      receipt.generation !== generation || liveGeneration.current !== generation) return false;
    pendingDeliveries.current.delete(requestId);
    if (!confirmedDeliveries.current.has(requestId)) {
      confirmedDeliveries.current.add(requestId);
      setReadReceipts(current => new Set(current).add(requestId));
    }
    receipt.accept();
    return true;
  }, []);
  const [panel, setPanel] = useState<"settings" | "styles" | "tasks" | undefined>(() =>
    new URLSearchParams(window.location.hash.split("?")[1]).has("settings") ? "settings" : undefined);
  useEffect(() => api.onOpenSettings?.(() => setPanel("settings")), [api]);
  const [topicJump,setTopicJump]=useState<string>();
  const taskAnchor = useRef<HTMLButtonElement>(null);
  const openTopic=useCallback((id:string)=>{setTopicJump(id);setPanel("tasks");},[]);
  const chooseStyle = useCallback(() => setPanel("styles"), []);
  const historyLimit = useRef(80);
  const refreshView = useRef<(again?: boolean) => Promise<MintBotView | undefined>>(undefined);
  const pendingRetries = useRef(new Map<string,{key:string;id:string}>());
  const [files, setFiles] = useState<MintBotAttachment[]>([]);
  const filesRef = useRef<MintBotAttachment[]>([]);
  const updateFiles = (value: MintBotAttachment[] | ((current: MintBotAttachment[]) => MintBotAttachment[])) => {
    const next = typeof value === "function" ? value(filesRef.current) : value;
    filesRef.current = next;
    setFiles(next);
  };
  const [changingAttachments, setChangingAttachments] = useState(false);
  const attachmentQueue = useRef(Promise.resolve());
  const pendingAttachments = useRef(0);
  const pendingRestores = useRef<string[]>([]);
  useLayoutEffect(() => { pendingRestores.current = pendingRestores.current.filter(text => !input.includes(text)); }, [input]);
  const [preview,setPreview] = useState<ImageViewerState | null>(null);
  const closePreview = useCallback(() => setPreview(null),[]);
  const openPreview = useCallback((src:string,name:string) => setPreview({src,name}),[]);
  const openSentImage = useCallback((src:string) => setPreview({src,fitToWindow:true}),[]);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const attachmentsTrigger = useRef<HTMLButtonElement>(null);
  const attachmentsMenuId = useId();
  const attachmentRevision = useRef(0);
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const messages = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const count = displayed?.messages.length ?? 0;
  const latestMessage = displayed?.messages.at(-1)?.ref;
  const followLatest = useRef(true);
  const acknowledged = useRef<{ generation: string; count: number }>(undefined);
  const generation = view?.generation;
  const replyCount = view?.replyCount;
  const markVisibleReplies = useCallback(() => {
    if (!generation || !replyCount || panel || !followLatest.current || !document.hasFocus() || document.hidden) return;
    const list = messages.current;
    if (!list || list.scrollHeight - list.scrollTop - list.clientHeight >= 48) return;
    if (acknowledged.current?.generation === generation && acknowledged.current.count >= replyCount) return;
    void api.markRead(generation,replyCount).then(accepted => {
      if (accepted && (acknowledged.current?.generation !== generation || acknowledged.current.count < replyCount)) {
        acknowledged.current = { generation, count: replyCount };
      }
    }).catch(console.error);
  },[api,generation,panel,replyCount]);
  const busy = !!view && (sending || view.busy);
  const canSend = link?.state === "connected" && !sending && !changingAttachments && (input.trim().length > 0 || files.length > 0);
  const showSetup = link?.state === "unconfigured" || (!displayed && link?.state === "offline");
  const showingSettings = (panel === "settings" || panel === "styles") && !!displayed;
  useEffect(() => {
    if (!view || showingSettings || !readReceipts.size) return;
    // Start the timer after the accepted message is rendered, even if its RPC arrived first.
    for (const { requestId, role } of view.messages) {
      if (role !== "user" || !requestId || !readReceipts.has(requestId) || receiptTimers.current.has(requestId)) continue;
      receiptTimers.current.set(requestId, window.setTimeout(() => {
        receiptTimers.current.delete(requestId);
        setReadReceipts(current => {
          const next = new Set(current);
          next.delete(requestId);
          return next;
        });
      }, readReceiptDuration));
    }
  }, [view, readReceipts, showingSettings]);
  useEffect(() => {
    let active = true;
    let refreshAgain = false;
    let pending: Promise<MintBotView | undefined> | undefined;
    let live: MintBotView | undefined;

    async function load() {
      const limit = historyLimit.current;
      const selectedAtRequest = attachmentRevision.current;
      try {
        const availability = await api.availability();
        if (!active) return;
        const state = availability.link ?? { state: "connected" as const };
        if (state.instanceId !== instance.current) {
          if (instance.current) setPanel(undefined);
          instance.current = state.instanceId;
          liveGeneration.current = undefined;
          resetDelivery();
          live = undefined;
          setView(undefined);
          setCached(undefined);
          updateFiles([]);
          setQuoted(undefined);
        }
        const offline = state.state === "offline" || state.state === "unconfigured";
        if (!offline) setLink(state);
        if (offline && live) {
          setCached(live);
          live = undefined;
          setView(undefined);
        } else if (!live && state.mode === "remote" && state.instanceId && api.cachedHistory) {
          const copy = await api.cachedHistory(state.instanceId, limit).catch(() => undefined);
          if (!active) return;
          if (copy) setCached(copy);
        }
        if (offline) { setLink(state); setSyncError(""); return; }
        const next = await api.view(limit);
        if (!active) return;
        if (liveGeneration.current !== undefined && liveGeneration.current !== next.generation) resetDelivery();
        liveGeneration.current = next.generation;
        live = next;
        setView(next);
        setCached(undefined);
        setSyncError("");
        if (selectedAtRequest === attachmentRevision.current) updateFiles(next.draftAttachments ?? []);
        if (pendingDeliveries.current.size) for (const message of next.messages) {
          if (message.role === "user" && message.requestId) confirmDelivery(message.requestId, next.generation);
        }
        return next;
      } catch (reason) {
        if (active) setSyncError(appText(reason instanceof Error ? reason.message : String(reason)));
      }
    }

    function refresh(again = false) {
      if (pending) {
        refreshAgain ||= again;
        return pending;
      }
      pending = load().finally(() => {
        pending = undefined;
        if (active && refreshAgain) {
          refreshAgain = false;
          void refresh();
        }
      });
      return pending;
    }

    refreshView.current = refresh;
    const off = api.onChange(() => { void refresh(true); });
    void refresh();
    return () => { active = false; refreshView.current = undefined; off(); };
  }, [api, confirmDelivery, resetDelivery]);

  const scrollToLatest = useCallback(() => {
    const list = messages.current;
    if (list && followLatest.current) list.scrollTop = list.scrollHeight;
  }, []);

  useLayoutEffect(scrollToLatest, [scrollToLatest, count, latestMessage, busy]);

  useLayoutEffect(() => {
    const list = messages.current, content = thread.current;
    if (!list || !content || typeof ResizeObserver === "undefined") return;
    // Image previews load after the message, and the composer can change the viewport height.
    const observer = new ResizeObserver(scrollToLatest);
    observer.observe(content);
    observer.observe(list);
    return () => observer.disconnect();
  }, [scrollToLatest, showSetup]);

  useEffect(() => {
    const frame = requestAnimationFrame(markVisibleReplies);
    window.addEventListener("focus", markVisibleReplies);
    document.addEventListener("visibilitychange", markVisibleReplies);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("focus", markVisibleReplies);
      document.removeEventListener("visibilitychange", markVisibleReplies);
    };
  }, [markVisibleReplies]);

  async function send(topicMessage?: TopicSend): Promise<void> {
    const currentInput = getInput();
    const canSendCurrent = link?.state === "connected" && !sending && !changingAttachments && (currentInput.trim().length > 0 || filesRef.current.length > 0);
    if (activeSend.current || (topicMessage ? !view || !topicMessage.text.trim() : !canSendCurrent || pendingAttachments.current || pendingRestores.current.length)) {
      if (topicMessage) setSendFailure({topicId: topicMessage.topicId, message: uiText("ui.MintBot.topicSendBusy")});
      return;
    }
    const text = (topicMessage?.text ?? currentInput).trim();
    const topicId = topicMessage?.topicId;
    const sentFiles = topicMessage ? [] : filesRef.current;
    const replyToNotice = topicMessage ? undefined : replyTo?.id;
    const storageKey = topicId ? retryStorage + ":" + topicId : retryStorage;
    const expectedInstance = link?.instanceId;
    const expectedGeneration = displayed?.generation;
    const attachmentIds = sentFiles.map(file => file.id);
    const sentAttachmentRevision = attachmentRevision.current;

    return new Promise<void>(resolve => {
      const attempt: SendAttempt = {
        id: Symbol(),
        finish(message) {
          if (activeSend.current !== attempt) return;
          window.clearTimeout(timeout);
          activeSend.current = undefined;
          if (mounted.current) {
            setSending(false);
            if (message) setSendFailure({attemptId: attempt.id, topicId, message});
          }
          resolve();
        },
      };
      const timeout = window.setTimeout(() => attempt.finish(uiText("mintbot.sendTimedOut")), sendTimeout);
      activeSend.current = attempt;
      latestSend.current = attempt.id;
      followLatest.current = true;
      setSending(true);
      setError("");
      setSendFailure(undefined);

      function clearSentDraft() {
        if (latestSend.current !== attempt.id) return false;
        if (topicMessage) {
          const cleared = topicMessage.clearDraft();
          if (cleared) setPanel(current => current === "tasks" ? undefined : current);
          return cleared;
        }
        const matches = getInput() === currentInput && currentQuote.current === quoted &&
          attachmentRevision.current === sentAttachmentRevision;
        if (matches) {
          setInput("");
          setQuoted(undefined);
        }
        attachmentRevision.current++;
        updateFiles(current => current.filter(file => !attachmentIds.includes(file.id)));
        return matches;
      }

      async function submit() {
        // A cached transcript is sufficient to display history. Sending requires a live boundary.
        const ready = view ?? await refreshView.current?.();
        if (activeSend.current !== attempt) return;
        if (!ready || instance.current !== expectedInstance || (expectedGeneration && ready.generation !== expectedGeneration)) {
          throw new Error(uiText("mintbot.historySendRetry"));
        }
        const target = ready.target;
        const key = await requestKey(text, JSON.stringify([expectedInstance, ready.generation, target?.projectId, replyToNotice, topicId]),
          target?.sessionId, sentFiles.map(file => file.fingerprint));
        if (activeSend.current !== attempt) return;
        let retry = pendingRetries.current.get(storageKey);
        if (!retry) {
          try { retry = JSON.parse(localStorage.getItem(storageKey) ?? "null") ?? undefined; }
          catch { /* Storage may be unavailable. The live window still retains its request ID. */ }
        }
        const request = retry?.key === key ? retry : { key, id: crypto.randomUUID() };
        const requestId = request.id;
        pendingRetries.current.set(storageKey, request);
        try { localStorage.setItem(storageKey, JSON.stringify(request)); } catch { /* use live retry identity */ }

        function forgetRetry() {
          if (pendingRetries.current.get(storageKey)?.id !== requestId) return;
          pendingRetries.current.delete(storageKey);
          try { localStorage.removeItem(storageKey); } catch { /* storage disabled */ }
        }

        const delivery: PendingDelivery = {
          instanceId: expectedInstance,
          generation: ready.generation,
          accept() {
            setSendFailure(current => current?.attemptId === attempt.id ? undefined : current);
            if (clearSentDraft()) forgetRetry();
            attempt.finish();
          },
        };
        pendingDeliveries.current.set(requestId, delivery);
        const receipt = await api.send(text, requestId, { projectId: target?.projectId ?? null, sessionId: target?.sessionId },
          attachmentIds, {generation: ready.generation, sequence: ready.sequence, instanceId: expectedInstance, replyToNotice, topicId});
        if (receipt === "accepted") {
          if (confirmDelivery(requestId, ready.generation)) void refreshView.current?.(true);
          return;
        }
        if (receipt !== "recorded") throw new Error(uiText("mintbot.historySendRetry"));
        if (pendingDeliveries.current.get(requestId) === delivery) {
          pendingDeliveries.current.delete(requestId);
          if (activeSend.current !== attempt) return;
          if (!topicMessage) {
            if (clearSentDraft()) forgetRetry();
            setTopicJump(undefined);
            setPanel("tasks");
          }
          attempt.finish(uiText("ui.MintBot.partialReceipt"));
        }
      }
      void submit().catch(reason => attempt.finish(appText(reason instanceof Error ? reason.message : String(reason))));
    });
  }


  function changeAttachments(change:()=>Promise<void>, onError?:()=>void) {
    pendingAttachments.current++;
    setChangingAttachments(true);
    setError("");
    attachmentQueue.current = attachmentQueue.current.then(change).catch(error => {
      onError?.();
      const reason = appText(error instanceof Error ? error.message : String(error));
      setError(onError ? `${uiText("ui.ChatInput.pastedTextSaveFailed")} ${reason}` : reason);
    }).finally(() => {
      if (--pendingAttachments.current === 0) setChangingAttachments(false);
    });
  }

  function addAttachments(load:()=>Promise<MintBotAttachment[]>, onError?:()=>void, owner?:string) {
    changeAttachments(async () => {
      const selected = await load();
      if (!selected.length) return;
      const latest = currentDraft.current;
      const moved = owner === "mibo" && latest.local && latest.key.startsWith("mibo:");
      if (owner && (!mounted.current || (owner !== latest.key && !moved))) return;
      attachmentRevision.current++;
      updateFiles(previous => [...new Map([...previous,...selected].map(file => [file.id,file])).values()]);
    }, onError);
  }

  function importFiles(incoming:File[], options?: { pastedText?: true; onError?:()=>void; owner?:string }) {
    if (!incoming.length) return;
    addAttachments(async () => {
      checkAttachmentCount(incoming.length);
      for (const file of incoming) if (!options?.pastedText) checkAttachmentSize(file.size,attachmentFormat(file.name,file.type));
      const uploads = await Promise.all(incoming.map(async file => ({
        name:file.name, type:file.type, data:await file.arrayBuffer(),
        ...(options?.pastedText ? { pastedText: true as const } : {}),
      })));
      return api.addAttachments(uploads);
    }, options?.onError, options?.owner);
  }

  function remove(id:string) {
    changeAttachments(async () => {
      await api.removeAttachment(id);
      attachmentRevision.current++;
      updateFiles(previous => previous.filter(file => file.id !== id));
    });
  }

  const displayProfile = displayed && { ...displayed.profile, style: appearance ?? displayed.profile.style };
  const name = displayProfile?.name ?? DEFAULT_MINTBOT_NAME;
  const inputLabel = uiText("ui.MintBot.placeholder", { name });
  const composeError = (sendFailure?.topicId === undefined ? sendFailure?.message : undefined) ||
    error || syncError || appText(view?.inputError);
  function stopReply() {
    if (view?.turnId) void api.stopReply(view.turnId).catch(error => setError(appText(String(error))));
  }
  if (showSetup) {
    return <main className="mintbot-window" aria-label={name}>
      <header className="tabbar-v3 mintbot-header"><WindowControls includeLinux /></header>
      <MintBotSetup offline={link.state === "offline"} paused={link.paused} />
    </main>;
  }
  return (
    <main className="mintbot-window" aria-label={name} onFocus={noteActivity} onPointerDown={noteActivity} onWheel={noteActivity}>
      <header className="tabbar-v3 mintbot-header">
        {showingSettings && <button type="button" className="sb-menu-btn mintbot-settings-back no-drag"
          title={uiText("ui.MintBot.back")} aria-label={uiText("ui.MintBot.back")} onClick={() => setPanel(undefined)}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
        </button>}
        {!showingSettings && <div className="mintbot-header-actions no-drag">
          <button type="button" className="sb-menu-btn" ref={taskAnchor}
            title={uiText("ui.MintBot.tasks")} aria-label={uiText("ui.MintBot.tasks")}
            aria-haspopup="dialog"
            aria-expanded={panel === "tasks"} aria-controls={panel === "tasks" ? "mintbot-tasks" : undefined}
            disabled={!view} onClick={() => {setTopicJump(undefined);setPanel(current => current === "tasks" ? undefined : "tasks");}}>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M13 5h8" /><path d="M13 12h8" /><path d="M13 19h8" />
              <path d="m3 17 2 2 4-4" /><path d="m3 7 2 2 4-4" />
            </svg>
          </button>
        </div>}
        <WindowControls includeLinux />
      </header>
      <div className="mintbot-workspace">
        <aside className="mintbot-sidebar" aria-label={name}>
          <button type="button" className="sb-menu-btn"
            title={uiText("ui.MintBot.settings")} aria-label={uiText("ui.MintBot.settings")}
            aria-pressed={showingSettings} disabled={!displayProfile} onClick={() => setPanel("settings")}>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.319-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        </aside>
        <div className="mintbot-main">
          {showingSettings && displayProfile && <MintBotSettings profile={displayProfile} chooseStyle={panel === "styles"}
            reachable={link?.state === "connected" || link?.state === "needs-model"} canManage={link?.access?.manage !== false} />}
          <div className="mintbot-chat" hidden={showingSettings}>
            {link && link.state !== "connected" && <div className="mintbot-link-hint" role="status">
              {uiText(link.paused ? "mintbot.connectionPaused" : link.state === "offline" ? "mintbot.linkOffline" : link.state === "needs-model" ? "mintbot.linkNeedsModel" : "mintbot.linkSetup")}
            </div>}
            {link?.state === "connected" && !view && !syncError && <div className="mintbot-link-hint" role="status">
              {uiText(sending ? "mintbot.historySendWaiting" : "mintbot.historySyncing")}
            </div>}
            <div className="chat-messages mintbot-messages selectable" ref={messages} role="log" onScroll={event => {
              const list = event.currentTarget;
              const wasFollowing = followLatest.current;
              followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
              if (!wasFollowing && followLatest.current) markVisibleReplies();
            }}>
              <div className="mintbot-thread" ref={thread}>
                {displayed?.hasOlder && <button className="settings-action" onClick={() => {
                  followLatest.current = false;
                  historyLimit.current += 80;
                  void refreshView.current?.(true);
                }}>{uiText("ui.MintBot.older")}</button>}
                {displayed?.messages.map(({ref, ...message}) => <ChatLine key={ref} messageRef={ref} {...message} profile={displayProfile}
                  readReceipt={!!view && !showingSettings && !!message.requestId && readReceipts.has(message.requestId)}
                  live={!!view} onChooseStyle={chooseStyle} onReply={view ? quoteReport : undefined}
                  onOpenTopic={view ? openTopic : undefined} onPreview={openSentImage} />)}
                {busy && <div className="mintbot-waiting" role="status" aria-label={uiText("ui.MintBot.waiting")}>
                  <span aria-hidden="true" /><span aria-hidden="true" /><span aria-hidden="true" />
                </div>}
              </div>
            </div>
            <ImageViewer view={preview} onClose={closePreview}/>
            <div className="mintbot-compose" onDragOver={event => {
              if (Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
            }} onDrop={event => {
              const files = Array.from(event.dataTransfer.files);
              if (files.length) { event.preventDefault(); importFiles(files); }
            }}>
              {composeError && <p role="alert">{composeError}</p>}
              {files.length > 0 && <div className="flex flex-wrap items-end gap-1.5 mb-2">
                {files.map(file => <DraftAttachment key={file.id} file={file} disabled={sending}
                  onRemove={() => remove(file.id)} onError={setError} onPreview={openPreview} />)}
              </div>}
              {replyTo && <div className="mintbot-quoted"><span>{replyTo.text}</span><button type="button" className="settings-action"
                aria-label={uiText("ui.MintBot.clearQuote")} onClick={()=>setQuoted(undefined)}>×</button></div>}
              <ChatInputCard className="mintbot-card">
                <button type="button" className="mintbot-add-attachment inp-icon-btn" ref={attachmentsTrigger}
                  aria-label={uiText("ui.ChatInput.attachments")} aria-haspopup="dialog" aria-expanded={attachmentsOpen}
                  aria-controls={attachmentsOpen ? attachmentsMenuId : undefined}
                  disabled={sending || changingAttachments} onClick={() => setAttachmentsOpen(open => !open)}>
                  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none"
                    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M8 3.5v9M3.5 8h9" /></svg>
                </button>
                {attachmentsOpen && <ChatAttachmentMenu anchor={attachmentsTrigger} id={attachmentsMenuId}
                  imageLabel={uiText("ui.MintBot.addImage")} fileLabel={uiText("ui.MintBot.addFile")}
                  onClose={() => setAttachmentsOpen(false)} onChoose={kind => addAttachments(() => api.pickAttachments(kind))} />}
                <ChatTextarea
                  ref={textarea} rows={1} maxLength={24000} autoFocus value={input} readOnly={!link}
                  placeholder={inputLabel} aria-label={inputLabel}
                  onPaste={event => {
                    const files = clipboardFiles(event.clipboardData);
                    if (files.length) { event.preventDefault(); importFiles(files); return; }
                    const text = event.clipboardData.getData?.("text/plain") ?? "";
                    if (!isLargePastedText(text)) return;
                    event.preventDefault();
                    const original = getInput(), start = event.currentTarget.selectionStart, end = event.currentTarget.selectionEnd, owner = miboDraftKey;
                    importFiles([new File([text], "pasted-text.txt", {type:"text/plain"})], {
                      pastedText:true, owner,
                      onError:() => {
                        const latest = currentDraft.current;
                        const moved = owner === "mibo" && latest.local && latest.key.startsWith("mibo:");
                        const target = owner === latest.key || moved ? latest.key : owner;
                        if (mounted.current && (owner === latest.key || moved)) {
                          pendingRestores.current.push(text);
                          latest.setInput(current => restorePastedText(current, original, text, start, end));
                        }
                        else void window.electronAPI.composerDrafts?.recoverPasted?.(target, original, text, start, end).catch(() => toast(uiText("ui.ChatInput.draftSaveFailed")));
                      },
                    });
                  }}
                  onChange={event => {
                    setInput(event.target.value);
                    noteActivity();
                  }}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Escape" && view?.turnId) {
                      stopReply();
                    } else if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault(); void send();
                    }
                  }}
                />
                <div className="flex shrink-0 items-center gap-1 self-end">
                  <VoiceInputButton active={!!view && !panel} owner={generation ?? ""} onText={(text) => {
                    setInput(draft => appendVoiceTranscript(draft, text));
                    noteActivity();
                  }} />
                  {view?.turnId ? (
                    <button type="button" className="stop-btn" onClick={stopReply}
                      title={uiText("ui.MintBot.stopReply")} aria-label={uiText("ui.MintBot.stopReply")}>
                      <svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 16 16" fill="currentColor">
                        <rect x="3" y="3" width="10" height="10" rx="1" />
                      </svg>
                    </button>
                  ) : (
                    <ChatSendButton disabled={!canSend} onClick={() => { void send(); textarea.current?.focus(); }} />
                  )}
                </div>
              </ChatInputCard>
            </div>
          </div>
        </div>
        {panel === "tasks" && view && <MintBotTasks key={topicJump ?? "topics"} anchor={taskAnchor} initialTopicId={topicJump} onClose={() => setPanel(undefined)}
          onSend={(topicId, text, clearDraft) => send({topicId, text, clearDraft})}
          sendError={sendFailure?.topicId ? {topicId: sendFailure.topicId, message: sendFailure.message} : undefined}
          renderMessage={({ref,...message})=><ChatLine key={ref} messageRef={ref} {...message} profile={displayProfile}
            onChooseStyle={chooseStyle} onPreview={openSentImage}/>}/>}
      </div>
    </main>
  );
}
