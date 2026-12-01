import { useEffect, useState } from "react";
import type { MintBotMessage, MintBotTaskRun } from "@shared/mintbot";
import { appText, uiText } from "../lib/i18n";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";

export function MintBotTaskConversation({run, latest,onContinued}: {run:MintBotTaskRun; latest:boolean; onContinued:(id:string)=>void}) {
  const api = window.electronAPI.mintBot;
  const [messages,setMessages]=useState<MintBotMessage[]>([]);
  const [draft,setDraft]=useState("");
  const [scope,setScope]=useState(false);
  const [working,setWorking]=useState(false);
  const [error,setError]=useState("");
  // Bind a draft to the version the user started editing, even if a concurrent
  // update re-renders the panel before submit.
  const [base,setBase]=useState<{version:number;requestId:string;ended:boolean}>();
  const ended = ["result","stopped","failed","interrupted","attention"].includes(run.state);
  const owned = run.kind === "work" || run.kind === "research";
  const writable = latest && (owned ? ended || ["recorded","queued","running"].includes(run.state) : run.canGuide);
  useEffect(()=>{
    let active=true;
    void api.taskConversation(run.id,run.runId).then(rows=>{if(active)setMessages(rows);})
      .catch(e=>{if(active)setError(appText(String(e)));});
    return ()=>{active=false;};
  },[api,run]);
  async function submit() {
    if (!writable || working || !draft.trim() || !base || base.ended !== ended) return;
    setWorking(true); setError("");
    try {
      const receipt = await api.taskInput(run.id,run.runId,base.version,ended?"continue":scope?"scope":"note",draft.trim(),base.requestId);
      setDraft(""); setBase(undefined);
      if (receipt.runId) onContinued(receipt.runId);
    } catch(e) {
      setError(appText(String(e)));
      if (run.scopeVersion !== base.version) setBase(undefined);
    } finally {setWorking(false);}
  }
  return <div className="mintbot-task-chat">
    {!messages.length && <><p className="mintbot-instruction">{run.followUp ?? run.instruction}</p><p>{uiText("ui.MintBot.taskReceiptsOnly")}</p></>}
    {messages.map((m,i)=><div key={i} className={m.role==="user"?"mintbot-instruction":MARKDOWN_PROSE_CLASS}>
      {m.role==="user" ? m.text : <div dangerouslySetInnerHTML={{__html:renderMarkdownToHtml(m.text)}}/>}
    </div>)}
    {run.inbox?.map(item=><p key={item.version}>{uiText("ui.MintBot.receipt."+item.status)} · {item.text}</p>)}
    {run.reports?.filter(r=>r.kind!=="final"&&r.kind!=="incomplete").map((r,i)=><p key={i}>{uiText("ui.MintBot.report."+r.kind)} · {r.text}</p>)}
    {run.result && !messages.some(m=>m.role==="assistant" && m.text===run.result) &&
      <div className={MARKDOWN_PROSE_CLASS} dangerouslySetInnerHTML={{__html:renderMarkdownToHtml(run.result)}}/>}
    {run.files?.map(f=><button key={f.id} className="settings-action" onClick={()=>void api.openDelivery(f.id).catch(e=>setError(appText(String(e))))}>{f.path}</button>)}
    {run.error && <p>{appText(run.error)}</p>}
    {writable && <form onSubmit={e=>{e.preventDefault();void submit();}}>
      <textarea className="input" rows={3} maxLength={12000} value={draft} aria-label={uiText("ui.MintBot.newInstruction")}
        onChange={e=>{setDraft(e.target.value); setBase({version:base?.version??run.scopeVersion??1,requestId:crypto.randomUUID(),ended:base?.ended??ended});}}/>
      {!ended && <label><input type="checkbox" checked={scope} onChange={e=>setScope(e.target.checked)}/>{uiText("ui.MintBot.changeScope")}</label>}
      <button className="settings-action btn-accent" disabled={working||!draft.trim()||!base||base.ended!==ended}>
        {uiText(ended?"ui.MintBot.followUp":"ui.MintBot.send")}
      </button>
      {draft && (!base || base.ended!==ended) && <button type="button" className="settings-action" onClick={()=>setBase({version:run.scopeVersion??1,requestId:crypto.randomUUID(),ended})}>{uiText("ui.MintBot.confirmCurrentScope")}</button>}
    </form>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
