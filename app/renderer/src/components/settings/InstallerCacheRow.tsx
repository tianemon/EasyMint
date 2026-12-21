import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { UpdateCacheSummary } from "@shared/update-cache";
import "../../lib/i18n";

function size(n:number){return n<1024 ? n+" B" : n<1024*1024 ? (n/1024).toFixed(1)+" KiB" : (n/(1024*1024)).toFixed(1)+" MiB";}

export function InstallerCacheRow(){
  const {t}=useTranslation();
  const [data,setData]=useState<UpdateCacheSummary|null>(null);
  const [clearing,setClearing]=useState(false),[error,setError]=useState(false);
  const [cleanupError,setCleanupError]=useState("");
  const scan=useCallback(async()=>{
    try{
      const next=await window.electronAPI?.app?.updateCacheSummary?.();
      if(next)setData(next);else setError(true);
    }catch{setError(true);}
  },[]);
  useEffect(()=>{
    void scan();
    const api=window.electronAPI?.app;
    const stopStatus=api?.onUpdateStatus?.(event=>{if(event.status!=="downloading")void scan();});
    const stopChanged=api?.onUpdateCacheChanged?.(()=>{void scan();});
    return ()=>{stopChanged?.();stopStatus?.();};
  },[scan]);
  async function clear(){
    setClearing(true);setError(false);setCleanupError("");
    try {
      const result=await window.electronAPI.app.clearUpdateCache();
      if(result.errors.length)setCleanupError(result.errors.join(" · "));
    }catch(reason){setCleanupError(reason instanceof Error?reason.message:String(reason));}
    finally{await scan();setClearing(false);}
  }
  const breakdown=data ? [
    [data.reclaimable,"settings.updateCacheRetired"],[data.inFlight,"settings.updateCacheRunning"],[data.pending,"settings.updateCachePending"],
    [data.base,"settings.updateCacheBase"],[data.other,"settings.updateCacheOther"],[data.recovery,"settings.updateCacheRecovery"],
  ] as const : [];
  return <div className="px-4 py-3 flex items-center justify-between gap-3 em-hover-row transition-shadow">
    <div><h4 className="text-xs font-medium text-text-secondary">{t("settings.installerCache")}</h4>
      <p className="text-[length:var(--text-11)] text-text-muted">{!data ? (error ? t("settings.updateCacheUnavailable") : t("settings.scanning")) :
        data.total ? size(data.total)+" · "+breakdown.filter(([n])=>n>0).map(([n,k])=>t(k)+" "+size(n)).join(" · ") : data.incomplete ? t("settings.updateCacheUnavailable") : t("settings.noCache")}</p>
      {data?.total && data.incomplete ? <p role="status" className="text-[length:var(--text-11)] text-text-muted">{t("settings.updateCacheUnavailable")}</p> : null}
      {cleanupError ? <p role="status" className="text-[length:var(--text-11)] text-text-muted">{t("settings.updateCacheCleanupFailed")} {cleanupError}</p> : null}
    </div>
    <div className="flex items-center gap-1.5 shrink-0">
      <button type="button" className="settings-action" onClick={clear}
        disabled={clearing||!data||data.active||(!data.incomplete&&data.total<=data.recovery)}>
        {t(clearing?"settings.clearing":"settings.clearCache")}</button>
      {data && data.total>0 && <button type="button" className="settings-action" onClick={()=>window.electronAPI?.app?.openUpdateCache?.()}>{t("common.folder")}</button>}
    </div>
  </div>;
}
