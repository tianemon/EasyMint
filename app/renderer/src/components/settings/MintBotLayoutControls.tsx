import { useEffect, useRef, useState } from "react";
import type {MintBotStyle} from "@shared/mintbot";
import type {MiBoDesktopCompanionChange} from "@shared/mibo-desktop-companion";
import { Toggle } from "../ui/Toggle";
import { uiText } from "../../lib/i18n";
import { useDesktopCompanion } from "../../lib/use-desktop-companion";
function DesktopSize({size,disabled,save}:{size:number;disabled:boolean;save:(size:number)=>Promise<boolean>}) {
  const input=useRef<HTMLInputElement>(null);
  const commit=useRef(save); commit.current=save;
  useEffect(()=>{
    const el=input.current!;
    el.value=String(size);
    // The native change event commits a drag once and also handles keyboard/assistive input.
    const changed=()=>{const next=el.valueAsNumber;if(next!==size)void commit.current(next).then(ok=>{if(!ok)el.value=String(size);});};
    el.addEventListener("change",changed);
    return ()=>el.removeEventListener("change",changed);
  },[size]);
  return <label className="inline-flex items-center gap-3 text-sm text-text-secondary">
    {uiText("mintbot.launcherSize")}
    <input ref={input} type="range" min={64} max={160} step={4} defaultValue={size}
      className="w-28 max-w-full accent-accent cursor-pointer" disabled={disabled} />
  </label>;
}

export function MintBotLayoutControls({disabled=false,style}:{disabled?:boolean;style?:MintBotStyle}) {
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
      <div className="flex items-center gap-3 text-sm text-text-secondary">
        <span>{uiText("mintbot.companion.desktop")}</span>
        <Toggle ariaLabel={uiText("mintbot.companion.desktop")} checked={desktop.enabled} disabled={disabled||applying}
          onChange={enabled=>void apply({enabled,...(enabled?{style:style??desktop.style}:{})})} />
      </div>
      {desktop.enabled && <>
        <div className="flex items-center gap-3 text-sm text-text-secondary">
          <span>{uiText("mintbot.companion.onTop")}</span>
          <Toggle ariaLabel={uiText("mintbot.companion.onTop")} checked={desktop.alwaysOnTop}
            disabled={disabled||applying} onChange={alwaysOnTop=>void apply({alwaysOnTop})} />
        </div>
        <div className="flex items-center gap-3 text-sm text-text-secondary">
          <span>{uiText("mintbot.companion.bubbles")}</span>
          <Toggle ariaLabel={uiText("mintbot.companion.bubbles")} checked={desktop.resultBubbles===true}
            disabled={disabled||applying} onChange={resultBubbles=>void apply({resultBubbles})} />
        </div>
        {desktop.resultBubbles && <div className="flex items-center gap-3 text-sm text-text-secondary">
          <span>{uiText("mintbot.companion.preview")}</span>
          <Toggle ariaLabel={uiText("mintbot.companion.preview")} checked={desktop.previewResults!==false}
            disabled={disabled||applying} onChange={previewResults=>void apply({previewResults})} />
        </div>}
        <DesktopSize size={desktop.size} disabled={disabled||applying} save={size=>apply({size})}/>
        <p className="text-xs text-text-secondary">{uiText("mintbot.companion.hint")}</p>
      </>}
      {error && <p role="alert" className="text-xs text-danger">{uiText("mintbot.layoutSaveFailed")}</p>}
  </div>;
}
