import type {Point} from "@shared/mibo-file-throw";
import {ramp} from "./motion";

const tau=2*Math.PI;
const clamp=(x:number,min:number,max:number)=>Math.max(min,Math.min(max,x));
const at=(a:number,r:number):Point=>({x:Math.cos(a)*r,y:Math.sin(a)*r});
const length=(p:Point)=>Math.hypot(p.x,p.y);
const along=(a:Point,b:Point,t:number)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
type Edge={points:Point[];width:number;alpha:number;time:number;shine:number};
type Flake={points:Point[];time:number;albedo:number};

// Each strike has its own stress pattern. Never resample a crack while it grows.
function noise(seed:number){
  let n=(seed|0)||877;
  return ()=>{
    n^=n<<13;n^=n>>>17;n^=n<<5;
    return (n>>>0)/4294967296;
  };
}

/** Plane-local coordinates in CSS pixels. Extra fracture lines terminate on
 * existing edges. Clip at the first intersection, never slide along a bezel. */
export function fracturePattern(w:number,h:number,origin:Point,seed=877,toolRadius=10){
  const rand=noise(seed),jitter=()=>rand()*2-1;
  const radius=clamp(Math.min(w,h)*.89,95,1150);
  const unit=clamp(toolRadius,4,19);
  const heavy:Edge[]=[],flakes:Flake[]=[];
  const inner={x:clamp(origin.x,1,w-1)-origin.x,y:clamp(origin.y,1,h-1)-origin.y};
  function crop(a:Point,b:Point){
    const dx=b.x-a.x,dy=b.y-a.y;
    const u=Math.min(1,dx?((dx>0?w-1.2:1.2)-origin.x-a.x)/dx:1,
      dy?((dy>0?h-1.2:1.2)-origin.y-a.y)/dy:1);
    return u>=1?b:along(a,b,Math.max(0,u));
  }
  function edge(points:Point[],width:number,alpha:number,time:number){
    heavy.push({points,width,alpha,time,shine:rand()});
  }
  function chip(points:Point[],time:number,opacity:number){
    flakes.push({points,time,albedo:opacity*(rand()<.44?-1:1)});
  }
  // Crushed cone of tiny facets. Adjacent cells share corners, including
  // their broken perimeter. The panes between the main rays remain clear.
  const count=29;
  let last=Array<Point>(count).fill(inner);
  for(const r of [.33,.75,1.24,2.14,3.57]){
    const ring=last.map((_,i)=>crop(inner,at((i+jitter()*.28)*tau/count,r*unit*(1+jitter()*.19))));
    for(let i=0;i<count;i++){
      const j=(i+1)%count,a=ring[i]!,b=ring[j]!,c=last[i]!,d=last[j]!;
      const time=2*r+rand()*9;
      if(r<1.4||rand()<.54)edge([a,b],.42+rand()*.82,.93-r*.135,time);
      if(rand()<.86/r)edge([a,c],.26+rand()*.68,.74,time);
      if(r<1.4||rand()<.38){
        chip([c,a,b],time,(.045+rand()*.41)/Math.max(.85,r));
        if(r>.4)chip([b,d,c],time,.21*rand()/r);
        if(rand()<.52)edge([c,b],.35+rand()*.53,.66,time);
      }
    }
    last=ring;
  }
  // Small conchoidal chips scatter light around the footprint. Their long
  // edges are tangential nearest the punch and radial at the outside.
  for(let i=0;i<94;i++){
    const a=rand()*tau,r=unit*(.19+rand()**1.4*2.62);
    const p=crop(inner,at(a,r)),b=a+(r<unit?1.24:.21)+jitter()*.55;
    const d=at(b,unit*(.09+rand()*.55)),k=rand()*.76;
    const q=crop(p,{x:p.x+d.x,y:p.y+d.y});
    const tip=crop(p,{x:p.x+d.x*k-d.y*.29,y:p.y+d.y*k+d.x*.29});
    chip([p,q,tip],rand()*16,.14+rand()*.41);
    edge([p,tip,q],.33+rand()*.54,.34+rand()*.49,rand()*19);
  }
  const inward=Math.atan2(h*.5-origin.y,w*.5-origin.x);
  const roots=[0,.29,.71,1.19,1.43,2.03,2.77,3.20,3.52,4.17,4.82,5.06,5.57,5.8];
  const rays=roots.map((offset,i)=>{
    const angle=inward+offset+jitter()*.071;
    const extent=radius*(i===0?1.19:i%3===1?.29+rand()*.29:.59+rand()*.58);
    const route=[inner];
    const speed=.067+rand()*.096,delay=rand()*12;
    let r=0,drift=0;
    // Brittle radial cracks travel almost straight. Occasional deflections
    // and closely paired splits change character farther from the strike.
    while(r<extent){
      const prev=route[route.length-1]!;
      const step=Math.min(extent-r,(6+Math.min(r*.14,39))*(.55+rand()*.97));
      drift=drift*.52+jitter()*.096;
      const delta=at(angle+drift+jitter()*(r<unit*4?.21:.083),step);
      const next={x:prev.x+delta.x,y:prev.y+delta.y};
      const p=crop(prev,next);
      if(Math.hypot(p.x-prev.x,p.y-prev.y)<.005)break;
      route.push(p);
      const fade=r/extent;
      const width=(i%4===0?1.71:1.04+rand()*.49)*(1-.81*fade);
      edge([prev,p],width,.94-fade*.46,delay+r*speed);
      if(rand()<.47){
        const side=at(angle+Math.PI/2,(1+rand()*4.5)*jitter());
        const q=along(prev,p,.22+rand()*.53);
        const flake=crop(prev,{x:q.x+side.x,y:q.y+side.y});
        edge([prev,flake,p],width*.44,.58,delay+10+r*speed);
        chip([prev,flake,p],delay+9+r*speed,.12+rand()*.18);
      }
      r+=step;
      if(p!==next)break;
    }
    return {route,angle,extent:length(route[route.length-1]!),speed,delay};
  });

  for(let i=0;i<rays.length;i++){
    const ray=rays[i]!,other=rays[(i+1)%rays.length]!;
    const {angle,route,extent,speed,delay}=ray;
    if(extent<unit*1.6)continue;
    const gap=(other.angle-angle+tau)%tau;
    // Tangential fractures follow local bands of stress, not concentric rings.
    // Start and end on the actual deflected polylines.
    const common=Math.min(extent,other.extent);
    let before:Point[]|undefined;
    for(let r=unit*(1.26+rand());r<Math.min(common*.87,radius*.57);r*=1.33+rand()*.89){
      if(rand()<.08+Math.min(.56,r/radius))continue;
      const nearest=(path:Point[],dist:number)=>path.reduce((a,b)=>Math.abs(length(a)-dist)<Math.abs(length(b)-dist)?a:b);
      const a=nearest(route,r),b=nearest(other.route,Math.min(common,r*(.76+rand()*.54)));
      if(a===inner||b===inner)continue;
      const mid=along(a,b,.28+rand()*.44);
      const k=.86+rand()*.23;
      const q=crop(inner,{x:k*mid.x,y:k*mid.y});
      const time=Math.max(delay+r*speed,other.delay+length(b)*other.speed)+18+rand()*42;
      const points=[a,q,b];
      edge(points,.47+.52*rand(),.47+rand()*.39,time);
      if(before&&rand()<.64)chip([...before,b,q,a],time,.016+rand()*.053);
      before=points;
      if(r<unit*8&&rand()<.65){
        const m=along(a,b,.39);
        edge([a,crop(a,{x:m.x*.96,y:m.y*.96}),q],.4,.61,time+8);
      }
    }
    // Long secondary splinters break away in irregular groups, narrowing
    // to hairlines. Short counter-forks occur on only some of the branches.
    for(let j=2;j<route.length-1;j+=2+Math.floor(rand()*5)){
      const a=route[j]!,r=length(a);
      const side=rand()<.5?-1:1;
      const phi=angle+side*(.13+rand()*.49);
      const distance=Math.min(radius*.31,(.23+rand()*.72)*r*Math.min(1,.58+gap));
      const time=delay+r*speed+rand()*19;
      let p=a;
      for(let branch=0;branch<3;branch++){
        const points=[p];
        let stop=false;
        for(let k=0;k<3;k++){
          const delta=at(phi+jitter()*.18,distance*(.073+rand()*.078));
          const next={x:p.x+delta.x,y:p.y+delta.y};
          const q=crop(p,next);
          points.push(q);p=q;
          if(q!==next){stop=true;break;}
        }
        edge(points,.84-.215*branch,.76-.17*branch,time+branch*distance*.085);
        if(stop||rand()<.28)break;
      }
    }
  }
  // Subdivide the refracting lip rather than a repeating sawtooth on the
  // whole ray. Occasional mirror slivers break up long, uniform highlights.
  const facets=heavy.length;
  for(let i=0;i<facets;i++){
    const e=heavy[i]!,a=e.points[0]!,b=e.points[1]!;
    const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
    if(len<9||e.points.length!==2)continue;
    const size=Math.ceil(len/5),border=[a];
    for(let j=1;j<size;j++){
      const u=(j+jitter()*.29)/size,k=along(a,b,u);
      const d=jitter()*.49/len;
      border.push(crop(a,{x:k.x-d*dy,y:k.y+d*dx}));
    }
    border.push(b);
    e.points=border;
    if(rand()<.53){
      const k=along(a,b,.47+rand()*.35),d=jitter()*Math.min(7.5,len*.22)/len;
      const m=crop(a,{x:k.x-d*dy,y:k.y+d*dx});
      const q=border[1]!;
      chip([q,m,b],e.time,.09+rand()*.17);
      edge([q,m,b],.43+rand()*.36,.34+rand()*.29,e.time+5);
    }
  }
  return {edges:heavy.sort((a,b)=>a.time-b.time),flakes:flakes.sort((a,b)=>a.time-b.time)};
}

