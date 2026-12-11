import {EventEmitter} from "node:events";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import type {WebContents} from "electron";
import {registerMiBoWorkspace} from "./mibo-workspace";
import {companionBounds,MiBoDesktopCompanion,parseDesktopCompanion} from "./mibo-desktop-companion";
import {MIBO_COMPANION_OPEN} from "../../shared/mibo-desktop-companion";

const mocks=vi.hoisted(()=>({
  handlers:new Map<string,(event:unknown,arg?:unknown)=>unknown>(),
  focused:undefined as FakeWindow|undefined, cursor:{x:0,y:0},
  windows:[] as FakeWindow[], work:{x:0,y:28,width:1280,height:720}, menu:[] as Array<{label:string;click:(item?:unknown)=>void}>,
}));
vi.mock("./mibo-bubble-windows-acrylic",()=>({clipWindowsAcrylic:()=>false}));
vi.mock("./mibo-windows-backdrop",()=>({createMiBoWindowsBackdrop:()=>undefined}));
vi.mock("./ui-language",()=>({t:(key:string)=>key}));
vi.mock("./mibo-desktop-settings",()=>({isMiBoRenderer:(event:{sender:{mainFrame:unknown};senderFrame:unknown})=>event.sender.mainFrame===event.senderFrame}));
vi.mock("electron",async()=>{
  const {EventEmitter}=await import("node:events");
  const display=()=>({workArea:mocks.work});
  return {
    BrowserWindow:Object.assign(function(opts:Record<string,unknown>){return new FakeWindow(opts);},{getAllWindows:()=>mocks.windows,getFocusedWindow:()=>mocks.focused}),
    ipcMain:{handle:(key:string,fn:(event:unknown,arg?:unknown)=>unknown)=>mocks.handlers.set(key,fn),removeHandler:(key:string)=>mocks.handlers.delete(key)},
    screen:Object.assign(new EventEmitter(),{getCursorScreenPoint:()=>mocks.cursor,getDisplayMatching:display,getPrimaryDisplay:display,getDisplayNearestPoint:display}),
    Menu:{buildFromTemplate:(menu:typeof mocks.menu)=>{mocks.menu=menu;return {popup:vi.fn()};}},
  };
});
class FakeWindow extends EventEmitter {
  url=""; destroyed=false;visible=false;
  bounds={x:0,y:0,width:96,height:96};
  webContents=Object.assign(new EventEmitter(),{
    session:{setPermissionRequestHandler:vi.fn(),setPermissionCheckHandler:vi.fn()},
    mainFrame:{url:""},getURL:()=>this.url,isDestroyed:()=>this.destroyed,setWindowOpenHandler:vi.fn(),send:vi.fn(),
  });
  constructor(public opts:Record<string,unknown>){super();mocks.windows.push(this);}
  isDestroyed=()=>this.destroyed;
  isVisible=()=>this.visible;
  setAlwaysOnTop=vi.fn();
  setBackgroundMaterial=vi.fn();
  setBounds=vi.fn((bounds:typeof this.bounds)=>{this.bounds=bounds;});
  setPosition=vi.fn((x:number,y:number)=>{this.bounds={...this.bounds,x,y};this.emit("move");});
  getBounds=()=>this.bounds;
  loadURL=vi.fn(async(url:string)=>{this.url=url;this.webContents.mainFrame.url=url;});
  showInactive=vi.fn(()=>{this.visible=true;});
  destroy=vi.fn(()=>{this.visible=false;this.destroyed=true;this.emit("closed");});
}
let instance:MiBoDesktopCompanion|undefined;
let available=true;
const save=vi.fn(), open=vi.fn(async()=>{});
function create(read?:unknown,appearanceStyle?:()=>import("../../shared/mintbot").MintBotStyle){
  instance=new MiBoDesktopCompanion({renderer:"http://localhost:5173",enabled:()=>available,read:()=>read,save,open,appearanceStyle});
  instance.refresh();return instance;
}
function trusted(){
  const sender={mainFrame:{}};
  registerMiBoWorkspace(sender as unknown as WebContents);
  return {sender,senderFrame:sender.mainFrame};
}
const set=(event:unknown,result:unknown)=>mocks.handlers.get("mintbot:desktop-companion-set")!(event,result);
beforeEach(()=>{mocks.focused=undefined;mocks.windows.length=0;mocks.handlers.clear();save.mockClear();open.mockClear();available=true;});
afterEach(()=>{instance?.dispose();instance=undefined;vi.useRealTimers();});

