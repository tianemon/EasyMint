import {useEffect,useState} from "react";
import type {MiBoDesktopCompanionPreferences} from "@shared/mibo-desktop-companion";

export function useDesktopCompanion(){
  const [preferences,setPreferences]=useState<MiBoDesktopCompanionPreferences>();
  const api=window.electronAPI?.mintBot?.desktopCompanion;
  const platform=window.electronAPI?.platform;
  useEffect(()=>{
    if(!api||(platform!=="darwin"&&platform!=="win32"))return;
    let cancelled=false,updated=false;
    const off=api.onChange(value=>{updated=true;setPreferences(value);});
    void api.get().then(value=>{if(!cancelled&&!updated)setPreferences(value);}).catch(()=>{});
    return ()=>{cancelled=true;off();};
  },[api,platform]);
  return preferences;
}
