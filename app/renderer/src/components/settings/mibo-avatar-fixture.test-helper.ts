import {vi} from "vitest";
import {defaultChatAvatar,editChatAvatar,type MiBoChatAvatarEdit,type MiBoChatAvatarPreferences} from "@shared/mibo-chat-avatar";
import type {MiBoDesktopCompanionChange,MiBoDesktopCompanionPreferences} from "@shared/mibo-desktop-companion";

export function avatarFixture(){
  const avatarListeners=new Set<(state:MiBoChatAvatarPreferences)=>void>();
  const companionListeners=new Set<(state:MiBoDesktopCompanionPreferences)=>void>();
  let avatar=defaultChatAvatar;
  let companion:MiBoDesktopCompanionPreferences={enabled:false,style:"teacher",size:96,alwaysOnTop:false};
  const chatAvatar={
    get:vi.fn(async()=>avatar),
    edit:vi.fn(async(change:MiBoChatAvatarEdit)=>{
      avatar=editChatAvatar(avatar,change);
      for(const fn of avatarListeners)fn(avatar);
      return avatar;
    }),
    onChange:(fn:(state:MiBoChatAvatarPreferences)=>void)=>{avatarListeners.add(fn);return ()=>{avatarListeners.delete(fn);};},
  };
  const desktopCompanion={
    get:async()=>companion,
    set:vi.fn(async(change:MiBoDesktopCompanionChange)=>{
      companion={...companion,...change};for(const fn of companionListeners)fn(companion);return companion;
    }),
    onChange:(fn:(state:MiBoDesktopCompanionPreferences)=>void)=>{companionListeners.add(fn);return ()=>{companionListeners.delete(fn);};},
  };
  return {chatAvatar,desktopCompanion};
}