export function fractureStrands(w:number,h:number,origin:Point){
  return fracturePattern(w,h,origin).edges;
}

type Surface=CanvasRenderingContext2D;
function trace(ctx:Surface,points:Point[]){
  ctx.beginPath();
  ctx.moveTo(points[0]!.x,points[0]!.y);
  for(let i=1;i<points.length;i++)ctx.lineTo(points[i]!.x,points[i]!.y);
}
function facet(ctx:Surface,f:Flake){
  trace(ctx,f.points);
  ctx.fillStyle=f.albedo>0?"#ecf9ff":"#0b2030";
  ctx.globalAlpha=Math.abs(f.albedo);
  ctx.fill();
}
function fissure(ctx:Surface,e:Edge){
  const {width,alpha,points,shine}=e;
  const first=points[0]!,last=points[points.length-1]!;
  const dx=last.x-first.x,dy=last.y-first.y;
  const incidence=(dx+.57*dy)/(Math.hypot(dx,dy)||1);
  const offset=(incidence<0?-.53:.53)*width;
  // The refracting lips have opposite contrast. Interrupt the specular
  // edge on grazing facets so fine cracks remain visible on light desktops.
  const len=Math.max(1,Math.hypot(dx,dy));
  ctx.save();
  if(shine>.47&&len>9){
    trace(ctx,points);
    ctx.strokeStyle=incidence>0?"#0f1b29":"#e1f6ff";
    ctx.lineWidth=width*2.72;ctx.globalAlpha=.17*alpha;ctx.stroke();
  }
  ctx.translate(-dy/len*offset,dx/len*offset);
  trace(ctx,points);
  ctx.strokeStyle="#10202d";ctx.lineWidth=width*1.05+.17;ctx.globalAlpha=alpha*(.5+shine*.34);
  ctx.stroke();
  ctx.translate(dy/len*offset*1.74,-dx/len*offset*1.74);
  trace(ctx,points);
  ctx.strokeStyle="#f3fbff";ctx.lineWidth=width*(.59+shine*.44);
  ctx.globalAlpha=alpha*Math.min(1,.44+.38*Math.abs(incidence)+.54*shine);
  ctx.stroke();ctx.restore();
}

