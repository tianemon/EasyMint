import { miBoLinkText } from "../lib/mibo-connection-status";
import { BottomFollower, SentEntrance, updateComposerFade } from "../lib/chat-presentation-motion";
import { ArrowDown, ChevronLeft, CornerDownLeft, Plus, Settings, Square, X } from "lucide-react";
import {MiBoReplyReaction} from "./MiBoReplyReaction";
import {ComposerActivityGlow} from "./ComposerActivityGlow";
import { ImageDots } from "./ImageDots";
import { MiBoDeliveryCard, uniqueDeliveries } from "./MiBoDeliveryCard";
import { MintBotLiveVoice, MintBotVoiceCard, useMintBotVoiceCards } from "./MintBotLiveVoice";
import type { MintBotMessage } from "@shared/mintbot";
import { MiBoChatPortrait } from "./MiBoAvatar";
import {resolveChatPortrait,useMiBoChatAvatar,type ChatPortrait} from "../lib/use-mibo-chat-avatar";
import {useDesktopCompanion} from "../lib/use-desktop-companion";
import { connectionTarget, guidedChatSent, openMiBoSettings } from "../lib/settings-navigation";
import { MintBotSettings } from "./settings/MintBotSettings";
import { ContextMenu, type ContextMenuData } from "./ContextMenu";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { DEFAULT_MINTBOT_NAME, type MintBotAttachment, type MintBotCachedHistory, type MintBotProfile, type MintBotView } from "@shared/mintbot";
import { PackageActions, PackageHost } from "./mibo-plugins/Host";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { attachmentFormat, checkAttachmentCount, checkAttachmentSize } from "@shared/mintbot-attachments";
import { clipboardFiles } from "../lib/clipboard-files";
import { isLargePastedText, restorePastedText } from "@shared/pasted-text";
import { ChatAttachmentChip } from "./ChatAttachmentChip";
import { ImageViewer, type ImageViewerState } from "./ImageViewer";
import { ChatInputCard, ChatSendButton, ChatTextarea } from "./ChatInputCard";
import { VoiceInputButton, type DictationSendControl, type VoicePhase } from "./VoiceInputButton";
import { useVoiceInsertion } from "../lib/use-voice-insertion";
import { useComposerDraft } from "../lib/use-composer-draft";
import { TextBlockView } from "./ChatBlocks";
import { MiBoChatPins } from "./MiBoChatPins";
import { PinIcon } from "./PinLayer";
import { BubbleActionCheck, CopyBubbleBtn } from "./ChatBubbleActions";
import { SentChatAttachments } from "./SentChatAttachments";
import {plainMarkdownPreview} from "../lib/markdown-preview";
import { MessageBody } from "./UserMessageText";
import { ChatAttachmentMenu } from "./ui/ChatAttachmentMenu";
import { WindowControls } from "./WindowControls";
import type {ChecklistDispatch} from "./PinChecklist";
import {MiBoTodoButton} from "./TodoButton";
import { lazy, Suspense, useSyncExternalStore } from "react";
import { featureDefaults, miBoFeatures, type FeatureId, type MiBoFeature } from "@shared/mibo-features";
import { MiBoMore } from "./paper/More";
import { useDesktopPapers } from "./paper/desktop";
import {MiBoAgentButton} from "./MiBoAgentPanel";
import { MintBotTasks } from "./MintBotTasks";
import { MintBotSetup } from "./MintBotSetup";
import { toast } from "./ui/Toast";
import "./mintbot.css";
const PaperWorkspace=lazy(()=>import("./paper/DesktopWorkspace"));

export function MintBotLauncher({ sessionId,active=false }: { sessionId?: string;active?:boolean }): JSX.Element | null {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [profile, setProfile] = useState<MintBotProfile>();
  const [unread, setUnread] = useState(0);
  const [enabled,setEnabled]=useState(false);
  const {prefs:avatarPrefs}=useMiBoChatAvatar();
  const desktop=useDesktopCompanion();
  const portrait=resolveChatPortrait(avatarPrefs,desktop,profile?.style);
  // 彩色预设的 540 × 392 取景框有上下留白，补足到与方形头像相近的可见高度。
  const colorPortrait = portrait.kind === "preset" || (portrait.kind === "appearance" && !portrait.vector);
  const launcher = useRef<HTMLButtonElement>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuData | null>(null);
  const report = (error: unknown) => toast(appText(error instanceof Error ? error.message : String(error)));

  useEffect(() => {
    if (!api) return;
    let disposed = false, running = false, dirty = false;
    const refresh = () => {
      if (disposed) return;
      if (running) { dirty = true; return; }
      running = true;
      void api.availability().then(async state => {
        const [nextProfile, count] = await Promise.allSettled([
          state.enabled ? api.profile() : undefined,
          state.enabled ? api.unread?.() ?? 0 : 0,
        ] as const);
        if (disposed || dirty) return;
        if (!state.enabled) {
          if (document.activeElement === launcher.current) {
            launcher.current?.closest(".shell-v3")?.querySelector("main")?.focus({preventScroll:true});
          }
          setContextMenu(null);
        }
        setEnabled(state.enabled);
        if (nextProfile.status === "fulfilled") setProfile(nextProfile.value);
        if (count.status === "fulfilled") setUnread(count.value);
        // Keep the last known values on failure; the connection watcher signals recovery.
        const failure = nextProfile.status === "rejected" ? nextProfile : count;
        if (failure.status === "rejected") console.error(failure.reason);
      }).catch(error => { if (!disposed) console.error(error); }).finally(() => {
        running = false;
        if (dirty && !disposed) { dirty = false; refresh(); }
      });
    };
    const off = api.onChange(refresh);
    refresh();
    return () => { disposed = true; off(); };
  }, [api]);

  if (!enabled)return null;
  const name = profile?.name ?? DEFAULT_MINTBOT_NAME;
  const label = unread ? name + " · " + uiText("ui.MintBot.unread", { count: unread }) : name;
  const unreadLabel = unread > 99 ? "99+" : unread;
  function openChat() {
    void api.open(sessionId).catch(report);
  }

  function showMenu(x: number, y: number, anchor?: HTMLElement) {
    setContextMenu({x,y,anchor,items:[
      {id:"settings",label:uiText("environment.settings"),onClick:()=>{void api.open(sessionId,true).catch(report);}},
    ]});
  }

  function onContextMenu(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    showMenu(event.clientX, event.clientY);
  }

  function onContextKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      showMenu(0, 0, event.currentTarget);
    }
  }

  return (
    <>
      <button
        type="button"
        className="sb-action mintbot-launcher"
        ref={launcher}
        aria-current={active ? "page" : undefined}
        aria-label={label}
        data-em-tooltip={uiText("mintbot.launcherHint", {name})}
        aria-haspopup="menu"
        onClick={openChat}
        onContextMenu={onContextMenu}
        onKeyDown={onContextKey}
      >
        <span className="sb-action-icon" aria-hidden="true">
          <MiBoChatPortrait portrait={portrait} size={colorPortrait ? 30 : 24} />
        </span>
        <span className="sb-action-label">{name}</span>
        {unread > 0 && <span className="mintbot-unread" aria-hidden="true">{unreadLabel}</span>}
      </button>
      {contextMenu && <ContextMenu keyboard borderless menu={contextMenu} onClose={() => setContextMenu(null)} />}
    </>
  );
}

// Keep only the retry identity and a digest of the original request across window recreation.
const retryStorage = "mintbot.pending-request";
const sendTimeout = 10_000;
const readReceiptDuration = 1_000;
const replyRecoveryInterval = 4_000;
const replyRecoveryWindow = 90_000;

type SendAttempt = { id: symbol; finish: (error?: string) => void };
type PendingDelivery = { instanceId?: string; generation: string; accept: () => void };
type SendFailure = { attemptId?: symbol; topicId?: string; message: string };
type Outgoing = { id: string; text: string; files: MintBotAttachment[]; reply?: string; quote?:import("@shared/mintbot").MintBotQuote; instance?: string;
  generation: string; target: MintBotView["target"]; error?: string; accepted?: boolean };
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

