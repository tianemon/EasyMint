import type { MintBotMessage } from "@shared/mintbot";
import { MiBoAvatar } from "./MiBoAvatar";
import { MintBotRoleButton } from "./settings/MintBotRoleButton";
import { MintBotLayoutControls } from "./settings/MintBotLayoutControls";
import { useMintBotLauncherLayout } from "../stores/mintbot-launcher-layout";
import { useMintBotLauncherDrag } from "./useMintBotLauncherDrag";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_MINTBOT_NAME, MINTBOT_THINKING, type MintBotAttachment, type MintBotAttachmentKind, type MintBotChatThinking, type MintBotModel, type MintBotProfile, type MintBotView } from "@shared/mintbot";
import { resolveThinkingLevel } from "@shared/thinking-levels";
import { thinkingLevelLabel } from "../lib/thinking-options";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { Select } from "./Select";
import { ChatInputCard, ChatSendButton, ChatTextarea } from "./ChatInputCard";
import { TextBlockView } from "./ChatBlocks";
import { CopyBubbleBtn } from "./ChatBubbleActions";
import { UserMessageText } from "./UserMessageText";
import { ChatAttachmentMenu } from "./ui/ChatAttachmentMenu";
import { ComposerPopover } from "./ui/ComposerPopover";
import { ProjectMenuIcon } from "./ui/ProjectMenuIcon";
import { WindowControls } from "./WindowControls";
import { MintBotTasks } from "./MintBotTasks";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { Modal } from "./ui/Modal";
import { toast } from "./ui/Toast";
import "./mintbot.css";

function Avatar({ profile, size = 32, companion = false }: { profile?: MintBotProfile; size?: number; companion?: boolean }): JSX.Element {
  if (profile?.avatar) return <img className="mintbot-avatar" draggable={false} style={{width:size,height:size}} src={profile.avatar} alt="" />;
  return <MiBoAvatar size={size} companion={companion} />;
}

export function MintBotLauncher({ sessionId }: { sessionId?: string }): JSX.Element | null {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [profile, setProfile] = useState<MintBotProfile>();
  const [unread, setUnread] = useState(0);
  const [enabled,setEnabled]=useState(false);
  const layout = useMintBotLauncherLayout();
  const drag = useMintBotLauncherDrag(layout.position, enabled, () => toast(uiText("mintbot.layoutSaveFailed")));
  const launcher = useRef<HTMLButtonElement>(null);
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
  const label = unread ? name + " · " + uiText("ui.MintBot.unread", { count: unread }) : name;
  function openSettings(): void {
    setSettingsOpen(true);
  }

  return (
    <>
      <div className="mintbot-dock" ref={drag.area}>
        <button
          type="button"
          className="mintbot-launcher"
          ref={launcher}
          style={drag.style} data-dragging={drag.dragging || undefined} {...drag.handlers}
          aria-label={label} title={uiText("mintbot.launcherHint", {name})}
          onClick={() => void api.open(sessionId).catch(report)}
          onContextMenu={event => { event.preventDefault(); openSettings(); }}
          onKeyDown={event => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              openSettings();
            }
          }}
        >
          <Avatar profile={profile} size={layout.size} companion />
          {unread > 0 && <svg className="mintbot-unread" viewBox="0 0 32 32" aria-hidden="true">
            <circle cx="16" cy="14" r="13" />
            <path d="M11 23h10l-4.3 6a.85.85 0 0 1-1.4 0z" />
            <text x="16" y="14" textAnchor="middle" dominantBaseline="central">{unread > 99 ? "99+" : unread}</text>
          </svg>}
        </button>
      </div>
      {settingsOpen && <BotSettings profile={profile} onClose={() => setSettingsOpen(false)} />}
    </>
  );
}

