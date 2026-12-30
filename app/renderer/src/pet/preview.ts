import {projectContacts,type ContactFrame} from "./screen-effect-score";
import {clearPreviewEffects,renderScreenPetEffect} from "./screen-effect";
import {pulse} from "./motion";
import {petFrames} from "./frame-loop";
import {DirectionalLight,HemisphereLight,OrthographicCamera,Scene,WebGLRenderer} from "three";
import {petAvatar,type PetPerformance} from "@shared/mibo-pet";
import type {MintBotCompanionState} from "@shared/mintbot";
import {PetActivity} from "./activity";
import {disposeObject,loadPetRig} from "./rig";

// This surface does not receive pet control or file-transfer capabilities. It
// mounts a single selected model; unmount also invalidates a pending IPC read.
export function mountPetPreview(container:HTMLElement,style:string,state?:MintBotCompanionState){
  const avatar=petAvatar(style);
  const activity=new PetActivity(avatar);
  const reduced=matchMedia("(prefers-reduced-motion: reduce)");
  let disposed=false;
  let frames:ReturnType<typeof petFrames>|undefined;
  let release:(()=>void)|undefined;
  function update(value:MintBotCompanionState,snapshot=false){
    if(disposed)return;
    if(activity.update(value,performance.now(),snapshot))frames?.wake();
  }
  let queued:PetPerformance|undefined;
  let prepare:((plan:PetPerformance)=>ContactFrame[])|undefined;
  let contacts:ContactFrame[]=[],startTime=0;
  function clearEffects(){
    clearPreviewEffects(container);
    contacts=[];
  }
  function play(plan:PetPerformance){
    if(disposed)return;
    if(container.dataset.pet!=="ready"){queued=plan;return;}
    clearEffects();
    startTime=performance.now();
    activity.perform(plan,startTime);
    if(!reduced.matches)contacts=prepare?.(plan)??[];
    frames?.wake();
  }
  function close(){
    if(disposed)return;
    disposed=true;
    clearEffects();
    frames?.dispose();
    release?.();
    container.replaceChildren();
    delete container.dataset.pet;
  }
  function lost(){
    if(disposed)return;
    close();
    container.dataset.pet="unavailable";
    container.textContent="⚠";
  }
  async function start(){
    container.dataset.pet="loading";
    container.textContent="…";
    const read=window.electronAPI?.mintBot?.petPreviewAsset;
    if(!read)throw new Error("No local MiBo asset bridge");
    const bytes=await read(avatar);
    if(disposed)return;
    const rig=await loadPetRig(bytes);
    if(disposed){disposeObject(rig.stage);return;}
    const scene=new Scene();
    release=()=>disposeObject(rig.stage);
    const renderer=new WebGLRenderer({alpha:true,antialias:true,powerPreference:"low-power"});
    const canvas=renderer.domElement;
    const camera=new OrthographicCamera(-1,1,1,-1,.1,80);
    const key=new DirectionalLight(0xfff7ed,1.5);
    key.position.set(3,7,8);
    scene.add(rig.stage,new HemisphereLight(0xfffaf8,0xd7dafb,2.4),key);
    camera.position.set(0,5.1,25);
    camera.lookAt(0,5.1,0);
    let width=1,height=1,framing=-1;
    function frameCamera(zoomOut:number){
      if(zoomOut===framing)return;
      framing=zoomOut;
      const span=5.46+zoomOut*1.29;
      camera.position.y=5.1+zoomOut;
      camera.right=span*Math.max(1,width/height);camera.top=span*Math.max(1,height/width);
      camera.bottom=-camera.top;camera.left=-camera.right;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
    }
    function resize(){
      width=Math.max(1,container.clientWidth);height=Math.max(1,container.clientHeight);
      const factor=Math.min(2,devicePixelRatio||1,650/Math.max(width,height));
      renderer.setPixelRatio(factor);
      renderer.setSize(width,height,false);
      framing=-1;frameCamera(0);
      frames?.wake();
    }
    const wide=(hammer:number,glass:number)=>Math.max(pulse(hammer,0,.245,.78,1),pulse(glass,0,.15,.8,1));
    prepare=plan=>projectContacts(plan,(pose,kind,second)=>{
      frameCamera(wide(pose.hammer,pose.glass));
      rig.animate(pose,0);
      return rig.screenContact(kind,second)?.project(camera);
    });
    const observer=new ResizeObserver(resize);
    release=()=>{
      canvas.removeEventListener("webglcontextlost",lost);
      observer.disconnect();
      disposeObject(scene);
      renderer.dispose();
      renderer.forceContextLoss();
    };
    canvas.addEventListener("webglcontextlost",lost);
    container.replaceChildren(canvas);
    container.dataset.pet="ready";
    resize();observer.observe(container);
    if(queued){play(queued);queued=undefined;}
    function paint(now:number){
      const pose=activity.frame(now,reduced.matches);
      frameCamera(wide(pose.hammer,pose.glass));
      rig.animate(pose,reduced.matches?0:now);
      renderer.render(scene,camera);
      if(reduced.matches){clearEffects();return;}
      while(contacts.length&&contacts[0]!.at<=now-startTime){
        const event=contacts.shift()!;
        renderScreenPetEffect({
          kind:event.kind,start:Date.now()-(now-startTime-event.at),
          origin:{x:event.origin.x*width,y:event.origin.y*height},
          radius:event.radius*Math.min(width,height),
        },container);
      }
    }
    frames=petFrames(reduced,now=>activity.active(now),paint,()=>30);
    paint(performance.now());
    frames.wake();
  }
  if(state)update(state,true);
  void start().catch(lost);
  return Object.assign(close,{update,play});
}
