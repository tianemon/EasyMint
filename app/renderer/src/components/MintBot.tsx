import type { MintBotMessage } from "@shared/mintbot";
import { MiBoAvatar } from "./MiBoAvatar";
import { MintBotSettings } from "./settings/MintBotSettings";
import { ContextMenu, type ContextMenuData } from "./ContextMenu";
import { setCharacterHidden, useMintBotLauncherLayout } from "../stores/mintbot-launcher-layout";
import { useMintBotLauncherDrag } from "./useMintBotLauncherDrag";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_MINTBOT_NAME, type MintBotAttachment, type MintBotProfile, type MintBotView } from "@shared/mintbot";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { attachmentFormat, checkAttachmentCount, checkAttachmentSize } from "@shared/mintbot-attachments";
import { clipboardFiles } from "../lib/clipboard-files";
import { ChatAttachmentChip } from "./ChatAttachmentChip";
import { ImageViewer, type ImageViewerState } from "./ImageViewer";
import { ChatInputCard, ChatSendButton, ChatTextarea } from "./ChatInputCard";
import { VoiceInputButton } from "./VoiceInputButton";
import { appendVoiceTranscript } from "../lib/voice-capture";
import { TextBlockView } from "./ChatBlocks";
import { CopyBubbleBtn, DocIcon } from "./ChatBubbleActions";
import { UserMessageText } from "./UserMessageText";
import { ChatAttachmentMenu } from "./ui/ChatAttachmentMenu";
import { ComposerPopover } from "./ui/ComposerPopover";
import { ProjectMenuIcon } from "./ui/ProjectMenuIcon";
import { WindowControls } from "./WindowControls";
import { MintBotTasks } from "./MintBotTasks";
import { toast } from "./ui/Toast";
import "./mintbot.css";

export function MintBotLauncher({ sessionId }: { sessionId?: string }): JSX.Element | null {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [profile, setProfile] = useState<MintBotProfile>();
  const [unread, setUnread] = useState(0);
  const [enabled,setEnabled]=useState(false);
  const layout = useMintBotLauncherLayout();
  const drag = useMintBotLauncherDrag(layout.position, enabled && !layout.hidden, () => toast(uiText("mintbot.layoutSaveFailed")));
  const launcher = useRef<HTMLButtonElement>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuData | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
          if (launcher.current && document.activeElement === launcher.current) {
            launcher.current.closest("main")?.focus({preventScroll:true});
          }
          setContextMenu(null);
          setSettingsOpen(false);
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
  const badge = unread > 0 ? <svg className="mintbot-unread" viewBox="0 0 32 32" aria-hidden="true">
    <circle cx="16" cy="14" r="13" />
    <path d="M11 23h10l-4.3 6a.85.85 0 0 1-1.4 0z" />
    <text x="16" y="14" textAnchor="middle" dominantBaseline="central">{unread > 99 ? "99+" : unread}</text>
  </svg> : null;
  const label = unread ? name + " · " + uiText("ui.MintBot.unread", { count: unread }) : name;
  function showMenu(x: number, y: number, anchor?: HTMLElement) {
    setContextMenu({ x, y, anchor, items: [
      { id: "settings", label: uiText("environment.settings"), onClick: () => setSettingsOpen(true) },
      { id: "visibility", label: uiText(layout.hidden ? "mintbot.showCharacter" : "mintbot.hide"), onClick: () => {
        try { setCharacterHidden(!layout.hidden); } catch { toast(uiText("mintbot.layoutSaveFailed")); }
      } },
    ] });
  }

  return (
    <>
      <div className="mintbot-dock" ref={drag.area}>
        <button
          type="button"
          className="mintbot-launcher"
          ref={launcher}
          style={layout.hidden ? undefined : drag.style} data-compact={layout.hidden || undefined}
          data-dragging={!layout.hidden && drag.dragging || undefined} {...(layout.hidden ? {} : drag.handlers)}
          aria-label={label} title={uiText(layout.hidden ? "mintbot.compactHint" : "mintbot.launcherHint", {name})} aria-haspopup="menu"
          onClick={() => void api.open(sessionId).catch(report)}
          onContextMenu={event => { event.preventDefault(); showMenu(event.clientX, event.clientY); }}
          onKeyDown={event => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              showMenu(0, 0, event.currentTarget);
            }
          }}
        >
          {layout.hidden ? <><span aria-hidden="true" className="mintbot-monogram">MiBo</span>{badge}</>
            : <MiBoAvatar style={profile?.style} size={layout.size} companion badge={badge} />}
        </button>
      </div>
      {contextMenu && <ContextMenu keyboard borderless menu={contextMenu} onClose={() => setContextMenu(null)} />}
      {settingsOpen && profile && <MintBotSettings profile={profile} onClose={() => setSettingsOpen(false)} />}
    </>
  );
}

