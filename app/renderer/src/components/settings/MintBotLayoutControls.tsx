import { useLayoutEffect, useRef, useState } from "react";
import type {MintBotStyle} from "@shared/mintbot";
import type {MiBoDesktopCompanionChange} from "@shared/mibo-desktop-companion";
import {MiBoAppearancePicker} from "./MiBoAppearancePicker";
import {MiBoAvatarFollowSwitch} from "./MiBoChatAvatarSettings";
import { PetPackSettings } from "./PetPackSettings";
import { Toggle } from "../ui/Toggle";
import { uiText } from "../../lib/i18n";
import { useDesktopCompanion } from "../../lib/use-desktop-companion";
function DesktopSize({size,disabled,save}:{size:number;disabled:boolean;save:(size:number)=>Promise<boolean>}) {
  const input=useRef<HTMLInputElement>(null);
  const commit=useRef(save); commit.current=save;
  const confirmed=useRef(size); confirmed.current=size;
  useLayoutEffect(()=>{
    const el=input.current!;
    const paint=()=>{
      const min=Number(el.min),max=Number(el.max);
      const progress=Math.max(0,Math.min(100,100*(el.valueAsNumber-min)/(max-min)));
      el.style.setProperty("--mibo-size-progress",progress+"%");
    };
    const restore=()=>{el.value=String(confirmed.current);paint();};
    restore();
    // Input only paints. Native change commits once at drag end, and supports keys and assistive input.
    const changed=()=>{
      paint();
      const next=el.valueAsNumber;
      if(next!==confirmed.current)void commit.current(next).then(ok=>{if(!ok)restore();});
    };
    el.addEventListener("input",paint);
    el.addEventListener("change",changed);
    return ()=>{el.removeEventListener("input",paint);el.removeEventListener("change",changed);};
  },[size]);
  return <label className="flex items-center justify-between gap-3 text-left text-sm text-text-secondary">
    {uiText("mintbot.launcherSize")}
    <input ref={input} type="range" min={64} max={160} step={4} defaultValue={size}
      className="mibo-desktop-size-slider w-28 max-w-full accent-accent cursor-pointer" disabled={disabled} />
  </label>;
}

export function MintBotLayoutControls({disabled=false,style,managerId}:{disabled?:boolean;style?:MintBotStyle;managerId?:string}) {
  const desktop=useDesktopCompanion();
  const [error,setError]=useState(false);
  const [applying,setApplying]=useState(false);
  async function apply(change:MiBoDesktopCompanionChange){
    if(applying)return false;
    setApplying(true);setError(false);
    try{await window.electronAPI.mintBot.desktopCompanion!.set(change);return true;}
    catch{setError(true);return false;}
    finally{setApplying(false);}
  }
  if(!desktop)return null;
  return <div className="space-y-3">
      <div className="flex items-center justify-between gap-3 text-left text-sm text-text-secondary">
        <span>{uiText("mintbot.companion.desktop")}</span>
        <Toggle ariaLabel={uiText("mintbot.companion.desktop")} checked={desktop.enabled} disabled={disabled||applying}
          onChange={enabled=>void apply({enabled})} />
      </div>
      {desktop.enabled&&<div className="space-y-2">
        <MiBoAppearancePicker initiallyOpen={false} style={style??desktop.style} managerId={managerId}
          disabled={disabled||!style||!window.electronAPI.mintBot.saveAppearance}/>
        <MiBoAvatarFollowSwitch disabled={disabled}/>
      </div>}
        <div className="flex items-center justify-between gap-3 text-left text-sm text-text-secondary">
          <span>{uiText("mintbot.companion.onTop")}</span>
          <Toggle ariaLabel={uiText("mintbot.companion.onTop")} checked={desktop.alwaysOnTop}
            disabled={disabled||applying} onChange={alwaysOnTop=>void apply({alwaysOnTop})} />
        </div>
        <div className="flex items-center justify-between gap-3 text-left text-sm text-text-secondary">
          <span>{uiText("mintbot.companion.bubbles")}</span>
          <Toggle ariaLabel={uiText("mintbot.companion.bubbles")} checked={desktop.resultBubbles===true}
            disabled={disabled||applying} onChange={resultBubbles=>void apply({resultBubbles})} />
        </div>
        {(desktop.resultBubbles || desktop.petModel) && <div className="flex items-center justify-between gap-3 text-left text-sm text-text-secondary">
          <span>{uiText("mintbot.companion.preview")}</span>
          <Toggle ariaLabel={uiText("mintbot.companion.preview")} checked={desktop.previewResults!==false}
            disabled={disabled||applying} onChange={previewResults=>void apply({previewResults})} />
        </div>}
        <DesktopSize size={desktop.size} disabled={disabled||applying} save={size=>apply({size})}/>
        <p className="text-xs text-text-secondary">{uiText("mintbot.pet.hint")}</p>

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-3 text-left text-sm text-text-secondary">
            <span>{uiText("mintbot.pet.model")}</span>
            <Toggle ariaLabel={uiText("mintbot.pet.model")} checked={desktop.petModel===true}
              disabled={disabled||applying} onChange={petModel=>void apply({petModel})} />
          </div>
          <div className="em-settings-note-card space-y-1 rounded-[var(--radius-lg)] bg-surface-alt px-3 py-2 text-xs leading-relaxed text-text-secondary">
            <p>{uiText("mintbot.pet.cost")}</p>
            {desktop.petModel&&<p>{uiText("mintbot.pet.example")}</p>}
          </div>
          {managerId&&window.electronAPI.mintBot.petPacks&&<PetPackSettings key={managerId} instanceId={managerId}
            style={style??desktop.style} request={window.electronAPI.mintBot.petPacks} />}
        </section>
      {error && <p role="alert" className="text-xs text-danger">{uiText("mintbot.layoutSaveFailed")}</p>}
  </div>;
}
