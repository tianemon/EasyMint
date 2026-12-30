import {randomUUID} from "node:crypto";
import {EventEmitter} from "node:events";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import type {WebContents} from "electron";
import {registerMiBoWorkspace} from "./mibo-workspace";
import {companionBounds,MiBoDesktopCompanion,parseDesktopCompanion} from "./mibo-desktop-companion";
import {MIBO_COMPANION_OPEN} from "../../shared/mibo-desktop-companion";

const mocks=vi.hoisted(()=>({
  handlers:new Map<string,(event:unknown,arg?:unknown)=>unknown>(),
  focused:undefined as FakeWindow|undefined, cursor:{x:0,y:0},
  windows:[] as FakeWindow[], work:{x:0,y:28,width:1280,height:720},
}));
vi.mock("./mibo-bubble-windows-acrylic",()=>({clipWindowsAcrylic:()=>false}));
vi.mock("./mibo-windows-backdrop",()=>({createMiBoWindowsBackdrop:()=>undefined}));
vi.mock("./ui-language",()=>({t:(key:string)=>key}));
vi.mock("./mibo-desktop-settings",()=>({isMiBoRenderer:(event:{sender:{mainFrame:unknown};senderFrame:unknown})=>event.sender.mainFrame===event.senderFrame}));
vi.mock("electron",async()=>{
  const {EventEmitter}=await import("node:events");
  const display=()=>({workArea:mocks.work,bounds:mocks.work});
  return {
    BrowserWindow:Object.assign(function(opts:Record<string,unknown>){return new FakeWindow(opts);},{getAllWindows:()=>mocks.windows,getFocusedWindow:()=>mocks.focused,fromWebContents:(sender:unknown)=>mocks.windows.find(w=>w.webContents===sender)}),
    ipcMain:{handle:(key:string,fn:(event:unknown,arg?:unknown)=>unknown)=>mocks.handlers.set(key,fn),removeHandler:(key:string)=>mocks.handlers.delete(key)},
    screen:Object.assign(new EventEmitter(),{getCursorScreenPoint:()=>mocks.cursor,getDisplayMatching:display,getPrimaryDisplay:display,getDisplayNearestPoint:display}),
  };
});
class FakeWindow extends EventEmitter {
  url=""; destroyed=false;visible=false;
  bounds={x:0,y:0,width:96,height:96};
  webContents=Object.assign(new EventEmitter(),{
    session:{setPermissionRequestHandler:vi.fn(),setPermissionCheckHandler:vi.fn()},
    getZoomFactor:()=>1.25,mainFrame:{url:""},getURL:()=>this.url,isDestroyed:()=>this.destroyed,setWindowOpenHandler:vi.fn(),send:vi.fn(),
  });
  constructor(public opts:Record<string,unknown>){super();mocks.windows.push(this);}
  isDestroyed=()=>this.destroyed;
  isVisible=()=>this.visible;
  isFocused=()=>mocks.focused===this;
  getContentBounds=()=>this.bounds;
  setAlwaysOnTop=vi.fn();
  setIgnoreMouseEvents=vi.fn();
  setBackgroundMaterial=vi.fn();
  setBounds=vi.fn((bounds:typeof this.bounds)=>{this.bounds=bounds;});
  setPosition=vi.fn((x:number,y:number)=>{this.bounds={...this.bounds,x,y};this.emit("move");});
  getBounds=()=>this.bounds;
  loadURL=vi.fn(async(url:string)=>{this.url=url;this.webContents.mainFrame.url=url;});
  moveTop=vi.fn();
  show=vi.fn(()=>{this.visible=true;});
  hide=vi.fn(()=>{this.visible=false;});
  showInactive=vi.fn(()=>{this.visible=true;});
  destroy=vi.fn(()=>{this.visible=false;this.destroyed=true;this.emit("closed");});
}
const navigate=(menu:FakeWindow,path:string,isMainFrame=true)=>menu.webContents.emit("will-navigate",
      {isMainFrame,url:new URL(path,menu.url).href,preventDefault:vi.fn()});
