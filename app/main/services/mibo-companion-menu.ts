import {BrowserWindow,screen} from "electron";
import {t} from "./ui-language";

const actions=["open","toggle","hide"] as const;
type Action=typeof actions[number];

export function showWindowsCompanionMenu(owner:BrowserWindow,renderer:string,checked:boolean,run:(action:Action)=>void){
  const cursor=screen.getCursorScreenPoint();
  const area=screen.getDisplayNearestPoint(cursor).workArea;
  const width=180,height=103;
  const place=(at:number,size:number,min:number,end:number)=>Math.max(min,at+size>end?at-size:at);
  const menu=new BrowserWindow({width,height,x:place(cursor.x,width,area.x,area.x+area.width),
    y:place(cursor.y,height,area.y,area.y+area.height),parent:owner,show:false,frame:false,
    transparent:true,backgroundColor:"#00000000",hasShadow:false,skipTaskbar:true,resizable:false,
    minimizable:false,maximizable:false,fullscreenable:false,webPreferences:{sandbox:true,
      contextIsolation:true,nodeIntegration:false,partition:"mibo-desktop-companion-menu",zoomFactor:1}});
  const close=()=>{if(!menu.isDestroyed())menu.destroy();};
  const page=new URL("companion-menu/index.html",renderer);
  page.searchParams.set("open",t("mintbot.companion.open"));
  page.searchParams.set("toggle",t("mintbot.companion.onTop"));
  page.searchParams.set("hide",t("mintbot.companion.hide"));
  page.searchParams.set("checked",String(checked));
  const wc=menu.webContents;
  wc.session.setPermissionCheckHandler(()=>false);
  wc.session.setPermissionRequestHandler((_w,_p,done)=>done(false));
  wc.setWindowOpenHandler(()=>({action:"deny"}));
  wc.on("will-attach-webview",event=>event.preventDefault());
  wc.on("will-navigate",event=>{
    event.preventDefault();
    if(wc.getURL()!==page.href||!event.isMainFrame||owner.isDestroyed())return;
    const action=actions.find(id=>event.url===new URL(id,page).href);
    if(action){close();run(action);}
  });
  wc.on("before-input-event",(event,input)=>{
    if(input.type==="keyDown"&&input.key==="Escape"){event.preventDefault();close();}
  });
  menu.once("blur",close);
  void menu.loadURL(page.href).then(()=>{if(!menu.isDestroyed()&&!owner.isDestroyed())menu.show();}).catch(close);
  return close;
}
