import {BrowserWindow,screen,type Rectangle} from "electron";
import {localPet,petProps,petRepertoire,sequence,type PetAvatar,type PetPersona,type PetPerformance} from "../../shared/mibo-pet";
import {t} from "./ui-language";

const actions=["open","wheel","model","toggle","hide"] as const;
// Expose complete performances only, never individual staging steps or arbitrary scores.
export const wheelGroups={
  motion:["greet","wave","high_five","offer_hand","nod","bow","tilt","peek"],
  face:["joy","smile","shy","blink","surprise","angry","sulk","glance"],
  props:[...petProps,"take_seat"],
} as const;
const choices=Object.values(wheelGroups).flat();
export type WheelChoice=typeof choices[number];
export function wheelPerformance(id:WheelChoice,avatar:PetAvatar,persona:PetPersona):PetPerformance {
  const touch=(part:"body"|"head"|"hand",index:number)=>localPet({part,persona,locale:t("mintbot.pet.locale")==="zh"?"zh":"en"},index,avatar);
  switch(id){
    case "take_seat":return touch("body",0);
    case "greet":return touch("head",2);
    case "offer_hand":return touch("hand",0);
    case "wave":return touch("hand",1);
    case "high_five":return sequence(...petRepertoire(avatar,persona).high_five);
    case "peek":return {steps:[{action:"look_away",holdMs:300},{action:"glance",target:"left",holdMs:170},{action:"look_back",parallel:[{action:"smile"}]}]};
    case "blink":return {steps:[{action:"blink",side:"left",durationMs:420,parallel:[{action:"smile"}]},{action:"tilt",durationMs:480}]};
    case "glance":return {steps:[{action:"glance",target:"right",holdMs:180},{action:"glance",target:"left",holdMs:150}]};
    case "smile":case "tilt":case "nod":case "bow":return {steps:[{action:id,holdMs:160,parallel:[{action:id==="smile"?"tilt":"smile",intensity:.65}]}]};
    default:return sequence(id);
  }
}