let instance:MiBoDesktopCompanion|undefined;
let available=true;
const save=vi.fn(), open=vi.fn(async()=>{});
function create(read?:unknown,appearanceStyle?:()=>import("../../shared/mintbot").MintBotStyle,directPet?:(touch:import("../../shared/mibo-pet").PetTouch)=>Promise<unknown>){
  instance=new MiBoDesktopCompanion({renderer:"http://localhost:5173",enabled:()=>available,read:()=>read,save,open,appearanceStyle,directPet});
  instance.refresh();return instance;
}
function trusted(){
  const sender={mainFrame:{}};
  registerMiBoWorkspace(sender as unknown as WebContents);
  return {sender,senderFrame:sender.mainFrame};
}
const set=(event:unknown,result:unknown)=>mocks.handlers.get("mintbot:desktop-companion-set")!(event,result);
beforeEach(()=>{mocks.focused=undefined;mocks.cursor={x:0,y:0};mocks.windows.length=0;mocks.handlers.clear();save.mockClear();open.mockClear();available=true;});
afterEach(()=>{instance?.dispose();instance=undefined;vi.useRealTimers();});

describe("desktop MiBo companion",()=>{
  it("selects only the current rig for the pet and allows only enumerated previews in the main UI",async()=>{
    let style:"teacher"|"catgirl-nap"="teacher";
    const service=create({enabled:true,style:"maid"},()=>style);
    const sender=mocks.windows[0]!.webContents,actor={sender,senderFrame:sender.mainFrame};
    const asset=mocks.handlers.get("mintbot:pet-asset")!;
    const preview=mocks.handlers.get("mintbot:pet-preview")!;
    const name=(bytes:ArrayBuffer)=>{
      const length=new DataView(bytes).getUint32(12,true);
      return JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,length))).meshes[0].name;
    };
    expect(name(await asset(actor,"../../invalid") as ArrayBuffer)).toBe("Teacher");
    style="catgirl-nap";service.refresh();
    expect(name(await asset(actor) as ArrayBuffer)).toBe("Catgirl");
    expect(name(await preview(trusted(),"maid") as ArrayBuffer)).toBe("Maid");
    await expect(asset(trusted())).rejects.toThrow();
    await expect(preview(trusted(),"../../invalid")).rejects.toThrow();
    await expect(preview({...trusted(),senderFrame:{}},"teacher")).rejects.toThrow();
  });
  it("drops stale asset reads on costume changes, even if the URL switches back, and after closing",async()=>{
    let style:"maid"|"teacher"="maid";
    const service=create({enabled:true},()=>style);
    const win=mocks.windows[0]!,sender=win.webContents,actor={sender,senderFrame:sender.mainFrame};
    const asset=mocks.handlers.get("mintbot:pet-asset")!;
    const stale=Promise.resolve(asset(actor));
    style="teacher";service.refresh();
    style="maid";service.refresh();
    expect(await stale).toBeNull();
    expect(await asset(actor)).toBeInstanceOf(ArrayBuffer);
    expect(await asset({sender,senderFrame:{url:win.url}})).toBeNull();
    const closing=Promise.resolve(asset(actor));
    set(trusted(),{enabled:false});
    expect(await closing).toBeNull();
    expect(await asset(actor)).toBeNull();
    expect(win.destroy).toHaveBeenCalledOnce();
  });
  it("displays the current host appearance without writing or moving local desktop preferences",()=>{
    let style:"maid"|"catgirl-nap"="maid";
    const service=create({enabled:true,style:"teacher",alwaysOnTop:true,size:104},()=>style);
    const win=mocks.windows[0];expect(win.url).toContain("style=maid");
    style="catgirl-nap";service.refresh();
    expect(mocks.windows).toHaveLength(1);expect(win.url).toContain("style=catgirl-nap");
    expect(win.url).toContain("size=104");expect(service.acceptsActorState).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });
  it("never changes the pet preference when a transient load fails and can try again on refresh",async()=>{
    const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
    try{
      let style:"maid"|"teacher"="maid";
      const service=create({enabled:true},()=>style);
      await Promise.resolve();
      const win=mocks.windows[0];
      win.loadURL.mockRejectedValueOnce(new Error("ERR_FAILED"));
      style="teacher";service.refresh();
      await vi.waitFor(()=>expect(warn).toHaveBeenCalledOnce());
      expect(win.hide).toHaveBeenCalledOnce();
      expect(save).not.toHaveBeenCalled();
      expect(mocks.handlers.get("mintbot:desktop-companion-get")!(trusted())).toMatchObject({enabled:true});
      service.refresh();
      expect(win.loadURL).toHaveBeenCalledTimes(3);
      expect(win.url).toContain("style=teacher");
    }finally{warn.mockRestore();}
  });
  it("ignores replaced same-URL loads and stays quiet on cancellation or shutdown",async()=>{
    const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
    try{
      let style:"maid"|"teacher"="maid";
      const service=create({enabled:true},()=>style);
      await Promise.resolve();
      const win=mocks.windows[0];
      let old!:(error:Error)=>void;
      win.loadURL.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{old=reject;}));
      style="teacher";service.refresh();
      style="maid";service.refresh();
      style="teacher";service.refresh();
      old(new Error("ERR_FAILED"));
      await Promise.resolve();await Promise.resolve();
      expect(warn).not.toHaveBeenCalled();
      expect(win.hide).not.toHaveBeenCalled();
      const aborted=Object.assign(new Error("navigation interrupted"),{code:"ERR_ABORTED",errno:-3});
      win.loadURL.mockRejectedValueOnce(aborted);
      style="maid";service.refresh();
      await Promise.resolve();await Promise.resolve();
      expect(warn).not.toHaveBeenCalled();
      let quitting!:(error:Error)=>void;
      win.loadURL.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{quitting=reject;}));
      service.refresh();
      service.beginQuit();
      quitting(new Error("ERR_FAILED"));
      await Promise.resolve();await Promise.resolve();
      expect(warn).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    }finally{warn.mockRestore();}
  });
  it("upgrades existing flat characters without changing desktop or model consent",()=>{
    expect(parseDesktopCompanion({pet3d:false,enabled:false})).toMatchObject({enabled:false,pet3d:true});
    create({enabled:true,style:"teacher",pet3d:false,petModel:false});
    const win=mocks.windows[0];
    expect(win.url).toContain("pet=3d");
    expect(new URL(win.url).searchParams.has("model")).toBe(false);
    expect(mocks.handlers.get("mintbot:desktop-companion-get")!(trusted())).toMatchObject({petModel:false});
    expect(save).not.toHaveBeenCalled();
    expect(()=>set(trusted(),{pet3d:false})).toThrow();
    win.webContents.emit("render-process-gone");
    expect(win.isDestroyed()).toBe(true);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({enabled:false,pet3d:true,style:"teacher"}));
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
    const oldFrame={...sender.mainFrame};
    set(trusted(),{style:"maid"});
    expect(read({sender,senderFrame:sender.mainFrame})).toEqual({generation:"",phase:"idle"});
    expect(()=>read({sender,senderFrame:oldFrame})).toThrow();
    set(trusted(),{enabled:false});expect(()=>read({sender,senderFrame:sender.mainFrame})).toThrow();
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

describe("opt-in 3D desktop pet",()=>{
  const invoke=(name:string,event:unknown,arg?:unknown)=>mocks.handlers.get("mintbot:pet-"+name)!(event,arg);
  function actor(){
    const win=mocks.windows[0],sender=win.webContents;
    const event={sender,senderFrame:sender.mainFrame};
    return {win,sender,event};
  }
  function rightClick(platform:"darwin"|"win32"|"linux"){
    const saved=Object.getOwnPropertyDescriptor(process,"platform")!;
    try{
      Object.defineProperty(process,"platform",{...saved,value:platform});
      actor().sender.emit("context-menu");
    }finally{Object.defineProperty(process,"platform",saved);}
  }
    const openWheel=async(platform:"darwin"|"win32"|"linux"="darwin")=>{
      rightClick(platform);
      const menu=mocks.windows.at(-1)!;
      await Promise.resolve();
      expect(new URL(menu.url).pathname).toBe("/companion-menu/index.html");
      navigate(menu,"wheel");
    };
  it("offers local performances on both menus without enabling or invoking the model",async()=>{
    const paid=vi.fn();
    create({enabled:true,alwaysOnTop:true},undefined,paid);
    await Promise.resolve();
    const {sender,event}=actor();
    invoke("ready",event,true);
    await openWheel("darwin");
    const first=mocks.windows.at(-1)!,url=new URL(first.url);
    expect(url.pathname).toBe("/companion-menu/drag-wheel.html");
    expect(url.searchParams.get("gesture")).toBe("0");
    await Promise.resolve();
    const ids=["motion","face","props","routines"].flatMap(group=>url.searchParams.getAll(group+"Item").map(s=>s.split(":")[0]));
    expect(new Set(ids).size).toBe(26);
    expect(ids).toEqual(expect.arrayContaining(["shy","joy","angry","peek","offer_rose","take_seat","cheer_on","goodnight","ponder","thank_you"]));
    navigate(first,"chair_in");navigate(first,"model");navigate(first,"offer_rose",false);
    expect(first.isDestroyed()).toBe(false);
    navigate(first,"offer_rose");
    expect(sender.send).toHaveBeenCalledWith("mintbot:pet-performance",{steps:[{action:"offer_rose"}]});
    expect(first.isDestroyed()).toBe(true);
    for(const id of ids){
      await openWheel("linux");
      sender.send.mockClear();
      const menu=mocks.windows.at(-1)!;
      await Promise.resolve();
      navigate(menu,id);
      expect(sender.send).toHaveBeenCalledOnce();
      expect(menu.isDestroyed()).toBe(true);
    }
    rightClick("win32");
    const menu=mocks.windows.at(-1)!;
    navigate(menu,"offer_bouquet");
    expect(menu.isDestroyed()).toBe(false);
    navigate(menu,"wheel");
    expect(menu.isDestroyed()).toBe(true);
    await Promise.resolve();
    navigate(mocks.windows.at(-1)!,"offer_bouquet");
    expect(sender.send).toHaveBeenCalledWith("mintbot:pet-performance",{steps:[{action:"offer_bouquet"}]});
    sender.send.mockClear();
    invoke("ready",event,false);
    await openWheel();
    navigate(mocks.windows.at(-1)!,"offer_rose");
    expect(sender.send).not.toHaveBeenCalled();
    expect(paid).not.toHaveBeenCalled();
  });
  it("opens the independent gesture wheel above the pet, arms after release and plays only once",async()=>{
    create({enabled:true});
    const {win,sender,event}=actor();
    Reflect.apply(mocks.handlers.get("mintbot:pet-ready")!,null,[event,true,undefined,{x:.55,y:.20}]);
    await Promise.resolve();
    win.bounds={x:440,y:500,width:120,height:120};
    mocks.cursor={x:470,y:555};
    const drag=mocks.handlers.get("mintbot:desktop-actor-drag")!;
    expect(drag(event,"wheel-track")).toBe(true);
    expect(mocks.windows).toHaveLength(1);
    mocks.cursor={x:470,y:358};
    expect(drag(event,"wheel-begin")).toBe(true);
    const wheel=mocks.windows.at(-1)!;
    expect(wheel.opts).toMatchObject({x:374,y:245,width:264,height:264,focusable:true,parent:win});
    await Promise.resolve();
    expect(wheel.showInactive).toHaveBeenCalledOnce();
    expect(wheel.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true);
    navigate(wheel,"offer_rose");
    expect(sender.send).not.toHaveBeenCalled();
    expect(drag(event,"wheel-arm")).toBe(true);
    expect(wheel.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
    expect(wheel.show).toHaveBeenCalledOnce();
    win.emit("blur"); // focus transferred from the actor to the armed popup
    expect(wheel.isDestroyed()).toBe(false);
    navigate(wheel,"bogus");
    expect(sender.send).not.toHaveBeenCalled();
    navigate(wheel,"offer_rose");navigate(wheel,"offer_rose");
    expect(sender.send).toHaveBeenCalledExactlyOnceWith("mintbot:pet-performance",{steps:[{action:"offer_rose"}]});
    expect(wheel.isDestroyed()).toBe(true);
    expect(win.setPosition).not.toHaveBeenCalled();
  });
  it("keeps the gesture wheel on Alt release, then closes without a stale action on an outside focus change",async()=>{
    create({enabled:true});
    const {win,sender,event}=actor();
    invoke("ready",event,true);
    await Promise.resolve();
    win.bounds={x:440,y:50,width:120,height:120};
    mocks.cursor={x:470,y:100};
    const drag=mocks.handlers.get("mintbot:desktop-actor-drag")!;
    expect(drag(event,"wheel-track")).toBe(true);
    expect(drag(event,"wheel-begin")).toBe(true);
    const wheel=mocks.windows.at(-1)!;
    expect(wheel.opts).toMatchObject({x:575,y:28,width:264,height:264});
    expect(drag(event,"wheel-arm")).toBe(true);
    await Promise.resolve();
    sender.emit("before-input-event",{preventDefault:vi.fn()},{type:"keyUp",key:"Alt"});
    wheel.webContents.emit("before-input-event",{preventDefault:vi.fn()},{type:"keyUp",key:"Alt"});
    expect(wheel.isDestroyed()).toBe(false);
    wheel.emit("blur");
    expect(wheel.isDestroyed()).toBe(true);
    navigate(wheel,"offer_rose");
    expect(sender.send).not.toHaveBeenCalled();
  });
  it("keeps the wheel in the work area and closes it on escape, blur or owner disposal",async()=>{
    create({enabled:true});
    await openWheel();
    const first=mocks.windows.at(-1)!;
    expect(first.opts).toMatchObject({x:1016,y:256,width:264,height:264,parent:actor().win});
    first.webContents.emit("before-input-event",{preventDefault:vi.fn()},{type:"keyDown",key:"Escape"});
    expect(first.isDestroyed()).toBe(true);
    await openWheel();
    const second=mocks.windows.at(-1)!;
    await Promise.resolve();
    second.emit("blur");
    expect(second.isDestroyed()).toBe(true);
    await openWheel();
    const last=mocks.windows.at(-1)!;
    actor().win.destroy();
    expect(last.isDestroyed()).toBe(true);
  });
  it("hot-switches paid interaction from the styled menu and revokes old MCP tickets and pending touches",async()=>{
    let done!:(plan:unknown)=>void;
    const paid=vi.fn(()=>new Promise(resolve=>{done=resolve;}));
    const service=create({enabled:true,alwaysOnTop:true},undefined,paid);
    await Promise.resolve();
    const {event,win,sender}=actor();
    const workspace=new FakeWindow({});
    registerMiBoWorkspace(workspace.webContents as unknown as WebContents);
    const menu=()=>{
      rightClick("darwin");
      const popup=mocks.windows.at(-1)!;
      return { checked:new URL(popup.url).searchParams.get("modelChecked"), click:()=>navigate(popup,"model") };
    };
    invoke("ready",event,true);
    expect(menu().checked).toBe("false");
    expect(service.issuePetTicket()).toBeUndefined();
    menu().click();
    expect(workspace.webContents.send).toHaveBeenCalledWith("mintbot:desktop-companion-changed",expect.objectContaining({petModel:true,alwaysOnTop:true}));
    expect(menu().checked).toBe("true");
    const old=service.issuePetTicket();
    expect(old).toBeDefined();
    menu().click();
    expect(service.issuePetTicket()).toBeUndefined();
    expect(sender.send).toHaveBeenCalledWith("mintbot:pet-performance",null);
    expect(await invoke("touch",event,"hand")).toMatchObject({source:"local"});
    expect(paid).not.toHaveBeenCalled();
    service.receiveActorState({generation:"job",phase:"working"});
    expect(sender.send).toHaveBeenCalledWith("mintbot:desktop-actor-changed",{generation:"job",phase:"working"});
    set(trusted(),{petModel:true});
    const performance={steps:[{action:"wave"}]};
    expect(service.performPet({ticket:old,performance})).toBe(false);
    expect(service.performPet({ticket:service.issuePetTicket(),performance})).toBe(true);
    const pending=invoke("touch",event,"hand");
    expect(paid).toHaveBeenCalledOnce();
    menu().click();
    menu().click();
    done(performance);
    expect(await pending).toBeNull();
    expect(win.loadURL).toHaveBeenCalledOnce();
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({enabled:true,alwaysOnTop:true,petModel:true}));
  });
  it("keeps Windows menu model consent independent of pinning and does not invert a stale check",async()=>{
    create({enabled:true,alwaysOnTop:true});
    await Promise.resolve();
    rightClick("win32");
    const menu=mocks.windows[1],url=new URL(menu.url);
    expect(url.searchParams.get("model")).toBe("mintbot.pet.model");
    expect(url.searchParams.get("checked")).toBe("true");
    expect(url.searchParams.get("modelChecked")).toBe("false");
    const click=(popup:FakeWindow)=>popup.webContents.emit("will-navigate",
      {isMainFrame:true,url:new URL("model",popup.url).href,preventDefault:vi.fn()});
    click(menu);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({petModel:true,alwaysOnTop:true}));
    expect(menu.isDestroyed()).toBe(true);
    rightClick("win32");
    const second=mocks.windows[2];
    expect(new URL(second.url).searchParams.get("modelChecked")).toBe("true");
    set(trusted(),{petModel:false});
    click(second);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({petModel:false,alwaysOnTop:true,enabled:true}));
  });
  it("keeps local interactions offline and follows the shape despite a saved legacy reaction setting",async()=>{
    const paid=vi.fn();
    let style:"teacher"|"overtime"="teacher";
    const service=create({enabled:true,pet3d:true,style:"maid",petPersona:"cool"},()=>style,paid);
    await Promise.resolve();
    const {event,win}=actor();
    expect(win.url).toContain("pet=3d");
    expect(invoke("ready",event,true)).toBe(true);
    expect(service.issuePetTicket()).toBeUndefined();
    const first=await invoke("touch",event,"head");
    expect(first).toMatchObject({source:"local",performance:{steps:[{action:"tilt"},{action:"blink"},{action:"smile"}]}});
    expect(await invoke("touch",event,"head")).toMatchObject({performance:{steps:[{action:"shy"}]}});
    expect(await invoke("touch",event,"hand")).toMatchObject({performance:{steps:[
      {action:"glance",target:"down"},{action:"offer_hand",holdMs:230},{action:"nod"}]}});
    expect(await invoke("touch",event,"hand")).toMatchObject({performance:{steps:[{action:"blink"},{action:"wave"}]}});
    expect(await invoke("touch",event,"hand")).toMatchObject({performance:{steps:[{action:"joy"}]}});
    expect(await invoke("touch",event,"body")).toMatchObject({performance:{steps:expect.arrayContaining(["chair_in","sit","stand","chair_out"].map(action=>expect.objectContaining({action})))}});
    expect(await invoke("touch",event,"body")).toMatchObject({performance:{steps:[{action:"surprise"}]}});
    expect(await invoke("touch",event,"body")).toMatchObject({performance:{steps:[{action:"angry"}]}});
    expect(new URL(win.url).searchParams.get("persona")).toBe("free");
    expect(()=>set(trusted(),{petPersona:"lively"})).toThrow();
    style="overtime";service.refresh();
    expect(invoke("touch",event,"head")).toBeNull();
    expect(invoke("ready",event,true)).toBe(true);
    expect(await invoke("touch",event,"head")).toMatchObject({performance:{steps:[{action:"look_away"},{action:"wait"},{action:"look_back"}]}});
    expect(new URL(win.url).searchParams.get("persona")).toBe("cool");
    style="teacher";service.refresh();
    expect(invoke("ready",event,true)).toBe(true);
    expect(await invoke("touch",event,"head")).toEqual(first);
    expect(save).not.toHaveBeenCalled();
    expect(paid).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
  it("limits pass-through, touches and fixed asset requests to the actor frame",async()=>{
    create({enabled:true,pet3d:true});await Promise.resolve();
    const {event,win}=actor();
    expect(invoke("ready",trusted(),true)).toBe(false);
    expect(invoke("ready",event,true)).toBe(true);
    await expect(invoke("asset",trusted())).rejects.toThrow("Inactive");
    expect(invoke("touch",{...event,senderFrame:{url:win.url}},"hand")).toBeNull();
    expect(()=>invoke("touch",event,"command")).toThrow();
    expect(invoke("pass-through",trusted(),true)).toBe(false);
    expect(invoke("pass-through",event,true)).toBe(true);
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true,{forward:true});
    set(trusted(),{enabled:false});
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
    expect(invoke("ready",event,true)).toBe(false);
  });
  it("pins a live voice channel to current opt-in, user interaction and the loaded rig",async()=>{
    const service=create({enabled:true,petModel:true,style:"maid"});
    await Promise.resolve();
    const {event,sender}=actor();
    expect(service.bindVoicePet()).toBeUndefined();
    invoke("ready",event,true);
    const chat=service.issuePetTicket();
    const stage=service.bindVoicePet()!;
    const performance={steps:[{action:"nod" as const}]};
    expect(service.performPet({ticket:chat,performance})).toBe(true);
    const send=stage.reserve()!;
    expect(send(performance)).toBe(true);
    expect(send(performance)).toBe(false);
    const pending=stage.reserve()!;
    await invoke("touch",event,"hand");
    expect(pending(performance)).toBe(false);
    const revoke=stage.reserve()!;
    set(trusted(),{petModel:false});
    expect(service.bindVoicePet()).toBeUndefined();
    set(trusted(),{petModel:true});
    expect(revoke(performance)).toBe(false);
    expect(stage.reserve()).toBeUndefined();
    const fresh=service.bindVoicePet()!;
    invoke("ready",event,false);
    invoke("ready",event,true);
    expect(fresh.reserve()).toBeUndefined();
    expect(sender.send).toHaveBeenCalledWith("mintbot:pet-performance",performance);
  });
  it("drops stale rig plans and revalidates v2 layers at the actor boundary",async()=>{
    let style:"maid"|"catgirl"="maid";
    const service=create({enabled:true,pet3d:true,petModel:true},()=>style);
    await Promise.resolve();
    const {event,sender}=actor();
    invoke("ready",event,true);
    const ticket={...service.issuePetTicket()!,protocol:2};
    const performance={steps:[{action:"wave",side:"right",parallel:[{action:"blink"}]}]};
    expect(service.performPet({ticket,performance:{steps:[{action:"wave",parallel:[{action:"wave"}]}]}})).toBe(false);
    style="catgirl";
    expect(service.performPet({ticket,performance})).toBe(false);
    expect(sender.send).not.toHaveBeenCalledWith("mintbot:pet-performance",expect.anything());
    const fresh={...service.issuePetTicket()!,protocol:2};
    expect(service.performPet({ticket:fresh,performance})).toBe(true);
    expect(sender.send).toHaveBeenCalledWith("mintbot:pet-performance",performance);
  });
  it("rejects wrongly scoped, late, replayed and closed performances; hides text with previews disabled",async()=>{
    vi.useFakeTimers();
    const service=create({enabled:true,pet3d:true,petModel:true,previewResults:false});
    await Promise.resolve();
    const {event,sender}=actor();
    expect(service.issuePetTicket()).toBeUndefined();
    invoke("ready",event,true);
    const ticket=service.issuePetTicket()!;
    const performance={steps:[{action:"wave"}],bubble:"test"};
    expect(service.performPet({ticket:{...ticket,persona:"cool"},performance})).toBe(false);
    expect(service.performPet({ticket,performance:{steps:[{action:"unknown"}]}})).toBe(false);
    expect(service.performPet({ticket,performance})).toBe(true);
    expect(sender.send).toHaveBeenCalledWith("mintbot:pet-performance",{steps:performance.steps});
    expect(service.performPet({ticket,performance})).toBe(false);
    const old=service.issuePetTicket();vi.advanceTimersByTime(90_001);
    expect(service.performPet({ticket:old,performance})).toBe(false);
    const closing=service.issuePetTicket();
    set(trusted(),{enabled:false});
    expect(service.performPet({ticket:closing,performance})).toBe(false);
  });
  it("permits init before show and revokes hit-testing and performance after a renderer crash",async()=>{
    const service=create({enabled:true,pet3d:true,petModel:true});
    const {event,win,sender}=actor();
    expect(invoke("ready",event,true)).toBe(true);
    expect(service.issuePetTicket()).toBeUndefined();
    await Promise.resolve();
    const ticket=service.issuePetTicket();
    expect(ticket).toBeDefined();
    expect(invoke("pass-through",event,true)).toBe(true);
    sender.emit("render-process-gone");
    expect(win.isDestroyed()).toBe(true);
    expect(win.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false);
    expect(service.issuePetTicket()).toBeUndefined();
    expect(service.performPet({ticket,performance:{steps:[{action:"blink"}]}})).toBe(false);
  });
  it("coalesces paid calls, makes newer local gestures win and invalidates on switch",async()=>{
    vi.useFakeTimers();
    let done!:(result:unknown)=>void;
    const paid=vi.fn(()=>new Promise(resolve=>{done=resolve;}));
    create({enabled:true,pet3d:true,petModel:true},undefined,paid);
    await Promise.resolve();
    const {event}=actor();invoke("ready",event,true);
    const pending=invoke("touch",event,"hand");
    expect(await invoke("touch",event,"body")).toMatchObject({source:"fallback"});
    expect(paid).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({persona:"gentle"}));
    done({steps:[{action:"tilt"}]});
    expect(await pending).toBeNull();
    vi.advanceTimersByTime(2600);
    const old=invoke("touch",event,"hand");
    set(trusted(),{style:"energy"});
    done({steps:[{action:"tilt"}]});
    expect(await old).toBeNull();
    invoke("ready",event,true);vi.advanceTimersByTime(2600);
    const model=invoke("touch",event,"head");
    expect(paid).toHaveBeenLastCalledWith(expect.objectContaining({persona:"lively",previous:undefined}));
    done({steps:[{action:"wave"}]});
    expect(await model).toMatchObject({source:"model",performance:{steps:[{action:"wave"}]}});
  });
});

