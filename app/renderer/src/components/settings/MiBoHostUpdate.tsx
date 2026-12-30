import {useEffect,useState} from "react";
import {LoaderCircle} from "lucide-react";
import {uiText,useUiLocale} from "../../lib/i18n";
import {miBoRecoveryText} from "../../lib/mibo-connection-status";
import type {MiBoHostUpdate as HostUpdate,MiBoUpdateProgress,MiBoUpdateStep} from "@shared/mibo-runtime";
import "./MiBoHostUpdate.css";

const steps=["sending","receiving","unpacking","installing","restarting","verifying"] as const;
const stepName=(step:MiBoUpdateStep)=>uiText("mibo.update.step."+(step==="received"?"receiving":step));
const stage=(step?:MiBoUpdateStep)=>step==="received"?1:step?steps.indexOf(step):-1;
const updatingDetails=new Set(["mibo.update.submitting","mibo.update.preparing","mibo.update.restarting","mibo.update.verifying","mibo.update.reconnecting"]);

function UpdateProgress({progress,failed,animate}:{progress:MiBoUpdateProgress;failed:boolean;animate:boolean}){
  const locale=useUiLocale();
  const index=stage(progress.step),failure=stage(progress.failedStep);
  const measures=[{step:"sending" as const,count:progress.sent},{step:"receiving" as const,count:progress.received}];
  const allReceived=!!progress.received && progress.received.total>0 && progress.received.bytes>=progress.received.total;
  const bytes=(value:number)=>{
    const scale=value>=1048576?[1048576,"MiB"] as const:value>=1024?[1024,"KiB"] as const:[1,"B"] as const;
    return new Intl.NumberFormat(locale,{maximumFractionDigits:scale[0]===1?0:2}).format(value/scale[0])+" "+scale[1];
  };
  return <div className="mibo-update-progress">
    <ol aria-label={uiText("mibo.update.steps")}>
      {steps.map((step,i)=>{
        const count=measures[i]?.count;
        const fraction=count&&Math.min(1,Math.max(0,count.bytes/count.total));
        // Receiving can overlap sending; it proves all bytes were sent only once
        // the host has received the full archive or moved beyond that stage.
        const completed=progress.confirmed||i<index&&(i!==0||index>1||progress.step==="received"||allReceived||fraction===1||failure>1)||
          i===1&&progress.step==="received"||i===0&&fraction===1;
        const current=!failed&&(i===index||i===0&&index===1&&fraction!==undefined&&fraction<1);
        // A measured transfer can reach 100% before the next phase is reported.
        // Keep the current stage animated until that real transition arrives.
        const focused=current&&i===index&&progress.step!=="received"&&!progress.confirmed;
        const state=i===failure?"failed":focused?"active":completed?"done":current?"active":"waiting";
        const width=state==="done"?"100%":fraction!==undefined&&(state==="active"||state==="failed")?`${100*fraction}%`:undefined;
        return <li key={step} data-step={step} data-state={state} data-measured={width?"true":undefined} aria-current={state==="active"||state==="failed"?"step":undefined}>
          <span aria-hidden="true" className="mibo-update-progress__track"><span style={width?{width}:undefined}/></span>
          <span className="mibo-update-progress__label">
            {animate&&i===index&&state==="active"&&<LoaderCircle size={12} className="mibo-update-progress__spinner motion-safe:animate-spin" aria-hidden="true"/>}
            <span>{stepName(step)}</span>
          </span>
        </li>;
      })}
    </ol>
    {(index<=1||failure>=0&&!progress.confirmed)&&measures.some(item=>item.count)&&
      <div className="mibo-update-progress__bytes">
        {measures.map(({step,count})=>count&&<span key={step} title={`${count.bytes} / ${count.total} B`}>
          {stepName(step)} {bytes(count.bytes)} / {bytes(count.total)}
        </span>)}
      </div>}
  </div>;
}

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
  const offer=useMiBoHostUpdate();
  return offer?<HostUpdatePanel key={offer.instanceId} offer={offer}/>:null;
}
function HostUpdatePanel({offer}:{offer:HostUpdate}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  const [reportingUnconfirmed,setReportingUnconfirmed]=useState<string>();
  useEffect(()=>{
    if(!reportingUnconfirmed)return;
    const timeout=window.setTimeout(()=>setReportingUnconfirmed(undefined),12_000);
    return ()=>window.clearTimeout(timeout);
  },[reportingUnconfirmed]);
  useEffect(()=>{
    const check=()=>{if(!document.hidden)void window.electronAPI.mintBot.deviceSettings({action:"check-host-update"}).catch(()=>{});};
    check();
    const timer=window.setInterval(check,offer.liveProgress?2500:15_000);
    document.addEventListener("visibilitychange",check);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",check);};
  },[offer.liveProgress]);
  useEffect(()=>setError(""),[offer.detail,offer.available,offer.current,offer.progress?.updateId]);

  // The legacy bootstrap uses the same button, but has no guard-backed progress.
  // Transport reconnection alone must not turn its coarse status into a timeline.
  const finished=offer.detail==="mibo.update.succeeded";
  const progress=offer.liveProgress&&offer.target&&!offer.progress?.confirmed&&
    (updatingDetails.has(offer.detail)||offer.detail==="mibo.update.failed") ? offer.progress : undefined;
  const issue=offer.detail==="mibo.update.failed"||progress?.rollback==="failed";
  const waiting=offer.detail==="mibo.update.reconnecting"||offer.detail==="mibo.update.offline";
  // A disconnected business process may still have a live update reporter.
  // Spin only with fresh evidence there, not on a frozen last-known stage.
  const active=progress?.step&&!finished&&!issue&&!progress.failedStep&&progress.live!==false&&(!waiting||progress.live===true)&&!progress.confirmed;
  const message=progress?.failedStep?uiText("mibo.update.failedAt",{step:stepName(progress.failedStep)}):
    active?progress.step==="received"?uiText("mibo.update.received"):uiText("mibo.update.inProgress",{step:stepName(progress.step!)}):uiText(offer.detail);
  const rollback=progress?.rollback&&uiText("mibo.update.rollback."+progress.rollback);
  const recovery=miBoRecoveryText(offer.recovery);
  const quiet=finished||offer.detail==="mibo.update.current"||offer.detail==="mibo.update.checking"&&!!offer.current;
  const announcement=[quiet?undefined:waiting&&!active&&!progress?.failedStep?recovery??message:message,rollback,
    progress?.failedStep&&waiting?recovery??uiText(offer.detail):undefined,offer.error||error].filter((part):part is string=>!!part)
    .map(part=>part.trim().replace(/[。]+$/u,"").replace(/。/gu,"；").replace(/\.$/u,""))
    .join(" · ");
  return <div className="mh-settings mh-version">
    <div className="mh-card">
      <div className="mh-row mintbot-setting-field">
        <label>{uiText("mibo.update.heading")}</label>
        <div className="mh-version-number">{offer.current}{(offer.target ?? offer.available) !== offer.current && (offer.target || offer.available) && " → "+(offer.target || offer.available)}</div>
        {progress?.step&&<UpdateProgress progress={progress} failed={issue||!!progress.failedStep} animate={!!active}/>}
        {reportingUnconfirmed===offer.current && !!reportingUnconfirmed && !progress?.step && !waiting
          ? <small role="status" className="break-words">{uiText("mibo.update.reportingUnconfirmed")}</small>
          : announcement&&<small role={issue||error?"alert":"status"} className="break-words">{announcement}</small>}
        {progress?.triggeredBy&&<small className="break-words">{uiText("mibo.update.triggeredBy")} <bdi>{progress.triggeredBy}</bdi></small>}
        {offer.available && offer.actionable && <button type="button" className="settings-action" disabled={busy}
          onClick={async()=>{if(!offer.available || !offer.instanceId) return; setBusy(true);setError("");setReportingUnconfirmed(undefined);
            try {
              const result=await window.electronAPI.mintBot.deviceSettings({action:"update-host",instanceId:offer.instanceId,version:offer.available});
              if("status" in result && result.status==="updated-reporting-unconfirmed")setReportingUnconfirmed(offer.available);
            }
            catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
          }}>{uiText("mibo.update.apply")}</button>}
      </div>
    </div>
  </div>;
}
