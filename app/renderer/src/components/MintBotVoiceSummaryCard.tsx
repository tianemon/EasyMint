import { MessageBody } from "./UserMessageText";
import { ChevronRight, ChevronUp, Phone } from "lucide-react";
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
  const [expanded,setExpanded]=useState(false);
  const [readError, setReadError] = useState(false);
  const detailsEl=useRef<HTMLDetailsElement>(null);
  const summaryEl=useRef<HTMLElement>(null);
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
        <Phone size={17} aria-hidden="true" strokeWidth={2.4} style={{ transform: "rotate(135deg) scale(.67)" }} />
      </span>
      <time dateTime={durationMs===undefined?started.toISOString():`PT${Math.floor(durationMs/1000)}S`} data-em-tooltip={date + " " + clock}>
        {durationMs===undefined ? (today ? clock : date + " · " + clock) : offset(durationMs)}
      </time>
      <strong>{uiText("miboLive.callEnded")}</strong>
    </header>
    {card.summary && <div className="mintbot-voice-card-text" aria-label={uiText(card.generated?"miboLive.generated":"miboLive.excerpts")}><MessageBody text={card.summary}/></div>}
    {card.queryPreview&&(!expanded||!results.length)&&<section className="mintbot-voice-results">
      <strong>{uiText("miboLive.queryResults")}</strong><MessageBody text={card.queryPreview}/>
    </section>}
    {card.count>0&&!card.complete && <span className="mintbot-voice-card-partial">{uiText("miboLive.partialCard")}</span>}
    {card.count>0&&<div className="mintbot-voice-card-foot">
      <details ref={detailsEl} onToggle={event => { setExpanded(event.currentTarget.open);if (event.currentTarget.open) void load(); }}>
        <summary ref={summaryEl}><ChevronRight size={14} aria-hidden="true" />{uiText("miboLive.callCard")}</summary>
        {readError ? <div className="mintbot-voice-card-error"><span role="alert">{uiText("miboLive.readError")}</span><button className="mintbot-voice-card-retry" onClick={()=>void load()}>{uiText("miboLive.retryTranscript")}</button></div>
          : !lines ? <span role="status" className="mintbot-voice-card-note">{uiText("miboLive.loadingTranscript")}</span>
          : <ol className="mintbot-voice-card-lines" aria-label={uiText("miboLive.callCard")}>{lines.map(line=><li key={line.id}>
            <div className="mintbot-voice-card-line-meta"><b>{uiText(line.role==="user"?"miboLive.user":"miboLive.transcriptAssistant")}</b><span>{offset(line.start)}</span></div>
            <MessageBody text={line.text}/>
          </li>)}</ol>}
        {!!results.length&&<section className="mintbot-voice-results" aria-label={uiText("miboLive.queryResults")}>
          <strong>{uiText("miboLive.queryResults")}</strong>
          {results.map(r=><MessageBody key={r.requestId} text={r.text}/>)}
        </section>}
        <button type="button" className="mintbot-voice-card-collapse" onClick={()=>{
          if(!detailsEl.current)return;
          detailsEl.current.open=false;
          summaryEl.current?.focus();
        }}><ChevronUp size={14} aria-hidden="true" />{uiText("miboLive.collapseTranscript")}</button>
      </details>
    </div>}
  </article>;
}
