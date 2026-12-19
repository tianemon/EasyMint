// Only these primitives travel from the host to the isolated renderer.
export const petAvatars = ["maid","energy","overtime","builder","teacher","catgirl"] as const;
export type PetAvatar = typeof petAvatars[number];
export function petAvatar(style:string|undefined):PetAvatar {
  if(style==="catgirl-nap")return "catgirl";
  return petAvatars.find(value=>value===style)??"maid";
}
export const petPersonas = ["free", "lively", "gentle", "cool", "witty", "professional"] as const;
export type PetPersona = typeof petPersonas[number];
/** One desktop performance accent per visual rig, independent of chat personality. */
export const desktopPetAccents: Record<PetAvatar, PetPersona> = {
  maid: "gentle", energy: "lively", overtime: "cool", builder: "professional", teacher: "free", catgirl: "witty",
};

export const petParts = ["head", "hand", "body", "chair"] as const;
export type PetPart = typeof petParts[number];
export const legacyPetActions = [
  "look_away", "look_back", "tilt", "nod", "wave", "offer_hand", "shy", "blink",
  "smile", "bow", "chair_in", "sit", "stand", "chair_out", "wait",
] as const;
export const v2PetActions = [...legacyPetActions,"glance"] as const;
export const petEmotions = ["angry","sulk","joy","surprise"] as const;
export const petProps = ["offer_rose","offer_bouquet","rip_icon","hammer_crack","glass_climb"] as const;
export const petActions = [...v2PetActions,...petEmotions,...petProps] as const;
export const isPetProp=(action:string)=>petProps.some(key=>key===action);
export const isWholePetAction=(action:string)=>isPetEmotion(action)||isPetProp(action);
export const isPetEmotion=(action:string)=>petEmotions.some(key=>key===action);
export type PetAction = typeof petActions[number];
export const petLayerActions = ["wave","blink","tilt","nod","offer_hand","smile","bow","shy","glance"] as const;
export type PetLayerAction = typeof petLayerActions[number];
export const petSides = ["left","right","both"] as const;
export const petTargets = ["left","right","up","down","front"] as const;
export const petEasings = ["linear","smooth","ease_in","ease_out"] as const;
export interface PetLayer {
  action:PetLayerAction;
  side?:typeof petSides[number];
  target?:typeof petTargets[number];
  intensity?:number;
}
export interface PetStep extends Omit<PetLayer,"action"> {
  action:PetAction;
  durationMs?:number;
  delayMs?:number;
  holdMs?:number;
  repeat?:number;
  easing?:typeof petEasings[number];
  parallel?:PetLayer[];
}
export interface PetPerformance { steps: PetStep[]; bubble?: string }
export const petDurations:Record<PetAction,number>={
  look_away:410,look_back:440,tilt:710,nod:520,wave:1050,offer_hand:850,shy:1650,
  blink:205,smile:760,bow:840,chair_in:600,sit:710,stand:610,chair_out:570,wait:620,glance:620,
  angry:2900,sulk:1900,joy:1400,surprise:1200,
  offer_rose:2400,offer_bouquet:2700,rip_icon:2250,hammer_crack:2950,glass_climb:2700,
};
export function petStepDuration(step:PetStep):number {
  return (step.delayMs??0)+((step.durationMs??petDurations[step.action])+(step.holdMs??0))*(step.repeat??1);
}
export interface PetTouch {part: PetPart; persona: PetPersona; locale: "zh" | "en"; previous?:PetAction; emotions?:true;protocol?:2}
export interface PetTicket {id:string;props?:true;persona:PetPersona;emotions?:true;protocol?:2;phone?:{subscriptionId:string;generation:string}}
export interface PetReply {performance:PetPerformance; source:"local"|"model"|"fallback"}

export function sequence(...actions:PetAction[]):PetPerformance {
  return {steps:actions.map(action=>({action}))};
}

// MCP macros compile down to the same portable verbs. No status, transfer, code or pose parameters.
export const petPresets = ["greet", "peek", "high_five", "take_seat"] as const;
export const petCommands = [...petActions, ...petPresets] as const;
export function petRepertoire(avatar:PetAvatar, persona:PetPersona) {
  const signature:Record<PetAvatar,PetAction[]> = {
    maid:["bow","smile"], energy:["wave","smile"], overtime:["blink","nod"],
    builder:["offer_hand","nod"], teacher:["nod","smile"], catgirl:["tilt","blink"],
  };
  const accent:Record<PetPersona,PetAction[]> = {
    free:[], lively:["wave"], gentle:["smile"], cool:["look_away","look_back"],
    witty:["shy"], professional:["nod"],
  };
  const hello=signature[avatar];
  const greeting=[...hello,...accent[persona]].filter((verb,i,all)=>i===0||verb!==all[i-1]);
  return {
    greet:greeting,
    peek:["look_away","wait","look_back",avatar==="catgirl"?"tilt":"blink"],
    high_five:[persona==="cool"?"wait":"nod","offer_hand",persona==="witty"?"shy":"smile"],
    take_seat:["chair_in","sit","wait","look_away","look_back","stand","chair_out"],
  } satisfies Record<typeof petPresets[number],PetAction[]>;
}

