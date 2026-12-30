import {useEffect,useMemo,useRef,useState} from "react";
import {ChevronDown,ChevronRight,Play} from "lucide-react";
import {petRoutine,wheelGroups,type WheelChoice} from "@shared/mibo-pet-choices";
import {desktopPetAccents,petAvatar,petAvatars,type PetAvatar} from "@shared/mibo-pet";
import type {InteractionSnapshot} from "@shared/mibo-persona";
import type {MintBotStyle} from "@shared/mintbot";
import {uiText} from "../../lib/i18n";
import {MiBoAvatar,MiBoPreview} from "../MiBoAvatar";
import {PromptEditorDialog} from "../PromptEditorDialog";

export function MiBoAppearancePicker({style,initiallyOpen,disabled,managerId}:{style:MintBotStyle;initiallyOpen:boolean;disabled:boolean;managerId?:string}) {
  const [open,setOpen]=useState(initiallyOpen);
  const [receipt,setReceipt]=useState<PetAvatar>();
  const [picked,pick]=useState(petAvatar(style));
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState(false);
  const [bases,setBases]=useState<InteractionSnapshot["bases"]>();
  useEffect(()=>{
    if(!open||!managerId)return;
    let alive=true;
    void window.electronAPI.mintBot.personaSettings?.(managerId).then(snapshot=>{
      if(alive)setBases(snapshot.bases);
    },()=>{});
    return ()=>{alive=false;};
  },[open,managerId]);
  const latest=useRef(style);latest.current=style;
  const active=receipt??petAvatar(style);
  useEffect(()=>setReceipt(undefined),[style]);
  useEffect(()=>{if(initiallyOpen)setOpen(true);},[initiallyOpen]);
  function start(){pick(active);setError(false);setOpen(true);}
  async function save(){
    const saveAppearance=window.electronAPI.mintBot.saveAppearance;
    if(saving||disabled||picked===active||!saveAppearance)return;
    const observed=latest.current;
    setSaving(true);setError(false);
    try{
      if(await saveAppearance(picked)!==picked)throw new Error("appearance unconfirmed");
      if(latest.current===observed)setReceipt(picked);
    }catch{setError(true);}
    finally{setSaving(false);}
  }
  return <>
    <button type="button" className="settings-action" disabled={disabled} onClick={start}>{uiText("mintbot.appearance")}</button>
    {open&&!disabled&&<PromptEditorDialog title={uiText("mintbot.appearance")} busy={saving} onClose={()=>setOpen(false)}>
      <div className="settings-body grid min-h-0 gap-3 overflow-y-auto px-5 py-3">
        <PetAudition avatar={picked}/>
        <div className="mintbot-appearance-grid" role="group" aria-label={uiText("mintbot.appearance")}>
          {petAvatars.map(id=><button type="button" key={id} className="settings-action" disabled={saving}
            aria-pressed={picked===id} data-tone={picked===id?"accent":"quiet"} onClick={()=>{pick(id);setError(false);}}>
            <MiBoAvatar style={id} size={36}/><span>{uiText("mintbot.style."+id)}</span>
            {active===id&&<span className="text-xs text-text-secondary">({uiText("mintbot.character.inUse")})</span>}
          </button>)}
        </div>
        {bases?.[picked]&&<div className="text-left text-sm text-text-secondary">
          <p>{uiText("mintbot.character.baseLabel")} · {bases[picked]}</p>
          <small>{uiText("mintbot.character.baseFillsGaps")}</small>
        </div>}
        {error&&<p role="alert" className="text-sm text-danger">{uiText("mintbot.character.appearanceUnconfirmed")}</p>}
        <div className="flex justify-end">
          {picked!==active&&<button type="button" className="settings-action btn-accent" disabled={saving} onClick={()=>void save()}>
            {uiText(saving?"pi.saving":"mintbot.character.useAppearance")}
          </button>}
        </div>
      </div>
    </PromptEditorDialog>}
  </>;
}

const groups=wheelGroups;

function PetAudition({avatar}:{avatar:PetAvatar}){
  const [open,setOpen]=useState(false);
  const [group,setGroup]=useState<keyof typeof groups>("motion");
  const [selection,setSelection]=useState<{id:WheelChoice}>();
  const label=(id:string)=>uiText("mintbot.pet."+id);
  const locale=uiText("mintbot.pet.locale")==="zh"?"zh":"en";
  const plan=useMemo(()=>selection?petRoutine(selection.id,avatar,desktopPetAccents[avatar],locale):undefined,
    [selection,avatar,locale]);
  return <div className="grid gap-2">
    <MiBoPreview key={avatar} className={"mintbot-style-preview mx-auto"+(open?" mintbot-audition-stage":"")}
      style={avatar} plan={plan}/>
    <button className="settings-action inline-flex items-center gap-1 justify-self-center" type="button"
      aria-expanded={open} onClick={()=>{if(open)setSelection(undefined);setOpen(value=>!value);}}>
      <Play size={14} aria-hidden/>{label("audition")}
      {open?<ChevronDown size={14} aria-hidden/>:<ChevronRight size={14} aria-hidden/>}
    </button>
    {open&&<div className="mintbot-audition grid gap-2">
      <div className="flex flex-wrap justify-center gap-1" role="group" aria-label={label("audition")}>
        {(Object.keys(groups) as (keyof typeof groups)[]).map(id=>
          <button key={id} className="settings-action" type="button" aria-pressed={group===id}
            data-tone={group===id?"accent":"quiet"} onClick={()=>setGroup(id)}>{label(id)}</button>)}
      </div>
      <div className="flex flex-wrap justify-center gap-1" role="group" aria-label={label(group)}>
        {groups[group].map(id=><button type="button" data-pet-action={id} key={id}
          className="settings-action inline-flex items-center gap-1" aria-pressed={selection?.id===id}
          data-tone={selection?.id===id?"accent":undefined} onClick={()=>setSelection({id})}>
          <Play size={12} aria-hidden/>{label(id)}
        </button>)}
      </div>
    </div>}
  </div>;
}
