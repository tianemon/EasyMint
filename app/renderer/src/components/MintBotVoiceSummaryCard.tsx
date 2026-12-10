import { useEffect, useRef, useState } from "react";
import type { MintBotVoiceAlpha, VoiceCard, VoiceFragment } from "@shared/mibo-voice";
import { uiText, useUiLocale } from "../lib/i18n";
import "./mintbot-voice-summary-card.css";

/** Merge adjacent deltas only in this presentation; the saved transcript stays intact. */
function utterances(fragments: VoiceFragment[]): VoiceFragment[] {
  const lines: VoiceFragment[] = [];
  for (const fragment of [...fragments].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const previous = lines.at(-1);
    if (previous?.role === fragment.role && fragment.start <= previous.end + 1000) {
      previous.text += fragment.text;
      previous.end = Math.max(previous.end, fragment.end);
    } else lines.push({ ...fragment });
  }
  return lines;
}

function offset(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, "0")).join(":");
}

export function MintBotVoiceCard({ api, card }: { api: MintBotVoiceAlpha; card: VoiceCard }) {
  const locale = useUiLocale();
  const [lines, setLines] = useState<VoiceFragment[]>();
  const [results,setResults]=useState<{requestId:string;text:string}[]>([]);
  const [readError, setReadError] = useState(false);
  const detailsEl=useRef<HTMLDetailsElement>(null);
  const pending=useRef(false);
  const inFlight = useRef(false);
  const started = new Date(card.started);
  const clock = new Intl.DateTimeFormat(locale, {hour:"2-digit", minute:"2-digit",hourCycle:"h23"}).format(started);
  const date = new Intl.DateTimeFormat(locale, {year:"numeric",month:"short",day:"numeric"}).format(started);
  const today = new Date().toDateString() === started.toDateString();
  const durationMs = card.endedAt === undefined ? undefined : Math.max(0, card.endedAt - card.started);

  async function load() {
    if ((lines&&!pending.current) || inFlight.current) return;
    inFlight.current = true;
    setReadError(false);
    try {
      const detail = await api.details(card.id);
      if (!detail) throw new Error("missing transcript");
      setLines(utterances(detail.fragments));setResults(detail.queryResults??[]);pending.current=!!detail.queryPending;
    } catch {
      setReadError(true);
    } finally { inFlight.current = false; }
  }

  useEffect(()=>{if(pending.current&&detailsEl.current?.open)void load();},[card]); // refresh only when the host publishes a changed card

  return <article className="mintbot-voice-card">
    <header className="mintbot-voice-card-heading">
      <span className="mintbot-voice-card-glyph" aria-hidden="true">
        <svg width="17" height="17" viewBox="-6 -6 36 36" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path transform="rotate(135 12 12)" d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" />
        </svg>
      </span>
      <time dateTime={durationMs===undefined?started.toISOString():`PT${Math.floor(durationMs/1000)}S`} title={date + " " + clock}>
        {durationMs===undefined ? (today ? clock : date + " · " + clock) : offset(durationMs)}
      </time>
      <strong>{uiText("miboLive.callEnded")}</strong>
    </header>
    {card.summary && <p className="mintbot-voice-card-text" aria-label={uiText(card.generated?"miboLive.generated":"miboLive.excerpts")}>{card.summary}</p>}
    {card.count>0&&!card.complete && <span className="mintbot-voice-card-partial">{uiText("miboLive.partialCard")}</span>}
    {card.count>0&&<div className="mintbot-voice-card-foot">
      <details ref={detailsEl} onToggle={event => { if (event.currentTarget.open) void load(); }}>
        <summary><svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="m7.5 4.8 5.2 5.2-5.2 5.2"/></svg>{uiText("miboLive.callCard")}</summary>
        {readError ? <div className="mintbot-voice-card-error"><span role="alert">{uiText("miboLive.readError")}</span><button className="mintbot-voice-card-retry" onClick={()=>void load()}>{uiText("miboLive.retryTranscript")}</button></div>
          : !lines ? <span role="status" className="mintbot-voice-card-note">{uiText("miboLive.loadingTranscript")}</span>
          : <ol className="mintbot-voice-card-lines" aria-label={uiText("miboLive.callCard")}>{lines.map(line=><li key={line.id}>
            <div className="mintbot-voice-card-line-meta"><b>{uiText(line.role==="user"?"miboLive.user":"miboLive.transcriptAssistant")}</b><span>{offset(line.start)}</span></div>
            <p>{line.text}</p>
          </li>)}</ol>}
        {!!results.length&&<section className="mintbot-voice-results" aria-label={uiText("miboLive.queryResults")}>
          <strong>{uiText("miboLive.queryResults")}</strong>
          {results.map(r=><p key={r.requestId}>{r.text}</p>)}
        </section>}
      </details>
    </div>}
  </article>;
}
