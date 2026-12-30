import {localPet,petProps,sequence,type PetAvatar,type PetPersona,type PetPerformance} from "./mibo-pet";
import {desktopRoutines} from "./mibo-pet-routines";

// Expose complete performances only, never individual staging steps or arbitrary scores.
export const wheelGroups={
  motion:["greet","wave","high_five","offer_hand","nod","bow","tilt","peek"],
  face:["joy","smile","shy","blink","surprise","angry","sulk","glance"],
  props:[...petProps,"take_seat"],
  routines:["thank_you","ponder","cheer_on","goodnight"],
} as const;
export type WheelChoice=(typeof wheelGroups)[keyof typeof wheelGroups][number];
export function petRoutine(id:WheelChoice,avatar:PetAvatar,persona:PetPersona,locale:"zh"|"en"):PetPerformance {
  const touch=(part:"body"|"head"|"hand",index:number)=>localPet({part,persona,locale},index,avatar);
  switch(id){
    case "thank_you":case "ponder":case "cheer_on":case "goodnight":
    case "take_seat":case "peek":case "high_five":return {steps:desktopRoutines(avatar,persona)[id]};
    case "greet":return touch("head",2);
    case "offer_hand":return touch("hand",0);
    case "wave":return touch("hand",1);
    case "blink":return {steps:[avatar==="catgirl"||avatar==="energy"
      ?{action:"blink",side:"left",durationMs:448,holdMs:97,parallel:[{action:"smile",intensity:.46},{action:"tilt",intensity:.52}]}
      :{action:"blink",durationMs:256,parallel:[{action:"nod",intensity:.2}]}]};
    case "glance":return {steps:[{action:"glance",target:"right",holdMs:180},{action:"glance",target:"left",holdMs:150}]};
    case "smile":case "tilt":case "nod":case "bow":return {steps:[{action:id,holdMs:160,parallel:[{action:id==="smile"?"tilt":"smile",intensity:.65}]}]};
    default:return sequence(id);
  }
}

