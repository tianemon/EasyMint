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
const grip=document.getElementById("grip")!;
grip.title=params.get("drag")||"MiBo";
let hideTimer:number|undefined,frame:number|undefined,pointer:number|undefined,epoch=0;
// DEV can hot-load this page while an older native process is still running.
const bridge=typeof window.miboActorState?.gripDrag==="function"?window.miboActorState:undefined;
document.body.toggleAttribute("data-custom-grip",!!bridge);
function showGrip(){
  window.clearTimeout(hideTimer);
  document.body.setAttribute("data-grip-visible","");
}
function scheduleHide(){
  window.clearTimeout(hideTimer);
  if(pointer===undefined)hideTimer=window.setTimeout(()=>document.body.removeAttribute("data-grip-visible"),2000);
}
for(const el of [open,grip]){
  el.addEventListener("pointerenter",event=>{if(event.pointerType!=="touch")showGrip();});
  el.addEventListener("pointerleave",event=>{if(event.pointerType!=="touch")scheduleHide();});
}
function finishDrag(phase:"end"|"cancel"){
  if(pointer===undefined)return;
  const id=pointer;pointer=undefined;epoch++;
  if(frame!==undefined)window.cancelAnimationFrame(frame);
  frame=undefined;
  grip.removeAttribute("data-dragging");
  if(grip.hasPointerCapture(id))grip.releasePointerCapture(id);
  void bridge?.gripDrag(phase).catch(()=>{});
  if(grip.matches(":hover")||open.matches(":hover"))showGrip();else scheduleHide();
}
grip.addEventListener("pointerdown",event=>{
  if(!bridge||!event.isPrimary||event.button!==0||pointer!==undefined)return;
  event.preventDefault();
  grip.setPointerCapture(event.pointerId);pointer=event.pointerId;
  const attempt=++epoch;
  showGrip();grip.setAttribute("data-dragging","");
  void bridge.gripDrag("begin").catch(()=>false).then(accepted=>{
    if(!accepted&&epoch===attempt)finishDrag("cancel");
  });
});
grip.addEventListener("pointermove",event=>{
  if(pointer!==event.pointerId)return;
  if(!(event.buttons&1)){finishDrag("end");return;}
  if(frame===undefined)frame=window.requestAnimationFrame(()=>{
    frame=undefined;
    const active=epoch;
    if(pointer!==undefined)void bridge?.gripDrag("move").catch(()=>false).then(ok=>{
      if(!ok&&active===epoch)finishDrag("cancel");
    });
  });
});
grip.addEventListener("pointerup",event=>{if(pointer===event.pointerId)finishDrag("end");});
for(const type of ["pointercancel","lostpointercapture"] as const){
  grip.addEventListener(type,event=>{if(pointer===event.pointerId)finishDrag("cancel");});
}
window.addEventListener("blur",()=>finishDrag("cancel"));
window.addEventListener("pagehide",()=>{finishDrag("cancel");window.clearTimeout(hideTimer);});
const root=createRoot(document.getElementById("avatar")!);
let activation=0;
const render=()=>root.render(createElement(MiBoAvatar,{size,style,companion:true,activation,stateSource:window.miboActorState}));
render();
open.addEventListener("click",()=>{activation++;render();});