describe("desktop MiBo companion",()=>{
  it("displays the current host appearance without writing or moving local desktop preferences",()=>{
    let style:"maid"|"catgirl-nap"="maid";
    const service=create({enabled:true,style:"teacher",alwaysOnTop:true,size:104},()=>style);
    const win=mocks.windows[0];expect(win.url).toContain("style=maid");
    style="catgirl-nap";service.refresh();
    expect(mocks.windows).toHaveLength(1);expect(win.url).toContain("style=catgirl-nap");
    expect(win.url).toContain("size=104");expect(service.acceptsActorState).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });
  it("is opt-in and does not grant a renderer or iframe workspace permissions",()=>{
    create();
    expect(mocks.windows).toHaveLength(0);
    const event=trusted();
    expect(()=>set({...event,senderFrame:{}},{enabled:true})).toThrow();
    const external={mainFrame:{}};
    expect(()=>set({sender:external,senderFrame:external.mainFrame},{enabled:true})).toThrow();
    expect(()=>set(event,{position:{x:2,y:2}})).toThrow();
    set(event,{enabled:true,style:"catgirl"});
    expect(mocks.windows).toHaveLength(1);
    const win=mocks.windows[0];
    expect(win.opts).toMatchObject({skipTaskbar:true,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    expect(win.opts.webPreferences).toHaveProperty("preload",expect.stringMatching(/companion-actor\.cjs$/));
    expect(win.url).toContain("/mibo-companion.html?style=catgirl");
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(false,"floating");
  });
  it("permits only the active actor main frame to request abstract state, not a workspace, iframe or result view",async()=>{
    const service=create({enabled:true,style:"catgirl-nap"});
    const win=mocks.windows[0],sender=win.webContents;
    const read=mocks.handlers.get("mintbot:desktop-actor-state")!;
    expect(read({sender,senderFrame:sender.mainFrame})).toEqual({generation:"",phase:"idle"});
    expect(()=>read(trusted())).toThrow();expect(()=>read({sender,senderFrame:{url:win.url}})).toThrow();
    service.receiveActorState({generation:"g",phase:"working"});
    expect(sender.send).toHaveBeenCalledWith("mintbot:desktop-actor-changed",{generation:"g",phase:"working"});
    set(trusted(),{style:"maid"});expect(()=>read({sender,senderFrame:sender.mainFrame})).toThrow();
  });
  it("drags only the visible actor from its avatar body, clamps to screen, then persists where released",async()=>{
    vi.useFakeTimers();create({enabled:true});
    const win=mocks.windows[0],sender=win.webContents,own={sender,senderFrame:sender.mainFrame};
    const drag=mocks.handlers.get("mintbot:desktop-actor-drag")!;
    win.bounds={x:100,y:100,width:104,height:104};
    mocks.cursor={x:114,y:108};
    expect(drag(own,"begin")).toBe(false);
    await Promise.resolve();
    expect(drag(trusted(),"begin")).toBe(false);expect(drag({...own,senderFrame:{url:win.url}},"begin")).toBe(false);
    mocks.cursor.y=102;expect(drag(own,"begin")).toBe(false);
    mocks.cursor.y=108;expect(drag(own,"begin")).toBe(true);
    mocks.cursor={x:200,y:140};expect(drag(own,"move")).toBe(true);expect(win.setPosition).toHaveBeenLastCalledWith(186,132,false);
    mocks.cursor={x:-400,y:0};expect(drag(own,"end")).toBe(true);expect(win.setPosition).toHaveBeenLastCalledWith(0,28,false);
    expect(drag(own,"move")).toBe(false);vi.advanceTimersByTime(250);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({position:{x:0,y:28}}));
    mocks.cursor={x:14,y:36};expect(drag(own,"begin")).toBe(true);
    win.emit("blur");expect(drag(own,"move")).toBe(false);
    expect(drag(own,"begin")).toBe(true);expect(drag(own,"cancel")).toBe(true);expect(drag(own,"move")).toBe(false);
    expect(drag(own,{x:300,y:300})).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
  it("blocks navigation and routes the only recognized click to the existing workspace",async()=>{
    create({enabled:true,alwaysOnTop:true});
    const win=mocks.windows[0];
    await Promise.resolve();
    expect(win.showInactive).toHaveBeenCalledOnce();
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true,"floating");
    const preventDefault=vi.fn();
    win.webContents.emit("will-navigate",{preventDefault,url:"https://outside.invalid/"});
    expect(open).not.toHaveBeenCalled();
    win.webContents.emit("will-navigate",{preventDefault,url:MIBO_COMPANION_OPEN});
    win.webContents.emit("will-navigate",{preventDefault,url:MIBO_COMPANION_OPEN});
    expect(preventDefault).toHaveBeenCalledTimes(3);
    expect(open).toHaveBeenCalledOnce();
  });
  it("keeps one window, persists dragging and disables without quitting the app",async()=>{
    vi.useFakeTimers();
    const service=create({enabled:true});
    const win=mocks.windows[0];
    set(trusted(),{alwaysOnTop:true});
    expect(mocks.windows).toHaveLength(1);
    win.bounds={...win.bounds,x:52,y:73};
    win.emit("move");
    await vi.advanceTimersByTimeAsync(260);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({position:{x:52,y:73}}));
    win.emit("close",{preventDefault:vi.fn()});
    expect(win.isDestroyed()).toBe(true);
    service.refresh();
    expect(mocks.windows).toHaveLength(1);
  });
  it("does not reopen through an app quit or show when MiBo is disabled",()=>{
    const service=create({enabled:true});
    const win=mocks.windows[0];
    available=false;service.refresh();expect(win.isDestroyed()).toBe(true);
    available=true;service.refresh();expect(mocks.windows).toHaveLength(2);
    service.beginQuit();service.refresh();expect(mocks.windows[1].isDestroyed()).toBe(true);
    service.refresh();expect(mocks.windows).toHaveLength(2);
  });
  it("clamps a saved position after removing a display and ignores damaged values",()=>{
    expect(companionBounds({x:-800,y:22,width:800,height:600},96,{x:3900,y:1400}))
      .toEqual({x:-104,y:518,width:104,height:104});
    expect(parseDesktopCompanion({enabled:"bad",size:1000})).toMatchObject({enabled:false,size:96});
  });
});

describe("incoming desktop result",()=>{
  const invoke=(name:string,win:FakeWindow,arg?:unknown)=>mocks.handlers.get("mintbot:companion-result-"+name)!({sender:win.webContents,senderFrame:win.webContents.mainFrame},arg);
  it("exposes only the current result, no desktop body until opted in and never focuses on arrival",async()=>{
    const svc=create({enabled:true});const reply=vi.fn(async()=>{});
    svc.receive({text:"legacy install",reply});expect(mocks.windows).toHaveLength(1);
    set(trusted(),{resultBubbles:true,previewResults:false});
    svc.receive({text:"offline fixture",reply});await Promise.resolve();
    const [avatar,bubble]=mocks.windows;
    expect(bubble.opts.webPreferences).toMatchObject({contextIsolation:true,nodeIntegration:false,sandbox:true,preload:expect.stringMatching(/companion-result\.cjs$/)});
    expect(bubble.showInactive).not.toHaveBeenCalled();
    expect(bubble.opts.backgroundColor).toBe("#00000000");
    bubble.emit("ready-to-show");
    expect(bubble.showInactive).toHaveBeenCalledOnce();
    expect(()=>invoke("read",avatar)).toThrow();
    expect(()=>mocks.handlers.get("mintbot:companion-result-read")!({sender:bubble.webContents,senderFrame:{url:bubble.url}})).toThrow();
    expect(invoke("read",bubble)).not.toHaveProperty("body","offline fixture");
    expect(reply).not.toHaveBeenCalled();
    set(trusted(),{previewResults:true});expect(bubble.destroyed).toBe(true);
    svc.receive({text:"new preview",reply});const updated=mocks.windows.at(-1)!;
    expect(invoke("read",updated)).toHaveProperty("body","new preview");
    await expect(invoke("reply",bubble,"late")).rejects.toThrow();
  });
  it("does not overwrite a pending reply, retries with the same ID and submits only on demand",async()=>{
    const svc=create({enabled:true,resultBubbles:true});const reply=vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
    svc.receive({text:"first",reply});const win=mocks.windows[1];
    svc.receive({text:"next",reply:vi.fn()});
    expect(mocks.windows).toHaveLength(2);
    expect(await invoke("reply",win,{text:"no arbitrary payload"})).toBe(false);
    expect(await invoke("reply",win," ")).toBe(false);
    expect(await invoke("reply",win," yes ")).toBe(false);expect(win.destroyed).toBe(false);
    expect(await invoke("reply",win,"yes")).toBe(true);
    expect(reply.mock.calls[0]).toEqual(reply.mock.calls[1]);
    expect(win.destroyed).toBe(true);expect(mocks.windows).toHaveLength(3);
  });
  it("suppresses notices in a focused MiBo view, and expires them on disconnect",()=>{
    const svc=create({enabled:true,resultBubbles:true});const focused=new FakeWindow({});
    mocks.focused=focused;registerMiBoWorkspace(focused.webContents as unknown as WebContents);
    const ev={sender:focused.webContents,senderFrame:focused.webContents.mainFrame};
    mocks.handlers.get("mintbot:desktop-companion-visible")!(ev,true);
    svc.receive({text:"read in chat",reply:vi.fn()});expect(mocks.windows).toHaveLength(2);
    mocks.handlers.get("mintbot:desktop-companion-visible")!(ev,false);
    svc.receive({text:"unseen",reply:vi.fn()});const win=mocks.windows[2];
    svc.clearResult();expect(win.destroyed).toBe(true);
    expect(()=>invoke("read",win)).toThrow();
  });
});
