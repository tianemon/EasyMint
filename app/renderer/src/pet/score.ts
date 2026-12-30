import {pulse as windowed,ramp} from "./motion";
import {gagPose} from "./pet-gag-score";
import {isWholePetAction,petDurations,petLayerActions,petStepDuration,type PetAction,type PetPerformance,type PetStep} from "@shared/mibo-pet";

export type Pose={
  gazeX:number;gazeY:number;follow:number;weight:number;reach:number;breath:number;
  force:number;roll:number;brace:number;gripHammer:number;rip:number;hammer:number;glass:number;rose:number;bouquet:number;grip:number;
  chair:number;seat:number;look:number;lookUp:number;tilt:number;nod:number;wave:number;hand:number;
  sway:number;waveR:number;handR:number;swayR:number;shy:number;blink:number;winkL:number;
  winkR:number;smile:number;bow:number;sad:number;surprise:number;
  flare:number;blush:number;anger:number;inflate:number;lift:number;stamp:number;fold:number;turn:number;lean:number;
};
export const neutral=():Pose=>({
  gazeX:0,gazeY:0,follow:0,weight:0,reach:0,breath:0,
  force:0,roll:0,brace:0,gripHammer:0,rip:0,hammer:0,glass:0,rose:0,bouquet:0,grip:0,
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
      p.roll=-.081*beat(.1,.31,.524,.76)+.043*beat(.614,.76,.79,.95);
      p.gazeX=-.34*beat(.008,.089,.157,.26)+.51*beat(.49,.599,.652,.793);
      p.follow=.42*beat(.151,.258,.38,.565)-.32*beat(.47,.614,.661,.831);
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
      p.follow=stomp?.69*beat(.117,.2,.236,.297)-.9*beat(.255,.318,.335,.41)+.57*beat(.348,.412,.426,.54)
        :-.51*beat(.16,.33,.385,.514)+.27*beat(.437,.58,.62,.779);
      p.breath=-.74*beat(.013,.143,.265,.405)+.83*beat(.378,.537,.607,.844);
      p.gazeX=-.91*beat(.52,.669,.73,.854);
      p.flare=stomp?beat(.042,.145,.341,.457)*(.88+.12*Math.sin(t*59)):0;
      p.lean=stomp?beat(.06,.15,.23,.37):0;
      p.lift=stomp?beat(.11,.214,.239,.298):0;
      p.stamp=stomp?beat(.273,.31,.32,.399):0;
      p.inflate=stomp?.36*beat(.04,.15,.24,.39)+.8*beat(.255,.317,.325,.443)+.16*beat(.423,.465,.48,.54):0;
      p.fold=beat(stomp?.31:.07,stomp?.485:.31,.81,.985);
      p.turn=beat(stomp?.385:.18,stomp?.58:.43,.724,.96);
      p.look+=.37*beat(stomp?.31:.11,stomp?.44:.24,.64,.87);
      p.lookUp+=.37*beat(stomp?.36:.17,stomp?.52:.39,.68,.84);
      if(!stomp){
        p.anger*=.61;
        p.turn*=-.57;
        p.look*=-1;
        p.lookUp=-.44*beat(.13,.38,.67,.889);
        p.gazeX*=-1;
        p.tilt=-.38*beat(.25,.428,.663,.97);
        p.bow=.34*beat(.16,.391,.63,.96);
        p.sad=.46*beat(.34,.535,.76,.953);
      }
      p.blink=Math.max(stomp?beat(.27,.298,.315,.355):0,.8*beat(.71,.75,.76,.8));
      break;
    }
    case "joy":
      p.smile=beat(0,.16,.76,.99);
      p.blush=.52*beat(.1,.32,.7,1);
      p.tilt=.69*beat(.04,.31,.4,.58)-.44*beat(.56,.69,.76,.97);
      p.wave=.94*beat(.07,.32,.72,.97);
      p.waveR=.96*beat(.111,.36,.697,.953);
      p.sway=p.wave*Math.sin(t*5.8*Math.PI);
      p.swayR=p.waveR*Math.sin(t*5.8*Math.PI-.87);
      p.weight=.69*beat(.06,.263,.32,.538)-.72*beat(.424,.644,.693,.917);
      p.brace=.29*beat(0,.095,.112,.208)+.24*beat(.286,.378,.419,.534)+.21*beat(.67,.78,.799,.907);
      p.breath=.98*beat(.114,.249,.278,.409)+.89*beat(.44,.562,.615,.76);
      p.follow=p.weight-.71*p.swayR;
      p.blink=beat(.12,.2,.29,.39);
      break;
    case "surprise":
      p.surprise=beat(.048,.19,.54,.88);
      p.lean=-.96*beat(.02,.22,.299,.55)+.53*beat(.442,.645,.707,.915);
      p.brace=.27*beat(.025,.106,.121,.25)+.134*beat(.34,.429,.453,.547);
      p.breath=.65*beat(.12,.205,.277,.54);
      p.follow=.79*beat(.063,.202,.245,.389)-.5*beat(.25,.376,.404,.512);
      p.lookUp+=.52*beat(.03,.18,.36,.71);
      p.inflate=.55*beat(.07,.21,.24,.43);
      p.hand=.75*beat(.135,.342,.526,.89);
      p.handR=.81*beat(.162,.382,.56,.941);
      p.reach=.49*beat(.179,.381,.52,.781);
      p.blink=beat(.55,.62,.65,.74);
      p.tilt=.47*beat(.52,.75,.82,1);
  }
}

