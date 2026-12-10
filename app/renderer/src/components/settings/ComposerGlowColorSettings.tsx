import type {ComponentProps,ReactNode} from "react";
import {uiText,useUiLocale} from "../../lib/i18n";
import {ColorPickerField} from "../ColorPicker";
import {GlowGroupManager} from "./GlowGroupManager";

type Props=ComponentProps<typeof GlowGroupManager>&{
  mode:"solid"|"multi";onChangeMode:(mode:"solid"|"multi")=>void;
  color:string;onChangeColor:(color:string)=>void;
  leadingControl?:ReactNode;
};

/** Project and MiBo use the same controls but pass their own persisted values. */
export function ComposerGlowColorSettings({mode,onChangeMode,color,onChangeColor,leadingControl,...groupProps}:Props) {
  useUiLocale();
  const modeControl=<div className="inline-flex rounded-[var(--radius-lg)] overflow-hidden bg-surface">
      {(["solid","multi"] as const).map(choice=><button key={choice} type="button" aria-pressed={mode===choice}
        onClick={()=>onChangeMode(choice)} className={`px-3 py-1 text-xs transition-all ${mode===choice
          ?"bg-accent-soft text-accent font-medium":"text-text-secondary em-hover-control"}`}>
        {uiText(choice==="solid"?"ui.AppearanceTab.singleColor":"ui.AppearanceTab.multipleColors")}
      </button>)}
    </div>;
  return <>
    {leadingControl ? <div className="flex flex-wrap items-center gap-x-3 gap-y-2">{leadingControl}{modeControl}</div> : modeControl}
    {mode==="solid"?<div className="flex items-center"><ColorPickerField value={color} onChange={onChangeColor}/></div>
      :<GlowGroupManager {...groupProps}/>}
  </>;
}
