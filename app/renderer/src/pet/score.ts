import {gagPose} from "./pet-gag-score";
import {isWholePetAction,petDurations,petStepDuration,type PetAction,type PetPerformance,type PetStep} from "@shared/mibo-pet";

export type Pose={
  rip:number;hammer:number;glass:number;rose:number;bouquet:number;grip:number;
  chair:number;seat:number;look:number;lookUp:number;tilt:number;nod:number;wave:number;hand:number;
  sway:number;waveR:number;handR:number;swayR:number;shy:number;blink:number;winkL:number;
  winkR:number;smile:number;bow:number;sad:number;surprise:number;
  flare:number;blush:number;anger:number;inflate:number;lift:number;stamp:number;fold:number;turn:number;lean:number;
};
export const neutral=():Pose=>({
  rip:0,hammer:0,glass:0,rose:0,bouquet:0,grip:0,
  chair:0,seat:0,look:0,lookUp:0,tilt:0,nod:0,wave:0,hand:0,sway:0,waveR:0,handR:0,
  swayR:0,shy:0,blink:0,winkL:0,winkR:0,smile:0,bow:0,sad:0,surprise:0,
  flare:0,blush:0,anger:0,inflate:0,lift:0,stamp:0,fold:0,turn:0,lean:0,
});
const ease=(t:number)=>t*t*(3-2*t);
function curve(t:number,mode:PetStep["easing"]){
  switch(mode){
    case "linear":return t;
    case "ease_in":return t*t;
    case "ease_out":return 1-(1-t)**2;
    default:return ease(t);
  }
}
function hold(pose:Pose,action:PetAction){
  switch(action){
    case "chair_in":pose.chair=1;break;
    case "chair_out":pose.chair=0;break;
    case "sit":pose.seat=1;break;
    case "stand":pose.seat=0;break;
    case "look_away":pose.look=1;break;
    case "look_back":pose.look=0;break;
  }
}

// Separate anticipation, impact and recovery clocks. Values are relative to
// the entire beat, so a held midpoint and variable duration stay deterministic.
function emotion(p:Pose,action:PetAction,t:number,a:number) {
  const ramp=(lo:number,hi:number)=>ease(Math.max(0,Math.min(1,(t-lo)/(hi-lo))));
  const beat=(start:number,inAt:number,outAt:number,end:number)=>a*(ramp(start,inAt)-ramp(outAt,end));
  switch(action){
    case "shy":{
      p.shy=beat(.08,.36,.58,.96);
      p.blush=beat(.08,.44,.73,1);
      p.look-=.65*beat(0,.18,.49,.74);
      p.lookUp-=.64*beat(.06,.27,.55,.83);
      p.blink=Math.max(p.blink,beat(.02,.075,.08,.16),beat(.21,.29,.49,.57));
      p.smile=Math.max(p.smile,.93*beat(.46,.62,.81,1));
      break;
    }
    case "angry":case "sulk":{
      const stomp=action==="angry";
      p.anger=beat(0,.12,.69,.97);
      p.flare=stomp?beat(.042,.145,.341,.457)*(.88+.12*Math.sin(t*59)):0;
      p.lean=stomp?beat(.06,.15,.23,.37):0;
      p.lift=stomp?beat(.11,.214,.239,.298):0;
      p.stamp=stomp?beat(.273,.31,.32,.399):0;
      p.inflate=stomp?.36*beat(.04,.15,.24,.39)+.8*beat(.255,.317,.325,.443)+.16*beat(.423,.465,.48,.54):0;
      p.fold=beat(stomp?.31:.07,stomp?.485:.31,.81,.985);
      p.turn=beat(stomp?.385:.18,stomp?.58:.43,.724,.96);
      p.look+=.9*beat(stomp?.31:.11,stomp?.44:.24,.64,.87);
      p.lookUp+=.37*beat(stomp?.36:.17,stomp?.52:.39,.68,.84);
      p.blink=Math.max(stomp?beat(.27,.298,.315,.355):0,.8*beat(.71,.75,.76,.8));
      break;
    }
    case "joy":
      p.smile=beat(0,.16,.76,.99);
      p.blush=.52*beat(.1,.32,.7,1);
      p.tilt=.69*beat(.04,.31,.4,.58)-.44*beat(.56,.69,.76,.97);
      p.wave=p.waveR=.94*beat(.07,.32,.72,.97);
      p.sway=p.swayR=p.wave*Math.sin(t*6*Math.PI);
      p.blink=beat(.12,.2,.29,.39);
      break;
    case "surprise":
      p.surprise=beat(.048,.19,.54,.88);
      p.lookUp+=.52*beat(.03,.18,.36,.71);
      p.inflate=.55*beat(.07,.21,.24,.43);
      p.hand=p.handR=.66*beat(.14,.35,.54,.92);
      p.blink=beat(.55,.62,.65,.74);
      p.tilt=.47*beat(.52,.75,.82,1);
  }
}

