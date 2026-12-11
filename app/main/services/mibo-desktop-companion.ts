import {BrowserWindow, ipcMain, Menu, screen, type Rectangle} from "electron";
import {z} from "zod";
import path from "node:path";
import {DEFAULT_MINTBOT_STYLE, MINTBOT_STYLES, MINTBOT_NAP_STYLE,type MintBotCompanionState} from "../../shared/mintbot";
import {MIBO_COMPANION_OPEN, MIBO_COMPANION_PADDING, type MiBoDesktopCompanionPreferences} from "../../shared/mibo-desktop-companion";
import {isMiBoRenderer} from "./mibo-desktop-settings";
import {isMiBoWorkspace} from "./mibo-workspace";
import {t} from "./ui-language";
import {showWindowsCompanionMenu} from "./mibo-companion-menu";
import {CompanionBubble} from "./mibo-companion-bubble";
import type {CompanionResult} from "./mibo-companion-results";

const changes = z.object({
  enabled:z.boolean(),resultBubbles:z.boolean(),previewResults:z.boolean(),alwaysOnTop:z.boolean(),style:z.enum(MINTBOT_STYLES),size:z.number().int().min(64).max(160),
}).partial().strict();
const persisted = changes.extend({position:z.object({x:z.number().int(),y:z.number().int()}).optional()});
const defaults:MiBoDesktopCompanionPreferences = {enabled:false,alwaysOnTop:false,style:DEFAULT_MINTBOT_STYLE,size:96};
const getChannel="mintbot:desktop-companion-get", setChannel="mintbot:desktop-companion-set";

export function parseDesktopCompanion(value:unknown):MiBoDesktopCompanionPreferences {
  const parsed=persisted.safeParse(value);
  return parsed.success ? {...defaults,...parsed.data} : {...defaults};
}

/** Fit within the chosen display work area, even after a monitor is detached. */
export function companionBounds(work:Rectangle,size:number,position?:MiBoDesktopCompanionPreferences["position"]):Rectangle {
  const width=size+MIBO_COMPANION_PADDING.inline,height=size+MIBO_COMPANION_PADDING.block;
  return {width,height,
    x:Math.round(Math.max(work.x,Math.min(work.x+work.width-width,position?.x??work.x+work.width-width-24))),
    y:Math.round(Math.max(work.y,Math.min(work.y+work.height-height,position?.y??work.y+work.height-height-32)))};
}

interface Options {
  renderer:string;
  onWatchingChanged?:()=>void;
  appearanceStyle?:()=>MiBoDesktopCompanionPreferences["style"]|undefined;
  actorSnapshot?:()=>Promise<MintBotCompanionState>|undefined;
  enabled:()=>boolean;
  read:()=>unknown;
  save:(preferences:MiBoDesktopCompanionPreferences)=>void;
  open:()=>Promise<void>;
}

export class MiBoDesktopCompanion {
  private readonly viewing=new WeakSet<Electron.WebContents>();
  private readonly bubble:CompanionBubble;
  get watching(){return !this.quitting&&!!this.window&&!this.window.isDestroyed()&&this.current.enabled&&this.options.enabled();}
  get resultsEnabled(){return this.watching&&this.current.resultBubbles===true;}
  get acceptsActorState(){return this.watching && (this.options.appearanceStyle?.()??this.current.style)===MINTBOT_NAP_STYLE;}
  receiveActorState(state:MintBotCompanionState){
    const win=this.window;
    if(this.acceptsActorState && win && !win.webContents.isDestroyed() && win.webContents.getURL()===this.url)
      win.webContents.send("mintbot:desktop-actor-changed",state);
  }
  receive(result:CompanionResult){this.bubble.receive(result);}
  clearResult(){this.bubble.clear();}
  private reading=()=>{
    const focused=BrowserWindow.getFocusedWindow();
    return !!focused&&!focused.isDestroyed()&&this.viewing.has(focused.webContents);
  };
  private current:MiBoDesktopCompanionPreferences;
  private window:BrowserWindow|undefined;
  private url:string|undefined;
  private quitting=false;
  private opening=false;
  private dragOffset?:{x:number;y:number};
  private moveTimer:ReturnType<typeof setTimeout>|undefined;