const ChatLine = memo(function ChatLine({ portrait,throwTo,role, platform, text, requestId, entrance, reaction, userReaction, attachments, attachedFileNames, imageCount=0, messageRef, issue, files, noticeId, replyTopic, profile, onChooseStyle, onReply, onOpenTopic, onPreview, quote, onQuote, onJump, onPin, onUserReaction, pinned, readReceipt, live = true }: MintBotMessage & {
  throwTo?:{instanceId:string;generation:string};
  entrance?: (node: HTMLElement | null, id: string) => void;
  portrait: ChatPortrait; messageRef: string; profile?: MintBotProfile; onChooseStyle: () => void; onReply?:(id:string,text:string)=>void; live?: boolean;
  onOpenTopic?:(id:string)=>void; onPreview:(src:string)=>void;
  onQuote?:(role:"assistant"|"user",ref:string,text:string)=>void; onJump?:(ref:string)=>void;
  onPin?:()=>void; onUserReaction?:(emoji:string|null)=>Promise<boolean>; pinned?:boolean; readReceipt?: boolean;
}) {
  const [actionsVisible, setActionsVisible] = useState(false);
  const replyBody = useRef<HTMLDivElement>(null);
  const actionTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(actionTimer.current), []);

  function revealActions() {
    clearTimeout(actionTimer.current);
    setActionsVisible(true);
    actionTimer.current = setTimeout(() => setActionsVisible(false), 2000);
  }

  function hideActions() {
    clearTimeout(actionTimer.current);
    setActionsVisible(false);
  }

  function copyText() {
    const body = replyBody.current;
    if (!body) return "";
    // Chromium serializes rendered line breaks and skips collapsed text. Hide Markdown controls during the read.
    body.dataset.copying = "";
    try { return body.innerText; }
    finally { delete body.dataset.copying; }
  }
  const deliveredFiles = role === "assistant" ? files : undefined;
  const deliveries = deliveredFiles && uniqueDeliveries(deliveredFiles).map(file => <MiBoDeliveryCard key={file.id} file={file} live={live} relay={throwTo?{...throwTo,messageRef}:undefined}/>);
  const pluginAction=live&&text&&<PackageActions slot="mibo.message.actions" context={{text,messageRef}}/>;
  const quotedAction=onQuote && <button type="button" className="mintbot-quote-action" data-em-tooltip={uiText("mibo.replyToMessage")} aria-label={uiText("mibo.replyToMessage")}
    onClick={()=>onQuote(role,messageRef,text||attachments||attachedFileNames?.join("、")||deliveredFiles?.map(f=>f.path.split(/[/\\]/).at(-1)).join("、")||(imageCount?uiText("mibo.quoteImage"):uiText("mibo.quoteAttachment")))}>
    <CornerDownLeft size={15} strokeWidth={1.6} aria-hidden="true" /></button>;
  const origin=platform && <small className="text-[length:var(--text-caption)] text-text-muted">{uiText(platform==="qq"?"mintbot.connections.qq":"mintbot.connections.weixinBadge")}</small>;
  if (role === "user") {
    const fileNames=attachedFileNames ?? (!imageCount && attachments ? [attachments] : []);
    const showBubble=!!(text || issue);
    return <div className="mintbot-user-row" ref={node => { if (requestId) entrance?.(node, requestId); }} data-message-ref={messageRef} tabIndex={onQuote?0:undefined}>
      {origin}
      {quote && <button type="button" className="mintbot-quote-source" disabled={!onJump} data-em-tooltip={uiText("mibo.pinOriginal")}
        onClick={()=>onJump?.(quote.ref)}><strong>{quote.role==="assistant"?profile?.name??"MiBo":uiText("mibo.quoteUser")}</strong> {plainMarkdownPreview(quote.text)}</button>}
      {replyTopic && onOpenTopic && <button type="button" className="mintbot-topic-caption" data-em-tooltip={plainMarkdownPreview(replyTopic.title,true)}
        onClick={()=>onOpenTopic(replyTopic.id)}><span aria-hidden="true">↪</span><span>{plainMarkdownPreview(replyTopic.title,true)}</span></button>}
      {(imageCount>0 || fileNames.length>0) && <SentAttachments messageRef={messageRef}
        imageCount={imageCount} fileNames={fileNames} reaction={showBubble ? undefined : reaction} onPreview={onPreview} available={live} />}
      {showBubble && (
        <div className="msg-bubble-user min-w-0">
          {quotedAction}{pluginAction}
          {reaction && <MessageReaction emoji={reaction}/>}
          {text && <MessageBody text={text} />}
          {issue && <p role="alert">{appText(issue)}</p>}
        </div>
      )}
      {!showBubble&&quotedAction}
      {readReceipt && <small className="mintbot-read-receipt" role="status">
        {uiText("mintbot.messageRead")}
      </small>}
    </div>;
  }
  const target = text && connectionTarget(text);
  return <div className="mintbot-reply" data-message-ref={messageRef}>
    <div className="msg-assistant-identity mintbot-reply-identity">
      <button type="button" className="mintbot-chat-avatar" aria-label={uiText("collaboration.changeAvatar")} onClick={onChooseStyle} disabled={!window.electronAPI.mintBot.chatAvatar||portrait.kind==="appearance"}>
        <MiBoChatPortrait portrait={portrait} size={32} />
      </button>
      <span>{profile?.name ?? DEFAULT_MINTBOT_NAME}</span>{origin}
    </div>
    <div className="mintbot-reply-row" onPointerLeave={hideActions}>
      <div className="mintbot-reply-bubble msg-bubble-agent" onPointerEnter={revealActions} tabIndex={text || onQuote ? 0 : undefined}>
        <div className="mintbot-reply-body msg-conclusion" ref={replyBody}>
          <TextBlockView block={{ kind: "text", text }} />
        </div>
        {platform && issue && <p role="status" className="text-[length:var(--text-caption)] text-text-muted">{appText(issue)}</p>}
        {target && <button type="button" className="settings-action mt-2" disabled={!live}
          onClick={() => openMiBoSettings("connections", false, target)}>
          {uiText(target.clear ? "mintbot.connections.review" : "mintbot.connections.open", { name: uiText("mintbot.connections." + target.id) })}
        </button>}
        {deliveries}
        {userReaction&&<div className="mibo-own-reaction">
          {onUserReaction
            ? <button type="button" data-em-tooltip={uiText("mibo.reaction.remove")} aria-label={uiText("mibo.reaction.remove")} onClick={()=>void onUserReaction(null)}>{userReaction}</button>
            : <span role="img" aria-label={uiText("ui.MintBot.reaction",{emoji:userReaction})}>{userReaction}</span>}
        </div>}
      </div>
      {(text||quotedAction||onUserReaction) && <div className="mintbot-reply-actions">
        <div className="mintbot-hover-actions" data-visible={actionsVisible} onPointerEnter={revealActions}>
          {text && <CopyBubbleBtn text={copyText} />}
          {onPin && <button type="button" className="mintbot-note-action" aria-pressed={!!pinned} data-em-tooltip={uiText(pinned?"ui.SessionHistory.unpin":"ui.ChatPanel.pin")} aria-label={uiText(pinned?"ui.SessionHistory.unpin":"ui.ChatPanel.pin")} onClick={onPin}>
            {pinned ? <BubbleActionCheck /> : <PinIcon className="w-[11px] h-[11px]"/>}
          </button>}
          {quotedAction}{pluginAction}
          {onUserReaction&&<MiBoReplyReaction value={userReaction} onChange={onUserReaction}/>}
        </div>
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

export function MintBotWindow({visible=true,embedded=false}:{visible?:boolean;embedded?:boolean}={}): JSX.Element {
  const locale=useUiLocale();
  const api = window.electronAPI.mintBot;
  const [packageOpen, setPackageOpen] = useState(false);
  const [view, setView] = useState<MintBotView>();
  const [cached, setCached] = useState<MintBotCachedHistory>();
  const displayed = view ?? cached;
  const [link, setLink] = useState<import("@shared/mibo-runtime").MiBoLinkStatus>();
  const papers=useDesktopPapers(api,link,displayed?.generation,view?.paperVersion,view?.paperChange);
  const companion=useDesktopCompanion();
  const {prefs:avatarPrefs}=useMiBoChatAvatar();
  const portrait=useMemo(()=>resolveChatPortrait(avatarPrefs,companion,displayed?.profile.style),
    [avatarPrefs,companion,displayed?.profile.style]);
  const throwTo=useMemo(()=>companion?.enabled&&link?.access?.manage&&link.state==="connected"&&
    link.instanceId&&view?.generation?{instanceId:link.instanceId,generation:view.generation}:undefined,
    [companion?.enabled,link?.access?.manage,link?.state,link?.instanceId,view?.generation]);
  const miboDraftKey = link?.instanceId ? "mibo:" + link.instanceId : "mibo";
  const [input, setInput, getInput] = useComposerDraft(miboDraftKey, link?.mode === "local" ? "mibo" : undefined);
  const currentDraft = useRef({ key:miboDraftKey, setInput, local:link?.mode === "local" });
  currentDraft.current = { key:miboDraftKey, setInput, local:link?.mode === "local" };
  const mounted = useRef(true);
  const instance = useRef<string | undefined>(undefined);
  const liveGeneration = useRef<string | undefined>(undefined);
  const [quoted,setQuoted] = useState<{id?:string;ref?:string;role?:"assistant"|"user";text:string;generation:string}>();
  const currentQuote = useRef(quoted);
  currentQuote.current = quoted;
  const replyTo = quoted?.generation === view?.generation ? quoted : undefined;
  function quoteReport(id:string,text:string) {
    if (!view) return;
    setQuoted({id,text,generation:view.generation});
    textarea.current?.focus();
  }
  function quoteMessage(role:"assistant"|"user",ref:string,text:string) {
    if(!view?.supportsMessageReply)return;
    setQuoted({role,ref,text:text.slice(0,2000),generation:view.generation});textarea.current?.focus();
  }
  const textarea = useRef<HTMLTextAreaElement>(null);
  const voiceInsertion = useVoiceInsertion(textarea, input, getInput, setInput);
  const lastActivity = useRef(0);
  function noteActivity(){
    if(!link || link.state === "offline" || link.state === "unconfigured" || Date.now()-lastActivity.current<1000)return;
    lastActivity.current=Date.now();
    void api.activity().catch(console.error);
  }
  const [sending, setSending] = useState(false);
  const [awaitedReply, setAwaitedReply] = useState<{id: string; generation: string; until: number}>();
  const [sendFailure, setSendFailure] = useState<SendFailure>();
  const activeSend = useRef<SendAttempt | undefined>(undefined);
  const latestSend = useRef<symbol | undefined>(undefined);
  const pendingDeliveries = useRef(new Map<string, PendingDelivery>());
  const confirmedDeliveries = useRef(new Set<string>());
  const [receiptCandidates, setReceiptCandidates] = useState<ReadonlySet<string>>(() => new Set());
  const receiptTimers = useRef(new Map<string, number>());
  const clearReceiptTimers = useCallback(() => {
    for (const timer of receiptTimers.current.values()) window.clearTimeout(timer);
    receiptTimers.current.clear();
  }, []);
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const heldFiles = useRef(new Map<string, string[]>());
  const resetDelivery = useCallback(() => {
    setAwaitedReply(undefined);
    heldFiles.current.clear();
    setOutgoing([]);
    pendingDeliveries.current.clear();
    confirmedDeliveries.current.clear();
    clearReceiptTimers();
    setReceiptCandidates(new Set());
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
      setReceiptCandidates(current => new Set(current).add(requestId));
    }
    receipt.accept();
    return true;
  }, []);
  const [voiceToolbar,setVoiceToolbar]=useState<HTMLSpanElement|null>(null);
  const [panel, setPanel] = useState<"settings" | "host-settings" | "voice-settings" | "styles" | "tasks" | "agents" | MiBoFeature["id"] | "schedule" | undefined>(() =>
    new URLSearchParams(window.location.hash.split("?")[1]).has("settings") ? "settings" : undefined);
  useEffect(() => embedded ? undefined : api.onOpenSettings?.(() => setPanel("settings")), [api,embedded]);
  const [topicJump,setTopicJump]=useState<string>();
  const [noteJump,setNoteJump]=useState<{id:string;item?:string}>();
  const savedExtensions = useSyncExternalStore(papers?.subscribe ?? (()=>()=>{}), () => papers?.view().extensions);
  const extensions = view?.extensions ?? savedExtensions ?? featureDefaults;
  const feature = miBoFeatures.find(item => item.id === panel && extensions[item.id]);
  useEffect(() => {
    if (miBoFeatures.some(item => item.id === panel && !extensions[item.id])) setPanel(undefined);
  }, [extensions, panel]);
  const paperPanel=panel==="schedule" ? "schedule" : feature?.surface==="paper"?feature.id:undefined;
  const paperBack=useRef<(()=>boolean)|null>(null);
  const openNote=useCallback((id:string,item?:string)=>{setNoteJump({id,item});setPanel("notes");},[]);
  const taskAnchor = useRef<HTMLButtonElement>(null);
  const openTopic=useCallback((id:string)=>{setTopicJump(id);setPanel("tasks");},[]);
  const chooseStyle = useCallback(() => embedded ? openMiBoSettings("general",true) : setPanel("styles"), [embedded]);
  const historyLimit = useRef(80);
  const refreshView = useRef<(again?: boolean) => Promise<MintBotView | undefined>>(undefined);
  const pendingPins = useRef(new Set<string>());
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
  const composer = useRef<HTMLDivElement>(null);
  const chatRows=useMemo(()=>[...(displayed?.messages??[]),...(view?.platformMessages??[])].sort((a,b)=>a.timestamp-b.timestamp).slice(-(view?.chatDisplayLimit??Infinity)),
    [displayed?.messages,view?.platformMessages,view?.chatDisplayLimit]);
  const count = chatRows.length;
  const latestMessage = chatRows.at(-1)?.ref;
  const followLatest = useRef(true);
  const [timelineFollower] = useState(() => new BottomFollower());
  const [sentEntrance] = useState(() => new SentEntrance());
  const animateSent = useCallback((node: HTMLElement | null, id: string) => sentEntrance.animate(node, id), [sentEntrance]);
  const pointerHeld = useRef(false);
  const pointerRelease = useRef<(() => void) | undefined>(undefined);
  const previousLiveTail = useRef<{generation: string; ref?: string; timestamp?: number; platformShown: boolean} | undefined>(undefined);
  const localSentIds = useRef(new Set<string>());
  const pauseTimelineFollow = useCallback(() => {
    timelineFollower.stop(); sentEntrance.clear();
    const list = messages.current;
    if (list && list.scrollHeight - list.clientHeight < 48) return;
    followLatest.current = false;
    setAwayFromLatest(true);
  }, [timelineFollower]);
  useEffect(() => {
    if (!embedded) return;
    const reveal = () => {
      followLatest.current = true;
      setPanel(undefined);
      void refreshView.current?.(true);
    };
    window.addEventListener(guidedChatSent, reveal);
    return () => window.removeEventListener(guidedChatSent, reveal);
  }, [embedded]);
  const scrollGeometry = useRef<{ list: HTMLDivElement; top: number; height: number; viewport: number }>(undefined);
  const [awayFromLatest, setAwayFromLatest] = useState(false);
  const acknowledged = useRef<{ generation: string; count: number }>(undefined);
  const generation = view?.generation;
  const replyCount = view?.replyCount;
  useEffect(()=>{
    const update=(shown:boolean)=>{void api.desktopCompanion?.chatVisible?.(shown).catch(()=>{});};
    const sync=()=>update(visible&&!panel&&!packageOpen&&document.hasFocus()&&!document.hidden);
    sync();window.addEventListener("focus",sync);window.addEventListener("blur",sync);document.addEventListener("visibilitychange",sync);
    return ()=>{window.removeEventListener("focus",sync);window.removeEventListener("blur",sync);document.removeEventListener("visibilitychange",sync);update(false);};
  },[api,visible,panel,packageOpen]);
  const markVisibleReplies = useCallback(() => {
    if (!visible || !generation || !replyCount || panel || packageOpen || !followLatest.current || !document.hasFocus() || document.hidden) return;
    const list = messages.current;
    if (!list || list.scrollHeight - list.scrollTop - list.clientHeight >= 48) return;
    if (acknowledged.current?.generation === generation && acknowledged.current.count >= replyCount) return;
    void api.markRead(generation,replyCount).then(accepted => {
      if (accepted && (acknowledged.current?.generation !== generation || acknowledged.current.count < replyCount)) {
        acknowledged.current = { generation, count: replyCount };
      }
    }).catch(console.error);
  },[api,generation,panel,replyCount,visible,packageOpen]);
  // Sending is a delivery status on the outgoing bubble. Only the host knows
  // whether MiBo has actually started work (including work from another device).
  const continuousChat = view?.supportsContinuousChat === true;
  const online = link?.state === "connected";
  // The host assigns turnId only to MiBo’s own main turn, never to queued input or workers.
  const foregroundWorking = visible && online && !!view?.turnId;
  const legacyStopTurn = continuousChat ? undefined : view?.turnId;
  const dictationControl=useRef<DictationSendControl>(null);
  const [voicePhase, setVoicePhase] = useState<VoicePhase>("idle");
  const dictationPending = voicePhase !== "idle";
  const sendComposer=()=>{ if(!dictationControl.current?.finishForSend())void send(); };
  const canSend = link?.state === "connected" && !sending && !changingAttachments && (dictationPending || input.trim().length > 0 || files.length > 0);
  const showSetup = link?.state === "unconfigured" || (!displayed && link?.state === "offline" && !paperPanel);
  const voiceCards = useMintBotVoiceCards(api.voiceAlpha, view?.generation, link?.state==="connected"||link?.state==="needs-model"?link.instanceId:undefined,api.onChange);
  const showingSettings = (panel === "settings" || panel === "host-settings" || panel === "voice-settings" || panel === "styles") && !!displayed;
  useEffect(() => {
    if (!view || showingSettings || !receiptCandidates.size) return;
    // Accepting clears the draft. Only the host can attest when this input reached the model.
    for (const { requestId, role, read } of view.messages) {
      if (role !== "user" || read !== true || !requestId || !receiptCandidates.has(requestId) || receiptTimers.current.has(requestId)) continue;
      receiptTimers.current.set(requestId, window.setTimeout(() => {
        receiptTimers.current.delete(requestId);
        setReceiptCandidates(current => {
          const next = new Set(current);
          next.delete(requestId);
          return next;
        });
      }, readReceiptDuration));
    }
  }, [view, receiptCandidates, showingSettings]);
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
        const next = await api.view(limit,true);
        if (!active) return;
        if (liveGeneration.current !== undefined && liveGeneration.current !== next.generation) resetDelivery();
        liveGeneration.current = next.generation;
        live = next;
        setView(next);
        setCached(undefined);
        setSyncError("");
        const recorded = new Set(next.messages.filter(m => m.role === "user").map(m => m.requestId));
        for (const id of recorded) if (id) heldFiles.current.delete(id);
        setOutgoing(rows => rows.some(r => recorded.has(r.id)) ? rows.filter(r => !recorded.has(r.id)) : rows);
        const held = new Set([...heldFiles.current.values()].flat());
        if (selectedAtRequest === attachmentRevision.current) updateFiles((next.draftAttachments ?? []).filter(f => !held.has(f.id)));
        if (pendingDeliveries.current.size) for (const message of next.messages) {
          if (message.role === "user" && message.requestId) confirmDelivery(message.requestId, next.generation);
        }
        return next;
      } catch (reason) {
        if (active) {
          setView(previous=>previous?.platformMessages ? {...previous,platformMessages:undefined,chatDisplayLimit:undefined,hasOlderPlatformMessages:false} : previous);
          setSyncError(appText(reason instanceof Error ? reason.message : String(reason)));
        }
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

  // Push is the normal path. A visible remote tab catches up on focus and, while
  // waiting for a reply, reuses the coalesced history fetch if the push is missed.
  useEffect(() => {
    if (!visible || link?.mode !== "remote") return;
    const catchUp = () => {
      if (!document.hidden) void refreshView.current?.(true);
    };
    window.addEventListener("focus", catchUp);
    document.addEventListener("visibilitychange", catchUp);
    return () => {
      window.removeEventListener("focus", catchUp);
      document.removeEventListener("visibilitychange", catchUp);
    };
  }, [visible, link?.mode]);

  const awaitingThisTurn = !!awaitedReply && view?.generation === awaitedReply.generation &&
    !view?.messages.some(message => message.role === "assistant" && message.replyToRequestId === awaitedReply.id);
  useEffect(() => {
    if (!visible || link?.mode !== "remote" || link.state !== "connected" ||
        (!sending && !view?.busy && !awaitingThisTurn)) return;
    const timer = window.setInterval(() => {
      if (!sending && !view?.busy && (!awaitedReply || Date.now() >= awaitedReply.until)) {
        window.clearInterval(timer);
        return;
      }
      if (!document.hidden) void refreshView.current?.(true);
    }, replyRecoveryInterval);
    return () => window.clearInterval(timer);
  }, [visible, link?.mode, link?.state, sending, view?.busy, awaitingThisTurn, awaitedReply]);

  const scrollToLatest = useCallback((animate = false) => {
    const list = messages.current;
    if (!list || !visible || showingSettings || paperPanel || list.clientHeight === 0 || pointerHeld.current) return;
    if (followLatest.current && (animate || timelineFollower.running)) {
      timelineFollower.follow(list, () => followLatest.current && !pointerHeld.current, settled => {
        scrollGeometry.current = { list, top: list.scrollTop, height: list.scrollHeight, viewport: list.clientHeight };
        if (settled) { setAwayFromLatest(false); markVisibleReplies(); }
      });
      return;
    }
    timelineFollower.stop();
    if (followLatest.current) list.scrollTop = list.scrollHeight;
    scrollGeometry.current = { list, top: list.scrollTop, height: list.scrollHeight, viewport: list.clientHeight };
    setAwayFromLatest(list.scrollHeight - list.scrollTop - list.clientHeight >= 48);
  }, [visible, showingSettings, paperPanel, timelineFollower, markVisibleReplies]);

  // MiBo receives completed assistant messages from the host, not token deltas.
  // Only a genuinely new live tail gets scrolling motion. Loading history,
  // switching generations and updating voice cards retain their normal layout.
  useLayoutEffect(() => {
    const tail = chatRows.at(-1);
    const previous = previousLiveTail.current;
    const live = visible && !showingSettings && !paperPanel && !!view;
    const platformShown = !!view?.platformMessages;
    // Establish the first live snapshot as baseline. Only a continuous,
    // recently appended tail is a live arrival; reconnect, older pagination
    // and a large catch-up snapshot must never replay history motion.
    let arrivals: typeof chatRows = [];
    if (live && previous?.generation === view.generation && tail?.ref !== previous.ref) {
      const index = previous.ref ? chatRows.findIndex(message => message.ref === previous.ref) : -1;
      if (!previous.ref || index >= 0) arrivals = chatRows.slice(index + 1).filter(message =>
        (previous.timestamp === undefined || message.timestamp >= previous.timestamp) &&
        (!message.platform || previous.platformShown === platformShown) &&
        !(message.requestId && localSentIds.current.has(message.requestId)));
      if (arrivals.length > 3) arrivals = [];
    }
    previousLiveTail.current = live ? {generation: view.generation, ref: tail?.ref, timestamp: tail?.timestamp, platformShown} : undefined;
    const advance = arrivals.length > 0 && followLatest.current && !pointerHeld.current;
    const list = messages.current;
    if (advance && list) {
      const nodes = Array.from(list.querySelectorAll<HTMLElement>("[data-message-ref]"));
      const card = composer.current?.querySelector<HTMLElement>(".mintbot-card");
      for (const message of arrivals) {
        const node = nodes.find(element => element.dataset.messageRef === message.ref);
        if (!node) continue;
        const key = "arrival:" + message.ref;
        sentEntrance.remember(key, list, "bottom", card, () => followLatest.current && !pointerHeld.current);
        sentEntrance.animate(node, key);
      }
    }
    scrollToLatest(advance);
  }, [scrollToLatest, count, latestMessage, foregroundWorking, outgoing.length, voiceCards, view?.generation, !!view, visible, showingSettings, paperPanel, sentEntrance]);
  useEffect(() => {
    if (!visible || showingSettings || paperPanel) timelineFollower.stop();
    return () => {
      timelineFollower.stop(); sentEntrance.clear();
      pointerRelease.current?.(); pointerHeld.current = false;
    };
  }, [timelineFollower, sentEntrance, visible, showingSettings, paperPanel, view?.generation]);

  // Saved voice cards arrive independently of text history and can grow again.
  // Composer and viewport changes preserve immediate layout; they are not a new-chat animation.

  useLayoutEffect(() => {
    const list = messages.current, content = thread.current, compose = composer.current;
    if (!list || !content || !compose) return;
    const updateLayout = () => {
      // The scrollport extends behind the composer; reserve the full live height,
      // including draft attachments, quote, recording controls and bottom spacing.
      // Hidden tabs report 0: retain the last real geometry until visible again.
      const height = Math.ceil(compose.getBoundingClientRect().height);
      if (height > 0) {
        const clearance = `${height}px`;
        if (list.style.getPropertyValue("--mintbot-composer-clearance") !== clearance) {
          list.style.setProperty("--mintbot-composer-clearance", clearance);
        }
      }
      const card = compose.querySelector<HTMLElement>(".mintbot-card");
      if (card) updateComposerFade(list, card);
      scrollToLatest();
    };
    updateLayout();
    if (typeof ResizeObserver === "undefined") return;
    // Image previews and composer height can change independently of text history.
    const observer = new ResizeObserver(updateLayout);
    observer.observe(content);
    observer.observe(list);
    observer.observe(compose, {box: "border-box"});
    const card = compose.querySelector(".mintbot-card");
    if (card) observer.observe(card, {box:"border-box"});
    return () => observer.disconnect();
  }, [scrollToLatest, showSetup, paperPanel, timelineFollower]);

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

  async function send(topicMessage?: TopicSend, retryRow?: Outgoing, standalone?:{id:string;text:string}&ChecklistDispatch): Promise<void> {
    if(standalone && (!visible||!view||link?.state!=="connected"||instance.current!==link.instanceId||liveGeneration.current!==view.generation||activeSend.current))throw new Error(uiText("mintbot.historySendRetry"));
    const currentInput = getInput();
    const canSendCurrent = link?.state === "connected" && !sending && !changingAttachments && (currentInput.trim().length > 0 || filesRef.current.length > 0);
    if (retryRow && (!view || link?.state !== "connected" || link.instanceId !== retryRow.instance ||
      view.generation !== retryRow.generation || view.target?.projectId !== retryRow.target?.projectId || view.target?.sessionId !== retryRow.target?.sessionId)) return;
    if (activeSend.current || (!retryRow && !standalone && (topicMessage ? !view || !topicMessage.text.trim() : !canSendCurrent || pendingAttachments.current || pendingRestores.current.length))) {
      if (topicMessage) setSendFailure({topicId: topicMessage.topicId, message: uiText("ui.MintBot.topicSendBusy")});
      return;
    }
    const text = (standalone?.text ?? retryRow?.text ?? topicMessage?.text ?? currentInput).trim();
    const topicId = topicMessage?.topicId;
    const sentFiles = retryRow?.files ?? (topicMessage||standalone ? [] : filesRef.current);
    const replyToNotice = retryRow ? retryRow.reply : topicMessage||standalone ? undefined : replyTo?.id;
    const quote=retryRow?retryRow.quote:!standalone&&!topicMessage&&replyTo?.ref&&replyTo.role?{ref:replyTo.ref,role:replyTo.role,text:replyTo.text}:undefined;
    const storageKey = standalone?retryStorage+":checklist:"+standalone.id:topicId ? retryStorage + ":" + topicId : retryStorage;
    const expectedInstance = link?.instanceId;
    const expectedGeneration = displayed?.generation;
    const attachmentIds = sentFiles.map(file => file.id);
    const sentAttachmentRevision = attachmentRevision.current;

    const row = retryRow ?? (!standalone && !topicMessage && view ? {id:crypto.randomUUID(), text, files:sentFiles, quote, reply:replyToNotice,
      instance:expectedInstance, generation:view.generation, target:view.target} : undefined);
    const followsSend = followLatest.current && !pointerHeld.current;
    timelineFollower.stop();
    const smoothSend = !!(row && !retryRow && followsSend && visible && messages.current &&
      timelineFollower.prepareSend(messages.current, () => followLatest.current && !pointerHeld.current));
    if (row) {
      if (!retryRow) {
        localSentIds.current.add(row.id);
        if (localSentIds.current.size > 200) localSentIds.current.delete(localSentIds.current.values().next().value!);
        if (visible && followsSend) {
          const card = composer.current?.querySelector<HTMLElement>(".mintbot-card");
          sentEntrance.remember(row.id, card?.querySelector<HTMLElement>(".chat-input"), "input", card, () => followLatest.current && !pointerHeld.current);
        }
      }
      setOutgoing(rows => retryRow ? rows.map(r => r.id === row.id ? {...r,error:undefined} : r) : [...rows,row]);
      if (!retryRow) {
        heldFiles.current.set(row.id, attachmentIds);
        setInput(""); setQuoted(undefined); attachmentRevision.current++; updateFiles([]);
      }
    }
    return new Promise<void>((resolve,reject) => {
      const attempt: SendAttempt = {
        id: Symbol(),
        finish(message) {
          if (activeSend.current !== attempt) return;
          window.clearTimeout(timeout);
          activeSend.current = undefined;
          if (mounted.current) {
            setSending(false);
            if (message && row) setOutgoing(rows => rows.map(r => r.id === row.id ? {...r,error:message} : r));
            else if (message && !standalone) setSendFailure({attemptId: attempt.id, topicId, message});
          }
          if(message&&standalone)reject(new Error(message));else resolve();
        },
      };
      const timeout = window.setTimeout(() => attempt.finish(uiText("mintbot.sendTimedOut")), sendTimeout);
      activeSend.current = attempt;
      latestSend.current = attempt.id;
      if (!smoothSend && (!row || retryRow)) { timelineFollower.stop(); followLatest.current = true; }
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
        const ready = view ?? await refreshView.current?.(true);
        if (activeSend.current !== attempt) return;
        if (!ready || instance.current !== expectedInstance || (expectedGeneration && ready.generation !== expectedGeneration)) {
          throw new Error(uiText("mintbot.historySendRetry"));
        }
        if(quote&&!ready.supportsMessageReply)throw new Error(uiText("mibo.replyUnsupported"));
        const target = ready.target;
        const key = await requestKey(text, JSON.stringify([expectedInstance, ready.generation, target?.projectId, replyToNotice, quote?.ref, topicId]),
          target?.sessionId, sentFiles.map(file => file.fingerprint));
        if (activeSend.current !== attempt) return;
        let retry = pendingRetries.current.get(storageKey);
        if (!retry && !standalone) {
          try { retry = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") ?? undefined; }
          catch { /* Storage may be unavailable. The live window still retains its request ID. */ }
        }
        const request = standalone ? {key,id:standalone.requestId} : row ? {key, id:row.id} : retry?.key === key ? retry : { key, id: crypto.randomUUID() };
        const requestId = request.id;
        if(standalone && confirmedDeliveries.current.has(requestId)){standalone.accepted();attempt.finish();return;}
        if(!standalone){
          pendingRetries.current.set(storageKey, request);
          try { sessionStorage.setItem(storageKey, JSON.stringify(request)); } catch { /* use live retry identity */ }
        }

        function forgetRetry() {
          if (pendingRetries.current.get(storageKey)?.id !== requestId) return;
          pendingRetries.current.delete(storageKey);
          try { sessionStorage.removeItem(storageKey); } catch { /* storage disabled */ }
        }

        const delivery: PendingDelivery = {
          instanceId: expectedInstance,
          generation: ready.generation,
          accept() {
            if (row) setOutgoing(rows => rows.map(r => r.id === row.id ? {...r,error:undefined,accepted:true} : r));
            setSendFailure(current => current?.attemptId === attempt.id ? undefined : current);
            standalone?.accepted();
            if (!standalone && (row || clearSentDraft())) forgetRetry();
            attempt.finish();
          },
        };
        pendingDeliveries.current.set(requestId, delivery);
        const receipt = await api.send(text, requestId, { projectId: target?.projectId ?? null, sessionId: target?.sessionId },
          attachmentIds, {generation: ready.generation, sequence: ready.sequence, instanceId: expectedInstance, ...(quote?{replyToRef:quote.ref}:{}), replyToNotice, topicId});
        if (receipt === "accepted") {
          if (instance.current === expectedInstance && liveGeneration.current === ready.generation) {
            setAwaitedReply({ id: requestId, generation: ready.generation, until: Date.now() + replyRecoveryWindow });
          }
          if (confirmDelivery(requestId, ready.generation)) void refreshView.current?.(true);
          return;
        }
        if (receipt !== "recorded") throw new Error(uiText("mintbot.historySendRetry"));
        if (pendingDeliveries.current.get(requestId) === delivery) {
          // A partial handoff is not proof of a chat turn; reconcile a later published checklist receipt.
          if(!standalone)pendingDeliveries.current.delete(requestId);
          if (activeSend.current !== attempt) return;
          if (!topicMessage&&!standalone) {
            if (row || clearSentDraft()) forgetRetry();
            if (row) { heldFiles.current.delete(row.id); setOutgoing(rows => rows.filter(r => r.id !== row.id)); setError(uiText("ui.MintBot.partialReceipt")); }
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

  const displayProfile = displayed?.profile;
  const name = displayProfile?.name ?? DEFAULT_MINTBOT_NAME;
  const inputLabel = uiText("ui.MintBot.placeholder", { name });
  async function jumpToChatMessage(ref:string){
    const generation=view?.generation, hostId=instance.current;
    if(!generation)return;
    timelineFollower.stop();
    followLatest.current=false;
    const matches=(m:{ref:string})=>m.ref===ref;
    let snapshot:MintBotView|undefined=view;
    while(snapshot?.generation===generation&&!snapshot.messages.some(matches)&&snapshot.hasOlder){
      const before=snapshot.messages.length;
      historyLimit.current=Math.max(historyLimit.current+80,Math.ceil(before*1.5));
      snapshot=await refreshView.current?.(true);
      if(instance.current!==hostId||snapshot?.generation!==generation||snapshot.messages.length<=before)break;
    }
    if(instance.current!==hostId||liveGeneration.current!==generation)return;
    requestAnimationFrame(()=>{
      if(instance.current!==hostId||liveGeneration.current!==generation)return;
      const node=Array.from(messages.current?.querySelectorAll<HTMLElement>("[data-message-ref]")??[]).find(el=>el.dataset.messageRef===ref);
      if(node)node.scrollIntoView({block:"center",behavior:"smooth"});else setError(uiText("pin.sourceUnavailable"));
    });
  }
  const pendingReactions=useRef(new Set<string>());
  const setReplyReaction=async(ref:string,emoji:string|null):Promise<boolean>=>{
    if(!view?.supportsUserReactions||link?.state!=="connected"||typeof api.setUserReaction!=="function")return false;
    const {generation}=view,hostId=instance.current;
    const key=JSON.stringify([hostId,generation,ref]);
    if(pendingReactions.current.has(key))return false;
    pendingReactions.current.add(key);
    try{
      if(!await api.setUserReaction({generation,ref,emoji}))throw new Error(uiText("mibo.reaction.saveFailed"));
      if(mounted.current&&instance.current===hostId&&liveGeneration.current===generation){
        setView(current=>current?.generation===generation ? {...current,messages:current.messages.map(row=>
          row.ref===ref?{...row,userReaction:emoji??undefined}:row)} : current);
        await refreshView.current?.(true);
      }
      return true;
    } catch(err){if(mounted.current&&instance.current===hostId&&liveGeneration.current===generation)toast(appText(err instanceof Error?err.message:String(err)));return false;}
    finally{pendingReactions.current.delete(key);}
  };
  const canReact=!!view?.supportsUserReactions&&link?.state==="connected"&&typeof api.setUserReaction==="function";
  async function changePin(ref:string,pinned:boolean) {
    if(!view?.pins)return;
    const {generation}=view, hostId=instance.current;
    const key=JSON.stringify([hostId,generation,ref]);
    if(pendingPins.current.has(key))return;
    pendingPins.current.add(key);
    const source=view.messages.find(message=>message.ref===ref&&message.role==="assistant");
    try {
      if(!await api.setPin({generation,ref,pinned}))throw new Error(uiText("mibo.pinSaveFailed"));
      if(mounted.current&&instance.current===hostId&&liveGeneration.current===generation){
        setView(current=>{
          if(current?.generation!==generation||!current.pins)return current;
          if(pinned&&source&&!current.pins.some(pin=>pin.ref===ref))return {...current,pins:[...current.pins,source]};
          if(!pinned&&current.pins.some(pin=>pin.ref===ref))return {...current,pins:current.pins.filter(pin=>pin.ref!==ref)};
          return current;
        });
        await refreshView.current?.(true);
      }
    } catch(err){if(mounted.current&&instance.current===hostId&&liveGeneration.current===generation)toast(appText(err instanceof Error?err.message:String(err)));}
    finally{pendingPins.current.delete(key);}
  }
  async function confirmChecklistItem(id:string,itemId:string,checked:boolean){
    const current=view,host=instance.current;
    if(!current||link?.state!=="connected")throw new Error(uiText("mintbot.historySendRetry"));
    const request={generation:current.generation,id,itemId,checked,...(current.supportsPinCheckReceipt?{returnReceipt:true as const}:{})};
    const receipt=await api.setPinCheckItem(request);
    if(!receipt)throw new Error(uiText("pin.checklist.saveFailed"));
    const updated=await refreshView.current?.(true);
    if(!mounted.current||host!==instance.current||updated?.generation!==current.generation)throw new Error(uiText("mintbot.historySendRetry"));
    return receipt;
  }
  async function checklistAction(action:()=>Promise<boolean>){
    try{if(await action())await refreshView.current?.(true);}
    catch(err){toast(appText(err instanceof Error?err.message:String(err)));}
  }
  const composeError = (sendFailure?.topicId === undefined ? sendFailure?.message : undefined) ||
    error || appText(view?.inputError);
  function stopReply() {
    if (legacyStopTurn) void api.stopReply(legacyStopTurn).catch(error => setError(appText(String(error))));
  }
  const settingsButton = <button type="button" className="sb-menu-btn"
            data-em-tooltip={uiText("ui.MintBot.settings")} aria-label={uiText("ui.MintBot.settings")}
            aria-pressed={showingSettings} disabled={!displayProfile} onClick={() => setPanel("settings")}>
            <Settings size={18} aria-hidden="true" />
          </button>;
  const manageExtensions = view?.extensions && api.setExtension && link?.access?.manage && link.instanceId
    ? async (id: FeatureId, enabled: boolean) => {
        const result = await api.setExtension!({ instanceId: link.instanceId!, id, enabled });
        if (result !== enabled) throw new Error(uiText("mibo.paper.failed"));
        papers?.requestSync(0);
        await refreshView.current?.(true);
      } : undefined;
  if (showSetup) {
    return <PackageHost link={link} live={false} visible={visible} onOpenChange={setPackageOpen}><main className="mintbot-window" aria-label={name}>
      <header className="tabbar-v3 mintbot-header">
        {link?.state==="offline" && (papers||link.deviceId) && <div className="mintbot-header-actions no-drag">
          <MiBoMore active={visible} state={extensions} onOpen={setPanel}/>
        </div>}
        {!embedded && <WindowControls includeLinux />}
      </header>
      <MintBotSetup style={displayProfile?.style ?? companion?.style} onOpenConnection={embedded ? ()=>openMiBoSettings("host") : undefined} offline={link.state === "offline"} paused={link.paused} recovery={link.recovery} canRestartService={link.canRestartService} />
    </main></PackageHost>;
  }
  return (
    <PackageHost link={link} live={!!view} directory={view?.pluginDirectory} visible={visible} onOpenChange={setPackageOpen}>
    <main className="mintbot-window" aria-label={name} onFocus={noteActivity} onPointerDown={noteActivity} onWheel={noteActivity}>
      <header className="tabbar-v3 mintbot-header">
        {showingSettings && <button type="button" className="sb-menu-btn mintbot-settings-back no-drag"
          data-em-tooltip={uiText("ui.MintBot.back")} aria-label={uiText("ui.MintBot.back")} onClick={() => setPanel(undefined)}>
          <ChevronLeft size={18} aria-hidden="true" />
        </button>}
        {paperPanel && <div className="mintbot-paper-navigation no-drag">
          <button type="button" className="sb-menu-btn" aria-label={uiText("ui.MintBot.back")}
            onClick={()=>{if(!paperBack.current?.())setPanel(undefined);}}>
            <ChevronLeft size={18}/>
            {uiText("ui.MintBot.back")}
          </button>
        </div>}
        {!showingSettings && <div className="mintbot-header-actions no-drag">
          {!paperPanel && <>
          {api.voiceAlpha&&<span className="mintbot-voice-toolbar-anchor" ref={setVoiceToolbar}/>}
          <MiBoTodoButton scope={link?.instanceId} api={api} active={visible} papers={extensions.notes ? papers : undefined} onOpenNote={openNote}
            onOpenHostSettings={()=>embedded ? openMiBoSettings("host") : setPanel("host-settings")}
            availability={link?.state!=="connected"&&link?.state!=="needs-model"?"offline":!view?"loading":!view.supportsTodos?"unsupported":
              typeof api.listTodos!=="function"||typeof api.mutateTodo!=="function"?"client":"ready"}/>
          <MiBoAgentButton key={JSON.stringify([link?.instanceId,view?.generation])} api={api} connected={visible&&link?.state==="connected"&&!!view}
            open={panel==="agents"} toggle={()=>setPanel(current=>current==="agents"?undefined:"agents")} close={()=>setPanel(undefined)}/>
          <button type="button" className="sb-menu-btn" ref={taskAnchor}
            data-em-tooltip={uiText("ui.MintBot.tasks")} aria-label={uiText("ui.MintBot.tasks")}
            aria-haspopup="dialog"
            aria-expanded={panel === "tasks"} aria-controls={panel === "tasks" ? "mintbot-tasks" : undefined}
            disabled={!view} onClick={() => {setTopicJump(undefined);setPanel(current => current === "tasks" ? undefined : "tasks");}}>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 5h18" />
              <path d="M3 12h5" />
              <path d="M3 19h5" />
              <g strokeWidth="1.5">
                <path d="M16.5 12V8.5H14" />
                <rect x="12" y="12" width="9" height="7.5" rx="1.5" />
                <path d="M10.5 15.75H12" />
                <path d="M21 15.75h1.5" />
                <path d="M15 15v1.5" />
                <path d="M18 15v1.5" />
              </g>
            </svg>
          </button>
          </>}
          <MiBoMore key={link?.instanceId} active={visible} state={extensions} toggle={manageExtensions} onOpen={which=>{setNoteJump(undefined);setPanel(which);}}/>
        </div>}
        {!embedded && <WindowControls includeLinux />}
      </header>
      <div className="mintbot-workspace">
        {!embedded && !paperPanel && <aside className="mintbot-sidebar" aria-label={name}>
          {settingsButton}
        </aside>}
        <div className="mintbot-main">
          {showingSettings && displayProfile && <MintBotSettings key={`${link?.instanceId ?? ""}:${panel === "voice-settings" ? "voice" : panel === "host-settings" ? "host" : "standard"}`} profile={displayProfile} instanceId={link?.instanceId} openVoice={panel === "voice-settings"} openHost={panel === "host-settings"} chooseStyle={panel === "styles"}
            reachable={link?.state === "connected" || link?.state === "needs-model"} canManage={link?.access?.manage !== false} canEditRole={link ? link.access?.editRole === true : true} />}
          {paperPanel && (view && view.paperVersion!==1
            ? <div role="status" className="mintbot-link-hint">{uiText("mibo.paper.upgrade")}</div>
            : papers ? <Suspense fallback={<div className="mintbot-link-hint">{uiText("mibo.paper.loading")}</div>}>
              <PaperWorkspace key={[link?.instanceId,link?.deviceId,paperPanel].join(":")} port={papers} section={paperPanel}
                locale={locale} back={paperBack} jump={noteJump} onChat={(draft)=>{
                  setPanel(undefined);
                  if (draft) {
                    setInput(before => before ? before+"\n"+draft : draft);
                    requestAnimationFrame(()=>textarea.current?.focus({preventScroll:true}));
                  }
                }}/>
            </Suspense> : <div role="status" className="mintbot-link-hint">{uiText("mibo.paper.noCopy")}</div>)}
          <div className="mintbot-chat" hidden={showingSettings || !!paperPanel}>
            {link && link.state !== "connected" && <div className="mintbot-link-hint" role="status">
              {miBoLinkText(link)}
              {link.canRestartService && <button type="button" className="settings-action ms-2"
                onClick={()=>embedded?openMiBoSettings("host"):setPanel("host-settings")}>{uiText("mibo.service.openSettings")}</button>}
            </div>}
            {syncError && <div className="mintbot-link-hint" role="alert">{syncError}</div>}
            {link?.state === "connected" && !view && !syncError && <div className="mintbot-link-hint" role="status">
              {uiText(sending ? "mintbot.historySendWaiting" : "mintbot.historySyncing")}
            </div>}
            <div className="chat-messages mintbot-messages selectable" ref={messages} role="log" data-follow-latest={!awayFromLatest}
              onWheel={event => {
                timelineFollower.stop(); sentEntrance.clear();
                if (event.deltaY < 0) pauseTimelineFollow();
              }}
              onPointerDown={() => {
                timelineFollower.stop(); sentEntrance.clear();
                pointerRelease.current?.();
                pointerHeld.current = true;
                const release = () => {
                  pointerHeld.current = false;
                  pointerRelease.current?.();
                  if (followLatest.current) scrollToLatest(true);
                };
                pointerRelease.current = () => {
                  window.removeEventListener("pointerup", release);
                  window.removeEventListener("pointercancel", release);
                  pointerRelease.current = undefined;
                };
                window.addEventListener("pointerup", release);
                window.addEventListener("pointercancel", release);
              }}
              onTouchMove={() => { timelineFollower.stop(); sentEntrance.clear(); }}
              onKeyDown={event => {
                if (["PageUp", "Home", "ArrowUp"].includes(event.key) && !(event.target as HTMLElement).closest("textarea,input,select,[contenteditable]")) pauseTimelineFollow();
              }}
              onScroll={event => {
              const list = event.currentTarget;
              if (!visible || showingSettings || list.clientHeight === 0) return;
              const wasFollowing = followLatest.current;
              const previous = scrollGeometry.current;
              const {scrollTop: top, scrollHeight: height, clientHeight: viewport} = list;
              if (timelineFollower.running && wasFollowing) {
                scrollGeometry.current = {list, top, height, viewport};
                return;
              }
              // A layout-driven scroll event may arrive before ResizeObserver.
              // Growth below the previous position is not the user scrolling up.
              if (wasFollowing && previous?.list === list && (height !== previous.height || viewport !== previous.viewport) && top >= previous.top - 1) {
                scrollToLatest();
                return;
              }
              scrollGeometry.current = {list, top, height, viewport};
              followLatest.current = height - top - viewport < 48;
              setAwayFromLatest(!followLatest.current);
              if (!wasFollowing && followLatest.current) markVisibleReplies();
            }}>
              <div className="mintbot-thread" ref={thread}>
                {(displayed?.hasOlder || view?.hasOlderPlatformMessages) && <button className="settings-action" onClick={() => {
                  timelineFollower.stop(); sentEntrance.clear();
                  followLatest.current = false;
                  historyLimit.current += 80;
                  void refreshView.current?.(true);
                }}>{uiText("ui.MintBot.older")}</button>}
                {[...chatRows.map(message=>({timestamp:message.timestamp,message})),
                  ...voiceCards.map(card=>({timestamp:card.endedAt??card.started,card}))].sort((a,b)=>a.timestamp-b.timestamp).map(entry => {
                  if ("card" in entry) return api.voiceAlpha&&<MintBotVoiceCard key={entry.card.id} api={api.voiceAlpha} card={entry.card}/>;
                  const {ref,...message}=entry.message;
                  return <ChatLine portrait={portrait} throwTo={throwTo} key={ref} messageRef={ref} {...message} profile={displayProfile} entrance={animateSent}
                  onUserReaction={canReact&&!message.platform&&message.role==="assistant"?emoji=>setReplyReaction(ref,emoji):undefined}
                  pinned={view?.pins?.some(p=>p.ref===ref)} onPin={view?.pins && !message.platform && message.role==="assistant" && message.text.trim() ? ()=>void changePin(ref,!view.pins?.some(p=>p.ref===ref)):undefined}
                  readReceipt={!!view && !showingSettings && message.role === "user" && message.read === true && !!message.requestId && receiptCandidates.has(message.requestId)}
                  live={!!view} onChooseStyle={chooseStyle} onReply={view && !view.supportsMessageReply ? quoteReport : undefined}
                  onQuote={view?.supportsMessageReply&&!message.platform?quoteMessage:undefined} onJump={view?ref=>void jumpToChatMessage(ref):undefined}
                  onOpenTopic={view ? openTopic : undefined} onPreview={openSentImage} />;})}
                {view?.generatingImage && link?.state==="connected" && <div className="relative w-full max-w-[320px] aspect-video">
                  <ImageDots id={view.generatingImage} label={uiText("pi.generatingImage")} />
                </div>}
                {outgoing.filter(r => r.instance === link?.instanceId && r.generation === displayed?.generation &&
                  !displayed.messages.some(m => m.role === "user" && m.requestId === r.id)).map(row =>
                  <div key={row.id} className="mintbot-user-row" ref={node => animateSent(node, row.id)}>
                    <div className="msg-bubble-user min-w-0">
                      {row.quote&&<div className="mintbot-quote-source">{plainMarkdownPreview(row.quote.text)}</div>}{row.files.map(f => <div key={f.id}>{f.name}</div>)}{row.text && <MessageBody text={row.text}/>}
                    </div>
                    {!row.error && !row.accepted && <small className="text-text-muted" role="status">{uiText("mintbot.sendingMessage")}</small>}
                    {row.error && <small><span role="alert">{row.error}</span>{" "}
                      <button type="button" className="settings-action" disabled={sending || link?.state !== "connected" ||
                        view?.target?.projectId !== row.target?.projectId || view?.target?.sessionId !== row.target?.sessionId}
                        onClick={()=>void send(undefined,row)}>{uiText("ui.ChatPanel.retry")}</button></small>}
                  </div>)}

              </div>
            </div>
            {view && (!!view.pins?.length||!!view.checklists?.length) && <MiBoChatPins key={JSON.stringify([link?.instanceId,view.generation])} scope={JSON.stringify(["mibo",link?.instanceId,view.generation])} pins={view.pins??[]} sendResult={visible&&link?.state==="connected"?async(id,text,dispatch)=>{await send(undefined,undefined,{id,text,...dispatch});return true;}:undefined} jump={ref=>void jumpToChatMessage(ref)} remove={ref=>void changePin(ref,false)}
              checklists={view.checklists??[]} check={confirmChecklistItem}
              removeChecklist={id=>void checklistAction(()=>api.setPinChecklist({generation:view.generation,id,remove:true}))}/>}
            <ImageViewer view={visible ? preview : null} onClose={closePreview}/>
            {api.voiceAlpha&&<MintBotLiveVoice api={api.voiceAlpha} onSettings={()=>embedded ? openMiBoSettings("voice") : setPanel("voice-settings")} toolbar={voiceToolbar} showingSettings={showingSettings || !!paperPanel || !visible}
              statusKey={JSON.stringify([link?.mode,link?.state,link?.instanceId,view?.generation])}/>}
            <div className="mintbot-compose" ref={composer} onDragOver={event => {
              if (Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault();
            }} onDrop={event => {
              const files = Array.from(event.dataTransfer.files);
              if (files.length) { event.preventDefault(); importFiles(files); }
            }}>
              {awayFromLatest && <button type="button" className="new-msg-bubble new-msg-bubble--icon"
                data-em-tooltip={uiText("ui.MintBot.jumpToLatest")} aria-label={uiText("ui.MintBot.jumpToLatest")}
                onClick={() => {
                  timelineFollower.stop(); sentEntrance.clear();
                  followLatest.current = true;
                  scrollToLatest();
                  textarea.current?.focus({ preventScroll: true });
                  markVisibleReplies();
                }}>
                <ArrowDown size={16} aria-hidden="true" />
              </button>}
              {composeError && <p role="alert">{composeError}</p>}
              {files.length > 0 && <div className="mintbot-compose-draft flex flex-wrap items-end gap-1.5 mb-2">
                {files.map(file => <DraftAttachment key={file.id} file={file} disabled={sending}
                  onRemove={() => remove(file.id)} onError={setError} onPreview={openPreview} />)}
              </div>}
              {replyTo && <div className="mintbot-compose-draft mintbot-quoted"><span>{replyTo.role && <strong>{replyTo.role==="assistant"?name:uiText("mibo.quoteUser")} · </strong>}{plainMarkdownPreview(replyTo.text)}</span><button type="button" className="settings-action"
                aria-label={uiText("ui.MintBot.clearQuote")} onClick={()=>setQuoted(undefined)}><X size={13} aria-hidden /></button></div>}
              <ChatInputCard className="mintbot-card">
                <ComposerActivityGlow active={foregroundWorking&&!showingSettings} variant="mibo" />
                {foregroundWorking&&!showingSettings&&<span className="sr-only mintbot-foreground-status" role="status">{uiText("ui.MintBot.waiting")}</span>}
                <button type="button" className="mintbot-add-attachment inp-icon-btn" ref={attachmentsTrigger}
                  aria-label={uiText("ui.ChatInput.attachments")} aria-haspopup="dialog" aria-expanded={attachmentsOpen}
                  aria-controls={attachmentsOpen ? attachmentsMenuId : undefined}
                  disabled={sending || changingAttachments} onClick={() => setAttachmentsOpen(open => !open)}>
                  <Plus size={16} aria-hidden="true" />
                </button>
                {visible && attachmentsOpen && <ChatAttachmentMenu anchor={attachmentsTrigger} id={attachmentsMenuId}
                  imageLabel={uiText("ui.ChatInput.image")} fileLabel={uiText("ui.ChatInput.document")}
                  onClose={() => setAttachmentsOpen(false)} onChoose={kind => addAttachments(() => api.pickAttachments(kind))} />}
                <ChatTextarea
                  ref={textarea} rows={1} autoFocus value={input} readOnly={!link}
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
                    if (event.key === "Escape" && legacyStopTurn) {
                      stopReply();
                    } else if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault(); sendComposer();
                    }
                  }}
                />
                <div className="composer-send-controls flex shrink-0 items-center gap-1 self-end">
                  <PackageActions slot="mibo.composer.actions" context={{text:input}}/>
                  <VoiceInputButton active={!!view && !panel && !packageOpen} owner={miboDraftKey+":"+(generation??"")} control={dictationControl} onPhaseChange={setVoicePhase} onReadyToSend={()=>void send()} onStart={voiceInsertion.begin} onText={(text) => {
                    voiceInsertion.insert(text);
                    noteActivity();
                  }} />
                  {legacyStopTurn && !dictationPending ? (
                    <button type="button" className="stop-btn" onClick={stopReply}
                      data-em-tooltip={uiText("ui.MintBot.stopReply")} aria-label={uiText("ui.MintBot.stopReply")}>
                      <Square fill="currentColor" stroke="none" className="w-4 h-4" aria-hidden="true" />
                    </button>
                  ) : (
                    <ChatSendButton transcribing={voicePhase === "transcribing"} disabled={!canSend} onClick={() => { sendComposer(); textarea.current?.focus(); }} />
                  )}
                </div>
              </ChatInputCard>
            </div>
          </div>
        </div>
        {visible && panel === "tasks" && view && <MintBotTasks key={topicJump ?? "topics"} anchor={taskAnchor} initialTopicId={topicJump} onClose={() => setPanel(undefined)}
          onSend={(topicId, text, clearDraft) => send({topicId, text, clearDraft})}
          sendError={sendFailure?.topicId ? {topicId: sendFailure.topicId, message: sendFailure.message} : undefined}
          renderMessage={({ref,...message})=><ChatLine portrait={portrait} key={ref} messageRef={ref} {...message} profile={displayProfile}
            onUserReaction={canReact&&message.role==="assistant"?emoji=>setReplyReaction(ref,emoji):undefined}
            onChooseStyle={chooseStyle} onPreview={openSentImage}/>}/>}
      </div>
    </main>
    </PackageHost>
  );
}
