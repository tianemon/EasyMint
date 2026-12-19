import {BrowserWindow,screen,type Rectangle} from "electron";
import path from "node:path";
import {z} from "zod";
import {screenPetLife,type ScreenPetCue,type ScreenPetEffect} from "../../shared/mibo-screen-effect";

export const screenPetCue=z.object({
  kind:z.enum(["fracture","tap","tear"]),
  origin:z.object({x:z.number().min(0).max(1),y:z.number().min(0).max(1)}).strict(),
  delay:z.number().min(0).max(800),
}).strict();

/** Crucially, the actor and effect may have different native content origins. */
export function screenPetOrigin(actor:Rectangle,overlay:Rectangle,origin:ScreenPetCue["origin"]){
  return {x:actor.x+actor.width*origin.x-overlay.x,y:actor.y+actor.height*origin.y-overlay.y};
}

/** Purely synthetic display overlay; no desktop capture, controls, focus or input. */
export function showScreenPetEffect(renderer:string,actor:BrowserWindow,cue:ScreenPetCue,onClose:()=>void){
  const start=Date.now()+cue.delay;
  const bounds=screen.getDisplayMatching(actor.getBounds()).bounds;
  const win=new BrowserWindow({...bounds,show:false,frame:false,transparent:true,focusable:false,
    resizable:false,movable:false,hasShadow:false,skipTaskbar:true,fullscreenable:false,enableLargerThanScreen:true,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:"mibo-file-flight",
      preload:path.join(__dirname,"../../preload/dist/companion-flight.cjs")}});
  let timer:ReturnType<typeof setTimeout>|undefined;
  let done=false;
  const close=()=>{
    if(done)return;
    done=true;clearTimeout(timer);
    actor.off("move",close);actor.off("resize",close);actor.off("closed",close);actor.off("hide",close);
    screen.off("display-removed",close);screen.off("display-metrics-changed",close);
    if(!win.isDestroyed())win.destroy();
    onClose();
  };
  try{
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true,"pop-up-menu");
    win.once("closed",close);actor.once("move",close);actor.once("resize",close);
    actor.once("closed",close);actor.once("hide",close);
    screen.once("display-removed",close);screen.once("display-metrics-changed",close);
    win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
    win.webContents.on("will-navigate",event=>event.preventDefault());
    win.webContents.on("will-attach-webview",event=>event.preventDefault());
    win.webContents.once("render-process-gone",close);
    win.webContents.session.setPermissionRequestHandler((_c,_p,reply)=>reply(false));
    win.webContents.session.setPermissionCheckHandler(()=>false);
    timer=setTimeout(close,cue.delay+screenPetLife[cue.kind]+100);
    void win.loadURL(new URL("mibo-flight.html",renderer).href).then(()=>{
      if(done||actor.isDestroyed()||!actor.isVisible()||Date.now()-start>200)return close();
      win.showInactive();
      const origin=screenPetOrigin(actor.getContentBounds(),win.getContentBounds(),cue.origin);
      win.webContents.send("mintbot:screen-effect",{kind:cue.kind,origin,start} satisfies ScreenPetEffect);
    }).catch(close);
  }catch{close();}
  return close;
}
