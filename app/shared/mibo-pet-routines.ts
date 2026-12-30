// Desktop preset scores compile entirely to existing v2 steps. There is no
// separate playback channel or hidden registry entry for a built-in routine.
import type {DesktopPreset,PetAvatar,PetPersona,PetStep} from "./mibo-pet";

export function desktopRoutines(avatar:PetAvatar,persona:PetPersona):Record<DesktopPreset,PetStep[]>{
  const quick=persona==="lively"||persona==="witty",quiet=persona==="professional"||persona==="cool";
  const side=avatar==="builder"?"right":"left";
  const smile={action:"smile",intensity:quiet?.34:quick?.78:.52} as const;
  const acknowledge:PetStep={action:"nod",intensity:quiet?.68:.86,durationMs:quick?365:488,parallel:[smile]};
  const raised:PetStep={action:"wave",side,intensity:quiet?.82:1,durationMs:quick?862:1040,
    parallel:[smile,{action:"tilt",intensity:quick?.52:.23}]};
  const hello:Record<PetAvatar,PetStep[]>={
    maid:[{action:"bow"},{action:"smile"}],
    energy:[{...raised,side:"both"},{...acknowledge,durationMs:336}],
    overtime:[{action:"blink",holdMs:82},{...acknowledge,holdMs:102}],
    builder:[{action:"offer_hand",side:"right",durationMs:715,holdMs:92,parallel:[smile]},acknowledge],
    teacher:[{...acknowledge,durationMs:544},{action:"smile",intensity:.49,durationMs:636,parallel:[{action:"tilt",intensity:.21}]}],
    catgirl:[{action:"tilt",durationMs:656,parallel:[{action:"blink",side:"left"},smile]},raised],
  };
  return {
    greet:hello[avatar],
    peek:[
      {action:"look_away",durationMs:quiet?465:337,holdMs:215},
      {action:"glance",target:"front",intensity:.67,holdMs:151,durationMs:548},
      {action:"look_back",durationMs:388,parallel:[smile]},
      {action:"tilt",durationMs:562,intensity:quick?.81:.39,parallel:[smile]},
    ],
    high_five:[
      {action:"glance",target:side==="right"?"left":"right",durationMs:276,intensity:.38},
      {action:"offer_hand",side,durationMs:582,holdMs:159,easing:"ease_out",parallel:[smile,{action:"nod",intensity:.35}]},
      {...acknowledge,durationMs:375},
    ],
    take_seat:[
      {action:"chair_in",durationMs:655,parallel:[{action:"glance",target:"down",intensity:.63}]},
      {action:"sit",durationMs:725,holdMs:156},
      {action:"look_away",durationMs:441,holdMs:312},
      {action:"look_back",durationMs:396,parallel:[smile]},
      {action:"wait",durationMs:885,parallel:[smile,{action:"tilt",intensity:quick?.59:.27},{action:"blink"}]},
      {action:"stand",durationMs:612},
      {action:"chair_out",durationMs:531,parallel:[{action:"nod",intensity:.46}]},
    ],
    thank_you:[
      {...acknowledge,intensity:.48,durationMs:458},
      {action:"bow",durationMs:905,holdMs:155,intensity:avatar==="maid"?1:.78,parallel:[{action:"blink"},smile]},
      {action:"smile",durationMs:657,intensity:.73,parallel:[{action:"tilt",intensity:.25}]},
    ],
    ponder:[
      {action:"glance",target:"up",durationMs:830,holdMs:263,intensity:.79},
      {action:"tilt",durationMs:907,holdMs:106,intensity:quick?.8:.57,parallel:[{action:"offer_hand",side,intensity:.32}]},
      {...acknowledge,durationMs:428},
    ],
    cheer_on:[
      {action:"nod",durationMs:345,intensity:.68},
      {...raised,side:"both",durationMs:667,repeat:2},
      {action:"smile",intensity:.94,parallel:[{action:"bow",intensity:.29}]},
    ],
    goodnight:[
      {...raised,side,durationMs:1090,intensity:.78},
      {action:"blink",durationMs:391,holdMs:460,parallel:[{action:"tilt",intensity:.67},{action:"bow",intensity:.34}]},
      {action:"smile",durationMs:968,intensity:.5},
    ],
  };
}