// Keep only the retry identity and a digest of the original request across window recreation.
const retryStorage = "mintbot.pending-request";
async function requestKey(text: string, project?: string, session?: string, fingerprints: string[] = []) {
  const bytes = new TextEncoder().encode(JSON.stringify([text, project, session, ...fingerprints]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

function SentFileCard({ name }: { name: string }) {
  return <span className="mintbot-sent-file"><DocIcon name={name} /><span>{name}</span></span>;
}

function SentAttachments({ messageRef, imageCount, fileNames, onPreview }: {
  messageRef: string; imageCount: number; fileNames: string[]; onPreview: (src:string)=>void;
}) {
  const container=useRef<HTMLDivElement>(null);
  const [images,setImages]=useState<string[]>([]);
  const [reservedHeight,setReservedHeight]=useState(0);
  const [expanded,setExpanded]=useState(false);
  const attachmentCount=imageCount+fileNames.length;
  const imageLabel=uiText("ui.ImageViewer.imagePreview");

  useEffect(() => {
    if(!imageCount)return;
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
  },[imageCount,messageRef]);

  const thumbnail=(src?:string)=>src
    ? <img className="mintbot-sent-photo" src={src} alt="" draggable={false} />
    : <span className="mintbot-photo-placeholder" aria-hidden="true" />;
  const collapsed=attachmentCount>1 && !expanded;

  return <div ref={container} className="mintbot-sent-attachments" style={reservedHeight ? {minBlockSize:reservedHeight} : undefined}>
    {collapsed ? (
      <button type="button" className="mintbot-attachment-stack" aria-expanded={false}
        aria-label={uiText("ui.MintBot.expandAttachments",{count:attachmentCount})} onClick={()=>setExpanded(true)}>
        {imageCount ? thumbnail(images[0]) : <SentFileCard name={fileNames[0]!} />}
        <span className="mintbot-attachment-count" aria-hidden="true">{attachmentCount}</span>
      </button>
    ) : (
      <>
        <div className="mintbot-attachment-items">
          {Array.from({length:imageCount},(_,index)=>{
            const src=images[index];
            return src ? <button key={index} type="button" className="mintbot-sent-image" aria-label={imageLabel}
              onClick={()=>onPreview(src)}>{thumbnail(src)}</button>
              : <span key={index} className="mintbot-photo-placeholder" aria-hidden="true" />;
          })}
          {fileNames.map((name,index)=><SentFileCard key={index} name={name} />)}
        </div>
        {attachmentCount>1 && <button type="button" className="settings-action" aria-expanded={true}
          onClick={()=>setExpanded(false)}>{uiText("ui.MintBot.collapseAttachments")}</button>}
      </>
    )}
  </div>;
}

const ChatLine = memo(function ChatLine({ role, text, attachments, attachedFileNames, imageCount=0, messageRef, issue, files, noticeId, profile, onChooseStyle, onReply, onPreview }: MintBotMessage & {
  messageRef: string; profile?: MintBotProfile; onChooseStyle: () => void; onReply:(id:string,text:string)=>void; onPreview:(src:string)=>void;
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
    title={file.path} onClick={() => { void window.electronAPI.mintBot.openDelivery(file.id).catch(e => setError(appText(String(e)))); }}>
    {file.path.split(/[/\\]/u).at(-1)}</button>);
  if (role === "user") {
    const fileNames=attachedFileNames ?? (!imageCount && attachments ? [attachments] : []);
    return <div className="mintbot-user-row">
      {(imageCount>0 || fileNames.length>0) && <SentAttachments messageRef={messageRef}
        imageCount={imageCount} fileNames={fileNames} onPreview={onPreview} />}
      {(text || deliveries?.length || issue || error) && (
        <div className="msg-bubble-user rounded-[var(--radius-lg)] rounded-br-[4px] px-[14px] py-1.5 leading-[1.55] min-w-0">
          {text && <UserMessageText text={text} />}
          {deliveries}
          {(issue || error) && <p role="alert">{appText(issue || error)}</p>}
        </div>
      )}
    </div>;
  }
  return <div className="mintbot-reply">
    <div className="msg-assistant-identity mintbot-reply-identity">
      <button type="button" className="mintbot-chat-avatar" aria-label={uiText("mintbot.appearance")} onClick={onChooseStyle}>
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
        {noticeId && <button type="button" className="settings-action" onClick={()=>onReply(noticeId,text)}>{uiText("ui.MintBot.replyToReport")}</button>}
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
  const [input, setInput] = useState("");
  const [quoted,setQuoted] = useState<{id:string;text:string;generation:string}>();
  const replyTo = quoted?.generation === view?.generation ? quoted : undefined;
  function quoteReport(id:string,text:string) {
    if (!view) return;
    setQuoted({id,text,generation:view.generation});
    textarea.current?.focus();
  }
  const textarea = useRef<HTMLTextAreaElement>(null);
  const lastActivity = useRef(0);
  function noteActivity(){
    if(Date.now()-lastActivity.current<1000)return;
    lastActivity.current=Date.now();
    void api.activity().catch(console.error);
  }
  const [sending, setSending] = useState(false);
  const [panel, setPanel] = useState<"settings" | "styles" | "tasks">();
  const chooseStyle = useCallback(() => setPanel("styles"), []);
  const [menu, setMenu] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const menuPanel = useRef<HTMLDivElement>(null);
  const [historyLimit, setHistoryLimit] = useState(80);
  const retry = useRef<{ key: string; id: string } | undefined>(undefined);
  const sendLock = useRef(false);
  const [files, setFiles] = useState<MintBotAttachment[]>([]);
  const [changingAttachments, setChangingAttachments] = useState(false);
  const attachmentQueue = useRef(Promise.resolve());
  const pendingAttachments = useRef(0);
  const [preview,setPreview] = useState<ImageViewerState | null>(null);
  const closePreview = useCallback(() => setPreview(null),[]);
  const openPreview = useCallback((src:string,name:string) => setPreview({src,name}),[]);
  const openSentImage = useCallback((src:string) => setPreview({src,fitToWindow:true}),[]);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const attachmentsTrigger = useRef<HTMLButtonElement>(null);
  const attachmentsMenuId = useId();
  const attachmentRevision = useRef(0);
  const [error, setError] = useState("");
  const messages = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const count = view?.messages.length ?? 0;
  const latestMessage = view?.messages.at(-1)?.ref;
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
  const busy = sending || !!view?.busy;
  const canSend = view !== undefined && !sending && !changingAttachments && (input.trim().length > 0 || files.length > 0);
  const target = view?.target;
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const latest = ++revision;
      const selectedAtRequest = attachmentRevision.current;
      void api.view(historyLimit).then(next => {
        if (latest !== revision) return;
        setView(next);
        if (selectedAtRequest === attachmentRevision.current) setFiles(next.draftAttachments ?? []);
      }).catch(error => {
        if (latest === revision) setError(appText(error.message));
      });
    };
    const off = api.onChange(refresh);
    refresh();
    return () => { revision++; off(); };
  }, [api, historyLimit]);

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
  }, [scrollToLatest]);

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

  async function send(): Promise<void> {
    if (!canSend || sendLock.current || pendingAttachments.current) return;
    sendLock.current = true;
    const text = input.trim();
    followLatest.current = true;
    setSending(true);
    const attachmentIds = files.map(file => file.id);
    setError("");
    try {
      const key = await requestKey(text, JSON.stringify([view.generation,target?.projectId,replyTo?.id]), target?.sessionId, files.map(file => file.fingerprint));
      if (!retry.current) {
        try { retry.current = JSON.parse(localStorage.getItem(retryStorage) ?? "null") ?? undefined; }
        catch { /* Storage may be unavailable. The live window still retains its request ID. */ }
      }
      if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
      try { localStorage.setItem(retryStorage, JSON.stringify(retry.current)); } catch { /* use live retry identity */ }
      const receipt = await api.send(text, retry.current.id, { projectId: target?.projectId ?? null, sessionId: target?.sessionId }, attachmentIds, {generation:view.generation,sequence:view.sequence,replyToNotice:replyTo?.id});
      if (receipt === "recorded") { setError(uiText("ui.MintBot.partialReceipt")); setPanel("tasks"); }
      setInput(current => current === input ? "" : current);
      setQuoted(current => current === quoted ? undefined : current);
      attachmentRevision.current++;
      setFiles(current => current.filter(file => !attachmentIds.includes(file.id)));
      retry.current = undefined;
      try { localStorage.removeItem(retryStorage); } catch { /* storage disabled */ }
    } catch (error) {
      setError(appText(error instanceof Error ? error.message : String(error)));
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }


  function changeAttachments(change:()=>Promise<void>) {
    pendingAttachments.current++;
    setChangingAttachments(true);
    setError("");
    attachmentQueue.current = attachmentQueue.current.then(change).catch(error => setError(appText(error instanceof Error ? error.message : String(error)))).finally(() => {
      if (--pendingAttachments.current === 0) setChangingAttachments(false);
    });
  }

  function addAttachments(load:()=>Promise<MintBotAttachment[]>) {
    changeAttachments(async () => {
      const selected = await load();
      if (!selected.length) return;
      attachmentRevision.current++;
      setFiles(previous => [...new Map([...previous,...selected].map(file => [file.id,file])).values()]);
    });
  }

  function importFiles(incoming:File[]) {
    if (!incoming.length) return;
    addAttachments(async () => {
      checkAttachmentCount(incoming.length);
      for (const file of incoming) checkAttachmentSize(file.size,attachmentFormat(file.name,file.type));
      const uploads = await Promise.all(incoming.map(async file => ({
        name:file.name, type:file.type, data:await file.arrayBuffer(),
      })));
      return api.addAttachments(uploads);
    });
  }

  function remove(id:string) {
    changeAttachments(async () => {
      await api.removeAttachment(id);
      attachmentRevision.current++;
      setFiles(previous => previous.filter(file => file.id !== id));
    });
  }

  const name = view?.profile.name ?? DEFAULT_MINTBOT_NAME;
  const inputLabel = uiText("ui.MintBot.placeholder", { name });
  return (
    <main className="mintbot-window" aria-label={name} onFocus={noteActivity} onPointerDown={noteActivity} onWheel={noteActivity}>
      <header className="tabbar-v3 mintbot-header">
        <button type="button" className="mintbot-menu-trigger sb-menu-btn no-drag" ref={menuTrigger}
          title={uiText("ui.MintBot.menu")} aria-label={uiText("ui.MintBot.menu")} aria-expanded={menu}
          onClick={() => setMenu(open => !open)}><ProjectMenuIcon /></button>
        {menu && <ComposerPopover anchor={menuTrigger} panel={menuPanel} aria-label={uiText("ui.MintBot.menu")}
          className="mintbot-menu" onDismiss={reason => {
            setMenu(false);
            if (reason === "escape") menuTrigger.current?.focus();
          }}>
          <button onClick={() => { setMenu(false); setPanel("tasks"); }}>{uiText("ui.MintBot.tasks")}</button>
          <button disabled={!view} onClick={() => { setMenu(false); setPanel("settings"); }}>{uiText("ui.MintBot.settings")}</button>
          {view?.turnId && <button onClick={() => {
            setMenu(false);
            void api.stopReply(view.turnId!).catch(error => setError(appText(String(error))));
          }}>{uiText("ui.MintBot.stopReply")}</button>}
        </ComposerPopover>}
        <WindowControls includeLinux />
      </header>
      {panel === "tasks" && <MintBotTasks onClose={() => setPanel(undefined)} />}
      {(panel === "settings" || panel === "styles") && view && <MintBotSettings profile={view.profile} chooseStyle={panel === "styles"} onClose={() => setPanel(undefined)} />}
      <div className="chat-messages mintbot-messages selectable" ref={messages} role="log" onScroll={event => {
        const list = event.currentTarget;
        const wasFollowing = followLatest.current;
        followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
        if (!wasFollowing && followLatest.current) markVisibleReplies();
      }}>
        <div className="mintbot-thread" ref={thread}>
          {view?.hasOlder && <button className="settings-action" onClick={() => {
            followLatest.current = false; setHistoryLimit(limit => limit + 80);
          }}>{uiText("ui.MintBot.older")}</button>}
          {view?.messages.map(({ref, ...message}) => <ChatLine key={ref} messageRef={ref} {...message} profile={view.profile}
            onChooseStyle={chooseStyle} onReply={quoteReport} onPreview={openSentImage} />)}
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
        {(error || view?.inputError) && <p role="alert">{error || appText(view?.inputError)}</p>}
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
            ref={textarea} rows={1} maxLength={24000} autoFocus value={input}
            placeholder={inputLabel} aria-label={inputLabel}
            onPaste={event => {
              const files = clipboardFiles(event.clipboardData);
              if (files.length) { event.preventDefault(); importFiles(files); }
            }}
            onChange={event => {
              setInput(event.target.value);
              noteActivity();
            }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape" && view?.turnId) {
                void api.stopReply(view.turnId).catch(error => setError(appText(String(error))));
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
            <ChatSendButton disabled={!canSend} onClick={() => { void send(); textarea.current?.focus(); }} />
          </div>
        </ChatInputCard>
      </div>
    </main>
  );
}
