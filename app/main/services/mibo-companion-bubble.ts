import {createMiBoWindowsBackdrop} from "./mibo-windows-backdrop";
import {BrowserWindow,ipcMain,screen,type Rectangle,type IpcMainInvokeEvent} from "electron";
import {randomUUID} from "node:crypto";
import path from "node:path";
import type {CompanionResult} from "./mibo-companion-results";
import {t} from "./ui-language";

const BUBBLE_IDLE_MS=60_000;
const read="mintbot:companion-result-read",reply="mintbot:companion-result-reply",dismiss="mintbot:companion-result-dismiss";
export function bubbleBounds(anchor:Rectangle,area:Rectangle,expanded=true):Rectangle {
  const width=Math.min(292,area.width),height=Math.min(expanded?156:128,area.height);
  const clamp=(v:number,a:number,b:number)=>Math.round(Math.max(a,Math.min(b,v)));
  const above=anchor.y-area.y,below=area.y+area.height-anchor.y-anchor.height;
  return {width,height,x:clamp(anchor.x+(anchor.width-width)/2,area.x,area.x+area.width-width),
    y:clamp(above>=height+4||above>=below?anchor.y-height-4:anchor.y+anchor.height+4,area.y,area.y+area.height-height)};
}
type Options={
  renderer:string;anchor:()=>BrowserWindow|undefined;enabled:()=>boolean;preview:()=>boolean;
  onTop:()=>boolean;viewing:()=>boolean;
};
interface Active {win:BrowserWindow;nativeMaterial:boolean;windowsBackdrop?:ReturnType<typeof createMiBoWindowsBackdrop>;result:CompanionResult;attempt?:{text:string;id:string};sending:boolean;expires?:ReturnType<typeof setTimeout>;expired?:boolean}
export class CompanionBubble {
  private active?:Active;
  private next?:CompanionResult;
  private readonly url:string;
  constructor(private options:Options){
    this.url=new URL("mibo-result.html",options.renderer).href;
    ipcMain.handle(read,event=>{
      const {result,nativeMaterial}=this.assert(event);
      return {body:options.preview()?result.text:t("mintbot.companion.newResult"),title:"MiBo",platform:process.platform,nativeMaterial,
        reply:t("mintbot.companion.reply"),send:t("mintbot.companion.send"),dismiss:t("mintbot.companion.dismiss"),error:t("mintbot.companion.replyFailed")};
    });
    ipcMain.handle(dismiss,event=>{const current=this.assert(event);this.finish(current);});
    ipcMain.handle(reply,async(event,text:unknown)=>{
      const current=this.assert(event);
      if(current.sending||typeof text!=="string"||!text.trim()||text.length>480)return false;
      const value=text.trim();
      if(current.attempt?.text!==value)current.attempt={text:value,id:randomUUID()};
      current.sending=true;
      try{await current.result.reply(value,current.attempt.id);this.finish(current);return true;}
      catch{return false;}finally{current.sending=false;if(current.expired)this.finish(current);}
    });
  }
  private assert(event:IpcMainInvokeEvent){
    const current=this.active;
    if(!current||current.win.isDestroyed()||!this.options.enabled()||event.sender!==current.win.webContents||
      !event.senderFrame||event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==this.url)
      throw new Error("Inactive MiBo result");
    return current;
  }
  fit=()=>{
    const anchor=this.options.anchor(),active=this.active;
    if(!anchor||anchor.isDestroyed()||!active||active.win.isDestroyed())return;
    const bounds=anchor.getBounds();
    active.win.setBounds(bubbleBounds(bounds,screen.getDisplayMatching(bounds).workArea,this.options.preview()));
    active.windowsBackdrop?.fit();
  };
  onTop(){this.active?.win.setAlwaysOnTop(this.options.onTop(),"floating");}
  clear(){
    this.next=undefined;
    const current=this.active;
    this.active=undefined;
    if(current){
      clearTimeout(current.expires);
      const backdrop=current.windowsBackdrop;current.windowsBackdrop=undefined;
      backdrop?.release();
      if(!current.win.isDestroyed())current.win.destroy();
    }
  }
  private finish(current:Active){
    if(this.active!==current)return;
    const next=this.next;this.clear();
    if(next)this.receive(next);
  }
  receive(result:CompanionResult) {
    const anchor=this.options.anchor();
    if(!anchor||anchor.isDestroyed()||!this.options.enabled()||this.options.viewing())return;
    if(this.active){this.next=result;return;} // Do not replace a draft or multiply windows.
    const bounds=anchor.getBounds();
    const placement=bubbleBounds(bounds,screen.getDisplayMatching(bounds).workArea,this.options.preview());
    const win=new BrowserWindow({...placement,
      show:false,frame:false,transparent:true,backgroundColor:"#00000000",hasShadow:false,skipTaskbar:true,
      resizable:false,fullscreenable:false,minimizable:false,maximizable:false,
      ...(process.platform==="darwin"?{visualEffectState:"active" as const,roundedCorners:true}:{}),
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:"mibo-desktop-companion",
        preload:path.join(__dirname,"../../preload/dist/companion-result.cjs")}});
    let nativeMaterial=false;
    if(process.platform==="darwin"&&typeof win.getNativeWindowHandle==="function"){
      try{
        const native=require(path.join(__dirname,"mibo-bubble-material.node")) as {apply(handle:Buffer):boolean};
        nativeMaterial=native.apply(win.getNativeWindowHandle());
      }catch(error){console.warn("[MiBo] Native result material unavailable:",error);}
      if(!nativeMaterial)win.setVibrancy("popover");
    }
    // Mount before renderer IPC reads the material flag, so its translucent tint
    // never hides the native layer, and the fallback remains legible on its own.
    const windowsBackdrop=process.platform==="win32"?createMiBoWindowsBackdrop(win):undefined;
    const current:Active=this.active={win,result,nativeMaterial:nativeMaterial||!!windowsBackdrop,windowsBackdrop,sending:false};
    win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
    win.webContents.on("will-frame-navigate",e=>e.preventDefault());
    win.webContents.on("will-redirect",e=>e.preventDefault());
    win.webContents.on("will-attach-webview",e=>e.preventDefault());
    win.once("closed",()=>{if(this.active===current)this.finish(current);});
    win.on("resize",()=>current.windowsBackdrop?.fit());
    this.onTop();
    let painted=false,loaded=false;
    const reveal=()=>{
      if(!painted||!loaded||this.active!==current||win.isDestroyed())return;
      if(this.options.viewing()||!this.options.enabled()){this.clear();return;}
      current.windowsBackdrop?.fit();
      win.showInactive();
      current.expires=setTimeout(()=>{
        current.expired=true;
        // Do not tear down the window in the middle of submitting a reply.
        if(!current.sending)this.finish(current);
      },BUBBLE_IDLE_MS);
    };
    win.once("ready-to-show",()=>{painted=true;reveal();});
    void win.loadURL(this.url).then(()=>{loaded=true;reveal();})
      .catch(()=>{if(this.active===current)this.clear();});
  }
  dispose(){this.clear();[read,reply,dismiss].forEach(channel=>ipcMain.removeHandler(channel));}
}