  constructor(private readonly options:Options) {
    this.current=parseDesktopCompanion(options.read());
    this.bubble=new CompanionBubble({renderer:options.renderer,anchor:()=>this.window,enabled:()=>this.resultsEnabled,
      onTop:()=>this.current.alwaysOnTop,preview:()=>this.current.previewResults!==false,viewing:this.reading});
    ipcMain.handle("mintbot:desktop-companion-visible",(event,value:unknown)=>{
      this.assertWorkspace(event);
      if(value===true){
        this.viewing.add(event.sender);
        if(this.reading())this.clearResult();
      }else if(value===false)this.viewing.delete(event.sender);
    });
    ipcMain.handle("mintbot:desktop-actor-drag",(event,phase:unknown)=>{
      const win=this.window;
      if(!this.watching||!win?.isVisible()||event.sender!==win.webContents||!event.senderFrame||
        event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==this.url)return false;
      if(phase==="cancel"){this.dragOffset=undefined;return true;}
      const bounds=win.getBounds(),point=screen.getCursorScreenPoint();
      if(phase==="begin"){
        const x=point.x-bounds.x,y=point.y-bounds.y;
        const insetX=MIBO_COMPANION_PADDING.inline/2,insetY=MIBO_COMPANION_PADDING.block/2;
        if(x<insetX||x>=bounds.width-insetX||y<insetY||y>=bounds.height-insetY)return false;
        this.dragOffset={x,y};return true;
      }
      if(!this.dragOffset||(phase!=="move"&&phase!=="end"))return false;
      const work=screen.getDisplayNearestPoint(point).workArea;
      const next=companionBounds(work,this.current.size,{x:point.x-this.dragOffset.x,y:point.y-this.dragOffset.y});
      if(phase==="end")this.dragOffset=undefined;
      if(next.x!==bounds.x||next.y!==bounds.y)win.setPosition(next.x,next.y,false);
      return true;
    });
    ipcMain.handle("mintbot:desktop-actor-state",event=>{
      if(!this.acceptsActorState || event.sender!==this.window?.webContents || !event.senderFrame ||
        event.senderFrame!==event.sender.mainFrame || event.senderFrame.url!==this.url)throw new Error("Inactive MiBo character");
      return this.options.actorSnapshot?.() ?? {generation:"",phase:"idle"};
    });
    ipcMain.handle(getChannel,event=>{this.assertWorkspace(event);return this.current;});
    ipcMain.handle(setChannel,(event,raw)=>{this.assertWorkspace(event);return this.update(changes.parse(raw));});
    screen.on("display-removed",this.fit);
    screen.on("display-metrics-changed",this.fit);
  }

  private assertWorkspace(event:Electron.IpcMainInvokeEvent) {
    if(!isMiBoWorkspace(event.sender)||!isMiBoRenderer(event,this.options.renderer)) throw new Error("请通过 EasyMint 操作桌面挂件。");
  }

  private update(patch:Partial<MiBoDesktopCompanionPreferences>) {
    if(this.quitting)return this.current;
    const next={...this.current,...patch};
    this.options.save(next);
    const bubbleToggle=next.resultBubbles!==this.current.resultBubbles;
    if(bubbleToggle||next.previewResults!==this.current.previewResults)this.clearResult();
    this.current=next;
    this.refresh();
    if(bubbleToggle)this.options.onWatchingChanged?.();
    for(const win of BrowserWindow.getAllWindows()){
      if(!win.isDestroyed()&&!win.webContents.isDestroyed()&&isMiBoWorkspace(win.webContents)){
        win.webContents.send("mintbot:desktop-companion-changed",next);
      }
    }
    return next;
  }

  private cancelMove() {
    if(this.moveTimer)clearTimeout(this.moveTimer);
    this.moveTimer=undefined;
  }

  private fit=()=> {
    const saved=this.current.position;
    const area=saved?screen.getDisplayNearestPoint(saved).workArea:screen.getPrimaryDisplay().workArea;
    this.window?.setBounds(companionBounds(area,this.current.size,saved));
    this.bubble.fit();
  };

  private open=()=> {
    this.clearResult();
    if(this.opening||this.quitting||!this.options.enabled())return;
    this.opening=true;
    void this.options.open().catch(error=>console.error("[mibo-companion] Failed to open workspace:",error))
      .finally(()=>{this.opening=false;});
  };

  private fromMenu(patch:Partial<MiBoDesktopCompanionPreferences>) {
    try {this.update(patch);}catch(error){console.warn("[mibo-companion] Failed to save:",error);}
  }