// Local curves own the physical range. "left" for an arm is the actor's left;
// gaze addresses the viewer's screen. Every layer is evaluated on the same beat.
function gesture(p:Pose,step:PetStep,t:number,mode:PetStep["easing"],duration:number){
  const amount=step.intensity??1;
  const beat=(a:number,b:number,c:number,d:number)=>amount*windowed(t,a,b,c,d);
  const pulse=beat(0,.46,.52,1);
  const beatLag=beat(.04,.55,.64,1);
  const left=step.side!=="right",right=step.side==="right"||step.side==="both";
  switch(step.action){
    case "offer_rose":case "offer_bouquet":{
      const both=step.action==="offer_bouquet";
      const ramp=(i:number,o:number)=>ease(Math.max(0,Math.min(1,(t-i)/(o-i))));
      const beat=(i:number,j:number,k:number,l:number)=>amount*(ramp(i,j)-ramp(k,l));
      // Meet the stems first, then offer them forward and look back up.
      p.hand=beat(.035,.331,.77,.996)-.11*beat(.365,.49,.53,.64);
      p.turn=(both?.152:.376)*beat(0,.144,.188,.378)-.164*beat(.311,.49,.62,.895);
      p.breath=.53*beat(.11,.283,.402,.56)-.21*beat(.51,.661,.68,.829);
      p.follow=.51*beat(.107,.247,.295,.427)-.49*beat(.32,.446,.51,.652);
      p.weight=(both?-.29:-.46)*beat(.286,.456,.61,.876);
      if(both){p.handR=p.hand;p.grip=beat(0,.235,.83,1);p.bouquet=windowed(t,.105,.297,.81,.956)*(amount>0?1:0);}
      else p.rose=windowed(t,.065,.23,.794,.943)*(amount>0?1:0);
      p.lookUp-=.69*beat(.01,.19,.27,.42);
      p.look+=both?0:.55*beat(.015,.16,.24,.39);
      p.tilt=(both?-.4:.53)*beat(.27,.52,.71,.97);
      p.lean=.66*beat(.24,.43,.6,.84);
      p.smile=.36*beat(.25,.47,.774,.99)+.58*beat(.581,.677,.711,.857);
      p.blush=.86*beat(.14,.4,.71,.98);
      p.blink=beat(.14,.175,.187,.233);
      if(!both)p.winkR=beat(.483,.524,.551,.61);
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
    case "tilt":
      p.tilt=pulse-.106*beat(0,.081,.091,.19)-.066*beat(.78,.89,.91,1);
      p.gazeX+=.21*beat(0,.17,.37,.68);
      p.roll+=.034*beatLag;
      p.follow+=.79*(pulse-beatLag);
      break;
    case "nod":
      p.nod=beat(.085,.444,.5,.87)-.14*beat(0,.095,.117,.209)-.114*beat(.63,.82,.87,1);
      p.gazeY-=.24*beat(.01,.18,.35,.577);
      p.follow+=beatLag-pulse;
      p.lean+=.096*beatLag;
      break;
    case "wave":{
      // Elbow leads, the wrist changes direction a little later each time.
      const wave=amount*curve(Math.min(1,t/.315,(1-t)/.269),mode);
      const phase=(t-.174)*Math.PI*6.75;
      const sway=wave*(.78*Math.sin(phase)+.22*Math.sin(phase*.56));
      if(left){p.wave=wave;p.sway=sway;}
      if(right){
        p.waveR=wave;
        p.swayR=left?wave*Math.sin(phase-.84)*.84:sway;
      }
      const direction=left?1:-1;
      p.follow+=.35*sway*direction;
      p.weight+=direction*(.64*wave-.19*beat(0,.11,.15,.26));
      p.roll+=.037*direction*sway;
      break;
    }
    case "offer_hand":{
      const sign=left?1:-1;
      if(left)p.hand=pulse;
      if(right)p.handR=pulse;
      p.reach+=beat(.12,.455,.58,.93);
      p.lean+=.28*beatLag;
      p.gazeY-=.27*beat(.025,.15,.25,.46);
      p.weight+=.42*pulse*sign;
      p.follow+=.42*(pulse-beatLag);
      break;
    }
    case "shy":case "angry":case "sulk":case "joy":case "surprise":
      emotion(p,step.action,t,amount);break;
    case "blink":{
      // A blink layered on a long gesture is still a blink, not a long eye squeeze.
      const wink=step.side==="left"||step.side==="right";
      const span=Math.min(1,(wink?415:218)/duration);
      const lid=beat(.5-.42*span,.5-.047*span,.5+.036*span,.5+.5*span);
      if(step.side==="left")p.winkL=lid;
      else if(step.side==="right")p.winkR=lid;
      else p.blink=lid;
      break;
    }
    case "smile":
      p.smile=beat(0,.41,.59,1);
      p.blush=Math.max(p.blush,.33*beatLag);
      break;
    case "bow":
      p.bow=beat(.049,.455,.55,1);
      p.nod+=.36*beat(.007,.307,.605,.877);
      p.gazeY-=.36*beat(0,.19,.59,.87);
      p.follow+=.92*(beatLag-pulse);
      break;
    case "sit":case "stand":{
      const down=step.action==="sit";
      p.bow+=down?.59*beat(.05,.55,.66,.98):.67*beat(0,.28,.356,.848);
      p.nod+=.19*beat(.01,.25,.41,.8);
      p.gazeY-=.56*beat(0,.25,.42,.76);
      p.breath+=down?-.71*beat(.574,.766,.78,.956):.6*beat(.51,.803,.89,1);
      p.follow+=down?beat(.39,.65,.69,.85)-.46*beat(.73,.86,.89,1):-.6*beatLag;
      break;
    }
    case "chair_in":case "chair_out":{
      const opening=step.action==="chair_in";
      p.handR+=.52*beat(.03,.365,.585,.941);
      p.gazeX-=.65*beat(.01,.17,.44,.77);
      p.turn-=.175*beat(.048,.327,.47,.82);
      p.roll+=(opening?.061:-.043)*pulse;
      break;
    }
    case "glance":{
      const x=step.target==="left"?-1:step.target==="right"?1:0;
      const y=step.target==="up"?1:step.target==="down"?-1:0;
      const eyes=beat(0,.154,.63,.875),head=beat(.105,.47,.585,1);
      p.gazeX+=(x-p.look)*(eyes-head);
      p.gazeY+=y*(eyes-head);
      p.follow+=x*.55*(head-beatLag);
      p.look+=(x-p.look)*head;
      p.lookUp=y*head;
      break;
    }
  }
}

// Holds belong to a readable key pose. A held hammer pauses under load,
// never on a half-finished strike. Directional easing uses the same clock
// for event projection and animation.
function gestureTime(t:number,mode:PetStep["easing"]){
  if(!mode)return t;
  if(mode==="smooth")return ease(t);
  return .5*(t<.5?curve(2*t,mode):2-curve(2-2*t,mode));
}
function clockAt(step:PetStep,target:number){
  if(!step.easing||step.easing==="linear"||target===.5||target===1)return target;
  let lo=0,hi=1;
  for(let i=0;i<24;i++){
    const mid=(lo+hi)*.5;
    if(gestureTime(mid,step.easing)<target)lo=mid;
    else hi=mid;
  }
  return hi;
}
function pauseAt(step:PetStep){
  if(!isWholePetAction(step.action)&&!petLayerActions.some(k=>k===step.action))return 1;
  switch(step.action){
    case "hammer_crack":return .385;
    case "rip_icon":return .315;
    case "angry":return .616;
    default:return .5;
  }
}
export function stepContact(step:PetStep,target:number){
  const duration=step.durationMs??petDurations[step.action];
  return clockAt(step,target)*duration+(target>pauseAt(step)?step.holdMs??0:0);
}

function prepare(step:PetStep){
  const duration=step.durationMs??petDurations[step.action],hold=step.holdMs??0;
  const layers=[step,...(step.parallel??[])];
  const arm=(left:boolean)=>layers.find(l=>l.action==="wave"&&
    (l.side==="both"||(left?l.side!=="right":l.side==="right")));
  const smile=layers.find(l=>l.action==="smile");
  const amount=(layer?:PetStep)=>layer?layer.intensity??1:0;
  const wave=amount(arm(true)),waveR=amount(arm(false));
  return {step,layers,duration,hold,cycle:duration+hold,total:petStepDuration(step),
    pause:hold?duration*clockAt(step,pauseAt(step)):duration,
    wave,waveR,smile:smile?amount(smile):Math.max(wave,waveR)*.41,
    hasSmile:!!smile,hasTilt:layers.some(l=>l.action==="tilt")};
}
type Beat=ReturnType<typeof prepare>;

// Keep the elbow raised between waves on the same side. A pause, an
// explicit zero or a change of arm really releases the pose.
function bridge(p:Pose,left:Beat,right:Beat,weight:number){
  const carry=(arm:"wave"|"waveR")=>{
    const shared=Math.min(left[arm],right[arm]);
    p[arm]+=.935*Math.max(0,shared-p[arm])*weight;
  };
  carry("wave");
  carry("waveR");
  const smile=left.step.action==="bow"&&!left.hasSmile?.31:left.smile;
  p.smile=Math.max(p.smile,.84*Math.min(smile,right.smile)*weight);
}

/** One finite performance. Delay precedes the whole step; the hold is per repeat. */
export class PetScore{
  private readonly beats:Beat[];
  readonly length:number;
  constructor(plan:PetPerformance){
    const actions=plan.steps.slice();
    const end=neutral();
    for(const {action} of actions)hold(end,action);
    if(end.look)actions.push({action:"look_back"});
    if(end.seat)actions.push({action:"wait"},{action:"stand"});
    if(end.chair)actions.push({action:"chair_out"});
    this.beats=actions.map(prepare);
    this.length=this.beats.reduce((sum,beat)=>sum+beat.total,0);
  }
  sample(time:number){
    const p=neutral();
    for(let i=0;i<this.beats.length;i++){
      const beat=this.beats[i]!;
      const {step,layers,cycle,pause,duration,total}=beat;
      const {action,delayMs=0}=step;
      if(time>=total){hold(p,action);time-=total;continue;}
      if(time<delayMs)break;
      const elapsed=time-delayMs,ms=elapsed%cycle;
      const t=(ms-Math.min(beat.hold,Math.max(0,ms-pause)))/duration;
      const end={...p};hold(end,action);
      const w=curve(t,step.easing);
      for(const key of ["chair","seat","look"] as const)p[key]+=(end[key]-p[key])*w;
      if(action==="look_away"||action==="look_back"){
        const sign=action==="look_away"?1:-1;
        p.gazeX+=sign*(ramp(t,0,.36)-w);
        p.roll+=.03*sign*windowed(t,.12,.48,.61,1);
        p.follow+=.18*sign*Math.sin(t*Math.PI*2);
      }
      const phase=gestureTime(t,step.easing);
      for(const layer of layers)gesture(p,layer,phase,step.easing,duration);
      if(!beat.hasSmile)p.smile=Math.max(p.smile,Math.max(p.wave,p.waveR)*.41);
      if(p.shy&&!beat.hasTilt)p.tilt=p.shy*.5;
      const prev=elapsed>=cycle?beat:delayMs?undefined:this.beats[i-1];
      const next=Math.floor(elapsed/cycle)+1<(step.repeat??1)?beat:this.beats[i+1];
      if(prev&&t<.42)bridge(p,prev,beat,1-ramp(t,.212,.42));
      if(next&&(next===beat||!next.step.delayMs)&&t>.58)bridge(p,beat,next,ramp(t,.58,.793));
      break;
    }
    return p;
  }
}
/** A local gesture, not exposed through mibo_perform. Only the explicit card action starts it. */
export function throwPose(ms:number):Pose{
  const extend=ramp(ms,83,639),coil=ramp(ms,720,982),flick=ramp(ms,982,1220),rest=1-ramp(ms,1274,1680);
  const catchBeat=windowed(ms,637,738,761,911);
  const release=windowed(ms,989,1195,1232,1476);
  return {...neutral(),hand:(extend-.72*coil-.28*flick)*rest,
    wave:(.12*extend+.18*coil+.7*flick)*rest,tilt:.43*(1-flick)*extend,
    handR:.41*release,blink:windowed(ms,697,754,768,844),
    look:.32*windowed(ms,26,161,631,839),lookUp:-.38*windowed(ms,115,427,761,1032)+.78*windowed(ms,983,1238,1380,1628),
    gazeY:.46*windowed(ms,865,1070,1091,1330),
    bow:.49*(coil-flick),nod:.31*(extend-flick),smile:.73*flick*rest,
    turn:.24*windowed(ms,724,960,999,1190)-.20*release,
    brace:.16*catchBeat+.234*windowed(ms,803,996,1017,1194)+.11*windowed(ms,1236,1319,1336,1450),
    follow:.53*catchBeat-.63*release+.33*windowed(ms,1283,1393,1458,1620)};
}