/** Offline choreography, chosen per contact point. Each beat has one readable intent. */
export function localPet(touch:PetTouch,index:number,avatar:PetAvatar="maid"):PetPerformance {
  const {part,persona}=touch;
  const upbeat=persona==="lively"||persona==="witty";
  const reserved=persona==="cool"||persona==="professional";
  const smile:PetLayer={action:"smile",intensity:reserved?.52:1};
  const nod:PetStep={action:"nod",durationMs:390,intensity:.82,parallel:[smile]};
  const side=avatar==="builder"?"right":"left";
  const wave:PetStep={action:"wave",durationMs:upbeat?880:1020,side:persona==="lively"?"both":side,
    parallel:[smile,{action:"tilt",intensity:upbeat?.85:.44}]};
  const ask:PetStep={action:"tilt",durationMs:620,holdMs:100,parallel:[smile]};
  const beat=index%3;
  if(part==="chair"){
    // The stage keeps the existing seat underneath this acknowledgement.
    return {steps:index%2===0?[nod,wave]:[
      {action:"glance",target:"down",durationMs:380,intensity:.8},
      {action:"offer_hand",durationMs:740,holdMs:150,parallel:[smile,{action:"tilt",intensity:.46}]},
    ]};
  }
  if(part==="body"){
    if(beat===1)return sequence("surprise");
    if(beat===2)return sequence("angry");
    return {steps:[
      {action:"chair_in",durationMs:510,parallel:[{action:"glance",target:"down",intensity:.78}]},
      {action:"sit",durationMs:580,holdMs:130},
      {action:"look_away",durationMs:330,holdMs:210},
      {action:"look_back",durationMs:365,parallel:[smile]},
      {action:"wait",durationMs:850,parallel:[smile,{action:"tilt",intensity:.4}]},
      {action:"stand",durationMs:530},
      {action:"chair_out",durationMs:450,parallel:[{action:"nod",intensity:.62}]},
    ]};
  }
  if(part==="hand"){
    if(beat===1)return {steps:[{action:"blink",durationMs:180,side:upbeat?"left":"both"},wave]};
    if(beat===2)return sequence("joy");
    return {steps:[
      {action:"glance",target:"down",durationMs:280,intensity:.64},
      {action:"offer_hand",side,durationMs:740,holdMs:230,parallel:[smile,{action:"bow",intensity:.34}]},
      nod,
    ]};
  }
  if(beat===1)return sequence("shy");
  if(beat===2){
    const signature=petRepertoire(avatar,persona).greet;
    const greeting:Record<PetPersona,[string,string]>={
      free:["嗯？","Hm?"],lively:["嗨！","Hi!"],gentle:["我在听呢","I’m listening"],
      cool:["嗯。","Hey."],witty:["又被你逮到了","Caught me again"],professional:["收到","Noted"],
    };
    return {bubble:greeting[persona][touch.locale==="zh"?0:1],steps:signature.map((action):PetStep=>{
      if(action==="wave")return wave;
      if(action==="nod")return nod;
      if(action==="tilt")return ask;
      if(action==="bow")return {action,durationMs:710,holdMs:90,parallel:[smile]};
      return {action};
    })};
  }
  switch(persona){
    case "cool":return {steps:[{action:"look_away",durationMs:300},{action:"wait",durationMs:360},
      {action:"look_back",durationMs:450,parallel:[smile]}]};
    case "professional":return {steps:[nod,{action:"bow",durationMs:610,parallel:[smile]}]};
    case "lively":return {steps:[ask,wave]};
    case "witty":return {steps:[{action:"blink",side:"left",durationMs:345,parallel:[smile]},ask]};
    case "gentle":return {steps:[{action:"blink",durationMs:260},ask,nod]};
    case "free":return {steps:[ask,{action:"blink",durationMs:185},
      {action:"smile",durationMs:630,holdMs:105,parallel:[{action:"nod",intensity:.52}]}]};
  }
}
