export const MIBO_COMPOSER_GLOW_EFFECTS=["orbit","slide","breathe"] as const;
export const MIBO_DEFAULT_GLOW_GROUP="mibo-purple";
export type MiBoComposerGlowEffect=(typeof MIBO_COMPOSER_GLOW_EFFECTS)[number];
export type MiBoComposerGlowGroup={id:string;name:string;colors:string[]};
export const MIBO_PROJECT_GRAY_GLOW_GROUP:MiBoComposerGlowGroup={
  id:"mibo-project-gray",name:"Preset 1",colors:["#e5e5e5","#404040","#e5e5e5"],
};
export type MiBoComposerGlow={
  enabled:boolean;effect:MiBoComposerGlowEffect;colorMode?:"solid"|"multi";color?:string;
  groups?:MiBoComposerGlowGroup[];activeId?:string;
};
export const DEFAULT_MIBO_COMPOSER_GLOW:MiBoComposerGlow={enabled:true,effect:"orbit"};
const hex=(value:unknown):value is string=>typeof value==="string"&&/^#[0-9a-f]{6}$/i.test(value);

export function readMiBoComposerGlow(value:unknown):MiBoComposerGlow {
  const data=value as Partial<MiBoComposerGlow>|null|undefined;
  const hasGroups=Array.isArray(data?.groups), groups:MiBoComposerGlowGroup[]=[];
  const ids=new Set([MIBO_DEFAULT_GLOW_GROUP]);
  for (const group of hasGroups?data!.groups!.slice(0,4):[]) {
    if (!group||typeof group.id!=="string"||!/^[a-z0-9-]{1,64}$/i.test(group.id)||ids.has(group.id)||
        typeof group.name!=="string"||!group.name.trim()||!Array.isArray(group.colors)) continue;
    ids.add(group.id);
    groups.push({id:group.id,name:group.name.trim().slice(0,64),colors:group.colors.filter(hex)});
  }
  // An omitted list seeds the preset; an explicitly empty list means the user deleted it.
  if(!hasGroups)ids.add(MIBO_PROJECT_GRAY_GLOW_GROUP.id);
  const color=hex(data?.color)?data.color:undefined;
  const colorMode=data?.colorMode==="solid"||data?.colorMode==="multi"?data.colorMode:color?"solid":undefined;
  return {
    enabled:typeof data?.enabled==="boolean"?data.enabled:DEFAULT_MIBO_COMPOSER_GLOW.enabled,
    effect:data?.effect&&MIBO_COMPOSER_GLOW_EFFECTS.includes(data.effect)?data.effect:DEFAULT_MIBO_COMPOSER_GLOW.effect,
    ...(colorMode?{colorMode}:{}),...(color?{color}:{}),...(hasGroups?{groups}:{}),
    ...(data?.activeId&&ids.has(data.activeId)?{activeId:data.activeId}:{}),
  };
}
