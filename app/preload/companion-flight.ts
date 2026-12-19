import {contextBridge,ipcRenderer} from "electron";
import type {ScreenPetEffect} from "../shared/mibo-screen-effect";
import type {Flight} from "../shared/mibo-file-throw";
// Receive only. No clipboard, host, file data, paths or IPC invoke bridge in the transparent overlay.
contextBridge.exposeInMainWorld("miboFlight",{
  effect:(listener:(effect:ScreenPetEffect)=>void)=>{ipcRenderer.once("mintbot:screen-effect",(_event,effect:ScreenPetEffect)=>listener(effect));},
  once:(listener:(flight:Flight)=>void)=>{ipcRenderer.once("mintbot:flight",(_event,flight:Flight)=>listener(flight));},
});
