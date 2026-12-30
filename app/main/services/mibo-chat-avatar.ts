import {BrowserWindow,ipcMain} from "electron";
import {z} from "zod";
import {isChatAvatarImage} from "../../shared/mibo-chat-avatar";
import {petAvatars} from "../../shared/mibo-pet";
import {isMiBoRenderer} from "./mibo-desktop-settings";
import {isMiBoWorkspace} from "./mibo-workspace";
import type {Store} from "./store";

const change=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("select"),selected:z.enum([...petAvatars,"custom"]),variant:z.literal("svg").optional()}),
  z.object({kind:z.literal("upload"),image:z.string().refine(isChatAvatarImage)}),
  z.object({kind:z.literal("follow-variant"),variant:z.enum(["color","svg"])}),
  z.object({kind:z.literal("follow"),enabled:z.boolean()}),
]);
export function registerMiBoChatAvatar(store:Pick<Store,"readMiBoChatAvatar"|"editMiBoChatAvatar">,renderer:string){
  function workspace(event:Electron.IpcMainInvokeEvent) {
    if(!isMiBoWorkspace(event.sender)||!isMiBoRenderer(event,renderer))throw new Error("Inactive MiBo workspace");
  }
  ipcMain.handle("mintbot:chat-avatar-get",event=>{workspace(event);return store.readMiBoChatAvatar();});
  ipcMain.handle("mintbot:chat-avatar-edit",(event,raw:unknown)=>{
    workspace(event);
    const saved=store.editMiBoChatAvatar(change.parse(raw));
    for(const win of BrowserWindow.getAllWindows()){
      if(!win.isDestroyed()&&!win.webContents.isDestroyed()&&isMiBoWorkspace(win.webContents)){
        win.webContents.send("mintbot:chat-avatar-changed",saved);
      }
    }
    return saved;
  });
}
