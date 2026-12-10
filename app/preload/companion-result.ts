import {contextBridge,ipcRenderer} from "electron";
import type {CompanionBubbleAPI} from "../shared/mibo-desktop-companion";
const api:CompanionBubbleAPI={
  read:()=>ipcRenderer.invoke("mintbot:companion-result-read"),
  reply:text=>ipcRenderer.invoke("mintbot:companion-result-reply",text),
  dismiss:()=>ipcRenderer.invoke("mintbot:companion-result-dismiss"),
};
contextBridge.exposeInMainWorld("companionResult",api);
