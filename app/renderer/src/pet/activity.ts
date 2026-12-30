import type {MintBotCompanionState} from "@shared/mintbot";
import type {PetAvatar,PetPerformance,PetStep} from "@shared/mibo-pet";
import {idleAccent} from "./idle";
import {neutral,PetScore,type Pose} from "./score";

type Phase=MintBotCompanionState["phase"];
type Cue=Phase|"completed"|"failed";
const signature:Record<PetAvatar,PetStep>={
  maid:{action:"bow",intensity:.72,parallel:[{action:"smile",intensity:.5}]},
  catgirl:{action:"tilt",parallel:[{action:"blink",side:"left"}]},
  energy:{action:"wave",side:"both",intensity:.87},
  teacher:{action:"nod",parallel:[{action:"smile",intensity:.44}]},
  overtime:{action:"blink",holdMs:145,parallel:[{action:"bow",intensity:.25}]},
  builder:{action:"offer_hand",side:"right",intensity:.74},
};

// Only host state edges enter this score. No model calls, timers, or loops.
function choreography(cue:Cue,avatar:PetAvatar):PetPerformance{
  const accent={...signature[avatar],durationMs:680};
  switch(cue){
    case "working":return {steps:[
      {action:"nod",durationMs:355,intensity:.7,parallel:[{action:"blink",intensity:.64}]},
      {action:"glance",target:"down",parallel:[{action:"offer_hand",intensity:.35}],durationMs:640},
    ]};
    case "reviewing":return {steps:[
      {action:"glance",target:"left",durationMs:440,intensity:.68,holdMs:95},
      {action:"glance",target:"right",durationMs:612,intensity:.55,parallel:[{action:"offer_hand",intensity:.205}]},
    ]};
    case "waiting":return {steps:[
      {action:"tilt",intensity:.64,parallel:[{action:"offer_hand",side:"right",intensity:.58}],holdMs:220},
      {action:"blink",durationMs:208,parallel:[{action:"nod",intensity:.22}]},
    ]};
    case "completed":return {steps:[accent,{action:"smile",durationMs:650,holdMs:145,intensity:avatar==="overtime"?.64:.91}]};
    case "failed":return {steps:[
      {action:"glance",target:"down",parallel:[{action:"bow",intensity:.67}],holdMs:230},
      {action:"nod",durationMs:490,intensity:.55},
    ]};
    case "idle":return {steps:[{action:"nod",durationMs:546,intensity:.47,parallel:[{action:"blink"}]}]};
  }
}

function resting(phase:Phase,avatar:PetAvatar):Pose{
  const base=neutral(),amount=avatar==="energy"?1.1:avatar==="overtime"?.84:1;
  switch(phase){
    case "working":return {...base,bow:.26*amount,nod:.36,lookUp:-.37,hand:.19,handR:.21};
    case "reviewing":return {...base,tilt:-.31*amount,look:.29,nod:.19};
    case "waiting":return {...base,tilt:.36*amount,handR:.22,surprise:.15};
    default:return base;
  }
}

function mix(from:Pose,to:Pose,value:number){
  const result=neutral();
  const t=Math.min(1,Math.max(0,value)),alpha=t*t*(3-2*t);
  for(const key of Object.keys(result) as (keyof Pose)[])result[key]=from[key]+(to[key]-from[key])*alpha;
  // These are playheads, not blend weights. Fading one to zero would replay the gag backwards.
  for(const clock of ["rip","hammer","glass"] as const)result[clock]=value>0?to[clock]:from[clock];
  return result;
}

export class PetActivity {
  private generation?:string;
  private sequence=-1;
  private phase:Phase="idle";
  private start=0;
  private from=neutral();
  private base=neutral();
  private cue?:Cue;
  private transition?:PetScore;
  private insert?:{score:PetScore;start:number;from:Pose;offset?:number};
  constructor(private readonly avatar:PetAvatar){}

  update(state:MintBotCompanionState,now:number,snapshot=false){
    const changed=state.generation!==this.generation;
    const notice=state.notice;
    // An initial snapshot (including a re-opened window) is not a new notification.
    const fresh=notice&&!snapshot&&(!changed||this.generation===undefined)&&notice.sequence>this.sequence;
    if(!changed&&!fresh&&state.phase===this.phase)return false;
    this.from=this.background(now);
    this.sequence=changed?notice?.sequence??-1:Math.max(this.sequence,notice?.sequence??-1);
    this.generation=state.generation;
    this.phase=state.phase;
    this.base=resting(this.phase,this.avatar);
    this.start=now;
    this.cue=fresh?notice.outcome:this.phase;
    const silent=snapshot||(changed&&this.cue==="idle");
    this.transition=silent?undefined:new PetScore(choreography(this.cue,this.avatar));
    return true;
  }

  perform(performance:PetPerformance,now:number,chairTap=false){
    const from=this.sample(now);
    // A local chair reaction replaces the remaining seated clip. Begin from the
    // occupied chair, then let the normal score stand up and put it away.
    if(chairTap&&from.chair>.9&&from.seat>.85){
      const score=new PetScore({steps:[
        {action:"chair_in",durationMs:120},{action:"sit",durationMs:120},...performance.steps,
        {action:"stand",durationMs:530},{action:"chair_out",durationMs:450},
      ]});
      this.insert={score,start:now,from,offset:240};
      return;
    }
    this.insert={score:new PetScore(performance),start:now,from};
  }
  interrupt(){this.insert=undefined;}
  active(now:number){
    return now<this.start+(this.transition?.length??300)||
      (!!this.insert&&now<this.insert.start+this.insert.score.length-(this.insert.offset??0));
  }
  private background(now:number){
    const elapsed=now-this.start;
    const held=mix(this.from,this.base,elapsed/300);
    if(!this.transition||elapsed>=this.transition.length)return held;
    const p=this.transition.sample(elapsed);
    if(this.cue==="failed")p.sad=.72*Math.sin(Math.PI*elapsed/this.transition.length);
    // Ease out of the previous pose and settle into the current one, once.
    return mix(held,p,Math.min(elapsed,this.transition.length-elapsed)/160);
  }
  frame(now:number,reduced:boolean){
    const pose=this.sample(now);
    if(!reduced&&!this.active(now))idleAccent(pose,now,this.avatar,this.phase==="idle");
    return pose;
  }
  sample(now:number){
    const base=this.background(now);
    if(!this.insert)return base;
    const {start,score,from,offset=0}=this.insert,elapsed=now-start,length=score.length-offset;
    if(elapsed>=length){this.insert=undefined;return base;}
    const p=score.sample(elapsed+offset);
    const ramp=Math.min(110,length*.25);
    return mix(mix(from,p,elapsed/ramp),base,1-(length-elapsed)/ramp);
  }
}
