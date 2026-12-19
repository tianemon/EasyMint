import {createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode} from "react";
import {createPortal} from "react-dom";
import {toast} from "./ui/Toast";
import {uiText} from "../lib/i18n";
import {MintBotWindow} from "./MintBot";
import {openMiBoSettings} from "../lib/settings-navigation";

// The portal's container and React owner outlive a keyed project or asset workspace.
// Hiding MiBo switches the visible surface; it must not tear down the active microphone.
const noop = () => {};
const Workspace = createContext({active:false, close:noop, slot:(_node:HTMLDivElement|null)=>{}, obscure:(_hidden:boolean)=>{}});
export const useMiBoWorkspace = () => useContext(Workspace);

// Hide, do not unmount: the selected tab, editor DOM, focusable controls and
// unsaved sessions belong to the original project, never to the MiBo header.
export function ProjectTabSurface({children}:{children:ReactNode}) {
  const {active}=useMiBoWorkspace();
  return <main className="main-area" tabIndex={-1} hidden={active} inert={active}>{children}</main>;
}

export function MiBoWorkspaceRoot({children}:{children:ReactNode}) {
  const [mount] = useState(() => document.createElement("div"));
  const [opened,setOpened] = useState(false);
  const [active,setActive] = useState(false);
  const [obscured,obscure] = useState(false);
  const slot = useCallback((node: HTMLDivElement|null) => {
    if (node) node.append(mount); else mount.remove();
  },[mount]);
  const close=useCallback(()=>setActive(false),[]);
  useEffect(()=>{
    const api=window.electronAPI?.mintBot;
    const off=api?.onWorkspaceView?.(show=>{
      setOpened(show);
      setActive(show);
    });
    const offSettings=api?.onOpenSettings?.(()=>openMiBoSettings());
    const incidents = new Set<string>();
    const offTraffic=api?.onGroupTrafficAlert?.(({alert})=>{
      if (!alert || incidents.has(alert.id)) return;
      incidents.add(alert.id);
      if (incidents.size > 128) incidents.delete(incidents.values().next().value!);
      toast(uiText("mintbot.connections.groupTrafficNoticeTitle")+" · "+uiText("mintbot.connections.groupTrafficNoticeBody"));
    });
    const [route,search]=location.hash.split("?",2);
    const query=new URLSearchParams(search);
    if(query.get("miboCompanion")==="1"&&api){
      query.delete("miboCompanion");
      history.replaceState(history.state,"",route+(query.size?"?"+query.toString():""));
      void api.open().catch(error=>console.error("[mibo-companion]",error));
    }
    return ()=>{off?.();offSettings?.();offTraffic?.();};
  },[]);
  const value=useMemo(()=>({active,close,slot,obscure}),[active,close,slot]);
  return <Workspace.Provider value={value}>{children}
    {opened && createPortal(<MintBotWindow visible={active && !obscured} embedded/>,mount)}
  </Workspace.Provider>;
}
