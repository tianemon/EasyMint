import { randomUUID } from "node:crypto";
import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, Tray, type MenuItemConstructorOptions, type Point, type NativeImage } from "electron";
import { z } from "zod";
import type { TrayCloseResponse } from "../../shared/window-tray";
import { mainUiI18n,t } from "./ui-language";
import { showDesktopTrayMenu } from "./windows-tray-menu";
import { getWindowProjectId } from "./window-manager";

interface TrayOptions {
  renderer:string;
  noticeDismissed:()=>boolean;
  rememberNotice:()=>Promise<void>;
  createWindow:()=>Promise<unknown>;
  projectNames:()=>ReadonlyMap<string,string>;
  appIconPath:()=>string;
}

type TrayMenuItem=Omit<MenuItemConstructorOptions,"click">&{click?:()=>void};

/** Only workspace windows attach here; previews and OAuth windows retain normal close behavior. */
export class DesktopTray {
  private tray:Tray|undefined;
  private windows=new Set<BrowserWindow>();
  private ready=new Set<BrowserWindow>();
  private pending=new Map<BrowserWindow,string>();
  private replying=new Set<BrowserWindow>();
  private quitting=false;
  private creating:Promise<unknown>|undefined;
  private closeDesktopMenu:(()=>void)|undefined;
  private readonly focusOrder=new Set<BrowserWindow>();
  private lastWindow:BrowserWindow|undefined;
  constructor(private options:TrayOptions) {
    ipcMain.handle("win:tray-ready",(event,value)=>{
      const window=BrowserWindow.fromWebContents(event.sender);
      if(!window || !this.windows.has(window))return;
      if(z.boolean().parse(value))this.ready.add(window);
      else {this.ready.delete(window);this.pending.delete(window);}
    });
    ipcMain.handle("win:tray-respond",(event,value)=>{
      const window=BrowserWindow.fromWebContents(event.sender);
      const input=z.object({id:z.string().uuid(),hide:z.boolean(),dontRemind:z.boolean(),quit:z.boolean().optional()}).strict()
        .refine(input=>!input.quit || !input.hide).parse(value);
      if(!window || !this.windows.has(window))throw new Error("Window is not managed by EasyMint");
      return this.respond(window,input);
    });
    mainUiI18n.on("languageChanged",this.refreshMenu);
    this.ensureTray();
  }
  private trayImage(image: NativeImage): NativeImage {
    if(image.isEmpty())throw new Error("Tray icon is missing");
    return process.platform==="win32"?image:image.resize({width:process.platform==="darwin"?18:24,height:process.platform==="darwin"?18:24});
  }
  private icon() {
    return this.trayImage(nativeImage.createFromPath(this.options.appIconPath()));
  }
  setAppIcon(image:NativeImage):void {
    if(this.tray && !this.tray.isDestroyed())this.tray.setImage(this.trayImage(image));
  }
  private liveWindows():BrowserWindow[] {
    return [...this.windows].filter(window=>!window.isDestroyed());
  }
  private menuItems(windows:BrowserWindow[],native:boolean):TrayMenuItem[] {
    const items:TrayMenuItem[]=[];
    if(windows.length>1){
      const projects=this.options.projectNames();
      const entries=windows.map(window=>{
        const projectId=getWindowProjectId(window.id);
        const name=(projectId && projects.get(projectId)) || t("tray.workspace");
        return {window,name};
      });
      const totals=new Map<string,number>();
      for(const {name} of entries)totals.set(name,(totals.get(name) ?? 0)+1);
      const ordinals=new Map<string,number>();
      for(const {window,name} of entries){
        const ordinal=(ordinals.get(name) ?? 0)+1;
        ordinals.set(name,ordinal);
        const caption=totals.get(name)===1?name:t("tray.windowInstance",{name,number:ordinal});
        // Electron uses Windows-style mnemonic markers even for Cocoa menu labels.
        const label=native?caption.replaceAll("&","&&"):caption;
        items.push({label,click:()=>this.showWindow(window)});
      }
      if(native&&process.platform!=="win32")items.push({type:"separator"});
    }
    return [...items,
      {label:t(windows.length>1?"tray.showAll":"tray.show"),click:this.restoreWindows},
      ...(native&&process.platform!=="win32"?[{type:"separator" as const}]:[]),
      {label:t("tray.quit"),click:()=>{this.beginQuit();app.quit();}},
    ];
  }
  private restoreWindows=():void=>{
    void this.showWindows().catch(error=>console.error("[tray] Restore failed:",error));
  };
  private refreshMenu=():void=>{
    if(this.quitting || !this.tray || this.tray.isDestroyed())return;
    if(process.platform!=="linux")return;
    try {this.tray.setContextMenu(Menu.buildFromTemplate(this.menuItems(this.liveWindows(),true)));}
    catch(error){console.warn("[tray] Window menu update failed:",error);}
  };
  private clickWindowsTray=(position:Point):void=>{
    if(this.quitting || !this.tray || this.tray.isDestroyed())return;
    const windows=this.liveWindows();
    if(windows.length<2){this.restoreWindows();return;}
    this.openDesktopMenu(position);
  };
  private openDesktopMenu=(position:Point):void=>{
    const tray=this.tray;
    if(this.quitting || !tray || tray.isDestroyed())return;
    this.closeDesktopMenu?.();
    const fallback=()=>{
      if(this.quitting || tray.isDestroyed())return;
      try {tray.popUpContextMenu(Menu.buildFromTemplate(this.menuItems(this.liveWindows(),true)),position);}
      catch(error){console.warn("[tray] Window menu unavailable:",error);this.restoreWindows();}
    };
    try {
      const actions=this.menuItems(this.liveWindows(),false);
      this.closeDesktopMenu=showDesktopTrayMenu(this.options.renderer,position,actions.map(item=>item.label!),index=>actions[index]?.click?.(),fallback);
    } catch(error){console.warn("[tray] Custom menu unavailable:",error);fallback();}
  };
  private ensureTray():boolean {
    if(this.quitting)return false;
    if(this.tray && !this.tray.isDestroyed())return true;
    try {
      this.tray=new Tray(this.icon());
      this.tray.setToolTip("EasyMint");
      if(process.platform==="darwin"){
        const open=()=>this.openDesktopMenu(screen.getCursorScreenPoint());
        this.tray.on("click",open);
        this.tray.on("right-click",open);
      }else if(process.platform==="win32"){
        this.tray.on("click",(_event,_bounds,position)=>this.clickWindowsTray(position));
        this.tray.on("right-click",()=>this.openDesktopMenu(screen.getCursorScreenPoint()));
      }else{
        // Linux tray implementations expose shell-owned DBus menu items, not a
        // portable right-click or a reliable global pointer for a popup window.
        this.tray.setContextMenu(Menu.buildFromTemplate(this.menuItems(this.liveWindows(),true)));
        this.tray.on("click",this.restoreWindows);
      }
      return true;
    } catch(error){
      console.warn("[tray] Tray unavailable, keeping the taskbar entry:",error);
      if(this.tray && !this.tray.isDestroyed())this.tray.destroy();
      this.tray=undefined;return false;
    }
  }
  attach(window:BrowserWindow):void {
    if(this.windows.has(window))return;
    this.windows.add(window);
    window.on("focus",()=>{
      this.focusOrder.delete(window);
      this.focusOrder.add(window);
    });
    window.on("close",event=>{
      if(this.quitting)return;
      if((process.platform==="darwin" || process.platform==="win32") &&
        this.liveWindows().some(other=>other!==window && (other.isVisible() || other.isMinimized())))return;
      event.preventDefault();this.lastWindow=window;
      // Do not make an unreachable window if the tray or renderer could not start.
      if(!this.ensureTray()){window.minimize();return;}
      if(this.options.noticeDismissed()){window.hide();return;}
      if(!this.ready.has(window) || window.webContents.isDestroyed() || window.webContents.isCrashed()){window.minimize();return;}
      if(this.pending.has(window))return;
      const id=randomUUID();this.pending.set(window,id);window.webContents.send("win:tray-prompt",{id});
    });
    // A shutdown query may be cancelled by another app. Only the confirmed
    // session-end is terminal; Windows does not close these windows between them.
    // https://github.com/electron/electron/blob/v43.7.3/shell/browser/native_window_views_win.cc#L397-L427
    window.on("session-end",()=>this.beginQuit());
    window.on("closed",()=>{
      this.focusOrder.delete(window);
      this.windows.delete(window);this.ready.delete(window);this.pending.delete(window);this.replying.delete(window);
      if(this.lastWindow===window)this.lastWindow=undefined;
      this.refreshMenu();
    });
    window.webContents.on("did-navigate",this.refreshMenu);
    window.webContents.on("did-navigate-in-page",(_event,_url,isMainFrame)=>{
      if(isMainFrame)this.refreshMenu();
    });
    window.webContents.on("did-start-navigation",(_event,_url,isInPlace,isMainFrame)=>{if(isMainFrame && !isInPlace){this.ready.delete(window);this.pending.delete(window);}});
    window.webContents.on("render-process-gone",()=>{this.ready.delete(window);this.pending.delete(window);});
    this.refreshMenu();
  }
  private async respond(window:BrowserWindow,input:TrayCloseResponse):Promise<void> {
    if(this.quitting || window.isDestroyed() || this.pending.get(window)!==input.id)return;
    if(this.replying.has(window))throw new Error("Close response is already being saved");
    if(!input.hide&&!input.quit){this.pending.delete(window);return;}
    this.replying.add(window);
    try {
      if(input.dontRemind)await this.options.rememberNotice();
      if(this.quitting || window.isDestroyed() || this.pending.get(window)!==input.id)return;
      this.pending.delete(window);
      if(input.quit){this.beginQuit();app.quit();return;}
      if(this.ensureTray())window.hide();else window.minimize();
    } finally {this.replying.delete(window);}
  }
  private revealWindow(window:BrowserWindow):void {
    if(window.isMinimized())window.restore();
    window.show();
  }
  private showWindow(window:BrowserWindow):void {
    if(this.quitting || !this.windows.has(window) || window.isDestroyed())return;
    this.revealWindow(window);
    window.focus();
  }
  async activateWorkspace():Promise<void> {
    if(this.quitting)return;
    const windows=this.liveWindows();
    if(!windows.length)return this.showWindows();
    const recent=[...this.focusOrder].reverse().filter(window=>windows.includes(window));
    const ordered=[...new Set([...recent,...windows])];
    const target=ordered.find(window=>window.isVisible() && !window.isMinimized())
      ?? ordered.find(window=>window.isMinimized())
      ?? ordered[0]!;
    this.showWindow(target);
  }
  async showWindows():Promise<void> {
    if(this.quitting)return;
    const windows=this.liveWindows();
    if(!windows.length){
      if(this.creating)return this.creating.then(()=>undefined);
      const task=this.options.createWindow();this.creating=task;
      try {await task;}finally{if(this.creating===task)this.creating=undefined;}
      return;
    }
    for(const window of windows)this.revealWindow(window);
    (this.lastWindow && windows.includes(this.lastWindow)?this.lastWindow:windows[0])?.focus();
  }
  /** Last-window cleanup is no longer a request to quit when a restore entry survives. */
  canStayInBackground():boolean {
    return !this.quitting && (!!this.tray && !this.tray.isDestroyed() || process.platform==="darwin");
  }
  beginQuit():void {this.quitting=true;this.pending.clear();this.closeDesktopMenu?.();this.closeDesktopMenu=undefined;}
  dispose():void {
    this.beginQuit();
    if(this.tray && !this.tray.isDestroyed())this.tray.destroy();
    mainUiI18n.off("languageChanged",this.refreshMenu);
    ipcMain.removeHandler("win:tray-ready");ipcMain.removeHandler("win:tray-respond");
  }
}
