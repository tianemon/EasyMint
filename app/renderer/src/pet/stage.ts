import {DirectionalLight,HemisphereLight,OrthographicCamera,Scene,Vector3,WebGLRenderer} from "three";
import type {CompanionActorAPI} from "@shared/mibo-desktop-companion";
import {petAvatar,sequence,type PetPerformance,type PetPart,type PetReply} from "@shared/mibo-pet";
import {disposeObject,loadPetRig} from "./rig";
import {PetActivity} from "./activity";
import {PetScore,throwPose} from "./score";
import {screenPetBeats} from "./screen-effect-score";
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
  let frame=0,last=-Infinity,rev=0,closed=false,pass=false;
  const activity=new PetActivity(petAvatar(params.get("style")??undefined));
  let toss:number|undefined;
  const anchors=rig.throwAnchors(camera);
  let mouse:{x:number;y:number}|undefined;
  let moved=false;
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
    // Keep an overlay alive only around the actual contact. Hidden or throttled
    // actor windows must never replay a decorative effect late.
    const beats=screenPetBeats(plan);
    const score=beats.some(({kind})=>kind==="fracture")?new PetScore(plan):undefined;
    for(const beat of beats){
      // Sample the same choreography as the renderer, including the action's intensity.
      // The next paint always sets its own pose before rendering.
      let strike:Vector3|undefined;
      if(beat.kind==="fracture"&&score){
        rig.animate(score.sample(beat.at),0);
        strike=rig.hammerImpact()?.project(camera);
      }
      const show=()=>{
        const delay=originTime+beat.at-Date.now();
        if(closed||dragging()||document.hidden||reduced.matches||delay< -90)return;
        const box=canvas.getBoundingClientRect();
        const pos=beat.kind==="fracture"?strike:
          (beat.kind==="tap"?new Vector3(-.6,5.55,3.6):new Vector3(0,5,2)).applyMatrix4(rig.stage.matrixWorld).project(camera);
        if(!pos)return;
        const ratio=(value:number,size:number)=>Math.max(0,Math.min(1,value/size));
        overlayRequested=true;
        void bridge.petScreenEffect?.({kind:beat.kind,
          origin:{x:ratio(box.left+(pos.x+1)*box.width*.5,innerWidth),
            y:ratio(box.top+(1-pos.y)*box.height*.5,innerHeight)},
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
    modelPlaying=source==="model";
    activity.perform(plan,performance.now(),chairTap);last=-Infinity;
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
  function size(){
    const width=Math.max(1,Math.min(container.clientWidth,container.clientHeight));
    renderer.setPixelRatio(Math.min(devicePixelRatio||1,2));
    renderer.setSize(width,width,false);
    last=-Infinity;
  }
  const observer=new ResizeObserver(size);
  function paint(now:number){
    if(dragging()){
      cancelTouch();cancelScreenEffects();activity.interrupt();rev++;
      window.clearTimeout(timer);bubble.hidden=true;
    }
    const age=toss===undefined?Infinity:Date.now()-toss;
    if(age>exitAt)toss=undefined;
    if(age>=0&&toss!==undefined)rig.animate(throwPose(age),0);
    else rig.animate(activity.sample(now),reduced.matches?0:now);
    renderer.render(scene,camera);
    last=now;
    if(mouse&&!dragging()){
      moved=false;
      previousPoint=cursorPart(mouse.x,mouse.y);
      setPass(!previousPoint);
    }
  }
  function tick(now:number){
    if(closed)return;
    const fps=toss!==undefined||(!reduced.matches&&activity.active(now))?60:moved||activity.active(now)?30:reduced.matches?1:10;
    if(!document.hidden&&now-last>=1000/fps-1)paint(now);
    frame=requestAnimationFrame(tick);
  }
  function move(event:MouseEvent){
    mouse={x:event.clientX,y:event.clientY};
    moved=true;
  }
  function leave(){
    mouse=undefined;previousPoint=undefined;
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
  const off=bridge.onPetPerformance(plan=>{
    rev++;
    if(plan){play(plan,"model");return;}
    if(!modelPlaying)return;
    modelPlaying=false;
    cancelScreenEffects();activity.interrupt();last=-Infinity;
    window.clearTimeout(timer);bubble.hidden=true;bubble.textContent="";
  });
  const offFlight=bridge.onPetFlight(start=>{
    toss=start??undefined;rev++;last=-Infinity;
    cancelScreenEffects();
    window.clearTimeout(timer);bubble.hidden=true;
    activity.interrupt();
  });
  let pushed=false;
  const offActivity=bridge.onCompanionChanged?.(state=>{
    pushed=true;activity.update(state,performance.now());last=-Infinity;
  });
  void bridge.companionState?.().then(state=>{
    if(!pushed&&!closed){activity.update(state,performance.now(),true);last=-Infinity;}
  }).catch(()=>{});
  let announcedReady=false;
  function dispose(){
    if(closed)return;
    closed=true;rev++;cancelTouch();cancelScreenEffects();
    window.clearTimeout(timer);cancelAnimationFrame(frame);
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
    setPass(true);
    frame=requestAnimationFrame(tick);
    return {touch,cancelTouch,dispose};
  }catch(error){dispose();throw error;}
}
