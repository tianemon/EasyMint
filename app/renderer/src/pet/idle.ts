import type {PetAvatar} from "@shared/mibo-pet";
import type {Pose} from "./score";
import {pulse} from "./motion";

// One sparse timetable for both wakeups and sampling. Most of a resting
// minute has no animation frame pending. The last frame returns to neutral.
const cycle=32400;
const peaks=[4500,8030,8320,13230,17600,22060,27700,30820];
const fidgets=[[10300,11760],[24850,26300]] as const;
const intervals=[
  ...peaks.map(peak=>[peak-105,peak+105] as const),
  ...fidgets,
].sort((a,b)=>a[0]-b[0]);

export function blinkAt(time:number){
  const t=time%cycle;
  for(const peak of peaks){
    if(Math.abs(t-peak)<=105)return pulse(t,peak-105,peak-17,peak+3,peak+105);
  }
  return 0;
}

// Zero means the renderer is in an active window. Otherwise return the
// delay to the next one, even when the previous timer woke a fraction early.
export function idleDelay(time:number){
  const t=time%cycle;
  for(const [begin,end] of intervals){
    if(t<begin)return begin-t;
    if(t<end)return 0;
  }
  return cycle-t+intervals[0]![0];
}

export function idleAccent(p:Pose,time:number,avatar:PetAvatar,atRest:boolean){
  for(const [start,end] of fidgets){
    const t=(time%cycle-start)/(end-start);
    if(t<=0||t>=1)continue;
    const breath=pulse(t,0,.39,.45,1),follow=pulse(t,.1,.545,.59,.975);
    const side=start===fidgets[0][0]?1:-1;
    p.breath=breath;
    p.follow=side*(breath-follow);
    if(!atRest)return;
    p.gazeX=side*.43*pulse(t,.04,.14,.59,.76);
    p.look=side*.125*follow;
    switch(avatar){
      case "maid":
        p.nod=.27*follow;
        p.fold=.085*breath;
        p.smile=.22*pulse(t,.29,.61,.73,1);
        break;
      case "energy":
        p.weight=.69*side*breath;
        p.tilt=.26*side*follow;
        p.lookUp=.165*breath;
        p.smile=.31*follow;
        break;
      case "builder":
        p.weight=-.32*side*breath;
        p.handR=.2*follow;
        p.gazeY=-.48*breath;
        p.nod=.35*follow;
        break;
      case "teacher":
        p.gazeX*=1.32;
        p.look*=1.91;
        p.nod=.21*pulse(t,.47,.672,.68,.94);
        break;
      case "catgirl":
        p.tilt=.44*side*follow;
        p.gazeY=.58*breath;
        p.weight=.5*side*follow;
        p.follow+=.47*Math.sin(8.1*t)*breath;
        break;
      case "overtime":
        p.blink=.94*pulse(t,.13,.35,.54,.78);
        p.nod=.46*follow-.11*pulse(t,.69,.84,.85,.99);
        p.tilt=-.14*breath;
        p.surprise=.17*breath;
        break;
    }
  }
}
