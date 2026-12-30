import {exitAt,flightPoint,graspAt,releaseAt,type Flight} from "@shared/mibo-file-throw";
import "./flight.css";
import type {ScreenPetEffect} from "@shared/mibo-screen-effect";
import {renderScreenPetEffect} from "./screen-effect";

const tile=document.querySelector("main")!;
const sample=document.querySelector<HTMLElement>("#sample")!;
const overlay=window as Window & {miboFlight?:{once:(listener:(flight:Flight)=>void)=>void;effect:(listener:(effect:ScreenPetEffect)=>void)=>void}};
overlay.miboFlight?.effect(effect=>{renderScreenPetEffect(effect);});
overlay.miboFlight?.once(f=>{
  if(f.demo){
    sample.querySelector("b")!.textContent=f.demo;
    sample.style.transform="translate("+(f.origin.x-33)+"px,"+(f.origin.y-37)+"px)";
    sample.hidden=false;
  }
  const particles=Array.from({length:10},(_,i)=>{
    const el=document.createElement("i");
    if(i>=6)el.className="spark";
    document.body.append(el);return el;
  });
  function frame(){
    const t=Date.now()-f.start;
    if(t>exitAt+100){document.body.replaceChildren();return;}
    const p=flightPoint(f,t);
    tile.hidden=false;
    tile.style.transform="translate("+(p.x-20)+"px,"+(p.y-24)+"px) rotate("+p.rotation+"deg) scale("+p.scale+")";
    if(f.demo)sample.style.opacity=String(Math.min(1,Math.max(0,(exitAt-t)/400)));
    particles.forEach((el,i)=>{
      const trail=i<6;
      const age=(t-(t<releaseAt?graspAt:releaseAt))/320;
      const burst=age>=0&&age<1;
      const flying=t>40&&(t<graspAt||t>releaseAt);
      el.hidden=trail?!flying:!burst;
      if(el.hidden)return;
      const a=flightPoint(f,trail?t-20*(i+1):t<releaseAt?graspAt:releaseAt);
      const r=trail?0:12+age*28,angle=i*Math.PI/2+.18;
      const opacity=trail?(6-i)*.086:Math.sin(Math.PI*age)**.62;
      const tilt=trail?Math.atan2(p.y-a.y,p.x-a.x)*180/Math.PI:i*90+age*90;
      el.style.opacity=String(opacity);
      el.style.transform="translate("+(a.x-(trail?6:10)+r*Math.cos(angle))+"px,"+
        (a.y-(trail?6:10)+r*Math.sin(angle))+"px) rotate("+tilt+"deg) scale("+(trail?1-i*.12:1-age*.6)+")";
    });
    requestAnimationFrame(frame);
  }
  frame();
});
