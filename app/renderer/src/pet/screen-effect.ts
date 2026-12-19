import {screenPetLife,type ScreenPetEffect} from "@shared/mibo-screen-effect";
import type {Point} from "@shared/mibo-file-throw";

type Strand={points:Point[];width:number;alpha:number};
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));
const ns="http://www.w3.org/2000/svg";
function svg<K extends keyof SVGElementTagNameMap>(tag:K,attributes:Record<string,number|string>){
  const element=document.createElementNS(ns,tag);
  for(const [key,value] of Object.entries(attributes))element.setAttribute(key,String(value));
  return element;
}

// Coordinates in CSS pixels relative to the mallet cap. The pane is the display,
// not the square actor scene. Ray/edge intersections keep fracture endpoints legible
// even from the bottom corners, where half the possible long spokes would be clipped.
export function fractureStrands(w:number,h:number,origin:Point):Strand[]{
  const radius=clamp(Math.min(w,h)*.77,290,990);
  const at=(angle:number,r:number):Point=>({x:Math.cos(angle)*r,y:Math.sin(angle)*r});
  const limit=(angle:number)=>{
    const {x,y}=at(angle,1);
    return Math.min(x>0?(w-origin.x)/x:-origin.x/x,y>0?(h-origin.y)/y:-origin.y/y);
  };
  const edges:Strand[]=[];
  const inside=(p:Point)=>({x:clamp(p.x,2-origin.x,w-origin.x-2),y:clamp(p.y,2-origin.y,h-origin.y-2)});
  const spokes:Array<{angle:number;points:Point[];length:number}>=[];
  for(let i=0;i<13;i++){
    const angle=i*2*Math.PI/13+.046+Math.sin(i*7.7)*.16;
    const length=Math.min(limit(angle)-2,radius*(.65+.43*(.5+.5*Math.sin(i*5.26+.45))));
    if(length<18)continue;
    const nodes=Array.from({length:9},(_,j)=>{
      const r=length*Math.pow(j/8,1.18);
      const skew=j===0?0:(1-j/10)*(.029*Math.sin(i*7.63+j*5.61)+.085*(j%2===0?1:-1));
      const p=at(angle+skew,r);
      return {x:clamp(p.x,2-origin.x,w-origin.x-2),y:clamp(p.y,2-origin.y,h-origin.y-2)};
    });
    spokes.push({angle,points:nodes,length});
    const main=1.35+(i%4)*.19;
    for(let j=1;j<nodes.length;j++){
      edges.push({points:[nodes[j-1]!,nodes[j]!],width:main*(1-j*.068),alpha:1-j*.037});
    }
    for(const j of [2,4,6]){
      const from=nodes[j]!;
      const fork=angle+(j===4?-1:1)*(i%2?-1:1)*(.28+.08*(i%4));
      const ext=length*(.21+j*.022);
      const point=(r:number,a:number)=>{
        const p=at(a,r);
        return {x:clamp(from.x+p.x,2-origin.x,w-origin.x-2),y:clamp(from.y+p.y,2-origin.y,h-origin.y-2)};
      };
      edges.push({points:[from,point(ext*.41,fork+.14),point(ext*.72,fork-.04),point(ext,fork+.16)],
        width:.73,alpha:.70});
    }
  }
  // Broken polygon arcs link some spokes. Gaps keep this from looking like
  // an evenly spaced spiderweb or a radial loading spinner.
  for(let i=0;i<spokes.length;i++){
    const a=spokes[i]!,b=spokes[(i+1)%spokes.length]!;
    const angle=(b.angle-a.angle+2*Math.PI)%(2*Math.PI);
    if(angle>.75||Math.min(a.length,b.length)<45)continue;
    for(const j of [1,2,3,4]){
      if((i*7+j*5)%8<2)continue;
      const start=a.points[j]!,end=b.points[j+(i%3===0&&j<4?1:0)]!;
      const mid={x:(start.x+end.x)*.43,y:(start.y+end.y)*.43};
      edges.push({points:[start,mid,end],width:j===1?.92:.66,alpha:.7-j*.05});
    }
  }
  // The cap crushes a small, irregular patch before the long splits propagate.
  // Uneven interlocking flakes give the centre fine detail without a white flash.
  for(let ring=0;ring<3;ring++){
    const scale=[12,25,49][ring]!;
    for(let i=0;i<12;i++){
      const angle=i*Math.PI/6+ring*.15;
      const next=angle+Math.PI/6;
      const dist=scale*(.84+.30*Math.sin(i*5.3+ring*.9));
      const a=inside(at(angle,dist));
      const b=inside(at(next,scale*(.84+.30*Math.sin((i+1)*5.3+ring*.9))));
      const c=inside(at(angle+.24,dist*(1.08+.21*Math.cos(i*6.2+ring))));
      edges.push({points:[a,c,b],width:.42+(i%3)*.17,alpha:.62-ring*.105});
      if(i%3!==1)edges.push({points:[inside(at(angle-.08,dist*.62)),a,inside(at(angle+.09,dist*1.32))],
        width:.48,alpha:.69-ring*.095});
    }
  }
  return edges;
}

