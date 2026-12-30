import {screenPetLife,type ScreenPetEffect} from "@shared/mibo-screen-effect";

import {glassPainter} from "./fracture";
export {fractureStrands} from "./fracture";
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
const ns="http://www.w3.org/2000/svg";
function svg<K extends keyof SVGElementTagNameMap>(tag:K,attributes:Record<string,number|string>){
  const element=document.createElementNS(ns,tag);
  for(const [key,value] of Object.entries(attributes))element.setAttribute(key,String(value));
  return element;
}

function timing(effect:ScreenPetEffect,delay:number){return effect.start-Date.now()+delay;}
function fade(element:SVGElement,effect:ScreenPetEffect){
  const duration=screenPetLife[effect.kind];
  const hold=.65;
  const anim=element.animate([{opacity:1,offset:0},{opacity:1,offset:hold},{opacity:0,offset:1}],
    {duration,delay:timing(effect,0),fill:"both"});
  void anim.finished.then(()=>element.remove(),()=>element.remove());
}
const panes=new WeakMap<HTMLElement,()=>void>();
// The preview owns exactly the live surfaces, not a list of every past
// cancellation closure (and the backing canvases they would retain).
export function clearPreviewEffects(host:HTMLElement){
  panes.get(host)?.();
  for(const layer of host.querySelectorAll(":scope > svg.mibo-screen-effect")){
    for(const animation of layer.getAnimations({subtree:true}))animation.cancel();
    layer.remove();
  }
}
function fracture(host:HTMLElement,effect:ScreenPetEffect,w:number,h:number){
  panes.get(host)?.();
  const ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(6_000_000/(w*h)));
  const layer=document.createElement("div");
  layer.className="mibo-screen-effect";
  layer.setAttribute("aria-hidden","true");
  layer.style.cssText="position:absolute;inset:0;overflow:hidden;pointer-events:none";
  function surface(width:number,height:number,x:number,y:number){
    const canvas=document.createElement("canvas");
    canvas.width=Math.ceil(width*ratio);canvas.height=Math.ceil(height*ratio);
    Object.assign(canvas.style,{position:"absolute",left:x+"px",top:y+"px",width:width+"px",height:height+"px"});
    const ctx=canvas.getContext("2d")!;
    ctx.scale(canvas.width/width,canvas.height/height);
    ctx.translate(effect.origin.x-x,effect.origin.y-y);
    layer.append(canvas);
    return ctx;
  }
  const {x,y}=effect.origin;
  const plane=surface(w,h,0,0);
  const left=Math.max(0,x-280),top=Math.max(0,y-175);
  const dust=surface(Math.max(1,Math.min(w,x+280)-left),Math.max(1,Math.min(h,y+530)-top),left,top);
  const painter=glassPainter(w,h,effect.origin,effect.start,effect.radius??10);
  let frame=0,alarm=0;
  const duration=screenPetLife.fracture;
  const stop=()=>{
    if(panes.get(host)!==stop)return;
    panes.delete(host);
    clearTimeout(alarm);cancelAnimationFrame(frame);layer.remove();
    plane.canvas.width=dust.canvas.width=0;
    fade.cancel();
  };
  panes.set(host,stop);
  function reveal(){
    const time=Date.now()-effect.start;
    if(time<0){alarm=window.setTimeout(reveal,-time);return;}
    if(time>duration)return stop();
    painter.pane(plane,time);
    if(time<900){
      dust.clearRect(-280,-175,560,705);
      painter.debris(dust,time);
      frame=requestAnimationFrame(reveal);
    }else{dust.canvas.remove();dust.canvas.width=0;}
  }
  host.append(layer);
  const fade=layer.animate([{opacity:1},{opacity:1,offset:.7},{opacity:0}],
    {duration,delay:timing(effect,0),fill:"both"});
  void fade.finished.then(stop,stop);
  reveal();

}
// Each pressure point is tied to its own hand and contact time. Short arcs
// of reflected light travel out from the palm and quickly lose contrast.
function tap(group:SVGGElement,effect:ScreenPetEffect,w:number,h:number){
  const radius=clamp((effect.radius??Math.min(w,h)*.01)*4.3,10,63);
  for(let i=0;i<2;i++){
    const ring=svg("g",{opacity:0});
    for(const [data,color,weight] of [
      ["M-1 0 A1 .88 0 0 1 .6 -.704 M1 0 A1 .88 0 0 1 -.75 .582","#203e5e",.054],
      ["M-.98 0 A.98 .858 0 0 1 .45 -.76 M.98 0 A.98 .858 0 0 1 -.78 .522","#f6feff",.048],
    ] as const){
      ring.append(svg("path",{d:data,fill:"none",stroke:color,"stroke-width":weight,
        "stroke-linecap":"round",transform:"scale("+radius+")"}));
    }
    group.append(ring);
    ring.animate([{transform:"scale(.2)",opacity:0},{opacity:i?.34:.62,offset:.14},
      {transform:"scale(1.12)",opacity:0}],{delay:timing(effect,i*91),duration:380,fill:"both",easing:"cubic-bezier(.22,.58,.29,1)"});
  }
}
function tear(group:SVGGElement,effect:ScreenPetEffect,w:number,h:number){
  const size=clamp((effect.radius??Math.min(w,h)*.01)*9,24,128);
  for(let i=0;i<15;i++){
    const sign=i%2?1:-1;
    const l=size*(.022+.028*(i%4)),dx=sign*size*(.31+(i*7%13)*.062),dy=-size*(.28+(i*11%15)*.071);
    const chip=svg("path",{d:"M0 0L.88 .14L.6 .35L.98 .91L.39 1.3L-.26 .85Z",
      fill:["#fcf0d3","#6084cb","#e7edff","#d3a361"][i%4]!,opacity:0});
    group.append(chip);
    chip.animate(Array.from({length:9},(_,j)=>{
      const t=j/8,x=dx*t*(1.89-.89*t),y=dy*t+size*1.85*t*t;
      return {transform:"translate("+x+"px,"+y+"px) rotate("+(i*57+sign*t*340)+"deg) scale("+l+","+l*Math.cos(t*9+i)+")",
        opacity:Math.min(1,t*12,(1-t)*2)};
    }),{delay:timing(effect,i*6),duration:470+i%4*46,fill:"both"});
  }
}
export function renderScreenPetEffect(effect:ScreenPetEffect,host:HTMLElement=document.body):void{
  if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  if(Date.now()-effect.start>210)return;
  // The host prewarms its window ahead of time. Only allocate backing
  // surfaces at the cue, never one display-sized canvas per queued repeat.
  if(host===document.body&&effect.start-Date.now()>12){
    window.setTimeout(()=>renderScreenPetEffect(effect,host),effect.start-Date.now()-7);
    return;
  }
  const embedded=host!==document.body;
  const w=embedded?host.clientWidth:innerWidth,h=embedded?host.clientHeight:innerHeight;
  if(!w||!h)return;
  if(effect.kind==="fracture")return fracture(host,effect,w,h);
  const layer=svg("svg",{class:"mibo-screen-effect",viewBox:`0 0 ${w} ${h}`,"aria-hidden":"true"});
  layer.style.visibility="hidden";
  const group=svg("g",{transform:`translate(${effect.origin.x} ${effect.origin.y})`});
  if(embedded)layer.style.cssText="position:absolute;inset:0;width:100%;height:100%;overflow:hidden;pointer-events:none";
  layer.append(group);host.append(layer);
  if(effect.kind==="tap")tap(group,effect,w,h);
  else tear(group,effect,w,h);
  layer.style.visibility="";
  fade(layer,effect);
}