export function showCompanionMenu(owner:BrowserWindow,renderer:string,checked:boolean,model:boolean,run:(action:typeof actions[number])=>void){
  return popup(owner,renderer,actions,run,page=>{
    page.set("open",t("mintbot.companion.open"));
    page.set("wheel",t("mintbot.pet.wheel"));
    page.set("model",t("mintbot.pet.model"));
    page.set("modelChecked",String(model));
    page.set("toggle",t("mintbot.companion.onTop"));
    page.set("hide",t("mintbot.companion.hide"));
    page.set("checked",String(checked));
  });
}
const wheelLabels=(page:URLSearchParams)=>{
  for(const key of ["wheel","play","close"])page.set(key,t("mintbot.pet."+key));
  page.set("back",t("common.back"));
  for(const [group,entries] of Object.entries(wheelGroups)){
    page.set(group,t("mintbot.pet."+group));
    for(const id of entries)page.append(group+"Item",id+":"+t("mintbot.pet."+id));
  }
};
export function dragWheelBounds(work:Rectangle,pet:Rectangle,head={x:.5,y:0}):Rectangle {
  const size=Math.min(work.width,work.height,264),gap=15;
  const headX=pet.x+head.x*pet.width,headY=pet.y+head.y*pet.height;
  const center=Math.round(headX-size/2),above=Math.round(headY-gap-size);
  const right=pet.x+pet.width+gap,left=pet.x-gap-size,below=pet.y+pet.height+gap;
  const clampX=(x:number)=>Math.max(work.x,Math.min(work.x+work.width-size,x));
  const clampY=(y:number)=>Math.max(work.y,Math.min(work.y+work.height-size,y));
  const ySide=clampY(Math.round(headY-size/3));
  const x=above>=work.y?center:right+size<=work.x+work.width?right:left>=work.x?left:center;
  const y=above>=work.y?above:x!==center?ySide:below+size<=work.y+work.height?below:above;
  return {width:size,height:size,x:clampX(x),y:clampY(y)};
}
export function showCompanionWheel(owner:BrowserWindow,renderer:string,preview:(choice:WheelChoice)=>void,head?:{x:number;y:number}){
  return showCompanionDragWheel(owner,renderer,preview,()=>{},head,false).close;
}
export function showCompanionDragWheel(owner:BrowserWindow,renderer:string,
  preview:(choice:WheelChoice)=>void,onClose:()=>void,head?:{x:number;y:number},gesture=true){
  const pet=owner.getBounds(),area=screen.getDisplayMatching(pet).workArea;
  const menu=new BrowserWindow({...dragWheelBounds(area,pet,head),parent:owner,show:false,frame:false,
    transparent:true,backgroundColor:"#00000000",hasShadow:false,skipTaskbar:true,resizable:false,
    focusable:true,minimizable:false,maximizable:false,fullscreenable:false,webPreferences:{sandbox:true,
      contextIsolation:true,nodeIntegration:false,partition:"mibo-desktop-companion-menu",zoomFactor:1}});
  const page=new URL("companion-menu/drag-wheel.html",renderer);
  page.searchParams.set("gesture",gesture?"1":"0");
  wheelLabels(page.searchParams);
  const wc=menu.webContents;
  let armed=!gesture,ready=false,closed=false,shownActive=false;
  const close=()=>{
    if(closed)return;
    closed=true;
    owner.off("hide",close);
    owner.off("closed",close);
    if(!menu.isDestroyed())menu.destroy();
    onClose();
  };
  const activate=()=>{
    if(!armed||!ready||closed||shownActive||menu.isDestroyed())return;
    shownActive=true;
    menu.setIgnoreMouseEvents(false);
    // Only focus after the opening drag has released its pointer capture.
    // From here ordinary clicks work, and clicking elsewhere blurs the popup.
    menu.show();
  };
  // Never intercept the initiating pointer sequence. The parent receives pointer-up.
  if(gesture)menu.setIgnoreMouseEvents(true);
  menu.on("blur",()=>{if(shownActive)close();});
  owner.once("hide",close);
  owner.once("closed",close);
  wc.session.setPermissionCheckHandler(()=>false);
  wc.session.setPermissionRequestHandler((_w,_p,done)=>done(false));
  wc.setWindowOpenHandler(()=>({action:"deny"}));
  wc.on("will-attach-webview",event=>event.preventDefault());
  wc.on("will-navigate",event=>{
    event.preventDefault();
    if(!armed||!ready||closed||wc.getURL()!==page.href||!event.isMainFrame||owner.isDestroyed())return;
    if(event.url===new URL("close",page).href){close();return;}
    const action=choices.find(id=>event.url===new URL(id,page).href);
    if(action){close();preview(action);}
  });
  wc.on("before-input-event",(event,input)=>{
    if(input.type==="keyDown"&&input.key==="Escape"){event.preventDefault();close();}
  });
  wc.once("render-process-gone",close);
  menu.once("closed",close);
  void menu.loadURL(page.href).then(()=>{
    if(closed||owner.isDestroyed())return close();
    ready=true;
    if(!armed)menu.showInactive();
    activate();
  }).catch(close);
  return {close,cancelUnarmed(){if(!armed)close();},arm(){armed=true;activate();}};
}
function popup<T extends string>(owner:BrowserWindow,renderer:string,allowed:readonly T[],run:(action:T)=>void,
  labels:(params:URLSearchParams)=>void){
  const cursor=screen.getCursorScreenPoint();
  const area=screen.getDisplayNearestPoint(cursor).workArea;
  const width=Math.min(area.width,230),height=Math.min(area.height,actions.length*30+13);
  const place=(at:number,size:number,min:number,end:number)=>Math.max(min,Math.min(end-size,at+size>end?at-size:at));
  const menu=new BrowserWindow({width,height,x:place(cursor.x,width,area.x,area.x+area.width),
    y:place(cursor.y,height,area.y,area.y+area.height),parent:owner,show:false,frame:false,
    transparent:true,backgroundColor:"#00000000",hasShadow:false,skipTaskbar:true,resizable:false,
    minimizable:false,maximizable:false,fullscreenable:false,webPreferences:{sandbox:true,
      contextIsolation:true,nodeIntegration:false,partition:"mibo-desktop-companion-menu",zoomFactor:1}});
  const close=()=>{if(!menu.isDestroyed())menu.destroy();};
  const page=new URL("companion-menu/index.html",renderer);
  labels(page.searchParams);
  const wc=menu.webContents;
  wc.session.setPermissionCheckHandler(()=>false);
  wc.session.setPermissionRequestHandler((_w,_p,done)=>done(false));
  wc.setWindowOpenHandler(()=>({action:"deny"}));
  wc.on("will-attach-webview",event=>event.preventDefault());
  wc.on("will-navigate",event=>{
    event.preventDefault();
    if(menu.isDestroyed()||wc.getURL()!==page.href||!event.isMainFrame||owner.isDestroyed())return;
    const action=allowed.find(id=>event.url===new URL(id,page).href);
    if(action){close();run(action);}
  });
  wc.on("before-input-event",(event,input)=>{
    if(input.type==="keyDown"&&input.key==="Escape"){event.preventDefault();close();}
  });
  menu.once("blur",close);
  wc.once("render-process-gone",close);
  void menu.loadURL(page.href).then(()=>{if(!menu.isDestroyed()&&!owner.isDestroyed())menu.show();}).catch(close);
  return close;
}