function BotSettings({ profile, onClose, editModel = false }: { profile?: MintBotProfile; editModel?: boolean; onClose: () => void }) {
  const api = window.electronAPI.mintBot;
  const [name, setName] = useState(profile?.name ?? DEFAULT_MINTBOT_NAME);
  const [models, setModels] = useState<MintBotModel[]>();
  // Undefined keeps the saved preference, null explicitly follows the global model.
  const [modelChoice, setModelChoice] = useState<MintBotProfile["model"] | null>();
  const [chatThinking, setChatThinking] = useState<MintBotChatThinking>(profile?.chatThinking ?? "off");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const requested = modelChoice === undefined ? profile?.model : modelChoice;
  const selected = models?.find(item => item.provider === requested?.provider && item.id === requested.id);
  const defaultModel = models?.find(item => item.isDefault);
  const levels = (selected ?? defaultModel)?.thinking;
  const actualThinking = resolveThinkingLevel(chatThinking, levels);
  const inherit = defaultModel
    ? uiText("ui.MintBot.inheritNamedModel", { model: defaultModel.label })
    : uiText("ui.MintBot.inheritModel");
  const report = (e: unknown) => setError(appText(e instanceof Error ? e.message : String(e)));

  useEffect(() => {
    if (!editModel) return;
    let revision = 0;
    const refresh = () => {
      const current = ++revision;
      void api.models().then(result => {
        if (current !== revision) return;
        setModels(result);
        setModelChoice(choice => choice && !result.some(m => m.provider === choice.provider && m.id === choice.id) ? null : choice);
        setError("");
      }).catch(error => { if (current === revision) report(error); });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { revision++; window.removeEventListener("focus", refresh); };
  }, [api, editModel]);

  async function save() {
    if (saving || !name.trim()) return;
    setSaving(true);
    try {
      await api.saveProfile(name.trim(), editModel ? { chatThinking, model: modelChoice } : undefined);
      onClose();
    } catch (error) { report(error); setSaving(false); }
  }

  return (
    <Modal onClose={onClose} overlayClassName="bg-black/40">
      <form className="mintbot-settings em-flat-fields" noValidate aria-label={uiText("ui.MintBot.settings")}
        onSubmit={event => { event.preventDefault(); void save(); }}>
        <header>
          <h2>{uiText("ui.MintBot.settings")}</h2>
          <DialogCloseButton onClick={onClose} />
        </header>
        <div className="mintbot-settings-body">
          <div className="mintbot-setting-field">
            <label htmlFor="mintbot-settings-name">{uiText("ui.MintBot.name")}</label>
            <div className="mintbot-profile-row">
              <button type="button" className="mintbot-avatar-picker em-hover-control" disabled={saving}
                aria-label={uiText("ui.MintBot.avatar")} title={uiText("ui.MintBot.avatar")}
                onClick={() => void api.chooseAvatar().catch(report)}>
                <Avatar profile={profile} size={40} />
              </button>
              <input id="mintbot-settings-name" className="em-input" autoFocus maxLength={60} required
                disabled={saving} value={name} onChange={event => setName(event.target.value)} />
            </div>
          </div>
          {editModel && <>
            <div className="mintbot-setting-field">
              <label htmlFor="mintbot-settings-model">{uiText("ui.MintBot.model")}</label>
              <Select id="mintbot-settings-model" block borderless menuClassName="mintbot-settings-options"
                value={selected?.id ?? ""} disabled={saving || !models?.length}
                options={[{ value: "", label: inherit }, ...(models ?? []).map(item => ({ value: item.id, label: item.label }))]}
                onChange={id => {
                  const choice = models?.find(item => item.id === id);
                  setModelChoice(choice ? { provider: choice.provider, id: choice.id } : null);
                }} />
            </div>
            <div className="mintbot-setting-field">
              <label htmlFor="mintbot-settings-thinking">{uiText("ui.MintBot.chatThinking")}</label>
              <Select id="mintbot-settings-thinking" block borderless menuClassName="mintbot-settings-options"
                value={chatThinking} disabled={saving} onChange={value => setChatThinking(value as MintBotChatThinking)}
                options={MINTBOT_THINKING.map(value => ({ value, label: thinkingLevelLabel(value) }))}
                aria-describedby={levels && actualThinking !== chatThinking ? "mintbot-effective-thinking" : undefined} />
              {levels && actualThinking !== chatThinking && <small id="mintbot-effective-thinking">
                {uiText("ui.MintBot.effectiveThinking", { level: thinkingLevelLabel(actualThinking) })}
              </small>}
            </div>
          </>}
          <MintBotLayoutControls disabled={saving} />
          <div><MintBotRoleButton disabled={saving} /></div>
          {error && <p role="alert">{error}</p>}
        </div>
        <footer>
          {profile?.avatar && <button type="button" className="settings-action" data-tone="quiet" disabled={saving}
            onClick={() => void api.resetAvatar().catch(report)}>{uiText("ui.MintBot.resetAvatar")}</button>}
          <button type="submit" className="settings-action btn-accent" disabled={!name.trim() || saving}>
            {uiText("ui.MintBot.save")}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

// Keep only the retry identity and a digest of the original request across window recreation.
const retryStorage = "mintbot.pending-request";
async function requestKey(text: string, project?: string, session?: string, fingerprints: string[] = []) {
  const bytes = new TextEncoder().encode(JSON.stringify([text, project, session, ...fingerprints]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

const ChatLine = memo(function ChatLine({ role, text, attachments, issue, files, profile }: MintBotMessage & {profile?: MintBotProfile}) {
  const [error,setError] = useState("");
  const replyBody = useRef<HTMLDivElement>(null);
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
  if (role === "user") return (
    <div className="mintbot-user-row">
      <div className="msg-bubble-user rounded-[var(--radius-lg)] rounded-br-[4px] px-[14px] py-1.5 leading-[1.55] min-w-0">
        {attachments && <p className="mintbot-message-files">{attachments}</p>}
        {text && <UserMessageText text={text} />}
        {deliveries}
        {(issue || error) && <p role="alert">{appText(issue || error)}</p>}
      </div>
    </div>
  );
  return <div className="mintbot-reply">
    <div className="msg-assistant-identity mintbot-reply-identity">
      <Avatar profile={profile} size={32} />
      <span>{profile?.name ?? DEFAULT_MINTBOT_NAME}</span>
    </div>
    <div className="mintbot-reply-row">
      <div className="mintbot-reply-bubble msg-bubble-agent">
        <div className="mintbot-reply-body msg-conclusion" ref={replyBody}>
          <TextBlockView block={{ kind: "text", text }} />
        </div>
        {deliveries}
        {error && <p role="alert">{error}</p>}
      </div>
      {text && <div className="mintbot-reply-actions"><CopyBubbleBtn text={copyText} /></div>}
    </div>
  </div>;
});

export function MintBotWindow(): JSX.Element {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [view, setView] = useState<MintBotView>();
  const [input, setInput] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const lastActivity = useRef(0);
  function noteActivity(){
    if(Date.now()-lastActivity.current<1000)return;
    lastActivity.current=Date.now();
    void api.activity().catch(console.error);
  }
  const [sending, setSending] = useState(false);
  const [panel, setPanel] = useState<"settings" | "tasks">();
  const [menu, setMenu] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const menuPanel = useRef<HTMLDivElement>(null);
  const [historyLimit, setHistoryLimit] = useState(80);
  const retry = useRef<{ key: string; id: string } | undefined>(undefined);
  const sendLock = useRef(false);
  const [files, setFiles] = useState<MintBotAttachment[]>([]);
  const [picking, setPicking] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const attachmentsTrigger = useRef<HTMLButtonElement>(null);
  const attachmentsMenuId = useId();
  const attachmentRevision = useRef(0);
  const [error, setError] = useState("");
  const messages = useRef<HTMLDivElement>(null);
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
  const canSend = view !== undefined && !sending && !picking && (input.trim().length > 0 || files.length > 0);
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

  useLayoutEffect(() => {
    const list = messages.current;
    if (list && followLatest.current) list.scrollTop = list.scrollHeight;
  }, [count, latestMessage, busy]);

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
    if (!canSend || sendLock.current) return;
    sendLock.current = true;
    const text = input.trim();
    followLatest.current = true;
    setSending(true);
    const attachmentIds = files.map(file => file.id);
    setError("");
    try {
      const key = await requestKey(text, view.generation + "/" + (target?.projectId ?? ""), target?.sessionId, files.map(file => file.fingerprint));
      if (!retry.current) {
        try { retry.current = JSON.parse(localStorage.getItem(retryStorage) ?? "null") ?? undefined; }
        catch { /* Storage may be unavailable. The live window still retains its request ID. */ }
      }
      if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
      try { localStorage.setItem(retryStorage, JSON.stringify(retry.current)); } catch { /* use live retry identity */ }
      const receipt = await api.send(text, retry.current.id, { projectId: target?.projectId ?? null, sessionId: target?.sessionId }, attachmentIds, {generation:view.generation,sequence:view.sequence});
      if (receipt === "recorded") { setError(uiText("ui.MintBot.partialReceipt")); setPanel("tasks"); }
      setInput(current => current === input ? "" : current);
      attachmentRevision.current++;
      setFiles([]);
      retry.current = undefined;
      try { localStorage.removeItem(retryStorage); } catch { /* storage disabled */ }
    } catch (error) {
      setError(appText(error instanceof Error ? error.message : String(error)));
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }


  async function pick(kind: MintBotAttachmentKind) {
    setPicking(true);
    setError("");
    try {
      const selected = await api.pickAttachments(kind);
      attachmentRevision.current++;
      setFiles(previous => [...new Map([...previous, ...selected].map(file => [file.id, file])).values()]);
    } catch (error) { setError(appText(String(error))); }
    finally { setPicking(false); }
  }

  async function remove(id: string) {
    try {
      await api.removeAttachment(id);
      attachmentRevision.current++;
      setFiles(previous => previous.filter(file => file.id !== id));
    } catch (error) { setError(appText(String(error))); }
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
      {panel === "settings" && <BotSettings profile={view?.profile} editModel onClose={() => setPanel(undefined)} />}
      <div className="chat-messages mintbot-messages selectable" ref={messages} role="log" onScroll={event => {
        const list = event.currentTarget;
        const wasFollowing = followLatest.current;
        followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
        if (!wasFollowing && followLatest.current) markVisibleReplies();
      }}>
        <div className="mintbot-thread">
          {view?.hasOlder && <button className="settings-action" onClick={() => {
            followLatest.current = false; setHistoryLimit(limit => limit + 80);
          }}>{uiText("ui.MintBot.older")}</button>}
          {view?.messages.map(({ref, ...message}) => <ChatLine key={ref} {...message} profile={view.profile} />)}
          {busy && <div className="mintbot-waiting" role="status" aria-label={uiText("ui.MintBot.waiting")}>
            <span aria-hidden="true" /><span aria-hidden="true" /><span aria-hidden="true" />
          </div>}
        </div>
      </div>
      <div className="mintbot-compose">
        {(error || view?.inputError) && <p role="alert">{error || appText(view?.inputError)}</p>}
        {files.length > 0 && <div className="mintbot-files">
          {files.map(file => <div className="mintbot-file" key={file.id}>
            <span title={file.name}>{file.name}</span>
            <button type="button" disabled={sending} aria-label={uiText("ui.MintBot.removeAttachment", { name: file.name })}
              onClick={() => void remove(file.id)}>×</button>
          </div>)}
        </div>}
        <ChatInputCard className="mintbot-card">
          <button type="button" className="mintbot-add-attachment inp-icon-btn" ref={attachmentsTrigger}
            aria-label={uiText("ui.ChatInput.attachments")} aria-haspopup="dialog" aria-expanded={attachmentsOpen}
            aria-controls={attachmentsOpen ? attachmentsMenuId : undefined}
            disabled={sending || picking} onClick={() => setAttachmentsOpen(open => !open)}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none"
              stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M8 3.5v9M3.5 8h9" /></svg>
          </button>
          {attachmentsOpen && <ChatAttachmentMenu anchor={attachmentsTrigger} id={attachmentsMenuId}
            imageLabel={uiText("ui.MintBot.addImage")} fileLabel={uiText("ui.MintBot.addFile")}
            onClose={() => setAttachmentsOpen(false)} onChoose={kind => void pick(kind)} />}
          <ChatTextarea
            ref={textarea} rows={1} maxLength={24000} autoFocus value={input}
            placeholder={inputLabel} aria-label={inputLabel}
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
          <ChatSendButton disabled={!canSend} onClick={() => { void send(); textarea.current?.focus(); }} />
        </ChatInputCard>
      </div>
    </main>
  );
}
