import {petAvatars,type PetAvatar} from "./mibo-pet";

export type MiBoChatAvatarPreferences = {
  selected: PetAvatar | "custom";
  variant?: "svg";
  custom?: string;
  followAppearance: boolean;
  followVariant?: "color" | "svg";
};
export type MiBoChatAvatarEdit =
  | {kind:"select"; selected:PetAvatar|"custom"; variant?:"svg"}
  | {kind:"upload"; image:string}
  | {kind:"follow"; enabled:boolean}
  | {kind:"follow-variant"; variant:"color"|"svg"};
export interface MiBoChatAvatarApi {
  get():Promise<MiBoChatAvatarPreferences>;
  edit(change:MiBoChatAvatarEdit):Promise<MiBoChatAvatarPreferences>;
  onChange(callback:(prefs:MiBoChatAvatarPreferences)=>void):()=>void;
}
export const defaultChatAvatar:MiBoChatAvatarPreferences={selected:"maid",variant:"svg",followAppearance:false};
export function isChatAvatarImage(input:unknown):input is string {
  return typeof input==="string" && input.length<=384*1024 && /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(input);
}
export function readChatAvatar(raw:unknown):MiBoChatAvatarPreferences {
  if(!raw||typeof raw!=="object")return defaultChatAvatar;
  const {selected,variant,custom,followAppearance,followVariant}=raw as Partial<MiBoChatAvatarPreferences>;
  const image=isChatAvatarImage(custom)?custom:undefined;
  const preset = petAvatars.find(p=>p===selected);
  return {selected:selected==="custom"&&image?"custom":preset??"maid",
    ...(followVariant==="svg"||followVariant==="color"?{followVariant}:{}),
    ...(preset&&variant==="svg"?{variant}:{}),...(image?{custom:image}:{}),followAppearance:followAppearance===true};
}
export function editChatAvatar(current:MiBoChatAvatarPreferences,change:MiBoChatAvatarEdit):MiBoChatAvatarPreferences {
  switch(change.kind){
    case "select": {
      if(change.selected==="custom"&&!current.custom)throw new Error("No custom avatar has been uploaded");
      const next={...current,selected:change.selected};
      if(change.selected!=="custom"&&change.variant==="svg")next.variant="svg";
      else delete next.variant;
      return next;
    }
    case "upload": {
      const next={...current,selected:"custom" as const,custom:change.image};
      delete next.variant;
      return next;
    }
    case "follow-variant":return {...current,followVariant:change.variant};
    case "follow":return {...current,followAppearance:change.enabled};
  }
}
