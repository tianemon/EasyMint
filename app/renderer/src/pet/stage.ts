import {petFrames} from "./frame-loop";
import {DirectionalLight,HemisphereLight,OrthographicCamera,Scene,WebGLRenderer} from "three";
import type {CompanionActorAPI} from "@shared/mibo-desktop-companion";
import {petAvatar,sequence,type PetPerformance,type PetPart,type PetReply} from "@shared/mibo-pet";
import {disposeObject,loadPetRig} from "./rig";
import {PetAttention} from "./attention";
import {PetActivity} from "./activity";
import {throwPose} from "./score";
import {projectContacts} from "./screen-effect-score";
import {exitAt} from "@shared/mibo-file-throw";

export class PetStageCancelled extends Error {}

export async function mountPet(container:HTMLElement,bridge:CompanionActorAPI,params:URLSearchParams,
  dragging:()=>boolean,onFailure:()=>void,signal?:AbortSignal){
  if(signal?.aborted)throw new PetStageCancelled();
  const bytes=await bridge.petAsset();
  if(bytes===null||signal?.aborted)throw new PetStageCancelled();
  const rig=await loadPetRig(bytes);
  if(signal?.aborted){disposeObject(rig.stage);throw new PetStageCancelled();}
  let renderer:WebGLRenderer;
  try{renderer=new WebGLRenderer({alpha:true,antialias:true,powerPreference:"low-power"});}
  catch(error){disposeObject(rig.stage);throw error;}
  const scene=new Scene();
  const camera=new OrthographicCamera(-6.75,6.75,6.75,-6.75,.1,80);
  camera.position.set(0,6.1,25);
  camera.lookAt(0,6.1,0);
  const key=new DirectionalLight(0xfff7ed,1.5);
  key.position.set(3,7,8);
  scene.add(rig.stage,new HemisphereLight(0xfffaf8,0xd7dafb,2.4),key);
  const canvas=renderer.domElement;
  const wrap=document.createElement("span");
  wrap.className="pet-stage";
  const bubble=document.createElement("span");
  bubble.className="pet-speech";
  wrap.append(canvas,bubble);
  const pixel=new Uint8Array(4);
  const gl=renderer.getContext();
  const reduced=matchMedia("(prefers-reduced-motion: reduce)");
  let rev=0,closed=false,pass=false;
  const activity=new PetActivity(petAvatar(params.get("style")??undefined));
  const attention=new PetAttention();
  let pointerChanged=false;
  let toss:number|undefined;
  const anchors=rig.throwAnchors(camera);
  let mouse:{x:number;y:number}|undefined;
  let previousPoint:PetPart|undefined;
  let pendingTouch:number|undefined;
  function cancelTouch(){
    window.clearTimeout(pendingTouch);
    pendingTouch=undefined;
  }
  let timer:number|undefined;
  let modelPlaying=false;
  const effects=new Set<number>();
  let overlayRequested=false;
  function cancelScreenEffects(){
    for(const timer of effects)window.clearTimeout(timer);
    effects.clear();
    if(overlayRequested)void bridge.petScreenEffect?.(null).catch(()=>false);
    overlayRequested=false;
  }
  function playScreenEffects(plan:PetPerformance,originTime:number){
    cancelScreenEffects();
    if(reduced.matches||!bridge.petScreenEffect)return;
    const contacts=projectContacts(plan,(pose,kind,second)=>{
      rig.animate(pose,0);
      return rig.screenContact(kind,second)?.project(camera);
    });
    for(const beat of contacts){
      const show=()=>{
        const delay=originTime+beat.at-Date.now();
        if(closed||dragging()||document.hidden||reduced.matches||delay< -90)return;
        const box=canvas.getBoundingClientRect();
        const pos=beat.origin;
        const ratio=(value:number,size:number)=>Math.max(0,Math.min(1,value/size));
        overlayRequested=true;
        void bridge.petScreenEffect?.({kind:beat.kind,
          origin:{x:ratio(box.left+pos.x*box.width,innerWidth),
            y:ratio(box.top+pos.y*box.height,innerHeight)},
          radius:beat.radius*Math.min(box.width,box.height)/Math.min(innerWidth,innerHeight),
          delay:Math.min(800,Math.max(0,delay)),
        }).catch(()=>false);
      };
      const load=Math.max(0,beat.at-680);
      const timer=window.setTimeout(()=>{effects.delete(timer);show();},load);
      effects.add(timer);
    }
  }
  function play(plan:PetPerformance,source:PetReply["source"]="local",chairTap=false){
    if(closed||dragging()||toss!==undefined)return;
    attention.clear();
    modelPlaying=source==="model";
    activity.perform(plan,performance.now(),chairTap);frames.wake();
    playScreenEffects(plan,Date.now());
    window.clearTimeout(timer);
    bubble.textContent=plan.bubble??"";
    bubble.hidden=!plan.bubble;
    timer=window.setTimeout(()=>{bubble.hidden=true;},Math.max(2200,(plan.bubble?.length??0)*115));
  }
  function setPass(next:boolean){
    // Electron only forwards mouse movement through ignored windows on macOS and Windows.
    if(closed||pass===next||params.get("forward")==="0")return;
    pass=next;
    void bridge.petPassThrough(next).catch(()=>false).then(ok=>{if(!ok&&next===pass)pass=!next;});
  }
  function cursorPart(x:number,y:number):PetPart|undefined{
    const box=canvas.getBoundingClientRect();
    const u=(x-box.left)/box.width,v=(y-box.top)/box.height;
    if(!(u>=0&&v>=0&&u<1&&v<1))return;
    // Read just one pixel after drawing; no DOM hit-box catches the invisible corners.
    gl.readPixels(Math.floor(u*gl.drawingBufferWidth),gl.drawingBufferHeight-1-Math.floor(v*gl.drawingBufferHeight),
      1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    if((pixel[3]??0)<32)return;
    return rig.hit(u*2-1,1-v*2,camera);
  }
  function notice(now:number,part?:PetPart){
    if(!mouse||toss!==undefined||reduced.matches||activity.active(now)||dragging())return;
    const rect=canvas.getBoundingClientRect();
    if(!rect.width||!rect.height)return;
    attention.aim(((mouse.x-rect.left)/rect.width-.5)*4.2,(.45-(mouse.y-rect.top)/rect.height)*3.75,now,part);
    frames.wake();
  }
  function size(){
    const width=Math.max(1,Math.min(container.clientWidth,container.clientHeight));
    renderer.setPixelRatio(Math.min(devicePixelRatio||1,2));
    renderer.setSize(width,width,false);
    frames.wake();
  }
  const observer=new ResizeObserver(size);
  function paint(now:number){
    if(dragging()){
      cancelTouch();attention.clear();cancelScreenEffects();activity.interrupt();rev++;
      window.clearTimeout(timer);bubble.hidden=true;
    }
    const age=toss===undefined?Infinity:Date.now()-toss;
    if(age>exitAt)toss=undefined;
    if(age>=0&&toss!==undefined)rig.animate(throwPose(age),0);
    else{
      const pose=activity.frame(now,reduced.matches);
      if(reduced.matches||activity.active(now))attention.clear();
      else attention.apply(pose,now);
      rig.animate(pose,reduced.matches?0:now);
    }
    renderer.render(scene,camera);
    if(mouse&&!dragging()){
      previousPoint=cursorPart(mouse.x,mouse.y);
      if(previousPoint&&pointerChanged)notice(now);
      pointerChanged=false;
      setPass(!previousPoint);
    }
  }
  const frames=petFrames(reduced,now=>toss!==undefined||activity.active(now)||attention.active(now),paint,
    ()=>toss!==undefined||!reduced.matches?60:30);
  function move(event:MouseEvent){
    mouse={x:event.clientX,y:event.clientY};
    pointerChanged=true;frames.wake();
  }
  function leave(){
    mouse=undefined;previousPoint=undefined;pointerChanged=false;
    if(!dragging())setPass(true);
  }
  function touch(event:MouseEvent){
    if(closed||toss!==undefined)return;
    mouse={x:event.clientX,y:event.clientY};
    paint(performance.now());
    if(!previousPoint)return;
    const part=previousPoint,id=++rev;
    // Snapshot the part on release: the actor (especially the chair) may move
    // before we can distinguish a single tap from a double-click.
    cancelTouch();
    if(event.detail===0){react(part,id);return;}
    notice(performance.now(),part);
    pendingTouch=window.setTimeout(()=>{
      pendingTouch=undefined;
      if(!closed&&!dragging()&&toss===undefined&&id===rev)react(part,id);
    },350);
  }
  function react(part:PetPart,id:number){
    // Don’t erase the preceding pose for a one-frame blink on a local reply.
    const ack=window.setTimeout(()=>{
      if(id===rev&&part!=="chair"&&!activity.active(performance.now()))play(sequence("blink"));
    },160);
    void bridge.petTouch(part).then(reply=>{
      if(!closed&&id===rev&&reply)play(reply.performance,reply.source,part==="chair"&&reply.source!=="model");
    }).catch(()=>{if(!closed&&id===rev)play(sequence("nod"),"fallback");}).finally(()=>window.clearTimeout(ack));
  }
  function cancelHiddenEffects(){
    if(document.hidden||reduced.matches){attention.clear();cancelScreenEffects();}
  }
  const off=bridge.onPetPerformance(plan=>{
    rev++;
    if(plan){play(plan,"model");return;}
    if(!modelPlaying)return;
    modelPlaying=false;
    cancelScreenEffects();activity.interrupt();frames.wake();
    window.clearTimeout(timer);bubble.hidden=true;bubble.textContent="";
  });
  const offFlight=bridge.onPetFlight(start=>{
    attention.clear();toss=start??undefined;rev++;frames.wake();
    cancelScreenEffects();
    window.clearTimeout(timer);bubble.hidden=true;
    activity.interrupt();
  });
  let pushed=false;
  const offActivity=bridge.onCompanionChanged?.(state=>{
    pushed=true;
    if(activity.update(state,performance.now()))frames.wake();
  });
  void bridge.companionState?.().then(state=>{
    if(!pushed&&!closed&&activity.update(state,performance.now(),true))frames.wake();
  }).catch(()=>{});
  let announcedReady=false;
  function dispose(){
    if(closed)return;
    closed=true;rev++;cancelTouch();cancelScreenEffects();
    window.clearTimeout(timer);frames.dispose();
    document.removeEventListener("visibilitychange",cancelHiddenEffects);
    reduced.removeEventListener("change",cancelHiddenEffects);
    observer.disconnect();off();offFlight();offActivity?.();
    window.removeEventListener("mousemove",move);
    document.removeEventListener("mouseleave",leave);
    window.removeEventListener("pagehide",dispose);
    canvas.removeEventListener("webglcontextlost",lost);
    if(announcedReady)void bridge.petReady(false).catch(()=>{});
    disposeObject(scene);renderer.dispose();wrap.remove();
  }
  function lost(){dispose();onFailure();}
  try{
    container.replaceChildren(wrap);
    size();observer.observe(container);
    bubble.hidden=true;
    paint(performance.now());
    const crown=rig.headTop(camera),box=canvas.getBoundingClientRect();
    const head={x:Math.max(0,Math.min(1,(box.left+(crown.x+1)*box.width*.5)/innerWidth)),
      y:Math.max(0,Math.min(1,(box.top+(1-crown.y)*box.height*.5)/innerHeight))};
    announcedReady=await bridge.petReady(true,reduced.matches?undefined:anchors,head);
    if(!announcedReady||signal?.aborted)throw new PetStageCancelled();
    window.addEventListener("mousemove",move);
    document.addEventListener("mouseleave",leave);
    canvas.addEventListener("webglcontextlost",lost);
    window.addEventListener("pagehide",dispose,{once:true});
    document.addEventListener("visibilitychange",cancelHiddenEffects);
    reduced.addEventListener("change",cancelHiddenEffects);
    setPass(true);
    frames.wake();
    return {touch,cancelTouch,dispose};
  }catch(error){dispose();throw error;}
}
