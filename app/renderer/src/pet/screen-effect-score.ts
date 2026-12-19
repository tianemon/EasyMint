import type {PetPerformance} from "@shared/mibo-pet";
import {screenPetContact,type ScreenPetCue} from "@shared/mibo-screen-effect";
import {PetScore} from "./score";
import type {Pose} from "./score";

const clocks:Record<ScreenPetCue["kind"],"hammer"|"glass"|"rip">={fracture:"hammer",tap:"glass",tear:"rip"};
export function screenPetBeats(plan:PetPerformance){
  const candidate = plan.steps.some(s=>s.action==="hammer_crack"||s.action==="glass_climb"||s.action==="rip_icon");
  if(!candidate)return [];
  const score=new PetScore(plan);
  const kinds=Object.keys(clocks) as ScreenPetCue["kind"][];
  const beats:{kind:ScreenPetCue["kind"];at:number}[]=[];
  let previous:Pose=score.sample(0);
  // Match the score's easing/hold/repeat/delay logic instead of introducing
  // a second animation clock. Refine each crossing so the mallet cap and
  // glass agree even with a short or custom-eased swing.
  for(let at=12;at<score.length;at+=12){
    const next=score.sample(at);
    for(const kind of kinds){
      const clock=clocks[kind],contact=screenPetContact[kind];
      if(previous[clock]<contact&&next[clock]>=contact){
        let before=at-12,after=at;
        for(let i=0;i<5;i++){
          const mid=(before+after)/2;
          if(score.sample(mid)[clock]>=contact)after=mid;else before=mid;
        }
        beats.push({kind,at:after});
      }
    }
    previous=next;
  }
  return beats;
}
