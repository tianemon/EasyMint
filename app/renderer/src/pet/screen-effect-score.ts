import {petDurations,petStepDuration,type PetPerformance} from "@shared/mibo-pet";
import {secondPalmContact,screenPetContact,type ScreenPetCue} from "@shared/mibo-screen-effect";
import {PetScore,stepContact} from "./score";

type Beat={kind:ScreenPetCue["kind"];at:number;strength:number;secondAt?:number};
export function screenPetBeats(plan:PetPerformance){
  const beats:Beat[]=[];
  let elapsed=0;
  for(const step of plan.steps){
    const kind=step.action==="hammer_crack"?"fracture":step.action==="glass_climb"?"tap":
      step.action==="rip_icon"?"tear":undefined;
    if(kind&&step.intensity!==0){
      const cycle=(step.durationMs??petDurations[step.action])+(step.holdMs??0);
      const contact=stepContact(step,screenPetContact[kind]);
      for(let i=0;i<(step.repeat??1);i++){
        const start=elapsed+(step.delayMs??0)+cycle*i;
        const secondAt=kind==="tap"?start+stepContact(step,secondPalmContact):undefined;
        beats.push({kind,at:start+contact,strength:step.intensity??1,secondAt});
      }
    }
    elapsed+=petStepDuration(step);
  }
  return beats;
}

type Projection={x:number;y:number};
export type ContactFrame={kind:Beat["kind"];at:number;radius:number;origin:Projection};

// Both the live stage and the small settings preview project the actual
// hand/tool from their own camera. The next draw reapplies the live pose.
export function projectContacts(plan:PetPerformance,
  project:(pose:ReturnType<PetScore["sample"]>,kind:Beat["kind"],second:boolean)=>Projection|undefined){
  const beats=screenPetBeats(plan);
  const frames:ContactFrame[]=[];
  if(!beats.length)return frames;
  const score=new PetScore(plan);
  for(const {kind,at,strength,secondAt} of beats){
    for(const time of [at,secondAt]){
      if(time===undefined)continue;
      const pos=project(score.sample(time),kind,time===secondAt);
      if(!pos)continue;
      const radius=kind==="fracture"?.067*(.83+.17*strength):kind==="tap"?.037:.05;
      frames.push({kind,at:time,radius,origin:{x:(pos.x+1)*.5,y:(1-pos.y)*.5}});
    }
  }
  return frames;
}
