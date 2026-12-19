import {contextBridge,ipcRenderer} from "electron";
import type {MintBotCompanionState} from "../shared/mintbot";

import type {CompanionActorAPI} from "../shared/mibo-desktop-companion";

const actor:CompanionActorAPI={
  petAsset:()=>ipcRenderer.invoke("mintbot:pet-asset"),
  petReady:(value,anchors,head)=>ipcRenderer.invoke("mintbot:pet-ready",value,anchors,head),
  petScreenEffect:cue=>ipcRenderer.invoke("mintbot:pet-screen-effect",cue),
  onPetFlight:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,start:number|null)=>listener(start);
    ipcRenderer.on("mintbot:pet-flight",receive);
    return ()=>ipcRenderer.removeListener("mintbot:pet-flight",receive);
  },
  petTouch:part=>ipcRenderer.invoke("mintbot:pet-touch",part),
  petPassThrough:value=>ipcRenderer.invoke("mintbot:pet-pass-through",value),
  onPetPerformance:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,plan:import("../shared/mibo-pet").PetPerformance|null)=>listener(plan);
    ipcRenderer.on("mintbot:pet-performance",receive);
    return ()=>ipcRenderer.removeListener("mintbot:pet-performance",receive);
  },
  avatarDrag:phase=>ipcRenderer.invoke("mintbot:desktop-actor-drag",phase),
  companionState:()=>ipcRenderer.invoke("mintbot:desktop-actor-state"),
  onCompanionChanged:listener=>{
    const receive=(_event:Electron.IpcRendererEvent,state:MintBotCompanionState)=>listener(state);
    ipcRenderer.on("mintbot:desktop-actor-changed",receive);
    return ()=>ipcRenderer.removeListener("mintbot:desktop-actor-changed",receive);
  },
};
contextBridge.exposeInMainWorld("miboActorState",actor);
