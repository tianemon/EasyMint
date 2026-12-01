import { memo, useEffect, useRef, useState } from "react";
import { MINTBOT_THINKING, type MintBotAttachment, type MintBotChatThinking, type MintBotModel, type MintBotProfile, type MintBotView } from "@shared/mintbot";
import { resolveThinkingLevel, type ThinkingLevelValue } from "@shared/thinking-levels";
import { thinkingLevelLabel, thinkingLevelOptions } from "../lib/thinking-options";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { ChatInputCard, ChatTextarea } from "./ChatInputCard";
import { TextBlockView } from "./ChatBlocks";
import { UserMessageText } from "./UserMessageText";
import { ComposerPopover } from "./ui/ComposerPopover";
import { ProjectMenuIcon } from "./ui/ProjectMenuIcon";
import { WindowControls } from "./WindowControls";
import { MintBotTasks } from "./MintBotTasks";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { Modal } from "./ui/Modal";
import { toast } from "./ui/Toast";
import "./mintbot.css";

function Avatar({ profile }: { profile: MintBotProfile | undefined }): JSX.Element {
  if (profile?.avatar) return <img className="mintbot-avatar" src={profile.avatar} alt="" />;
  return <span className="mintbot-avatar mintbot-initial" aria-hidden="true">{Array.from(profile?.name ?? "MintBot")[0]}</span>;
}

export function MintBotLauncher({ sessionId }: { sessionId?: string }): JSX.Element {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [profile, setProfile] = useState<MintBotProfile>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const report = (error: unknown) => toast(appText(error instanceof Error ? error.message : String(error)));

  useEffect(() => {
    if (!api) return;
    const refresh = () => { void api.profile().then(setProfile).catch(console.error); };
    const off = api.onChange(refresh);
    refresh();
    return off;
  }, [api]);

  function openSettings(): void {
    setSettingsOpen(true);
  }

  return (
    <>
      <div className="mintbot-dock">
        <button
          type="button"
          className="mintbot-launcher"
          title={uiText("ui.MintBot.open")}
          onClick={() => void api.open(sessionId).catch(report)}
          onContextMenu={event => { event.preventDefault(); openSettings(); }}
          onKeyDown={event => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              openSettings();
            }
          }}
        >
          <Avatar profile={profile} />
          <span>{profile?.name ?? "MintBot"}</span>
        </button>
      </div>
      {settingsOpen && <BotSettings profile={profile} onClose={() => setSettingsOpen(false)} />}
    </>
  );
}