// Local curves own the physical range. "left" for an arm is the actor's left;
// gaze addresses the viewer's screen. Every layer is evaluated on the same beat.
function gesture(p:Pose,step:PetStep,t:number,mode:PetStep["easing"]){
  const amount=step.intensity??1;
  const pulse=Math.sin(Math.PI*t)*amount;
  const left=step.side!=="right",right=step.side==="right"||step.side==="both";
  switch(step.action){
    case "offer_rose":case "offer_bouquet":{
      const both=step.action==="offer_bouquet";
      const ramp=(i:number,o:number)=>ease(Math.max(0,Math.min(1,(t-i)/(o-i))));
      const beat=(i:number,j:number,k:number,l:number)=>amount*(ramp(i,j)-ramp(k,l));
      // Meet the stems first, then offer them forward and look back up.
      p.hand=beat(.035,.35,.77,.996);
      if(both){p.handR=p.hand;p.grip=beat(0,.235,.83,1);p.bouquet=beat(.18,.39,.74,.86);}
      else p.rose=beat(.075,.29,.78,.925);
      p.lookUp-=.69*beat(.01,.19,.27,.42);
      p.look+=both?0:.55*beat(.015,.16,.24,.39);
      p.tilt=(both?-.4:.53)*beat(.27,.52,.71,.97);
      p.lean=.66*beat(.24,.43,.6,.84);
      p.smile=.91*beat(.25,.45,.73,.99);
      p.blush=.86*beat(.14,.4,.71,.98);
      p.blink=beat(.14,.195,.21,.27);
      if(!both)p.winkR=beat(.5,.545,.595,.66);
      break;
    }
    case "rip_icon":case "hammer_crack":case "glass_climb":
      if(amount>0){
        if(step.action==="rip_icon")p.rip=t;
        else if(step.action==="hammer_crack")p.hammer=t;
        else p.glass=t;
        gagPose(p,step.action,t,amount);
      }
      break;
    case "tilt":p.tilt=pulse;break;
    case "nod":p.nod=pulse;break;
    case "wave":{
      const wave=amount*curve(Math.min(1,t*3.8,(1-t)*3.8),mode);
      const sway=wave*Math.sin(t*Math.PI*6);
      if(left){p.wave=wave;p.sway=sway;}
      if(right){p.waveR=wave;p.swayR=sway;}
      break;
    }
    case "offer_hand":
      if(left)p.hand=pulse;
      if(right)p.handR=pulse;
      break;
    case "shy":case "angry":case "sulk":case "joy":case "surprise":
      emotion(p,step.action,t,amount);break;
    case "blink":
      if(step.side==="left")p.winkL=pulse;
      else if(step.side==="right")p.winkR=pulse;
      else p.blink=pulse;
      break;
    case "smile":p.smile=pulse;break;
    case "bow":p.bow=pulse;break;
    case "sit":case "stand":p.bow=pulse*.45;break;
    case "glance":{
      const x=step.target==="left"?-1:step.target==="right"?1:0;
      p.look+=(x-p.look)*pulse;
      p.lookUp=(step.target==="up"?1:step.target==="down"?-1:0)*pulse;
      break;
    }
  }
}

/** One finite performance. Delay precedes the whole step; the hold is per repeat. */
export class PetScore{
  private readonly actions:PetStep[];
  readonly length:number;
  constructor(plan:PetPerformance){
    this.actions=plan.steps.slice();
    const end=neutral();
    for(const {action} of this.actions)hold(end,action);
    if(end.look)this.actions.push({action:"look_back"});
    if(end.seat)this.actions.push({action:"wait"},{action:"stand"});
    if(end.chair)this.actions.push({action:"chair_out"});
    this.length=this.actions.reduce((sum,step)=>sum+petStepDuration(step),0);
  }
  sample(time:number){
    const p=neutral();
    for(const step of this.actions){
      const {action,holdMs=0,delayMs=0,durationMs=petDurations[action],parallel=[]}=step;
      const total=petStepDuration(step);
      if(time>=total){hold(p,action);time-=total;continue;}
      if(time<delayMs)break;
      const ms=(time-delayMs)%(durationMs+holdMs);
      const sustained=["chair_in","chair_out","sit","stand","look_away","look_back","wait"].includes(action);
      const active=sustained?Math.min(durationMs,ms):ms-Math.min(holdMs,Math.max(0,ms-durationMs*.5));
      const t=active/durationMs;
      const end={...p};hold(end,action);
      const w=curve(t,step.easing);
      for(const key of ["chair","seat","look"] as const)p[key]+=(end[key]-p[key])*w;
      // A held transient always freezes at its apex, even with asymmetric easing.
      const progress=step.easing&&step.easing!=="smooth"
        ?(t<.5?curve(t*2,step.easing):2-curve(2-2*t,step.easing))*.5:w;
      const layers=[step,...parallel];
      for(const layer of layers){
        const travel=(layer.action==="wave"||layer.action==="shy"||isWholePetAction(layer.action))&&!step.easing?t:progress;
        gesture(p,layer,travel,step.easing);
      }
      if(!layers.some(l=>l.action==="smile"))p.smile=Math.max(p.smile,Math.max(p.wave,p.waveR)*.68);
      if(p.shy&&!layers.some(l=>l.action==="tilt"))p.tilt=p.shy*.5;
      break;
    }
    return p;
  }
}
/** A local gesture, not exposed through mibo_perform. Only the explicit card action starts it. */
export function throwPose(ms:number):Pose{
  const ramp=(from:number,to:number)=>ease(Math.min(1,Math.max(0,(ms-from)/(to-from))));
  const extend=ramp(80,660),coil=ramp(720,980),flick=ramp(980,1220),rest=1-ramp(1280,1680);
  return {...neutral(),hand:(extend-.72*coil-.28*flick)*rest,
    wave:(.12*extend+.18*coil+.7*flick)*rest,tilt:.6*(1-flick)*extend,
    bow:.52*(coil-flick),nod:.48*(extend-flick),smile:flick*rest};
}
