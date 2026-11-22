import { memo, useEffect, useRef, useState } from "react";
import type { MintBotDestination, MintBotProfile, MintBotView } from "@shared/mintbot";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";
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

function BotSettings({ profile, onClose }: { profile?: MintBotProfile; onClose: () => void }) {
  const api = window.electronAPI.mintBot;
  const [name, setName] = useState(profile?.name ?? "MintBot");
  const [web, setWeb] = useState(profile?.web ?? false);
  const [error, setError] = useState("");
  const report = (e: unknown) => setError(appText(e instanceof Error ? e.message : String(e)));
  return (
    <Modal onClose={onClose} overlayClassName="bg-black/40">
      <form className="mintbot-settings" onSubmit={event => {
        event.preventDefault();
        void api.saveProfile(name.trim(), web).then(onClose).catch(report);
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
        <button type="submit" className="settings-action btn-accent" disabled={!name.trim()}>
          {uiText("ui.MintBot.save")}
        </button>
      </form>
    </Modal>
  );
}

// Keep only the retry identity and a digest of the original request across window recreation.
const retryStorage = "mintbot.pending-request";
async function requestKey(text: string, project?: string, session?: string, destination?: MintBotDestination) {
  const bytes = new TextEncoder().encode(JSON.stringify([text, project, session, destination]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

const BotMarkdown = memo(function BotMarkdown({ text }: { text: string }): JSX.Element {
  return <div className={MARKDOWN_PROSE_CLASS} dangerouslySetInnerHTML={{ __html: renderMarkdownToHtml(text) }} />;
});

export function MintBotWindow(): JSX.Element {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [view, setView] = useState<MintBotView>();
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [panel, setPanel] = useState<"settings" | "tasks">();
  const [historyLimit, setHistoryLimit] = useState(80);
  const retry = useRef<{ key: string; id: string } | undefined>(undefined);
  const sendLock = useRef(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState("");
  const [destination, setDestination] = useState<MintBotDestination>();
  const [error, setError] = useState("");
  const messages = useRef<HTMLDivElement>(null);
  const count = view?.messages.length ?? 0;
  const followLatest = useRef(true);
  const busy = sending || !!view?.busy;
  const target = view?.target;
  const selected = destination?.projectId === target?.projectId
    && target?.sessions.some(session => session.id === destination?.sessionId) ? destination : undefined;

  useEffect(() => {
    setDestination(undefined);
  }, [target?.projectId, target?.sessionId]);

  useEffect(() => {
    let revision = 0;
    let draftRevision = 0;
    const refresh = () => {
      const latest = ++revision;
      const draftAtRequest = draftRevision;
      void api.view(historyLimit).then(next => {
        if (latest !== revision) return;
        setView(next);
        if (!next.busy || draftAtRequest === draftRevision) setDraft(next.draft);
      }).catch(error => {
        if (latest === revision) setError(appText(error.message));
      });
    };
    const off = api.onChange(refresh);
    const offDraft = api.onDraft(text => { draftRevision++; setDraft(text); });
    refresh();
    return () => { revision++; off(); offDraft(); };
  }, [api, historyLimit]);

  useEffect(() => {
    const list = messages.current;
    if (list && followLatest.current) list.scrollTop = list.scrollHeight;
  }, [count, pending, draft]);

  async function send(): Promise<void> {
    if (!input.trim() || busy || sendLock.current || !view) return;
    sendLock.current = true;
    const text = input.trim();
    followLatest.current = true;
    setSending(true);
    setPending(text);
    setInput("");
    setError("");
    try {
      const key = await requestKey(text, target?.projectId, target?.sessionId, selected);
      if (!retry.current) {
        try { retry.current = JSON.parse(localStorage.getItem(retryStorage) ?? "null") ?? undefined; }
        catch { /* Storage may be unavailable. The live window still retains its request ID. */ }
      }
      if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
      try { localStorage.setItem(retryStorage, JSON.stringify(retry.current)); } catch { /* use live retry identity */ }
      const receipt = await api.send(text, selected, retry.current.id, { projectId: target?.projectId ?? null, sessionId: target?.sessionId });
      if (receipt === "recorded") setPanel("tasks");
      retry.current = undefined;
      try { localStorage.removeItem(retryStorage); } catch { /* storage disabled */ }
      setDestination(undefined);
    } catch (error) {
      setError(appText(error instanceof Error ? error.message : String(error)));
      setInput(text);
    } finally {
      sendLock.current = false;
      setSending(false);
      setDraft("");
      setPending("");
    }
  }

  return (
    <main className="mintbot-window">
      <header className="mintbot-header">
        <Avatar profile={view?.profile} />
        <div>
          <h1>{view?.profile.name ?? "MintBot"}</h1>
          <p>{view?.target
            ? [view.target.project, view.target.session].filter(Boolean).join(" / ")
            : uiText("ui.MintBot.noProject")}</p>
        </div>
        <nav className="mintbot-header-actions">
          <button className="settings-action" onClick={() => setPanel("tasks")}>{uiText("ui.MintBot.tasks")}</button>
          <button className="settings-action" disabled={!view} onClick={() => setPanel("settings")}>{uiText("ui.MintBot.settings")}</button>
        </nav>
      </header>
      {panel === "tasks" && <MintBotTasks onClose={() => setPanel(undefined)} />}
      {panel === "settings" && <BotSettings profile={view?.profile} onClose={() => setPanel(undefined)} />}
      <div className="mintbot-messages selectable" ref={messages} role="log" onScroll={event => {
        const list = event.currentTarget;
        followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
      }}>
        {view?.hasOlder && <button className="settings-action" onClick={() => {
          followLatest.current = false; setHistoryLimit(limit => limit + 80);
        }}>{uiText("ui.MintBot.older")}</button>}
        {view?.messages.map((message, index) => (
          <div key={index} className="mintbot-message" data-role={message.role}>
            {message.role === "assistant" ? <BotMarkdown text={message.text} /> : message.text}
          </div>
        ))}
        {(pending || view?.pending) && !(view?.messages.at(-1)?.role === "user" && view.messages.at(-1)?.text === (pending || view.pending)) && <div className="mintbot-message" data-role="user">{pending || view?.pending}</div>}
        {busy && draft && <div className="mintbot-message" data-role="assistant"><BotMarkdown text={draft} /></div>}
      </div>
      <form className="mintbot-compose" onSubmit={event => { event.preventDefault(); void send(); }}>
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">{uiText("ui.MintBot.replying")}</p>}
        <textarea
          className="input" rows={3} maxLength={24000} value={input} disabled={busy}
          placeholder={uiText("ui.MintBot.placeholder")}
          aria-label={uiText("ui.MintBot.placeholder")}
          onChange={event => setInput(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="mintbot-compose-actions">
          <label>
            {uiText("ui.MintBot.destination")}
            <select className="input" disabled={!view || busy} value={selected?.sessionId ?? ""}
              onChange={event => setDestination(target && event.target.value
                ? { projectId: target.projectId, sessionId: event.target.value } : undefined)}>
              <option value="">{uiText(view?.researchAvailable ? "ui.MintBot.background" : "ui.MintBot.backgroundUnavailable")}</option>
              {target?.sessions.map(session => <option key={session.id} value={session.id}>{session.title}</option>)}
            </select>
          </label>
          {busy && view?.turnId ? <button type="button" className="settings-action"
            onClick={() => void api.stopReply(view.turnId!).catch(error => setError(appText(String(error))))}>
            {uiText("ui.MintBot.stopReply")}
          </button> : <button type="submit" className="settings-action btn-accent" disabled={!view || !input.trim() || busy}>
            {uiText("ui.MintBot.send")}
          </button>}
        </div>
      </form>
    </main>
  );
}
