import {MIBO_COMPANION_OPEN} from "@shared/mibo-desktop-companion";
import "./mibo-companion.css";

const params=new URLSearchParams(location.search);
const open=document.getElementById("open") as HTMLAnchorElement;
open.href=MIBO_COMPANION_OPEN;
open.setAttribute("aria-label",params.get("open")||"MiBo");
const dragThreshold=4;
const bridge=window.miboActorState;
let frame:number|undefined,epoch=0,suppressClick=false;
let pointer:{id:number;x:number;y:number;dragging:boolean;wheel:boolean}|undefined;
function finishDrag(phase:"end"|"cancel"){
  if(!pointer)return;
  const {id,dragging,wheel}=pointer;
  pointer=undefined;epoch++;
  if(frame!==undefined)window.cancelAnimationFrame(frame);
  frame=undefined;
  open.removeAttribute("data-dragging");
  if(open.hasPointerCapture(id))open.releasePointerCapture(id);
  if(wheel){
    void bridge?.avatarDrag(phase==="end"&&dragging?"wheel-arm":"wheel-cancel").catch(()=>{});
    return;
  }
  void bridge?.avatarDrag(phase==="end"&&dragging?"end":"cancel").catch(()=>{});
}
open.addEventListener("dragstart",event=>event.preventDefault());
open.addEventListener("pointerdown",event=>{
  if(!event.isPrimary||event.button!==0||pointer)return;
  pet?.cancelTouch();
  suppressClick=false;
  if(typeof bridge?.avatarDrag!=="function")return;
  if(event.altKey&&(!pet||event.pointerType==="touch")){event.preventDefault();suppressClick=true;return;}
  const wheel=event.altKey;
  pointer={id:event.pointerId,x:event.screenX,y:event.screenY,dragging:false,wheel};
  if(wheel){event.preventDefault();suppressClick=true;}
  open.setPointerCapture(event.pointerId);
  // Save the native cursor-to-window offset before crossing the movement threshold.
  const attempt=++epoch;
  void bridge.avatarDrag(wheel?"wheel-track":"begin").catch(()=>false).then(accepted=>{
    if(!accepted&&epoch===attempt)finishDrag("cancel");
  });
});
open.addEventListener("pointermove",event=>{
  if(pointer?.id!==event.pointerId)return;
  if(pointer.wheel&&!pointer.dragging&&!event.altKey){finishDrag("cancel");return;}
  if(!(event.buttons&1)){finishDrag("end");return;}
  if(!pointer.dragging){
    if(Math.hypot(event.screenX-pointer.x,event.screenY-pointer.y)<dragThreshold)return;
    pointer.dragging=suppressClick=true;
    if(pointer.wheel){
      const active=epoch;
      void bridge?.avatarDrag("wheel-begin").catch(()=>false).then(ok=>{
        if(!ok&&active===epoch)finishDrag("cancel");
      });
      return;
    }
    open.setAttribute("data-dragging","");
  }
  if(pointer.wheel)return;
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
  if(pointer.wheel){finishDrag("end");return;}
  if(Math.hypot(event.screenX-pointer.x,event.screenY-pointer.y)>=dragThreshold)
    pointer.dragging=suppressClick=true;
  finishDrag("end");
});
for(const type of ["pointercancel","lostpointercapture"] as const){
  open.addEventListener(type,event=>{if(pointer?.id===event.pointerId)finishDrag("cancel");});
}
window.addEventListener("blur",()=>finishDrag("cancel"));
const stageLifetime=new AbortController();
window.addEventListener("pagehide",()=>{
  stageLifetime.abort();
  finishDrag("cancel");
},{once:true});
window.addEventListener("keydown",event=>{
  if(event.key==="Escape"&&pointer?.wheel){
    event.preventDefault();finishDrag("cancel");
  }
});
window.addEventListener("keyup",event=>{
  if(event.key==="Alt"&&pointer?.wheel&&!pointer.dragging)finishDrag("cancel");
});
const avatar=document.getElementById("avatar")!;
let pet:Awaited<ReturnType<typeof import("./pet/stage").mountPet>>|undefined;
function status(message:string,loading=false){
  const label=document.createElement("span");
  label.className=loading?"pet-message pet-loading":"pet-message";
  label.textContent=message;
  avatar.replaceChildren(label);
}
let controlsHint: HTMLSpanElement | undefined;
function fallback(){
  pet=undefined;
  controlsHint?.remove();
  controlsHint=undefined;
  open.removeAttribute("aria-description");
  status(params.get("unavailable")??"MiBo");
}
avatar.classList.add("pet-active");
status("…",true);
if(bridge){
  void import("./pet/stage").then(async ({mountPet,PetStageCancelled})=>{
    try{
      return await mountPet(avatar,bridge,params,()=>!!(pointer?.dragging||pointer?.wheel),fallback,stageLifetime.signal);
    }catch(error){
      if(!(error instanceof PetStageCancelled))throw error;
    }
  }).then(active=>{
      if(!active||stageLifetime.signal.aborted){active?.dispose();return;}
      pet=active;
      const hint=params.get("interact");
      if(!hint)return;
      open.setAttribute("aria-description",hint);
      controlsHint=document.createElement("span");
      controlsHint.className="pet-message pet-controls-hint";
      controlsHint.textContent=hint;
      controlsHint.setAttribute("aria-hidden","true");
      open.append(controlsHint);
    }).catch(error=>{
      if(stageLifetime.signal.aborted)return;
      console.warn("[MiBo] 3D unavailable",error);fallback();
    });
}else fallback();
open.addEventListener("click",event=>{
  if(event.detail!==0&&suppressClick){event.preventDefault();suppressClick=false;return;}
  if(!pet||event.detail===0)return; // keyboard activation keeps the normal link
  if(event.detail===2){pet.cancelTouch();return;} // existing guarded open link
  event.preventDefault();
  if(event.detail===1)pet.touch(event);
});
