import {contextBridge,ipcRenderer} from "electron";
import type {MintBotCompanionState} from "../shared/mintbot";

import type {CompanionActorAPI} from "../shared/mibo-desktop-companion";

const actor:CompanionActorAPI={
  avatarDrag:phase=>ipcRenderer.invoke("mintbot:desktop-actor-drag",phase),
  companionState:()=>ipcRenderer.invoke("mintbot:desktop-actor-state"),
  onCompanionChanged:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,state:MintBotCompanionState)=>listener(state);
    ipcRenderer.on("mintbot:desktop-actor-changed",receive);
    return ()=>ipcRenderer.removeListener("mintbot:desktop-actor-changed",receive);
  },
};
contextBridge.exposeInMainWorld("miboActorState",actor);
