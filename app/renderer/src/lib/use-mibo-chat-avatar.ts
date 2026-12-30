import {useCallback,useEffect,useRef,useState} from "react";
import {defaultChatAvatar,type MiBoChatAvatarEdit,type MiBoChatAvatarPreferences} from "@shared/mibo-chat-avatar";
import type {MiBoDesktopCompanionPreferences} from "@shared/mibo-desktop-companion";
import {petAvatar,type PetAvatar} from "@shared/mibo-pet";
import type {MintBotStyle} from "@shared/mintbot";

export function useMiBoChatAvatar(){
  const api=window.electronAPI?.mintBot?.chatAvatar;
  const [prefs,setPrefs]=useState(defaultChatAvatar);
  const [ready,setReady]=useState(false);
  const revision=useRef(0);
  useEffect(()=>{
    setReady(false);
    if(!api)return;
    let live=true;
    const seen=revision.current;
    const off=api.onChange(value=>{if(live){revision.current++;setPrefs(value);setReady(true);}});
    void api.get().then(value=>{if(live&&seen===revision.current){setPrefs(value);setReady(true);}}).catch(()=>{});
    return ()=>{live=false;off();};
  },[api]);
  const edit=useCallback(async(change:MiBoChatAvatarEdit)=>{
    if(!api)throw new Error("MiBo avatar settings unavailable");
    const seen=revision.current;
    const saved=await api.edit(change);
    if(seen===revision.current){revision.current++;setPrefs(saved);setReady(true);}
  },[api]);
  return {prefs,ready,edit};
}
export type ChatPortrait = {kind:"appearance";id:PetAvatar;vector:boolean}|{kind:"preset"|"svg";id:PetAvatar}|{kind:"upload";image:string};
export function resolveChatPortrait(prefs:MiBoChatAvatarPreferences,desktop:MiBoDesktopCompanionPreferences|undefined,style:MintBotStyle|undefined):ChatPortrait {
  if(desktop?.enabled&&prefs.followAppearance)return {kind:"appearance",vector:prefs.followVariant==="svg",id:petAvatar(style??desktop.style)};
  return prefs.selected==="custom"&&prefs.custom ?{kind:"upload",image:prefs.custom}:{kind:prefs.variant==="svg"?"svg":"preset",id:prefs.selected==="custom"?"maid":prefs.selected};
}