function timing(effect:ScreenPetEffect,delay:number){return effect.start-Date.now()+delay;}
function fade(element:SVGElement,effect:ScreenPetEffect){
  const duration=screenPetLife[effect.kind];
  const hold=effect.kind==="fracture"?.76:.65;
  const anim=element.animate([{opacity:1,offset:0},{opacity:1,offset:hold},{opacity:0,offset:1}],
    {duration,delay:timing(effect,0),fill:"both"});
  void anim.finished.then(()=>element.remove(),()=>element.remove());
}
function path(points:Point[]){return points.map((p,i)=>(i?"L":"M")+p.x.toFixed(2)+" "+p.y.toFixed(2)).join(" ");}
function fracture(group:SVGGElement,effect:ScreenPetEffect,w:number,h:number){
  const edges=fractureStrands(w,h,effect.origin);
  const defs=svg("defs",{});group.append(defs);
  // Reveal each fracture family with one expanding radial clip, not several
  // hundred CSS animations. The old fractures never wobble or shift as the
  // advancing tips split.
  for(const [count,delay,duration] of [[2,0,156],[3,27,151],[4,59,163]] as const){
    const family=edges.filter(edge=>edge.points.length===count);
    const clip=svg("clipPath",{id:`mibo-fracture-reveal-${count}`,clipPathUnits:"userSpaceOnUse"});
    const radius=Math.max(0,...family.flatMap(edge=>edge.points.map(p=>Math.hypot(p.x,p.y))))+3;
    const ring=svg("circle",{cx:0,cy:0,r:0});clip.append(ring);defs.append(clip);
    ring.animate([{r:"0px"},{r:`${radius*.47}px`,offset:.22},{r:`${radius}px`}],
      {delay:timing(effect,delay),duration,fill:"both",easing:"cubic-bezier(.12,.52,.3,1)"});
    const pair=svg("g",{"clip-path":`url(#mibo-fracture-reveal-${count})`,fill:"none","stroke-linecap":"round"});
    const shadow=svg("g",{transform:"translate(.9 1.2)",stroke:"#1c3049"});
    const light=svg("g",{stroke:"#effaff"});
    pair.append(shadow,light);group.append(pair);
    for(const edge of family){
      const d=path(edge.points);
      shadow.append(svg("path",{d,"stroke-width":edge.width+.88,opacity:edge.alpha*.70}));
      light.append(svg("path",{d,"stroke-width":edge.width,opacity:edge.alpha}));
    }
  }
  // Some facets stay in the pane; only the small pieces around the cap fall away.
  const facets=svg("g",{opacity:0});
  for(let i=0;i<22;i++){
    const a=i*2.399,b=a+.25+i%4*.16,r=12+i%6*12;
    const p={x:Math.cos(a)*r,y:Math.sin(a)*r};
    const q={x:Math.cos(b)*r*1.45,y:Math.sin(b)*r*1.45};
    const u={x:Math.cos(b+.18)*r*.77,y:Math.sin(b+.18)*r*.77};
    facets.append(svg("path",{d:path([p,q,u])+"Z",fill:i%2?"#ecfcff":"#32445d",
      "fill-opacity":.13+i%4*.034,stroke:i%2?"#eaf8ff":"#344359","stroke-opacity":.29,"stroke-width":.62}));
  }
  group.prepend(facets);
  facets.animate([{opacity:0},{opacity:.83,offset:.3},{opacity:.68}],
    {delay:timing(effect,20),duration:440,fill:"both"});
  for(let i=0;i<21;i++){
    const angle=i*2.399;
    const dx=Math.cos(angle),dy=Math.sin(angle);
    const size=3+i%4*1.2,start=10+i%5*6;
    const shard=svg("path",{d:"M0 "+(-size)+"L"+size+" "+(size*.45)+"L"+(-size*.42)+" "+size+"Z",
      fill:i%4===0?"#bee0ef":"#f3fbff",stroke:"#849bb388","stroke-width":.55,opacity:0});
    group.append(shard);
    shard.animate([
      {transform:`translate(${dx*start}px,${dy*start}px) rotate(${i*21}deg)`,opacity:0},
      {opacity:.86,offset:.15},
      {transform:`translate(${dx*(50+i%6*14)}px,${dy*(45+i%6*12)+42}px) rotate(${i*41+140}deg)`,opacity:0},
    ],{delay:timing(effect,28+i%5*11),duration:680+i%3*160,fill:"both",easing:"cubic-bezier(.12,.54,.31,1)"});
  }
}
function panePressure(group:SVGGElement,effect:ScreenPetEffect,radius:number){
  // The ring is the impact; these two small, offset contact patches are the
  // bits of the pane that still look pressed when MiBo leans, climbs and lets go.
  // Interrupted edge highlights suggest pressure, not two stickers on the screen.
  const defs=svg("defs",{});
  const mist=svg("radialGradient",{id:"mibo-pane-pressure"});
  for(const [offset,alpha] of [["0%",".27"],["62%",".16"],["100%","0"]]){
    mist.append(svg("stop",{offset:offset!,"stop-color":"#d5f2ff","stop-opacity":alpha!}));
  }
  defs.append(mist);group.append(defs);
  const scale=radius/74;
  for(const [side,delay] of [[-1,38],[1,307]] as const){
    const anchor=svg("g",{
      transform:`translate(${radius*.42*side} ${side===-1?-radius*.15:radius*.015}) scale(${scale})`,
      "data-pane-contact":side,
    });
    const motion=svg("g",{opacity:0});
    const compression=svg("ellipse",{rx:24,ry:23,fill:"url(#mibo-pane-pressure)",transform:`rotate(${side*19})`});
    const pathData="M-10 6C-15 0 -16 -6 -12 -12M-4 -15Q3 -20 10 -15M11 9Q4 14 -4 12";
    const reflected=svg("path",{d:pathData,fill:"none",stroke:"#6f93af","stroke-opacity":.58,
      "stroke-linecap":"round","stroke-width":2.8,transform:"translate(.7 .8)"});
    const highlight=svg("path",{d:pathData,fill:"none",stroke:"#f1fbff","stroke-opacity":.78,"stroke-linecap":"round","stroke-width":1.35});
    motion.append(compression,reflected,highlight);
    anchor.append(motion);group.append(anchor);
    motion.animate([
      {transform:"translateY(0px) scale(.76, 1.05)",opacity:0},
      {transform:"translateY(0px) scale(1.08, .89)",opacity:.86,offset:.15},
      {transform:"translateY(-3px) scale(1.02, .97)",opacity:.72,offset:.47},
      {transform:`translate(${side*4}px, 4px) scale(.93, 1.12)`,opacity:.53,offset:.74},
      {transform:`translate(${side*10}px, 12px) scale(.77, 1.19)`,opacity:0},
    ],{delay:timing(effect,delay),duration:1070-delay*.18,fill:"both"});
  }
}

