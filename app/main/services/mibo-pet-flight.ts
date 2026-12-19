import {BrowserWindow,screen,type Rectangle} from "electron";
import path from "node:path";
import {exitAt,type Flight,type Point} from "../../shared/mibo-file-throw";

export function planFlight(bounds:Rectangle,actor:Rectangle,origin:Point,anchors:Point[],viewport:Point=bounds):Omit<Flight,"start">|undefined{
  const inside=(p:Point)=>p.x>=bounds.x&&p.y>=bounds.y&&p.x<bounds.x+bounds.width&&p.y<bounds.y+bounds.height;
  if(!anchors.length||!inside(origin)||!inside(actor)||!inside({x:actor.x+actor.width-1,y:actor.y+actor.height-1}))return;
  const grip=anchors.map(p=>({x:actor.x-viewport.x+4+p.x*(actor.width-8),y:actor.y-viewport.y+4+p.y*(actor.height-8)}));
  const last=grip.at(-1)!;
  // Finish above the current display, even when the actor is in a bottom corner.
  const offset=(last.x+viewport.x-bounds.x<bounds.width*.5?1:-1)*Math.min(360,bounds.width*.24);
  return {origin:{x:origin.x-viewport.x,y:origin.y-viewport.y},grip,edge:{x:last.x+offset,y:-35}};
}

/** Only the paper and its decorative glints live in this temporary click-through window. */
export function overlayFlight(renderer:string,actor:BrowserWindow,origin:Point,anchors:Point[],demo?:string){
  const bounds=screen.getDisplayMatching(actor.getBounds()).bounds;
  if(!planFlight(bounds,actor.getBounds(),origin,anchors))return;
  const win=new BrowserWindow({...bounds,show:false,frame:false,transparent:true,focusable:false,
    resizable:false,movable:false,hasShadow:false,skipTaskbar:true,fullscreenable:false,enableLargerThanScreen:true,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:"mibo-file-flight",
      preload:path.join(__dirname,"../../preload/dist/companion-flight.cjs")}});
  let timer:ReturnType<typeof setTimeout>,done=false,resolve!:(played:boolean)=>void;
  const finished=new Promise<boolean>(res=>{resolve=res;});
  const cancel=()=>end(false);
  function end(played:boolean){
    if(done)return;
    done=true;clearTimeout(timer);
    actor.off("move",cancel);actor.off("closed",cancel);actor.off("hide",cancel);
    screen.off("display-removed",cancel);screen.off("display-metrics-changed",cancel);
    try{
      if(!actor.isDestroyed()&&!actor.webContents.isDestroyed())actor.webContents.send("mintbot:pet-flight",null);
    }catch{/* A crashed actor must not strand a display-sized window. */}
    if(!win.isDestroyed())win.destroy();
    resolve(played);
  }
  try{
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true,"pop-up-menu");
    actor.once("move",cancel);actor.once("closed",cancel);actor.once("hide",cancel);
    screen.once("display-removed",cancel);screen.once("display-metrics-changed",cancel);
    win.once("closed",cancel);
    win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
    win.webContents.on("will-navigate",e=>e.preventDefault());
    win.webContents.on("will-attach-webview",e=>e.preventDefault());
    win.webContents.once("render-process-gone",cancel);
    win.webContents.session.setPermissionRequestHandler((_c,_p,reply)=>reply(false));
    win.webContents.session.setPermissionCheckHandler(()=>false);
    timer=setTimeout(cancel,2200);
    void win.loadURL(new URL("mibo-flight.html",renderer).href).then(()=>{
      if(done||actor.isDestroyed()||!actor.isVisible())return cancel();
      clearTimeout(timer);
      actor.moveTop();
      win.showInactive();
      // macOS can clamp a window below the menu bar. Translate from screen DIPs to
      // its actual content origin, not the y that was requested from the compositor.
      const plan=planFlight(bounds,actor.getBounds(),origin,anchors,win.getContentBounds());
      if(!plan)return cancel();
      const delay=demo?950:85,start=Date.now()+delay;
      actor.webContents.send("mintbot:pet-flight",start);
      win.webContents.send("mintbot:flight",{...plan,start,demo} satisfies Flight);
      timer=setTimeout(()=>end(true),delay+exitAt+100);
    }).catch(cancel);
  }catch{cancel();}
  return {cancel,finished};
}
