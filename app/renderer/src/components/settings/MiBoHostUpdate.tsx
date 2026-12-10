import {useEffect,useState} from "react";
import {uiText} from "../../lib/i18n";
import type {MiBoHostUpdate as HostUpdate} from "@shared/mibo-runtime";

export function useMiBoHostUpdate(observe = true) {
  const [offer,setOffer]=useState<HostUpdate>();
  useEffect(()=>{
    if (!observe) { setOffer(undefined); return; }
    const api=window.electronAPI?.mintBot;
    if (!api?.availability) return;
    let active=true,sequence=0;
    const load=()=>{const id=++sequence; void api.availability().then(r=>{
      if(active && id===sequence) setOffer(r.enabled?r.hostUpdate:undefined);
    }).catch(()=>{if(active && id===sequence) setOffer(undefined);});};
    const off=api.onHostUpdate?.(next=>{++sequence;if(active)setOffer(next);}); load();
    return ()=>{active=false;off?.();};
  },[observe]);
  return offer;
}
export function MiBoHostUpdateSettings() {
  const offer=useMiBoHostUpdate(), [busy,setBusy]=useState(false), [error,setError]=useState("");
  if (!offer) return null;
  return <div className="mintbot-setting-field"><label>{uiText("mibo.update.heading")}</label>
    <div>{offer.current}{offer.available && " → "+offer.available}</div>
    <small role="status">{error || uiText(offer.detail)}</small>
    {offer.available && offer.actionable && <button type="button" className="settings-action" disabled={busy}
      onClick={async()=>{if(!offer.available || !offer.instanceId) return; setBusy(true);setError("");
        try {await window.electronAPI.mintBot.deviceSettings({action:"update-host",instanceId:offer.instanceId,version:offer.available});}
        catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
      }}>{uiText(busy?"mibo.update.busy":"mibo.update.apply")}</button>}</div>;
}
