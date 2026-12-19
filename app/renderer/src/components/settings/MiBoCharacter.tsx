import {Check,Eye,Minus,Plus,Sprout,RotateCcw} from "lucide-react";
import { useState,type ReactNode } from "react";
import {
  characterAxes, personalityModes, newCharacter, descriptionLimit, noteLimit, growthTextLimit,growthNotesLimit, toggleTrait, axisTraits, traitGroups, portraitIds, selectedTraits, personalityMode, hasDetails,
  type CharacterAxis, type CharacterSettings,
} from "@shared/mibo-character";
import { personalizationPreview } from "@shared/mibo-relationship";
import { type PetAvatar } from "@shared/mibo-pet";
import type { InteractionSettings } from "@shared/mibo-persona";
import { uiText } from "../../lib/i18n";
import {MiBoRefinement} from "./MiBoRefinement";
import { Toggle } from "../ui/Toggle";
import { Select } from "../Select";

const text = (key:string) => uiText("mintbot.character."+key);

function Disclosure({title,children}:{title:string;children:ReactNode}){
  const [open,setOpen]=useState(false);
  const State=open?Minus:Plus;
  return <div className="pt-1">
    <button type="button" className="mibo-tuning-disclosure" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <Eye size={16} aria-hidden="true"/><span className="flex-1">{title}</span><State size={15} aria-hidden="true"/>
    </button>
    <div hidden={!open} className="text-sm text-text-secondary">{children}</div>
  </div>;
}

function TraitPanel({instanceId,axis,value,change,disabled}:{instanceId?:string;
  axis:CharacterAxis; value:CharacterSettings; change:(patch:Partial<CharacterSettings>)=>void; disabled:boolean;
}) {
  const note = value.notes[axis]??"";
  const total = Object.values(value.notes).join("").length;
  const choices = axisTraits(axis);
  const activeTraits=selectedTraits(value.traits);
  const favorite=axis==="nature"?[...activeTraits].reverse().find(id=>portraitIds.includes(id)):undefined;
  const groups=traitGroups.filter(item=>item.axis===axis);
  const chips = (ids:string[]) => <div className="mibo-tuning-chips flex flex-wrap gap-2" data-chips={ids.length}>
    {ids.map(id=>{
      const active=activeTraits.includes(id);
      return <button key={id} type="button" disabled={disabled} aria-pressed={active} aria-label={text("trait."+id)}
        className="settings-action settings-action--compact" data-tone={active?"accent":undefined}
        onClick={()=>change({traits:toggleTrait(activeTraits,id)})}>
        {active&&<Check size={14} aria-hidden="true"/>}{text("trait."+id)}
      </button>;
    })}
  </div>;
  return <div className="space-y-2">
    <label className="block text-sm font-medium">{text("question."+axis)}
      <textarea className="em-input px-3 py-2 mt-2 block w-full text-sm font-normal" rows={2} value={note} disabled={disabled}
        aria-label={text("question."+axis)} placeholder={text("placeholder."+axis)}
        maxLength={noteLimit-total+note.length} onChange={event=>change({notes:{...value.notes,[axis]:event.target.value}})}/>
    </label>
    <MiBoRefinement instanceId={instanceId} key={axis} field={axis} fromOther={value.description} value={note} disabled={disabled} limit={noteLimit-total+note.length}
      count={<span className="shrink-0 whitespace-nowrap text-xs text-text-secondary tabular-nums" title={text("limit")}>{total}/{noteLimit}</span>}
      apply={next=>change({notes:{...value.notes,[axis]:next}})}/>
    <p className="pt-2 text-sm font-medium">{text("supplement")} <span className="text-xs text-text-secondary">{text("multi")}</span></p>
    {chips(choices.filter(id=>!groups.some(group=>group.ids.includes(id))&&!portraitIds.includes(id)))}
    {axis==="nature"&&<>
      <p className="text-sm text-text-secondary font-medium pt-2">{text("portrait")}</p>
      {chips(portraitIds.filter(id=>!groups.some(group=>group.ids.includes(id))))}
      {favorite&&<p aria-live="polite" className="text-sm text-text-secondary leading-relaxed">{text("portrait."+favorite)}</p>}
    </>}
    {groups.map(group=><div key={group.label} role="group" aria-label={text("group."+group.label)} className="space-y-2">
      <p className="text-sm font-medium">{text("group."+group.label)} <span className="text-xs text-text-secondary">{text("single")}</span></p>
      {chips(group.ids)}
    </div>)}
  </div>;
}