export function glassPainter(w:number,h:number,origin:Point,seed:number,toolRadius:number){
  const {edges,flakes}=fracturePattern(w,h,origin,seed,toolRadius);
  const random=noise(seed+29);
  const particles=Array.from({length:58},(_,i)=>{
    const a=random()*tau,velocity=56+random()*255;
    const r=toolRadius*(.27+random()*.82);
    return {x:r*Math.cos(a),y:r*Math.sin(a),vx:Math.cos(a)*velocity,vy:Math.sin(a)*velocity-114,
      age:random()*58,duration:340+random()*480,spin:(random()-.5)*21,
      length:(i%6===1?6.4:1.2)+random()*4.1,angle:a};
  });
  let line=0,face=0,prior=-1;
  return {
    // Permanent cracks are painted once. A second, small surface contains
    // only the short-lived dust and ballistic slivers, then goes away.
    pane(ctx:Surface,time:number){
      if(time<prior){
        ctx.clearRect(-origin.x,-origin.y,w,h);
        line=face=0;
      }
      prior=time;
      ctx.save();
      ctx.lineJoin="bevel";
      while(face<flakes.length&&flakes[face]!.time<=time)facet(ctx,flakes[face++]!);
      while(line<edges.length&&edges[line]!.time<=time)fissure(ctx,edges[line++]!);
      ctx.restore();
    },
    debris(ctx:Surface,time:number){
      ctx.save();
      if(time>=0&&time<107){
        const r=toolRadius*(.85+1.4*ramp(time,0,107));
        const glint=ctx.createRadialGradient(0,0,0,0,0,r);
        glint.addColorStop(0,"#ffffffec");glint.addColorStop(.5,"#d6f1ffc7");glint.addColorStop(1,"#def3ff00");
        ctx.globalAlpha=1-ramp(time,9,107);
        ctx.fillStyle=glint;ctx.fillRect(-r,-r,2*r,2*r);
      }
      for(const p of particles){
        const age=time-p.age;
        if(age<0||age>p.duration)continue;
        const t=age/1000,spin=p.angle+t*p.spin;
        ctx.save();
        ctx.translate(p.x+p.vx*t,p.y+p.vy*t+592*t*t);
        ctx.rotate(spin);
        ctx.scale(p.length*(.11+.89*Math.abs(Math.cos(1.7*spin))),p.length);
        ctx.beginPath();ctx.moveTo(-.43,-.85);ctx.lineTo(.76,.35);ctx.lineTo(.19,.81);ctx.lineTo(-.27,.61);ctx.closePath();
        ctx.globalAlpha=(.58+.41*Math.cos(spin)**4)*(1-ramp(age/p.duration,.33,1));
        ctx.fillStyle=Math.sin(spin)>.08?"#f7fdff":"#90a6b0";
        ctx.lineWidth=.105;ctx.strokeStyle="#253d55";ctx.fill();ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }
  };
}