  refresh():void {
    if(this.quitting||!this.current.enabled||!this.options.enabled()){
      this.cancelMove();this.clearResult();
      this.window?.destroy();
      return;
    }
    const page=new URL("mibo-companion.html",this.options.renderer);
    page.searchParams.set("style",this.options.appearanceStyle?.()??this.current.style);
    page.searchParams.set("size",String(this.current.size));
    page.searchParams.set("open",t("mintbot.companion.open"));
    const url=page.href;
    let win=this.window;
    if(!win){
      const saved=this.current.position;
      const area=saved?screen.getDisplayNearestPoint(saved).workArea:screen.getPrimaryDisplay().workArea;
      win=new BrowserWindow({...companionBounds(area,this.current.size,saved),show:false,
        frame:false,transparent:true,skipTaskbar:true,resizable:false,fullscreenable:false,minimizable:false,maximizable:false,
        hasShadow:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:"mibo-desktop-companion",
          preload:path.join(__dirname,"../../preload/dist/companion-actor.cjs")}});
      const owned=win;
      this.window=win;
      this.options.onWatchingChanged?.();
      win.webContents.session.setPermissionRequestHandler((_contents,_permission,respond)=>respond(false));
      win.webContents.session.setPermissionCheckHandler(()=>false);
      win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
      win.webContents.on("will-navigate",event=>{
        event.preventDefault();
        if(this.window===owned&&owned.webContents.getURL()===this.url&&event.url===MIBO_COMPANION_OPEN)this.open();
      });
      win.webContents.on("will-attach-webview",event=>event.preventDefault());
      let closeMenu:(()=>void)|undefined;
      owned.once("closed",()=>closeMenu?.());
      win.webContents.on("context-menu",()=>{
        if(this.window!==owned||this.quitting)return;
        if(process.platform==="win32"){
          closeMenu?.();
          closeMenu=showWindowsCompanionMenu(owned,this.options.renderer,this.current.alwaysOnTop,action=>{
            if(this.window!==owned||this.quitting||owned.isDestroyed())return;
            if(action==="open")this.open();
            else if(action==="toggle")this.fromMenu({alwaysOnTop:!this.current.alwaysOnTop});
            else this.fromMenu({enabled:false});
          });
          return;
        }
        Menu.buildFromTemplate([
          {label:t("mintbot.companion.open"),click:this.open},
          {label:t("mintbot.companion.onTop"),type:"checkbox",checked:this.current.alwaysOnTop,
            click:item=>this.fromMenu({alwaysOnTop:item.checked})},
          {type:"separator"},
          {label:t("mintbot.companion.hide"),click:()=>this.fromMenu({enabled:false})},
        ]).popup({window:owned});
      });
      win.on("move",()=>{
        this.bubble.fit();
        this.cancelMove();
        if(this.quitting||this.window!==owned)return;
        this.moveTimer=setTimeout(()=>{
          this.moveTimer=undefined;
          if(this.window!==owned||owned.isDestroyed()||this.quitting)return;
          const {x,y}=owned.getBounds();
          if(x===this.current.position?.x&&y===this.current.position?.y)return;
          const next={...this.current,position:{x,y}};
          try {this.options.save(next);this.current=next;}
          catch(error){console.warn("[mibo-companion] Failed to save position:",error);}
        },250);
      });
      win.on("blur",()=>{if(this.window===owned)this.dragOffset=undefined;});
      win.on("close",event=>{
        if(this.quitting)return;
        event.preventDefault();
        this.fromMenu({enabled:false});
      });
      win.on("closed",()=>{
        if(this.window===owned){this.cancelMove();this.dragOffset=undefined;this.window=undefined;this.url=undefined;this.clearResult();this.options.onWatchingChanged?.();}
      });
    }
    this.bubble.onTop();
    win.setAlwaysOnTop(this.current.alwaysOnTop,"floating");
    if(this.url!==url){
      this.dragOffset=undefined;
      this.fit();
      this.url=url;
      const loaded=win;
      void win.loadURL(url).then(()=>{
        if(!this.quitting&&this.window===loaded&&this.url===url&&!loaded.isDestroyed()&&!loaded.isVisible())loaded.showInactive();
      }).catch(error=>{
        if(this.window===loaded&&this.url===url&&!loaded.isDestroyed()){
          console.warn("[mibo-companion] Failed to load:",error);
          try{this.update({enabled:false});}catch{loaded.destroy();}
        }
      });
    }
  }

  beginQuit():void {this.quitting=true;this.dragOffset=undefined;this.cancelMove();this.clearResult();}
  dispose():void {
    this.beginQuit();
    screen.off("display-removed",this.fit);
    screen.off("display-metrics-changed",this.fit);
    this.bubble.dispose();ipcMain.removeHandler("mintbot:desktop-companion-visible");
    ipcMain.removeHandler("mintbot:desktop-actor-state");
    ipcMain.removeHandler("mintbot:desktop-actor-drag");
    ipcMain.removeHandler(getChannel);ipcMain.removeHandler(setChannel);
    this.window?.destroy();
  }
}
