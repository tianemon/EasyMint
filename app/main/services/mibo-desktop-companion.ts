import {gripSamples,type Point,type ThrowSignal,type ThrowStatus} from "../../shared/mibo-file-throw";
import {throwCard} from "./mibo-file-throw";
import {overlayFlight} from "./mibo-pet-flight";
import {screenPetCue,showScreenPetEffect} from "./mibo-screen-overlay";
import {randomUUID} from "node:crypto";
import {desktopPetAccents,petAvatar,petParts,petPersonas,localPet,type PetTicket,type PetTouch,type PetReply,type PetAction} from "../../shared/mibo-pet";
import {cleanPerformance,petTicket,petPerformance} from "./mibo-pet";
import {readFile} from "node:fs/promises";
import {BrowserWindow, ipcMain, screen, type Rectangle} from "electron";
import {z} from "zod";
import path from "node:path";
import {DEFAULT_MINTBOT_STYLE, MINTBOT_STYLES,type MintBotCompanionState} from "../../shared/mintbot";
import {MIBO_COMPANION_OPEN, MIBO_COMPANION_PADDING, type MiBoDesktopCompanionPreferences} from "../../shared/mibo-desktop-companion";
import {isMiBoRenderer} from "./mibo-desktop-settings";
import {isMiBoWorkspace} from "./mibo-workspace";
import {t} from "./ui-language";
import {showCompanionMenu,showCompanionWheel,showCompanionDragWheel,wheelPerformance,type WheelChoice} from "./mibo-companion-menu";
import {CompanionBubble} from "./mibo-companion-bubble";
import type {CompanionResult} from "./mibo-companion-results";

const changes = z.object({
  petModel:z.boolean(),
  enabled:z.boolean(),resultBubbles:z.boolean(),previewResults:z.boolean(),alwaysOnTop:z.boolean(),style:z.enum(MINTBOT_STYLES),size:z.number().int().min(64).max(160),
}).partial().strict();
const persisted = changes.extend({petPersona:z.enum(petPersonas).optional(),pet3d:z.boolean().optional(),position:z.object({x:z.number().int(),y:z.number().int()}).optional()});
const defaults:MiBoDesktopCompanionPreferences = {enabled:false,pet3d:true,alwaysOnTop:false,style:DEFAULT_MINTBOT_STYLE,size:96};
const getChannel="mintbot:desktop-companion-get", setChannel="mintbot:desktop-companion-set";

export function parseDesktopCompanion(value:unknown):MiBoDesktopCompanionPreferences {
  const parsed=persisted.safeParse(value);
  // Migrate legacy flat pets on read without changing desktop or model-call consent.
  return parsed.success ? {...defaults,...parsed.data,pet3d:true} : {...defaults};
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
  demoThrow?:boolean;
  demoHint?:string;
  throwCard?:(signal:ThrowSignal)=>Promise<ThrowStatus>|undefined;
  directPet?:(touch:PetTouch)=>Promise<unknown>|undefined;
  enabled:()=>boolean;
  read:()=>unknown;
  save:(preferences:MiBoDesktopCompanionPreferences)=>void;
  open:()=>Promise<void>;
}

