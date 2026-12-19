import {ArrowRightLeft,WandSparkles,RefreshCw,Check,Undo2,LoaderCircle} from "lucide-react";
import {useEffect,useRef,useState,type ReactNode} from "react";
import type {RefinementField} from "@shared/mibo-persona";
import {uiText,useUiLocale} from "../../lib/i18n";

const label=(key:string)=>uiText("mintbot.refine."+key);

interface Props {
  instanceId?:string;
  field:RefinementField;
  value:string;
  fromOther?:string;
  limit:number;
  count:ReactNode;
  disabled:boolean;
  apply:(value:string)=>void;
}

/** Suggestions never replace the draft without an explicit action. Discard a
 * delayed response if its source changes while the request is in flight. */
export function MiBoRefinement({instanceId,field,value,fromOther,limit,count,disabled,apply}:Props){
  const locale=useUiLocale();
  const client=window.electronAPI.mintBot?.previewPersona;
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [candidate,setCandidate]=useState<string>();
  const [undo,setUndo]=useState<{before:string;after:string}>();
  const panel=useRef<HTMLDivElement>(null);
  const sequence=useRef(0);
  const conversionSource=field==="description"?undefined:fromOther;
  const source=JSON.stringify([field,value,conversionSource,limit,locale]);
  useEffect(()=>{
    setCandidate(undefined);setError(false);setBusy(false);
    setUndo(old=>old?.after===value?old:undefined);
    return ()=>{sequence.current++;};
  },[source,value]);
  const visible=candidate!==undefined;
  useEffect(()=>{if(visible||error)panel.current?.scrollIntoView?.({block:"nearest"});},[visible,error]);
  if(!client)return <div className="text-right">{count}</div>;
  const tooLong=value.length>3000;
  const conversionTooLong=(conversionSource?.length??0)>3000;
  const run=async(convert=false)=>{
    const input=convert?(conversionSource??""):value;
    if(disabled||busy||!input.trim()||input.length>3000||limit<1)return;
    const id=++sequence.current;
    setBusy(true);setError(false);
    try{
      const result=await client({mode:"refine",field,...(convert?{convert:true}:{}),text:input,traits:[],limit,locale},...(instanceId?[instanceId]:[]));
      if(id===sequence.current)setCandidate(result);
    }catch{if(id===sequence.current)setError(true);}
    finally{if(id===sequence.current)setBusy(false);}
  };
  return <div ref={panel} className="space-y-2 scroll-mb-4">
    <div className="flex items-baseline justify-between gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button type="button" className="settings-action settings-action--compact" data-tone="accent" onClick={()=>void run()}
          disabled={disabled||busy||tooLong||limit<1||!value.trim()}>
          {busy?<LoaderCircle size={15} className="animate-spin" aria-hidden="true"/>:visible?<RefreshCw size={14} aria-hidden="true"/>:<WandSparkles size={15} aria-hidden="true"/>}
          {label(busy?"busy":visible?"again":"polish")}
        </button>
        {conversionSource?.trim()&&<button type="button" className="settings-action settings-action--compact" disabled={disabled||busy||conversionTooLong||limit<1} onClick={()=>void run(true)}>
          <ArrowRightLeft size={14} aria-hidden="true"/>{label("fromSimple")}</button>}
        {undo&&undo.after===value&&<button type="button" className="settings-action settings-action--compact" disabled={disabled||busy}
          onClick={()=>{apply(undo.before);setUndo(undefined);}}><Undo2 size={14} aria-hidden="true"/>{label("undo")}</button>}
      </div>
      {count}
    </div>
    {tooLong&&<p className="text-xs text-text-secondary">{label("tooLong")}</p>}
    {error&&<p role="alert" className="text-xs text-danger">{label("error")}</p>}
    {candidate!==undefined&&<div className="rounded-xl bg-surface-alt p-3 space-y-2">
      <div className="text-xs text-text-secondary flex justify-between gap-2">
        <span>{label("suggestion")}</span><span className={candidate.length>limit?"text-danger":"tabular-nums"}>{candidate.length}/{limit}</span>
      </div>
      <textarea className="em-input px-3 py-2 text-sm w-full block" rows={4} aria-label={label("suggestion")} value={candidate}
        disabled={disabled||busy} onChange={event=>setCandidate(event.target.value)}/>
      {candidate.length>limit&&<p className="text-xs text-danger">{label("shorten")}</p>}
      <div className="flex flex-wrap gap-2 justify-end">
        <button type="button" className="settings-action settings-action--compact" disabled={disabled||busy}
          onClick={()=>{setCandidate(undefined);setError(false);}}>{label("original")}</button>
        <button type="button" className="settings-action settings-action--compact btn-accent" disabled={disabled||busy||candidate.length>limit||!candidate.trim()}
          onClick={()=>{setUndo({before:value,after:candidate});apply(candidate);setCandidate(undefined);}}><Check size={14} aria-hidden="true"/>{label("use")}</button>
      </div>
    </div>}
  </div>;
}