function tap(group:SVGGElement,effect:ScreenPetEffect,w:number,h:number){
  const radius=clamp(Math.min(w,h)*.096,47,108);
  // Local ripples dissipate before the two contact patches release.
  for(let i=0;i<3;i++){
    const ring=svg("ellipse",{cx:0,cy:0,rx:radius,ry:radius*.68,fill:"none",
      stroke:i%2?"#a7d6eb":"#e7f9ff","stroke-width":i===0?2.7:1.55,opacity:0});
    group.append(ring);
    ring.animate([{transform:"scale(.12)",opacity:0},{opacity:.93-i*.12,offset:.28},{opacity:.68-i*.12,offset:.57},{transform:`scale(${1.12+i*.11})`,opacity:0}],
      {delay:timing(effect,i*79),duration:480,fill:"both",easing:"cubic-bezier(.12,.55,.2,1)"});
  }
  panePressure(group,effect,radius);
  const mark=svg("path",{d:"M-15 2Q-8 -12 9 -14M-9 8Q-5 1 1 -1",fill:"none",stroke:"#f4fdff",
    "stroke-width":1.8,"stroke-linecap":"round",opacity:0});
  group.append(mark);
  mark.animate([{transform:"scale(.68)",opacity:0},{opacity:.88,offset:.25},{transform:"scale(1.4)",opacity:0}],
    {delay:timing(effect,0),duration:280,fill:"both"});
}
function tear(group:SVGGElement,effect:ScreenPetEffect,w:number,h:number){
  const size=clamp(Math.min(w,h)*.18,95,190);
  for(let i=0;i<18;i++){
    const sign=i%2?1:-1,a=(i%7-3)*.28,s=4+i%5;
    const chip=svg("path",{d:`M-${s} -${s}L${s} -${s*.42}L${s*.3} ${s}L-${s*.74} ${s*.5}Z`,
      fill:["#dbad6a","#8da6d2","#7f90c5","#f4dba7"][i%4]!,stroke:i%2?"#5d78a9bd":"#836335ad","stroke-width":.8,opacity:0});
    group.append(chip);
    chip.animate([
      {transform:`translate(${sign*13}px, 0px) rotate(${i*19}deg)`,opacity:0},
      {opacity:.92,offset:.16},{opacity:.70,offset:.57},
      {transform:`translate(${sign*Math.cos(a)*size*(.4+(i%5)*.13)}px,${Math.sin(a)*size+size*.6}px) rotate(${i*41+155}deg)`,opacity:0},
    ],{delay:timing(effect,i%4*17),duration:495+i%3*49,fill:"both",easing:"cubic-bezier(.13,.63,.32,1)"});
  }
}
export function renderScreenPetEffect(effect:ScreenPetEffect){
  if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  if(Date.now()-effect.start>210)return;
  const w=innerWidth,h=innerHeight;
  const layer=svg("svg",{class:"mibo-screen-effect",viewBox:`0 0 ${w} ${h}`,"aria-hidden":"true"});
  layer.style.visibility="hidden";
  const group=svg("g",{transform:`translate(${effect.origin.x} ${effect.origin.y})`});
  layer.append(group);document.body.append(layer);
  if(effect.kind==="fracture")fracture(group,effect,w,h);
  else if(effect.kind==="tap")tap(group,effect,w,h);
  else tear(group,effect,w,h);
  layer.style.visibility="";
  fade(layer,effect);
}