function Growth({value,change,disabled}:{
  value:CharacterSettings;change:(patch:Partial<CharacterSettings>)=>void;disabled:boolean;
}) {
  const running=value.growing;
  const hasRecords=!!(value.growthText||value.growthNotes);
  const [editing,setEditing]=useState(false);
  return <div className="grid gap-3 py-2">
    <div className="grid grid-cols-[16px_1fr_auto] items-center gap-x-3 gap-y-1 text-left">
      <Sprout size={16} aria-hidden="true"/>
      <h3 className="font-medium text-sm">{text("growth")}</h3>
      <Toggle checked={running} disabled={disabled} ariaLabel={text("growth")}
        onChange={growing=>{setEditing(false);change({growing});}}/>
      <p className="col-start-2 col-span-2 text-xs text-text-secondary">{text("growthConditions")}</p>
    </div>
    {running&&<>
    <div className="grid gap-2 rounded-xl bg-surface-alt p-3">
      <div className="flex items-center justify-between gap-2">
        <h5 className="font-medium">{text("formed")}</h5>
        <button type="button" className="settings-action settings-action--compact" disabled={disabled}
          onClick={()=>setEditing(!editing)}>{text(editing?"finishGrowth":"editGrowth")}</button>
      </div>
      <p className="text-xs text-text-secondary">{text("formedHint")}</p>
      {editing?<textarea aria-label={text("formed")} className="em-input w-full px-3 py-2" rows={4}
        value={value.growthText??""} maxLength={growthTextLimit} disabled={disabled}
        onChange={event=>change({growthText:event.target.value})}/>:<p className="whitespace-pre-wrap break-words">
        {value.growthText||text("emptyGrowth")}
      </p>}
      {(editing||!!value.growthNotes)&&<div className="grid gap-2 pt-2">
        <h5 className="font-medium">{text("reflections")}</h5>
        <p className="text-xs text-text-secondary">{text("notesHint")}</p>
        {editing?<textarea aria-label={text("reflections")} maxLength={growthNotesLimit} value={value.growthNotes??""}
          disabled={disabled} rows={4} className="em-input w-full px-3 py-2"
          onChange={event=>change({growthNotes:event.target.value})}/>:<p className="whitespace-pre-wrap break-words">
          {value.growthNotes||text("emptyNotes")}
        </p>}
      </div>}
    </div>
    {hasRecords&&<div className="flex justify-end">
      <button type="button" disabled={disabled} className="settings-action settings-action--compact" data-tone="quiet"
        onClick={()=>{change({growthText:undefined,growthNotes:undefined});setEditing(false);}}>
        <RotateCcw size={14} aria-hidden="true"/>{text("clearGrowth")}
      </button>
    </div>}
    </>}
  </div>;
}

function DetailedCharacter({instanceId,value,change,disabled}:{instanceId?:string;
  value:CharacterSettings;change:(patch:Partial<CharacterSettings>)=>void;disabled:boolean;
}) {
  const [axis,setAxis] = useState<CharacterAxis>("nature");
  return <>
    <div className="mibo-tuning-axes">
      {characterAxes.map(key=><button type="button" key={key} disabled={disabled} aria-pressed={axis===key}
        onClick={()=>setAxis(key)}>
        {text(key)}{(value.notes[key]?.trim()||axisTraits(key).some(id=>value.traits.includes(id)))&&<Check size={12} aria-hidden="true"/>}
      </button>)}
    </div>
    <TraitPanel instanceId={instanceId} key={axis} axis={axis} value={value} change={change} disabled={disabled}/>
  </>;
}

export function MiBoCharacter({instanceId,unavailable,source,draft,setDraft,disabled,unsaved}:{instanceId?:string;
  unavailable?:boolean;source:PetAvatar;draft:InteractionSettings;setDraft:(draft:InteractionSettings)=>void;disabled:boolean;unsaved:boolean;
}) {
  const value = draft.characters?.[source]??newCharacter();
  const change = (patch:Partial<CharacterSettings>)=>setDraft({...draft,characters:{...draft.characters,[source]:{...value,...patch}}});
  const mode=personalityMode(value);
  const prompt=mode==="detailed"?personalizationPreview(draft,source):"";
  const customized=!!(value.description?.trim()||hasDetails(value));
  const edit=(patch:Partial<CharacterSettings>)=>change({mode,...patch,enabled:true,baseOnly:false});
  const bytes = new TextEncoder().encode(prompt).length;
  if(unavailable)return <p role="alert" className="text-sm text-text-secondary">{text("unavailable")}</p>;
  return <section className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-left">
        <h2 className="text-sm font-medium"><label htmlFor="mibo-personality-mode">{text("mode")}</label></h2>
        <div className="ml-auto flex flex-wrap justify-end items-center gap-2">
          {customized&&(!value.enabled||value.baseOnly)&&<button type="button" disabled={disabled} className="settings-action settings-action--compact"
            onClick={()=>edit({})}>{text("resume")}</button>}
          <Select id="mibo-personality-mode" aria-label={text("mode")}
            value={mode} disabled={disabled} options={personalityModes.map(id=>({value:id,label:text(id)}))}
            onChange={next=>{if(next!==mode&&(next==="simple"||next==="detailed"))edit({mode:next});}}/>
        </div>
      </div>
      {mode==="simple"?<div className="space-y-2">
        <label className="text-sm block">{text("write")}
          <textarea className="em-input block w-full px-3 py-2 mt-2" rows={4} maxLength={descriptionLimit}
            placeholder={text("describe")} disabled={disabled} value={value.description??""}
            onChange={event=>edit({description:event.target.value})}/>
        </label>
        <MiBoRefinement instanceId={instanceId} key={source} field="description" value={value.description??""} disabled={disabled}
          count={<span className="shrink-0 whitespace-nowrap text-xs text-text-secondary tabular-nums">{value.description?.length??0}/{descriptionLimit}</span>}
          limit={descriptionLimit} apply={description=>edit({description})}/>
      </div>:<DetailedCharacter instanceId={instanceId} key={source} value={value} change={edit} disabled={disabled}/>}
    <Growth value={value} change={change} disabled={disabled}/>
    {mode==="detailed"&&<Disclosure title={text(unsaved?"unsavedPreview":"preview")+" · "+bytes+" B"}>
      <textarea data-persona-text className="em-input block w-full px-3 py-2 mt-2" rows={4}
        aria-label={text(unsaved?"unsavedPreview":"preview")} readOnly value={prompt}/>
    </Disclosure>}
  </section>;
}