export class MiBoDesktopCompanion {
  private readonly viewing=new WeakSet<Electron.WebContents>();
  private readonly actors=new WeakSet<Electron.WebContents>();
  private readonly bubble:CompanionBubble;
  get watching(){return !this.quitting&&!!this.window&&!this.window.isDestroyed()&&this.current.enabled&&this.options.enabled();}
  get resultsEnabled(){return this.watching&&this.current.resultBubbles===true;}
  get acceptsActorState(){return this.watching;}
  receiveActorState(state:MintBotCompanionState){
    const win=this.window;
    if(this.acceptsActorState && win && !win.webContents.isDestroyed() && win.webContents.getURL()===this.url)
      win.webContents.send("mintbot:desktop-actor-changed",state);
  }
  receive(result:CompanionResult){this.bubble.receive(result);}
  clearResult(){this.bubble.clear();}
  private anchors?:Point[];
  private wheelHead?:Point;
  private flight?:ReturnType<typeof overlayFlight>;
  private screenEffect?:ReturnType<typeof showScreenPetEffect>;
  private relaying=false;
  private nextThrow=0;
  private demoShown=false;
  private playThrow(origin:Point,fixture=false){
    if(!this.activePet||this.dragOffset||!this.petReady||!this.anchors||this.flight)return;
    this.ticket=undefined;this.petEpoch++;this.screenEffect?.();
    try{
      const flight=overlayFlight(this.options.renderer,this.window!,origin,this.anchors,fixture?t("mintbot.throw.fixture"):undefined);
      if(!flight)return;
      this.flight=flight;
      return flight.finished.finally(()=>{if(this.flight===flight)this.flight=undefined;});
    }catch{return;}
  }
  private demo(){
    if(!this.activePet||!this.options.demoThrow)return;
    const bounds=screen.getDisplayMatching(this.window!.getBounds()).workArea;
    void this.playThrow({x:bounds.x+bounds.width*.23,y:bounds.y+bounds.height*.46},true);
  }
  private get avatar(){return petAvatar(this.options.appearanceStyle?.()??this.current.style);}
  private ticket?:PetTicket & {until:number;avatar:string};
  private petReady=false;
  private petEpoch=0;
  private voiceEpoch=0;
  private pendingPet=false;
  private nextPet=0;
  private previousAction?:PetAction;
  private petTouches:Partial<Record<PetTouch["part"],number>>={};
  private get renderedSize(){return Math.max(160,Math.round(this.current.size*1.8));}
  private get activePet(){
    const win=this.window;
    return this.watching&&!!win?.isVisible()&&!win.webContents.isDestroyed()&&win.webContents.getURL()===this.url;
  }
  private resetPet(){
    this.wheelTracking=false;
    this.dragWheel?.close();
    this.flight?.cancel();this.screenEffect?.();this.anchors=undefined;this.wheelHead=undefined;
    this.voiceEpoch++;this.petEpoch++;this.petReady=false;this.ticket=undefined;this.petTouches={};this.previousAction=undefined;
    if(this.window&&!this.window.isDestroyed())this.window.setIgnoreMouseEvents(false);
  }
  /** Binding does not consume an existing chat ticket. A new contact, throw,
   * drag or stage reset wins over an in-flight voice gesture. */
  bindVoicePet():import("./mibo-live-pet-stage").VoiceStage|undefined {
    if(!this.current.petModel||!this.activePet||!this.petReady)return;
    const id=this.voiceEpoch,avatar=this.avatar;
    const valid=()=>id===this.voiceEpoch&&avatar===this.avatar
      &&this.current.petModel&&this.activePet&&this.petReady&&!this.dragOffset&&!this.flight&&!this.pendingPet;
    return {avatar,persona:desktopPetAccents[avatar],reserve:()=>{
      if(!valid())return;
      const epoch=this.petEpoch;
      return performance=>{
        if(epoch!==this.petEpoch||!valid())return false;
        const ticket=this.issuePetTicket();
        return !!ticket&&this.performPet({ticket:{...ticket,protocol:2},performance});
      };
    }};
  }
  issuePetTicket():PetTicket|undefined{
    if(this.flight||this.dragOffset||!this.activePet||!this.petReady||!this.current.petModel)return;
    this.petEpoch++;
    const ticket={id:randomUUID(),persona:desktopPetAccents[this.avatar]};
    this.ticket={...ticket,avatar:this.avatar,until:Date.now()+90_000};
    return ticket;
  }
  private visiblePlan(raw:unknown){
    const plan=cleanPerformance(raw);
    return this.current.previewResults===false?{steps:plan.steps}:plan;
  }
  performPet(payload:unknown):boolean {
    const parsed=z.object({ticket:petTicket,performance:petPerformance}).strict().safeParse(payload);
    if(!parsed.success||!this.activePet||!this.petReady||!this.current.petModel||!this.ticket||
       this.flight||this.dragOffset||this.ticket.avatar!==this.avatar||this.ticket.until<=Date.now()||this.ticket.id!==parsed.data.ticket.id||this.ticket.persona!==parsed.data.ticket.persona)return false;
    this.ticket=undefined;
    this.petEpoch++;
    this.window!.webContents.send("mintbot:pet-performance",this.visiblePlan(parsed.data.performance));
    return true;
  }
  private async touch(part:PetTouch["part"]):Promise<PetReply|null>{
    this.ticket=undefined;
    const epoch=++this.petEpoch;
    const avatar=this.avatar;
    const touch:PetTouch={part,persona:desktopPetAccents[avatar],previous:this.previousAction,
      locale:t("mintbot.pet.locale")==="en"?"en":"zh"};
    const i=this.petTouches[part]??0;
    this.petTouches[part]=i+1;
    const local=localPet(touch,i,avatar);
    const current=()=>this.activePet&&this.petReady&&!this.flight&&!this.dragOffset&&avatar===this.avatar&&epoch===this.petEpoch;
    if(this.current.petModel&&!this.pendingPet&&Date.now()>=this.nextPet&&this.options.directPet){
      this.pendingPet=true;
      this.nextPet=Date.now()+2_500;
      try{
        const plan=this.visiblePlan(await this.options.directPet(touch));
        if(!current())return null;
        this.previousAction=plan.steps[0]?.action;
        return {source:"model",performance:plan};
      }catch{/* Older or unavailable hosts keep local interactions usable. */}
      finally{this.pendingPet=false;}
    }
    if(!current())return null;
    this.previousAction=local.steps[0]?.action;
    return {source:this.current.petModel?"fallback":"local",performance:this.visiblePlan(local)};
  }
  private reading=()=>{
    const focused=BrowserWindow.getFocusedWindow();
    return !!focused&&!focused.isDestroyed()&&this.viewing.has(focused.webContents);
  };
  private current:MiBoDesktopCompanionPreferences;
  private window:BrowserWindow|undefined;
  private url:string|undefined;
  private navigationEpoch=0;
  private quitting=false;
  private opening=false;
  private dragOffset?:{x:number;y:number};
  private wheelTracking=false;
  private dragWheel?:ReturnType<typeof showCompanionDragWheel>;
  private playWheel(win:BrowserWindow,action:WheelChoice){
    if(this.window!==win||this.quitting||win.isDestroyed()||!this.activePet||!this.petReady||this.flight||this.dragOffset)return;
    this.petEpoch++;this.ticket=undefined;
    win.webContents.send("mintbot:pet-performance",this.visiblePlan(wheelPerformance(action,this.avatar,desktopPetAccents[this.avatar])));
  }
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
    ipcMain.handle("mintbot:pet-throw-card",async(event,raw:unknown,point:unknown,reduce:unknown):Promise<ThrowStatus>=>{
      this.assertWorkspace(event);
      const source=BrowserWindow.fromWebContents(event.sender);
      if(!source?.isFocused()||!source.isVisible()||!this.watching||!this.options.throwCard)
        return "unavailable";
      if(this.relaying||Date.now()<this.nextThrow)return "busy";
      const card=throwCard.parse(raw);
      const {x,y}=z.object({x:z.number().nonnegative(),y:z.number().nonnegative()}).strict().parse(point);
      const content=source.getContentBounds(),zoom=event.sender.getZoomFactor();
      if(x*zoom>=content.width||y*zoom>=content.height)return "unavailable";
      const origin={x:content.x+x*zoom,y:content.y+y*zoom};
      this.relaying=true;this.nextThrow=Date.now()+2100;
      try{
        // Rendering is optional: a missing GL context, an interrupted gesture or reduced motion
        // never changes, deletes or re-sends the original attachment.
        const signal=this.options.throwCard({id:randomUUID(),...card});
        const visual=reduce===false?this.playThrow(origin):undefined;
        const [result]=await Promise.all([signal,visual]);
        return result??"unavailable";
      }catch{return "unavailable";}
      finally{this.relaying=false;}
    });
    const fromPet=(event:Electron.IpcMainInvokeEvent)=>this.watching&&event.sender===this.window?.webContents&&
      !!event.senderFrame&&event.senderFrame===event.sender.mainFrame&&event.senderFrame.url===this.url;
    // The actor can only request its current costume. The main UI may preview a
    // validated style before saving. Neither accepts renderer paths or file URLs.
    const readAvatar=async (style:string)=>{
      const root=this.options.renderer.startsWith("file:")?"../../renderer/dist":"../../../assets";
      const bytes=await readFile(path.join(__dirname,root,"mibo-pet",petAvatar(style)+".glb"));
      return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
    };
    ipcMain.handle("mintbot:pet-asset",async event=>{
      if(!this.actors.has(event.sender))throw new Error("Inactive MiBo character");
      // A closing or superseded actor may have queued an IPC before its page was replaced.
      // It gets no bytes; only the current top frame is permitted to read the current asset.
      if(!fromPet(event))return null;
      const active=this.url!, epoch=this.navigationEpoch;
      const current=()=>this.navigationEpoch===epoch&&this.url===active&&fromPet(event);
      try {
        const bytes=await readAvatar(new URL(active).searchParams.get("style")??DEFAULT_MINTBOT_STYLE);
        return current()?bytes:null;
      }catch(error){
        if(current())throw error;
        return null;
      }
    });
    ipcMain.handle("mintbot:pet-preview",async (event,style:unknown)=>{
      if(!isMiBoRenderer(event,this.options.renderer))throw new Error("Inactive MiBo preview");
      return readAvatar(z.enum(MINTBOT_STYLES).parse(style));
    });
    ipcMain.handle("mintbot:pet-ready",(event,value:unknown,anchors?:unknown,head?:unknown)=>{
      if(!fromPet(event)||typeof value!=="boolean")return false;
      if(!value)this.resetPet();
      else {
        const ratio=z.number().min(0).max(1);
        this.anchors=z.array(z.object({x:ratio,y:ratio}).strict()).length(gripSamples).optional().parse(anchors);
        this.wheelHead=z.object({x:ratio,y:ratio}).strict().optional().parse(head);
        this.petReady=true;
        if(this.options.demoThrow&&!this.demoShown){
          this.demoShown=true;
          queueMicrotask(()=>this.demo());
        }
      }
      return true;
    });
    ipcMain.handle("mintbot:pet-screen-effect",(event,raw:unknown)=>{
      if(!this.activePet||!fromPet(event)||!this.petReady||this.dragOffset||this.flight)return false;
      if(raw===null){this.screenEffect?.();return true;}
      const cue=screenPetCue.safeParse(raw);
      if(!cue.success)return false;
      try{
        if(this.screenEffect?.enqueue(cue.data))return true;
        this.screenEffect?.();
        const effect:{cancel?:ReturnType<typeof showScreenPetEffect>}={};
        let closed=false;
        effect.cancel=showScreenPetEffect(this.options.renderer,this.window!,cue.data,()=>{
          closed=true;
          if(this.screenEffect===effect.cancel)this.screenEffect=undefined;
        });
        if(!closed)this.screenEffect=effect.cancel;
        return !closed;
      }catch{return false;}
    });
    ipcMain.handle("mintbot:pet-touch",(event,part:unknown)=>{
      if(!this.activePet||!fromPet(event)||!this.petReady||this.dragOffset)return null;
      if(this.flight)return null;
      if(this.options.demoThrow&&part==="body"){this.demo();return null;}
      return this.touch(z.enum(petParts).parse(part));
    });
    ipcMain.handle("mintbot:pet-pass-through",(event,value:unknown)=>{
      if(!fromPet(event)||!this.petReady||typeof value!=="boolean"||(value&&this.dragOffset))return false;
      this.window!.setIgnoreMouseEvents(value,value?{forward:true}:undefined);
      return true;
    });
    ipcMain.handle("mintbot:desktop-actor-drag",(event,phase:unknown)=>{
      const win=this.window;
      if(!this.watching||!win?.isVisible()||event.sender!==win.webContents||!event.senderFrame||
        event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==this.url)return false;
      if(phase==="wheel-cancel"){this.wheelTracking=false;this.dragWheel?.close();return true;}
      if(phase==="wheel-begin"){
        if(!this.wheelTracking)return false;
        this.wheelTracking=false;
        if(!this.activePet||!this.petReady||this.flight||this.dragOffset)return false;
        this.dragWheel=showCompanionDragWheel(win,this.options.renderer,
          action=>this.playWheel(win,action),()=>{this.dragWheel=undefined;},this.wheelHead);
        return true;
      }
      if(phase==="wheel-arm"){if(!this.dragWheel)return false;this.dragWheel.arm();return true;}
      if(phase==="cancel"){this.dragOffset=undefined;return true;}
      const bounds=win.getBounds(),point=screen.getCursorScreenPoint();
      if(phase==="begin"||phase==="wheel-track"){
        const x=point.x-bounds.x,y=point.y-bounds.y;
        const insetX=MIBO_COMPANION_PADDING.inline/2,insetY=MIBO_COMPANION_PADDING.block/2;
        if(x<insetX||x>=bounds.width-insetX||y<insetY||y>=bounds.height-insetY)return false;
        this.ticket=undefined;this.petEpoch++;this.screenEffect?.();
        this.dragWheel?.close();
        this.wheelTracking=false;
        if(phase==="wheel-track"){
          this.wheelTracking=!!(this.activePet&&this.petReady&&!this.flight&&!this.dragOffset);
          return this.wheelTracking;
        }
        this.dragOffset={x,y};return true;
      }
      if(!this.dragOffset||(phase!=="move"&&phase!=="end"))return false;
      const work=screen.getDisplayNearestPoint(point).workArea;
      const next=companionBounds(work,this.renderedSize,{x:point.x-this.dragOffset.x,y:point.y-this.dragOffset.y});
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
    const revokeModel=this.current.petModel&&!next.petModel;
    this.current=next;
    if(revokeModel){
      this.voiceEpoch++;
      // Revoke all model entry points before a later opt-in can accept an old result.
      // Keep the rig, native status transitions and any file relay mounted.
      this.ticket=undefined;
      this.petEpoch++;
      const actor=this.window?.webContents;
      if(actor&&!actor.isDestroyed()&&actor.getURL()===this.url&&this.petReady)actor.send("mintbot:pet-performance",null);
    }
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
    this.window?.setBounds(companionBounds(area,this.renderedSize,saved));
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
      this.resetPet();this.cancelMove();this.clearResult();
      this.window?.destroy();
      return;
    }
    const page=new URL("mibo-companion.html",this.options.renderer);
    page.searchParams.set("style",this.options.appearanceStyle?.()??this.current.style);
    page.searchParams.set("size",String(this.current.size));
    page.searchParams.set("pet","3d");
    page.searchParams.set("persona",desktopPetAccents[this.avatar]);
    page.searchParams.set("preview",this.current.previewResults===false?"0":"1");
    if(process.platform!=="darwin"&&process.platform!=="win32")page.searchParams.set("forward","0");
    page.searchParams.set("unavailable",t("mintbot.pet.unavailable"));
    page.searchParams.set("interact",this.options.demoHint??t("mintbot.pet.interact"));
    page.searchParams.set("open",t("mintbot.companion.open"));
    const url=page.href;
    let win=this.window;
    if(!win){
      const saved=this.current.position;
      const area=saved?screen.getDisplayNearestPoint(saved).workArea:screen.getPrimaryDisplay().workArea;
      win=new BrowserWindow({...companionBounds(area,this.renderedSize,saved),show:false,
        frame:false,transparent:true,skipTaskbar:true,resizable:false,fullscreenable:false,minimizable:false,maximizable:false,
        hasShadow:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:"mibo-desktop-companion",
          preload:path.join(__dirname,"../../preload/dist/companion-actor.cjs")}});
      const owned=win;
      this.window=win;
      this.actors.add(win.webContents);
      this.options.onWatchingChanged?.();
      win.webContents.session.setPermissionRequestHandler((_contents,_permission,respond)=>respond(false));
      win.webContents.session.setPermissionCheckHandler(()=>false);
      win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
      win.webContents.on("render-process-gone",()=>{
        if(this.window!==owned||this.quitting||owned.isDestroyed())return;
        this.resetPet();
        try{this.update({enabled:false});}catch{owned.destroy();}
      });
      win.webContents.on("will-navigate",event=>{
        event.preventDefault();
        if(this.window===owned&&owned.webContents.getURL()===this.url&&event.url===MIBO_COMPANION_OPEN)this.open();
      });
      win.webContents.on("will-attach-webview",event=>event.preventDefault());
      let closeMenu:(()=>void)|undefined;
      owned.once("closed",()=>closeMenu?.());
      win.webContents.on("context-menu",()=>{
        if(this.window!==owned||this.quitting||owned.isDestroyed())return;
        const model=this.current.petModel===true;
        const toggleModel=()=>{
          // Use the value shown to the user, even if Settings changed while the menu was open.
          if(this.window===owned&&!this.quitting&&!owned.isDestroyed())this.fromMenu({petModel:!model});
        };
        this.dragWheel?.close();
        const preview=(action:WheelChoice)=>this.playWheel(owned,action);
        closeMenu?.();
        const openWheel=()=>{
          if(this.window!==owned||this.quitting||owned.isDestroyed())return;
          closeMenu?.();
          closeMenu=showCompanionWheel(owned,this.options.renderer,preview,this.wheelHead);
        };
        closeMenu=showCompanionMenu(owned,this.options.renderer,this.current.alwaysOnTop,model,action=>{
          if(this.window!==owned||this.quitting||owned.isDestroyed())return;
          if(action==="open")this.open();
          else if(action==="model")toggleModel();
          else if(action==="toggle")this.fromMenu({alwaysOnTop:!this.current.alwaysOnTop});
          else if(action==="hide")this.fromMenu({enabled:false});
          else if(action==="wheel")openWheel();
        });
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
      win.webContents.on("before-input-event",(_event,input)=>{
        if(this.window===owned&&input.type==="keyDown"&&input.key==="Escape"){
          this.wheelTracking=false;
          this.dragWheel?.close();
        }
      });
      win.on("blur",()=>{if(this.window===owned){this.dragOffset=undefined;this.wheelTracking=false;this.dragWheel?.cancelUnarmed();}});
      win.on("close",event=>{
        if(this.quitting)return;
        event.preventDefault();
        this.fromMenu({enabled:false});
      });
      win.on("closed",()=>{
        if(this.window===owned){this.resetPet();this.cancelMove();this.dragOffset=undefined;this.window=undefined;this.url=undefined;this.clearResult();this.options.onWatchingChanged?.();}
      });
    }
    this.bubble.onTop();
    win.setAlwaysOnTop(this.current.alwaysOnTop,"floating");
    if(this.url!==url){
      this.resetPet();
      this.dragOffset=undefined;
      this.fit();
      this.url=url;
      const loaded=win,attempt=++this.navigationEpoch;
      const current=()=>!this.quitting&&this.window===loaded&&this.navigationEpoch===attempt&&
        this.url===url&&!loaded.isDestroyed();
      void win.loadURL(url).then(()=>{
        if(current()&&!loaded.isVisible())loaded.showInactive();
      }).catch(error=>{
        if(!current())return;
        // A failed load (including a dev-server reload) is not a preference
        // change. Drop the URL so the next normal refresh can try again.
        this.url=undefined;
        if(loaded.isVisible())loaded.hide();
        const aborted=error instanceof Error&&(("code" in error&&error.code==="ERR_ABORTED")||
          ("errno" in error&&error.errno===-3));
        if(!aborted)console.warn("[mibo-companion] Failed to load:",error);
      });
    }
  }

  beginQuit():void {this.dragWheel?.close();this.flight?.cancel();this.quitting=true;this.dragOffset=undefined;this.cancelMove();this.clearResult();}
  dispose():void {
    this.beginQuit();
    screen.off("display-removed",this.fit);
    screen.off("display-metrics-changed",this.fit);
    this.bubble.dispose();ipcMain.removeHandler("mintbot:desktop-companion-visible");
    ipcMain.removeHandler("mintbot:desktop-actor-state");
    ipcMain.removeHandler("mintbot:desktop-actor-drag");
    for(const key of ["asset","preview","ready","touch","pass-through","throw-card"])ipcMain.removeHandler("mintbot:pet-"+key);
    ipcMain.removeHandler(getChannel);ipcMain.removeHandler(setChannel);
    this.window?.destroy();
  }
}
