import type {PetPart} from "@shared/mibo-pet";
import {pulse,ramp} from "./motion";
import type {Pose} from "./score";

// Only painted pixels in the pet window can invite a glance. No tracking
// outside the character, per-frame input polling or new interaction RPC.
type Focus={x:number;y:number;start:number;part?:PetPart};
const clamp=(n:number)=>Math.max(-1,Math.min(1,n));
export class PetAttention {
  private focus?:Focus;
  private last=-Infinity;
  private fromX=0;
  private fromY=0;
  clear(){this.focus=undefined;}
  active(now:number){
    return !!this.focus&&now-this.focus.start<(this.focus.part?332:765);
  }
  aim(x:number,y:number,now:number,part?:PetPart){
    const old=this.focus;
    if(!part){
      if(now-this.last<175||old?.part&&this.active(now))return;
      if(old&&Math.hypot(old.x-x,old.y-y)<.19)return;
    }
    this.last=now;
    const prior=old&&this.active(now)?pulse(now-old.start,0,122,335,765):0;
    this.fromX=(old?.x??0)*prior;
    this.fromY=(old?.y??0)*prior;
    this.focus={x:clamp(x),y:clamp(y),start:now,part};
  }
  apply(p:Pose,now:number){
    const focus=this.focus;
    if(!focus||!this.active(now))return;
    const {x,y,start,part}=focus;
    const dt=now-start;
    const eyes=part?pulse(dt,0,49,169,296):pulse(dt,0,94,334,622);
    const head=part?pulse(dt,24,120,166,332):pulse(dt,59,221,412,765);
    const retain=1-ramp(dt,0,part?49:94);
    p.look+=.23*x*head;
    p.lookUp+=.25*y*head;
    p.gazeX+=.67*(x*eyes+this.fromX*retain)-.23*x*head;
    p.gazeY+=.62*(y*eyes+this.fromY*retain)-.25*y*head;
    if(!part)return;
    const contact=pulse(dt,0,82,101,267);
    p.follow+=.38*(contact-head);
    if(part==="head"){
      p.blink=Math.max(p.blink,pulse(dt,9,71,82,172));
      p.nod+=.34*contact;
      p.tilt-=.21*x*head;
    }else if(part==="hand"){
      if(x<0)p.handR+=.26*contact;else p.hand+=.26*contact;
      p.smile=Math.max(p.smile,.27*head);
    }else if(part==="body"){
      p.lean-=.31*contact;
      p.surprise=Math.max(p.surprise,.29*contact);
    }
  }
}