function BotSettings({ profile, onClose, editModel = false }: { profile?: MintBotProfile; editModel?: boolean; onClose: () => void }) {
  const api = window.electronAPI.mintBot;
  const [name, setName] = useState(profile?.name ?? "MintBot");
  const [web, setWeb] = useState(profile?.web ?? false);
  const modelKey = (model: { provider: string; id: string }) => JSON.stringify([model.provider, model.id]);
  const [models, setModels] = useState<MintBotModel[]>([]);
  const [model, setModel] = useState(profile?.model ? modelKey(profile.model) : "");
  const [chatThinking, setChatThinking] = useState<MintBotChatThinking>(profile?.chatThinking ?? "off");
  const [thinking, setThinking] = useState<ThinkingLevelValue | "">(profile?.thinking ?? "");
  const levels = models.find(item => model ? modelKey(item) === model : item.isDefault)?.thinking;
  const actualThinking = resolveThinkingLevel(chatThinking, levels);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!editModel) return;
    let active = true;
    void api.models().then(result => { if (active) setModels(result); })
      .catch(error => { if (active) setError(appText(String(error))); });
    return () => { active = false; };
  }, [api, editModel]);
  const [error, setError] = useState("");
  const report = (e: unknown) => setError(appText(e instanceof Error ? e.message : String(e)));
  return (
    <Modal onClose={onClose} overlayClassName="bg-black/40">
      <form className="mintbot-settings" onSubmit={event => {
        event.preventDefault();
        const [provider, id] = model ? JSON.parse(model) as [string, string] : [];
        const preferences = editModel ? { chatThinking, model: provider && id ? { provider, id } : null, thinking: thinking || null } : undefined;
        setSaving(true);
        void api.saveProfile(name.trim(), web, preferences).then(onClose).catch(error => { report(error); setSaving(false); });
      }}>
        <header><h2>{uiText("ui.MintBot.settings")}</h2><DialogCloseButton onClick={onClose} /></header>
        {error && <p role="alert">{error}</p>}
        <label>
          {uiText("ui.MintBot.name")}
          <input className="input" autoFocus maxLength={60} required value={name} onChange={event => setName(event.target.value)} />
        </label>
        <div className="mintbot-profile-actions">
          <Avatar profile={profile} />
          <button type="button" className="settings-action" onClick={() => void api.chooseAvatar().catch(report)}>
            {uiText("ui.MintBot.avatar")}
          </button>
          {profile?.avatar && (
            <button type="button" className="settings-action" onClick={() => void api.resetAvatar().catch(report)}>
              {uiText("ui.MintBot.resetAvatar")}
            </button>
          )}
        </div>
        <label className="mintbot-web">
          <input type="checkbox" checked={web} onChange={event => setWeb(event.target.checked)} />
          {uiText("ui.MintBot.web")}
        </label>
        {editModel && <>
          <label>{uiText("ui.MintBot.model")}
            <select className="input" value={model} onChange={event => {
              setModel(event.target.value);
              setThinking("");
            }}>
              <option value="">{uiText("ui.MintBot.inheritModel")}</option>
              {model && !models.some(option => modelKey(option) === model) &&
                <option value={model}>{JSON.parse(model).join(" / ")}</option>}
              {models.map(option => <option key={modelKey(option)} value={modelKey(option)}>{option.label} · {option.provider}</option>)}
            </select>
          </label>
          <label>{uiText("ui.MintBot.chatThinking")}
            <select className="input" value={chatThinking} onChange={event => setChatThinking(event.target.value as MintBotChatThinking)}>
              {MINTBOT_THINKING.map(level => <option key={level} value={level}>{thinkingLevelLabel(level)}</option>)}
            </select>
            {levels && actualThinking !== chatThinking && <small>{uiText("ui.MintBot.effectiveThinking", { level: thinkingLevelLabel(actualThinking) })}</small>}
          </label>
          <label>{uiText("ui.MintBot.summaryThinking")}
            <select className="input" value={thinking} onChange={event => setThinking(event.target.value as ThinkingLevelValue | "")}>
              <option value="">{uiText("ui.MintBot.inheritThinking")}</option>
              {thinkingLevelOptions(levels).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              {thinking && levels && !levels.includes(thinking) &&
                <option value={thinking}>{thinkingLevelOptions().find(level => level.value === thinking)?.label}</option>}
            </select>
          </label>
        </>}
        <button type="submit" className="settings-action btn-accent" disabled={!name.trim() || saving}>
          {uiText("ui.MintBot.save")}
        </button>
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

const ChatLine = memo(function ChatLine({ role, text, attachments, issue }: { role: "user" | "assistant"; text: string; attachments?: string; issue?: string }) {
  if (role === "user") return (
    <div className="mintbot-user-row">
      <div className="msg-bubble-user rounded-[var(--radius-lg)] rounded-br-[4px] px-[14px] py-1.5 leading-[1.55] min-w-0">
        {attachments && <p className="mintbot-message-files">{attachments}</p>}
        {text && <UserMessageText text={text} />}
        {issue && <p role="alert">{appText(issue)}</p>}
      </div>
    </div>
  );
  return <div className="msg-conclusion msg-bubble-agent">
    <TextBlockView block={{ kind: "text", text }} />
  </div>;
});

export function MintBotWindow(): JSX.Element {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [view, setView] = useState<MintBotView>();
  const [input, setInput] = useState("");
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
  const attachmentRevision = useRef(0);
  const [error, setError] = useState("");
  const messages = useRef<HTMLDivElement>(null);
  const count = view?.messages.length ?? 0;
  const followLatest = useRef(true);
  const busy = sending || !!view?.busy;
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

  useEffect(() => {
    const list = messages.current;
    if (list && followLatest.current) list.scrollTop = list.scrollHeight;
  }, [count, busy]);

  async function send(): Promise<void> {
    if ((!input.trim() && !files.length) || sending || picking || sendLock.current || !view) return;
    sendLock.current = true;
    const text = input.trim();
    followLatest.current = true;
    setSending(true);
    const attachmentIds = files.map(file => file.id);
    setError("");
    try {
      const key = await requestKey(text, target?.projectId, target?.sessionId, files.map(file => file.fingerprint));
      if (!retry.current) {
        try { retry.current = JSON.parse(localStorage.getItem(retryStorage) ?? "null") ?? undefined; }
        catch { /* Storage may be unavailable. The live window still retains its request ID. */ }
      }
      if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
      try { localStorage.setItem(retryStorage, JSON.stringify(retry.current)); } catch { /* use live retry identity */ }
      const receipt = await api.send(text, retry.current.id, { projectId: target?.projectId ?? null, sessionId: target?.sessionId }, attachmentIds);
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


  async function pick() {
    setPicking(true);
    setError("");
    try {
      const selected = await api.pickAttachments();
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

  return (
    <main className="mintbot-window">
      <header className="tabbar-v3 mintbot-header">
        <Avatar profile={view?.profile} />
        <h1 title={[target?.project, target?.session].filter(Boolean).join(" / ")}>{view?.profile.name ?? "MintBot"}</h1>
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
        followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
      }}>
        <div className="mintbot-thread">
          {view?.hasOlder && <button className="settings-action" onClick={() => {
            followLatest.current = false; setHistoryLimit(limit => limit + 80);
          }}>{uiText("ui.MintBot.older")}</button>}
          {view?.messages.map((message, index) => <ChatLine key={index} {...message} />)}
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
          <button type="button" className="mintbot-add-attachment inp-icon-btn"
            aria-label={uiText("ui.ChatInput.attachments")} title={uiText("ui.ChatInput.attachments")}
            disabled={sending || picking} onClick={() => void pick()}>
            <span aria-hidden="true">+</span>
          </button>
          <ChatTextarea
            rows={1} maxLength={24000} autoFocus value={input}
            placeholder={uiText("ui.MintBot.placeholder")} aria-label={uiText("ui.MintBot.placeholder")}
            onChange={event => setInput(event.target.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape" && view?.turnId) {
                void api.stopReply(view.turnId).catch(error => setError(appText(String(error))));
              } else if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault(); void send();
              }
            }}
          />
        </ChatInputCard>
      </div>
    </main>
  );
}
