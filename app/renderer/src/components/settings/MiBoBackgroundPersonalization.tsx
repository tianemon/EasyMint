import {useCallback,useEffect,useRef,useState} from "react";
import {RefreshCw} from "lucide-react";
import {uiText} from "../../lib/i18n";
import {Toggle} from "../ui/Toggle";

const label=(id:string)=>uiText("mintbot.background."+id);

export function MiBoBackgroundPersonalization({instanceId,section="organize"}:{instanceId:string;section?:"memory"|"organize"}){
  const api=window.electronAPI.mintBot;
  const request=api.backgroundPersonalization;
  const [value,setValue]=useState<Awaited<ReturnType<NonNullable<typeof request>>>>();
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState(false);
  const serial=useRef(0),writing=useRef(false),queued=useRef(false);
  const refresh=useCallback(async(next?:boolean|{memory:boolean})=>{
    if(!request)return;
    if(writing.current){if(next===undefined)queued.current=true;return;}
    const id=++serial.current;
    writing.current=next!==undefined;
    setBusy(true);setError(false);
    try{
      const result=await request(instanceId,next);
      if(typeof next==="object"&&"memory" in next&&result.memoryEnabled!==next.memory)throw new Error("memory write unconfirmed");
      if(typeof next==="boolean"&&result.configured!==next)throw new Error("memory organization unconfirmed");
      if(id===serial.current)setValue(result);
    }catch{
      if(id===serial.current)setError(true);
    }finally{
      if(id===serial.current){
        writing.current=false;
        if(queued.current){queued.current=false;void refresh();}
        else setBusy(false);
      }
    }
  },[instanceId,request]);
  useEffect(()=>{
    const reload=()=>void refresh();
    reload();
    const off=api.onProviderSettingsChanged?.(reload);
    const memoryOff=api.onMemoryChanged?.(reload);
    window.addEventListener("focus",reload);
    return ()=>{serial.current++;writing.current=false;off?.();memoryOff?.();window.removeEventListener("focus",reload);};
  },[api,refresh]);
  if(!request)return null;
  if(section==="memory"){
    const title=label("memory");
    return <section className="grid gap-2" aria-busy={busy}>
      <div className="flex items-center justify-between gap-3 text-left text-sm text-text-secondary">
        <span>{title}</span>
        <Toggle checked={!!value?.memoryEnabled} ariaLabel={title}
          disabled={!value||busy||error} onChange={memory=>void refresh({memory})}/>
      </div>
      {error&&<div role="alert" className="flex items-center justify-between gap-2 text-xs text-danger">
        {label("memoryFailed")}<button type="button" className="settings-action settings-action--compact"
          onClick={()=>void refresh()}>{label("retry")}</button>
      </div>}
    </section>;
  }
  return <section className="space-y-2 rounded-xl bg-surface-alt px-4 py-3" aria-busy={busy}>
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm font-medium text-text-primary">{label("title")}</span>
      <Toggle checked={!!value?.configured} ariaLabel={label("title")}
        disabled={!value||busy||error||!value.memoryEnabled&&!value.configured} onChange={on=>void refresh(on)}/>
    </div>
    <div className="space-y-1 text-xs text-text-secondary leading-relaxed">
      {value?.dailyRequests?<><p>{label("cost")}</p>
        <p>{label("more").replace("%s",String(value.dailyRequests))}</p></>
        :value&&<p>{label("older")}</p>}
      {value?.usage && (value.enabled || value.usage.pending>0 || value.usage.calls>0) && <p className="font-medium tabular-nums text-text-primary" role="status">
        {label("usage").replace("%s",String(value.usage.calls))} · {label("pending").replace("%s",String(value.usage.pending))}
      </p>}
      {value?.usage?.failed && <p className="text-warning">{label("incomplete")}</p>}
      {value?.usage && !value.enabled && value.usage.pending>0 && <p>{label("resume")}</p>}
      {value&&!value.memoryEnabled&&<p>{label("unavailable")}</p>}
      {busy&&<span role="status" className="sr-only">{label("busy")}</span>}
    </div>
    {error&&<div role="alert" className="flex items-center gap-2 text-xs text-danger">
      {label("failed")}<button type="button" className="settings-action settings-action--compact" onClick={()=>void refresh()}>
        <RefreshCw aria-hidden="true" size={14}/>{label("retry")}
      </button>
    </div>}
  </section>;
}
