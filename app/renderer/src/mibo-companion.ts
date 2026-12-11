import {createElement} from "react";
import {createRoot} from "react-dom/client";
import {DEFAULT_MINTBOT_STYLE, MINTBOT_STYLES} from "@shared/mintbot";
import {MIBO_COMPANION_OPEN} from "@shared/mibo-desktop-companion";
import {MiBoAvatar} from "./components/MiBoAvatar";
import "./mibo-companion.css";

const params=new URLSearchParams(location.search);
const style=MINTBOT_STYLES.find(value=>value===params.get("style"))??DEFAULT_MINTBOT_STYLE;
const size=Math.min(160,Math.max(64,Number(params.get("size"))||96));
const open=document.getElementById("open") as HTMLAnchorElement;
open.href=MIBO_COMPANION_OPEN;
open.setAttribute("aria-label",params.get("open")||"MiBo");
open.title=open.getAttribute("aria-label")!;
const dragThreshold=4;
const bridge=window.miboActorState;
let frame:number|undefined,epoch=0,suppressClick=false;
let pointer:{id:number;x:number;y:number;dragging:boolean}|undefined;
function finishDrag(phase:"end"|"cancel"){
  if(!pointer)return;
  const {id,dragging}=pointer;
  pointer=undefined;epoch++;
  if(frame!==undefined)window.cancelAnimationFrame(frame);
  frame=undefined;
  open.removeAttribute("data-dragging");
  if(open.hasPointerCapture(id))open.releasePointerCapture(id);
  void bridge?.avatarDrag(phase==="end"&&dragging?"end":"cancel").catch(()=>{});
}
open.addEventListener("dragstart",event=>event.preventDefault());
open.addEventListener("pointerdown",event=>{
  if(!event.isPrimary||event.button!==0||pointer)return;
  suppressClick=false;
  if(typeof bridge?.avatarDrag!=="function")return;
  pointer={id:event.pointerId,x:event.screenX,y:event.screenY,dragging:false};
  open.setPointerCapture(event.pointerId);
  // Save the native cursor-to-window offset before crossing the movement threshold.
  const attempt=++epoch;
  void bridge.avatarDrag("begin").catch(()=>false).then(accepted=>{
    if(!accepted&&epoch===attempt)finishDrag("cancel");
  });
});
open.addEventListener("pointermove",event=>{
  if(pointer?.id!==event.pointerId)return;
  if(!(event.buttons&1)){finishDrag("end");return;}
  if(!pointer.dragging){
    if(Math.hypot(event.screenX-pointer.x,event.screenY-pointer.y)<dragThreshold)return;
    pointer.dragging=suppressClick=true;
    open.setAttribute("data-dragging","");
  }
  if(frame===undefined)frame=window.requestAnimationFrame(()=>{
    frame=undefined;
    const active=epoch;
    if(pointer)void bridge?.avatarDrag("move").catch(()=>false).then(ok=>{
      if(!ok&&active===epoch)finishDrag("cancel");
    });
  });
});
open.addEventListener("pointerup",event=>{
  if(pointer?.id!==event.pointerId)return;
  if(Math.hypot(event.screenX-pointer.x,event.screenY-pointer.y)>=dragThreshold)
    pointer.dragging=suppressClick=true;
  finishDrag("end");
});
for(const type of ["pointercancel","lostpointercapture"] as const){
  open.addEventListener(type,event=>{if(pointer?.id===event.pointerId)finishDrag("cancel");});
}
window.addEventListener("blur",()=>finishDrag("cancel"));
window.addEventListener("pagehide",()=>finishDrag("cancel"));
const root=createRoot(document.getElementById("avatar")!);
let activation=0;
const render=()=>root.render(createElement(MiBoAvatar,{size,style,companion:true,activation,stateSource:window.miboActorState}));
render();
open.addEventListener("click",event=>{
  if(event.detail!==0&&suppressClick){event.preventDefault();suppressClick=false;return;}
  activation++;render();
});
