import {MIBO_PROJECT_GRAY_GLOW_GROUP} from "@shared/mibo-composer-appearance";
import { useEffect, useMemo, useState } from "react";
import { BUILTIN_GLOW_GROUPS, useSettingsStore } from "../stores/settings-store";
import { useThemeStore } from "../stores/theme-store";
import { OrbitGlow } from "./OrbitGlow";
import { SlideGlow } from "./SlideGlow";
import { BreatheGlow } from "./BreatheGlow";

/** Same visual treatment for both composers; callers own the meaning of “active”. */
export function ComposerActivityGlow({active,variant="project"}:{active:boolean;variant?:"project"|"mibo"}) {
  const respectReducedMotion=variant==="mibo";
  const projectEffect=useSettingsStore(s=>s.glowEffect);
  const mibo=useSettingsStore(s=>s.miboComposerGlow);
  const effect=variant==="mibo"?(mibo.enabled?mibo.effect:"off"):projectEffect;
  const colorMode=useSettingsStore(s=>s.glowColorMode);
  const isDark=useThemeStore(s=>s.effective)==="dark";
  const color=useSettingsStore(s=>isDark?s.glowColorDark:s.glowColorLight);
  const groups=useSettingsStore(s=>isDark?s.glowGroupsDark:s.glowGroupsLight);
  const groupId=useSettingsStore(s=>isDark?s.activeGlowGroupDark:s.activeGlowGroupLight);
  const colors=useMemo(()=>{
    if(variant==="mibo"){
      if(mibo.colorMode==="solid")return [mibo.color??BUILTIN_GLOW_GROUPS.dark.colors[1]];
      const custom=(mibo.groups??[MIBO_PROJECT_GRAY_GLOW_GROUP]).find(group=>group.id===mibo.activeId)?.colors;
      return custom?.length?custom:[...BUILTIN_GLOW_GROUPS.dark.colors];
    }
    if(colorMode==="solid")return [color||"#16a34a"];
    const group=groups.find(g=>g.id===groupId);
    return group?.colors.length?group.colors:["#16a34a"];
  },[variant,mibo.activeId,mibo.groups,mibo.color,mibo.colorMode,colorMode,color,groups,groupId]);
  const [reduced,setReduced]=useState(()=>respectReducedMotion&&window.matchMedia?.("(prefers-reduced-motion: reduce)").matches===true);
  useEffect(()=>{
    if(!respectReducedMotion||!window.matchMedia)return;
    const query=window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync=()=>setReduced(query.matches);
    sync();query.addEventListener("change",sync);
    return ()=>query.removeEventListener("change",sync);
  },[respectReducedMotion]);
  if(!active||effect==="off")return null;
  if(respectReducedMotion&&reduced)return <span className="composer-static-activity" aria-hidden="true" style={{borderColor:colors[0]}}/>;
  if(effect==="orbit")return <OrbitGlow colors={colors}/>;
  if(effect==="slide")return <SlideGlow colors={colors}/>;
  return <BreatheGlow colors={colors}/>;
}