describe("anonymous desktop paper flight",()=>{
  it("converts negative display coordinates to local DIP and skips a second monitor",async()=>{
    const {planFlight}=await import("./mibo-pet-flight");
    const screen={x:-1280,y:28,width:1280,height:720},actor={x:-280,y:410,width:260,height:260};
    const hand=[{x:.5,y:.5}];
    const plan=planFlight(screen,actor,{x:-800,y:228},hand)!;
    expect(plan.origin).toEqual({x:480,y:200});
    expect(plan.grip).toEqual([{x:1130,y:512}]);
    expect(plan.edge.y).toBeLessThan(0);
    const shifted=planFlight(screen,actor,{x:-800,y:228},hand,{x:-1280,y:52})!;
    expect(shifted.grip).toEqual([{x:1130,y:488}]);
    expect(shifted.origin).toEqual({x:480,y:176});
    expect(planFlight(screen,actor,{x:40,y:110},hand)).toBeUndefined();
  });
  it("creates a click-through overlay with only geometry, releases it and cancels on movement",async()=>{
    vi.useFakeTimers();
    const {overlayFlight}=await import("./mibo-pet-flight");
    create({enabled:true,pet3d:true});await Promise.resolve();
    const actor=mocks.windows[0];
    const start=()=>overlayFlight("http://localhost:5173",actor as unknown as Electron.BrowserWindow,{x:111,y:222},[{x:.54,y:.55}])!;
    const first=start();
    await Promise.resolve();
    const overlay=mocks.windows[1];
    expect(overlay.opts).toMatchObject({transparent:true,focusable:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
    expect(overlay.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(overlay.webContents.send).toHaveBeenCalledOnce();
    const [key,data]=overlay.webContents.send.mock.calls[0];
    expect(key).toBe("mintbot:flight");
    expect(Object.keys(data).sort()).toEqual(["demo","edge","grip","origin","start"]);
    expect(actor.webContents.send).toHaveBeenCalledWith("mintbot:pet-flight",data.start);
    await vi.advanceTimersByTimeAsync(2200);
    expect(await first.finished).toBe(true);expect(overlay.isDestroyed()).toBe(true);
    const second=start();await Promise.resolve();
    actor.emit("move");expect(await second.finished).toBe(false);
    expect(mocks.windows[2].isDestroyed()).toBe(true);
  });
});

it("requires foreground trusted cards, strips screen data before RPC, and keeps reduced-motion delivery functional",async()=>{
  vi.useFakeTimers();
  const deliver=vi.fn(async()=>"queued" as const);
  instance=new MiBoDesktopCompanion({renderer:"http://localhost:5173",enabled:()=>true,
    read:()=>({enabled:true,pet3d:true}),save,open,throwCard:deliver});
  instance.refresh();await Promise.resolve();
  const origin=new FakeWindow({});
  origin.visible=true;origin.bounds={x:100,y:150,width:600,height:500};
  const sender=origin.webContents;
  registerMiBoWorkspace(sender as unknown as WebContents);
  const event={sender,senderFrame:sender.mainFrame};
  const handler=mocks.handlers.get("mintbot:pet-throw-card")!;
  const card={instanceId:randomUUID(),generation:randomUUID(),messageRef:"card",fileId:randomUUID()};
  const call=(e:unknown,data:unknown=card,point={x:10,y:18})=>Reflect.apply(handler,null,[e,data,point,true]);
  expect(await call(event)).toBe("unavailable");
  mocks.focused=origin;
  await expect(call({...event,senderFrame:{}})).rejects.toThrow();
  await expect(call(event,{...card,filename:"not-allowed"})).rejects.toThrow();
  expect(await call(event,card,{x:500,y:10})).toBe("unavailable");
  expect(await call(event)).toBe("queued");
  expect(await call(event)).toBe("busy");
  expect(deliver).toHaveBeenCalledExactlyOnceWith({...card,id:expect.any(String)});
  expect(mocks.windows).toHaveLength(2);
});

it("does not interrupt an in-flight file handoff when the model channel is switched off",async()=>{
  vi.useFakeTimers();
  const {gripSamples}=await import("../../shared/mibo-file-throw");
  const deliver=vi.fn(async()=>"queued" as const);
  instance=new MiBoDesktopCompanion({renderer:"http://localhost:5173",enabled:()=>true,
    read:()=>({enabled:true,petModel:true}),save,open,throwCard:deliver});
  instance.refresh();await Promise.resolve();
  const actor=mocks.windows[0],sender=actor.webContents;
  Reflect.apply(mocks.handlers.get("mintbot:pet-ready")!,null,[{sender,senderFrame:sender.mainFrame},true,
    Array.from({length:gripSamples},()=>({x:.45,y:.6}))]);
  const source=new FakeWindow({});
  source.visible=true;source.bounds={x:100,y:150,width:600,height:500};mocks.focused=source;
  registerMiBoWorkspace(source.webContents as unknown as WebContents);
  const event={sender:source.webContents,senderFrame:source.webContents.mainFrame};
  const card={instanceId:randomUUID(),generation:randomUUID(),messageRef:"card",fileId:randomUUID()};
  const flight=Reflect.apply(mocks.handlers.get("mintbot:pet-throw-card")!,null,[event,card,{x:10,y:18},false]);
  await Promise.resolve();
  expect(sender.send).toHaveBeenCalledWith("mintbot:pet-flight",expect.any(Number));
  set(event,{petModel:false});
  expect(actor.loadURL).toHaveBeenCalledOnce();
  expect(mocks.windows[2].isDestroyed()).toBe(false);
  expect(sender.send).not.toHaveBeenCalledWith("mintbot:pet-flight",null);
  await vi.advanceTimersByTimeAsync(2200);
  expect(await flight).toBe("queued");
  expect(deliver).toHaveBeenCalledOnce();
});
