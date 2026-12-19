import {Save} from "lucide-react";
import "./mibo-interaction.css";
import {useEffect,useLayoutEffect,useState,useRef} from "react";
import type {MintBotStyle} from "@shared/mintbot";
import {type InteractionEdit,type InteractionSettings,type InteractionSnapshot} from "@shared/mibo-persona";
import {mergeInteraction} from "./mibo-interaction-draft";
import {MiBoCharacter} from "./MiBoCharacter";
import {MintBotWorkRules} from "./MintBotRoleButton";
import {petAvatar} from "@shared/mibo-pet";
import {appText,uiText} from "../../lib/i18n";
import {confirmDialog} from "../ui/ConfirmDialog";

const label=(id:string)=>uiText("mintbot.tone."+id);
export function MiBoPersonalizationSettings({style,instanceId,canEditRole=false}:{
  instanceId?:string;canEditRole?:boolean;style:MintBotStyle;
}) {
  const api=window.electronAPI.mintBot;
  const fallbackSource=useRef(petAvatar(style));
  const [saved,setSaved]=useState<InteractionSnapshot>();
  const [draft,setDraft]=useState<InteractionSettings>();
  const [conflict,setConflict]=useState<InteractionSnapshot>();
  const [busy,setBusy]=useState(false);
  const [justSaved,setJustSaved]=useState(false);
  const [resetDone,setResetDone]=useState(false);
  const [resetError,setResetError]=useState<string>();
  const resetAttempt=useRef<symbol>(undefined);
  useLayoutEffect(()=>()=>{resetAttempt.current=undefined;},[instanceId]);
  const [error,setError]=useState(false),[revision,setRevision]=useState(0);
  const adopt=(next:InteractionSnapshot)=>{setSaved(next);setDraft(next.settings);setConflict(undefined);setError(false);};
  const dirty=JSON.stringify(saved?.settings)!==JSON.stringify(draft);
  const source=saved?.personalitySource??fallbackSource.current;
  const edit=(next:InteractionSettings)=>{setDraft(next);setJustSaved(false);};
  const queued=useRef(false);
  useEffect(()=>{
    if(!api.personaSettings)return;
    let live=true,sequence=0;
    const refresh=()=>{
      if(dirty||busy){queued.current=true;return;}
      queued.current=false;
      const mine=++sequence;
      void api.personaSettings!(instanceId).then(next=>{
        if(!live||mine!==sequence)return;
        if(!saved||next.revision!==saved.revision||next.canUndo!==saved.canUndo||next.personalitySource!==saved.personalitySource||JSON.stringify(next.bases)!==JSON.stringify(saved.bases))adopt(next);
        else setError(false);
      },()=>{if(live&&mine===sequence)setError(true);});
    };
    const unsubscribe=api.onProviderSettingsChanged?.(refresh);
    window.addEventListener("focus",refresh);
    if(!saved||queued.current)refresh();
    return ()=>{live=false;unsubscribe?.();window.removeEventListener("focus",refresh);};
  },[api,saved,dirty,busy,revision,instanceId]);
  async function apply(request:InteractionEdit){
    if(busy)return;
    if(!api.savePersonaSettings){setError(true);return;}
    setBusy(true);setError(false);
    try{
      const value=await api.savePersonaSettings!(request,...(instanceId?[instanceId]:[]));
      adopt(value);
      setJustSaved(true);
    }catch{
      if(request.action==="save"&&saved){
        try{
          const latest=await api.personaSettings!(instanceId);
          if(latest.revision!==request.revision){
            const merged=mergeInteraction(saved.settings,request.settings,latest.settings);
            if(merged.conflict){setConflict(latest);return;}
            const next=await api.savePersonaSettings!({...request,settings:merged.settings,revision:latest.revision},...(instanceId?[instanceId]:[]));
            adopt(next);setJustSaved(true);return;
          }
        }catch{/* Keep the local draft if the host is unavailable. */}
      }
      setError(true);
    }finally{setBusy(false);}
  }
  async function resetPersonalization(){
    const reset=api.resetPersonalization;
    if(busy||resetAttempt.current||!instanceId||!reset)return;
    const attempt=Symbol();
    resetAttempt.current=attempt;
    try{
      const confirmed=await confirmDialog({title:label("resetTitle"),message:label("resetConsequences"),
        confirmText:label("resetPersonalization"),danger:true});
      if(!confirmed||resetAttempt.current!==attempt)return;
      setBusy(true);setResetError(undefined);setResetDone(false);setError(false);
      const result=await reset(instanceId);
      if(resetAttempt.current!==attempt)return;
      if(result?.reset!==true)throw new Error(label("resetUnconfirmed"));
      // Never keep the old draft or its undo snapshot after a confirmed reset.
      setSaved(undefined);setDraft(undefined);setConflict(undefined);setJustSaved(false);
      setResetDone(true);
    }catch(reason){
      if(resetAttempt.current===attempt)setResetError(appText(reason instanceof Error?reason.message:String(reason)));
    }finally{
      if(resetAttempt.current===attempt){resetAttempt.current=undefined;setBusy(false);}
    }
  }
  return <div className="mibo-tuning mibo-personalization gap-3">
    {error&&<div role="alert" className="text-danger text-sm">{label("error")} {!dirty&&<button className="settings-action" type="button" onClick={()=>{queued.current=true;setRevision(n=>n+1);}}>{label("reload")}</button>}</div>}
    {conflict&&saved&&draft&&<div role="alert" className="text-sm space-y-1">
      <p>{label("conflict")}</p>
      <div className="flex flex-wrap gap-1">
        <button type="button" className="settings-action" disabled={busy} onClick={()=>{setDraft(mergeInteraction(saved.settings,draft,conflict.settings).settings);setSaved(conflict);setConflict(undefined);}}>{label("keep")}</button>
        <button type="button" className="settings-action" disabled={busy} onClick={()=>adopt(conflict)}>{label("discardReload")}</button>
      </div>
    </div>}
    {resetDone&&<p role="status" className="text-sm text-text-secondary">{label("resetDone")}</p>}
    {resetError&&<p role="alert" className="text-sm text-danger">{label("resetFailed")} {resetError}</p>}
    {!draft&&!error&&<p role="status">{uiText(api.personaSettings?"ui.AgentTemplateSettings.loading":"mintbot.tone.unsupported")}</p>}
    {saved&&draft&&<div className="flex items-center justify-between gap-3">
        <label htmlFor="mibo-private-address" className="text-sm font-medium">{label("addressLabel")}</label>
        <input id="mibo-private-address" type="text" autoComplete="off" className="em-input px-3 py-2 w-40 max-w-[50%] min-w-0"
          disabled={busy} maxLength={28} value={draft.privateName}
          onChange={event=>edit({...draft,privateName:event.target.value})}/>
    </div>}
    {saved&&draft&&<>
      <MiBoCharacter instanceId={instanceId} unavailable={saved.unavailable?.includes(source)}
        source={source} draft={draft} setDraft={edit} disabled={busy} unsaved={dirty}/>
      {canEditRole&&<MintBotWorkRules instanceId={instanceId} disabled={busy}/>}
      <div className="mibo-tuning-footer !px-0">
        {!dirty&&justSaved&&<small role="status">{uiText("ui.EditorPanel.saved")}</small>}
        {dirty&&<span className="text-xs text-text-secondary mr-auto">{label("draft")}</span>}
        {dirty&&<button type="button" className="settings-action" disabled={busy} onClick={()=>adopt(saved)}>{label("discard")}</button>}
        <button type="button" className="settings-action btn-accent" disabled={!dirty||busy||!!conflict||!api.savePersonaSettings}
          onClick={()=>void apply({action:"save",settings:draft,revision:saved.revision})}><Save size={15} aria-hidden="true"/>{label("save")}</button>
      </div>
      {instanceId&&typeof api.resetPersonalization==="function"&&
        <div className="flex justify-end pt-3">
          <button type="button" className="settings-action" data-tone="danger" disabled={busy}
            onClick={()=>void resetPersonalization()}>{label("resetPersonalization")}</button>
        </div>}
    </>}
  </div>;
}
