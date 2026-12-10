import {useId,useRef,useState} from "react";
import {uiText,useUiLocale} from "../lib/i18n";
import {ComposerPopover} from "./ui/ComposerPopover";

import reactionSearch from "../lib/reaction-search.json";

const pairs=(items:typeof reactionSearch.more)=>items.map(({emoji,aliases})=>[emoji,aliases] as const);
const recommended=pairs(reactionSearch.recommended), more=pairs(reactionSearch.more);
const emojiPattern=new RegExp("^\\p{RGI_Emoji}$","v");

export function MiBoReplyReaction({value,onChange}:{value?:string;onChange:(emoji:string|null)=>Promise<boolean>}) {
  useUiLocale();
  const [open,setOpen]=useState(false), [expanded,setExpanded]=useState(false), [query,setQuery]=useState("");
  const [busy,setBusy]=useState(false);
  const anchor=useRef<HTMLButtonElement>(null), panel=useRef<HTMLDivElement>(null), id=useId();
  const label=uiText("mibo.reaction.add");
  function dismiss(returnFocus=false) {
    setOpen(false);
    if (returnFocus) anchor.current?.focus();
  }
  async function choose(emoji:string) {
    if (busy) return;
    setBusy(true);
    try {
      if (await onChange(value===emoji?null:emoji)) dismiss(true);
    } finally {setBusy(false);}
  }
  function option([emoji,words]:readonly [string,string]) {
    return <button key={emoji} type="button" className="mibo-reaction-option" disabled={busy} aria-pressed={emoji===value}
      aria-label={emoji+" "+words} onClick={()=>void choose(emoji)}>{emoji}</button>;
  }
  const search=query.trim().toLowerCase(), all=[...recommended,...more];
  const filtered=all.filter(([emoji,words])=>emoji.includes(search)||words.includes(search));
  const exact=search.length<=32&&emojiPattern.test(search);
  return <>
    <button type="button" ref={anchor} className="mintbot-note-action mibo-reaction-trigger" title={label} aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open?id:undefined}
      onClick={()=>{if(open)dismiss();else{setExpanded(false);setQuery("");setOpen(true);}}}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 11v1a10 10 0 1 1-9-10M17 5h6M20 2v6M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01M15 9h.01"/></svg>
    </button>
    {open&&<ComposerPopover anchor={anchor} panel={panel} id={id} align="end" aria-label={label}
      className={expanded?"mibo-reaction-picker":"mibo-reaction-strip"} onDismiss={reason=>dismiss(reason==="escape")}>
      {!expanded?<>{recommended.slice(0,6).map(option)}
        <button type="button" className="mibo-reaction-more" aria-label={uiText("mibo.reaction.more")} onClick={()=>setExpanded(true)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg>
        </button></>:<>
          <div className="mibo-reaction-search">
            <button type="button" aria-label={uiText("ui.MintBot.back")} onClick={()=>{setExpanded(false);setQuery("");}}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
            </button>
            <input autoFocus value={query} maxLength={64} aria-label={uiText("mibo.reaction.search")}
              placeholder={uiText("mibo.reaction.search")} onChange={e=>setQuery(e.target.value)}
              onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing&&exact){e.preventDefault();void choose(search);}}}/>
          </div>
          <div className="mibo-reaction-grid">
            {(search?filtered:recommended).map(option)}
            {exact&&!all.some(([emoji])=>emoji===search)&&option([search,""])}
            {search&&!filtered.length&&!exact&&<p role="status">{uiText("mibo.reaction.noResults")}</p>}
          </div>
          {!search&&<div className="mibo-reaction-grid">{more.map(option)}</div>}
        </>}
    </ComposerPopover>}
  </>;
}
