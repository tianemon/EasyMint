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
  const head=container.dataset.framing==="head";
  const reduced=matchMedia("(prefers-reduced-motion: reduce)");
  let disposed=false,last=-Infinity,frame=0;
  let release:(()=>void)|undefined;
  function update(value:MintBotCompanionState,snapshot=false){
    if(disposed)return;
    activity.update(value,performance.now(),snapshot);
    last=-Infinity;
  }
  let queued:PetPerformance|undefined;
  function play(plan:PetPerformance){
    if(disposed)return;
    if(container.dataset.pet!=="ready"){queued=plan;return;}
    activity.perform(plan,performance.now());
    last=-Infinity;
  }
  function close(){
    if(disposed)return;
    disposed=true;
    cancelAnimationFrame(frame);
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
    const height=head?7.15:4.94;
    camera.position.set(0,height,25);
    camera.lookAt(0,height,0);
    function resize(){
      const w=Math.max(1,container.clientWidth),h=Math.max(1,container.clientHeight);
      const factor=Math.min(2,devicePixelRatio||1,650/Math.max(w,h));
      renderer.setPixelRatio(factor);
      renderer.setSize(w,h,false);
      const span=head?(avatar==="energy"?3.42:2.82):5.3;
      camera.right=span*Math.max(1,w/h);camera.top=span*Math.max(1,h/w);
      camera.bottom=-camera.top;camera.left=-camera.right;camera.updateProjectionMatrix();
      last=-Infinity;
    }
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
    function tick(now:number){
      if(disposed)return;
      const fps=reduced.matches?1:activity.active(now)?30:8;
      if(!document.hidden&&now-last>=1000/fps-1){
        rig.animate(activity.sample(now),reduced.matches?0:now);
        renderer.render(scene,camera);
        last=now;
      }
      frame=requestAnimationFrame(tick);
    }
    tick(performance.now());
  }
  if(state)update(state,true);
  void start().catch(lost);
  return Object.assign(close,{update,play});
}
