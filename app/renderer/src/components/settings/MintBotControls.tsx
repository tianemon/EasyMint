import {useCallback,useEffect,useRef,useState} from "react";
import type { MintBotAvailability } from "@shared/mintbot";
import {uiText} from "../../lib/i18n";
import {Toggle} from "../ui/Toggle";
import {Modal} from "../ui/Modal";

export function MintBotControls(){
  const api=window.electronAPI.mintBot;
  const [state,setState]=useState<MintBotAvailability>();
  const [dialog,setDialog]=useState<"disable"|"clear">();
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const launch=useRef<HTMLButtonElement>(null);
  const refresh=useCallback(()=>api?.availability().then(setState).catch(e=>setError(String(e))),[api]);
  useEffect(()=>{if(!api?.availability)return;void refresh();return api.onChange(()=>void refresh());},[api,refresh]);
  async function change(enabled:boolean,clear:boolean){
    if(!state||busy)return;
    setBusy(true);setError("");
    try {await api.configure({enabled,clear,generation:state.generation,revision:state.revision});await refresh();setDialog(undefined);launch.current?.focus();}
    catch(e){setError(String(e));}finally{setBusy(false);}
  }
  if(!state)return error?<p role="alert">{error}</p>:null;
  return <section className="mt-3 space-y-2">
    <div className="flex items-center gap-2">
      <span className="text-sm font-medium">MintBot</span>
      <Toggle checked={state.enabled} ariaLabel="MintBot" disabled={busy} onChange={v=>v?void change(true,false):setDialog("disable")}/>
      <button ref={launch} className="settings-action ml-auto" onClick={()=>setDialog("clear")}>{uiText("mintbot.clearHistory")}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {dialog && <Modal onClose={()=>{if(!busy)setDialog(undefined);}} overlayClassName="bg-black/40">
      <section className="mintbot-panel" role="dialog" aria-modal="true" aria-label={uiText(dialog==="disable"?"mintbot.disableTitle":"mintbot.clearHistory")}>
        <h2>{uiText(dialog==="disable"?"mintbot.disableTitle":"mintbot.clearHistory")}</h2>
        <p>{uiText("mintbot.clearDetail")}</p>
        {dialog==="disable" && <p>{uiText("mintbot.pauseDetail")}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button disabled={busy} className="settings-action" onClick={()=>setDialog(undefined)}>{uiText("common.cancel")}</button>
          {dialog==="disable" && <button disabled={busy} autoFocus className="settings-action" onClick={()=>void change(false,false)}>{uiText("mintbot.keepHistory")}</button>}
          <button disabled={busy} className="settings-action" onClick={()=>void change(dialog==="clear" && state.enabled,true)}>{uiText(dialog==="disable"?"mintbot.disableClear":"mintbot.clearHistory")}</button>
        </div>
      </section>
    </Modal>}
  </section>;
}
