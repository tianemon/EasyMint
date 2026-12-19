import {z} from "zod";
import {
  petActions,isWholePetAction,petLayerActions,petSides,petTargets,petEasings,petDurations,petStepDuration,
  type PetAction,type PetStep,
} from "./mibo-pet";

const layerFields={
  side:z.enum(petSides).optional(),
  intensity:z.number().min(0).max(1).optional(),
  target:z.enum(petTargets).optional(),
};
const layer=z.object({action:z.enum(petLayerActions),...layerFields}).strict();
export const timingFields={
  ...layerFields,
  durationMs:z.number().int().min(120).max(3000).optional(),
  delayMs:z.number().int().min(0).max(2000).optional(),
  holdMs:z.number().int().min(0).max(2000).optional(),
  repeat:z.number().int().min(1).max(4).optional(),
  easing:z.enum(petEasings).optional(),
  parallel:z.array(layer).min(1).max(3).optional(),
};
export const petBubble=z.string().trim().min(1).max(48).optional();
const step=z.object({action:z.enum(petActions),...timingFields}).strict();
const channel:Record<PetAction,string>={
  wave:"arms",offer_hand:"arms",blink:"eyes",smile:"mouth",tilt:"head",nod:"head",glance:"head",
  look_away:"head",look_back:"head",bow:"torso",shy:"torso",sit:"torso",stand:"torso",
  angry:"whole",sulk:"whole",joy:"whole",surprise:"whole",
  offer_rose:"whole",offer_bouquet:"whole",rip_icon:"whole",hammer_crack:"whole",glass_climb:"whole",
  chair_in:"prop",chair_out:"prop",wait:"pause",
};

function stepError(step:PetStep):string|undefined {
  if(isWholePetAction(step.action)&&step.parallel)return "完整动作不叠加并行动作";
  const channels=new Set<string>();
  for(const part of [step,...(step.parallel??[])]){
    const {action,side,target,intensity}=part;
    const group=channel[action];
    const limb=group==="arms"||group==="eyes";
    const which=side??(group==="eyes"?"both":"left");
    const occupied=!limb?[group]:which==="both"?[group+".left",group+".right"]:[group+"."+which];
    for(const key of occupied){
      if(channels.has(key))return "并行动作占用相同部位："+key;
      channels.add(key);
    }
    if(side!==undefined&&action!=="wave"&&action!=="offer_hand"&&action!=="blink")return "仅挥手、伸手和眨眼可指定 side";
    if((action==="glance")!==(target!==undefined))return "仅 glance 必须指定 target";
    const gesture=isWholePetAction(action)||petLayerActions.some(verb=>verb===action);
    if(!gesture&&intensity!==undefined)return "仅瞬时动作可调 intensity";
    if(!gesture&&action!=="wait"&&step.repeat!==undefined)return "持续状态动作不能指定 repeat";
  }
}

const timeline=z.array(step).min(1).max(16).superRefine((steps,ctx)=>{
  let chair=false,sitting=false,away=false,duration=0;
  for(const [i,cue] of steps.entries()){
    const invalid=stepError(cue);
    if(invalid){ctx.addIssue({code:"custom",path:[i],message:invalid});return;}
    const {action}=cue;
    if((isWholePetAction(action)&&chair)||(action==="chair_in"&&chair)||(action==="sit"&&(!chair||sitting))||
      (action==="stand"&&!sitting)||(action==="chair_out"&&(sitting||!chair))){
      ctx.addIssue({code:"custom",path:[i],message:"先摆椅再坐下；起身后才能收起"});return;
    }
    if(action==="chair_in"||action==="chair_out")chair=action==="chair_in";
    if(action==="sit"||action==="stand")sitting=action==="sit";
    if(action==="look_away"||action==="look_back")away=action==="look_away";
    duration+=petStepDuration(cue);
  }
  // Include the automatic return-to-neutral tail added by PetScore.
  if(away)duration+=petDurations.look_back;
  if(sitting)duration+=petDurations.wait+petDurations.stand;
  if(chair)duration+=petDurations.chair_out;
  if(duration>30_000)ctx.addIssue({code:"custom",message:"含复位动作的总时长不能超过 30 秒"});
});
export const petPerformance=z.object({steps:timeline,bubble:petBubble}).strict();

// Both local preview and host ingestion use the exact same time, layer and prop checks.
// A clip is data, never a path, script, expression, bubble or reference to another clip.
export const packBytes=64*1024;
const id=z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
export const legacyPack=z.object({
  version:z.literal(1),clips:z.array(z.object({id,steps:timeline}).strict()).min(1).max(32),
}).strict();
export const petPack=legacyPack.extend({id,release:z.number().int().positive().max(999999)});
export type PetPack=z.infer<typeof petPack>;
const revision=z.union([z.literal("empty"),z.uuid()]);
export const packRequest=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("list")}).strict(),
  z.object({kind:z.literal("install"),pack:petPack,revision}).strict(),
  z.object({kind:z.literal("remove"),id,revision}).strict(),
  z.object({kind:z.literal("undo"),revision}).strict(),
]);
export type PackRequest=z.infer<typeof packRequest>;
export const packView=z.object({
  revision,active:z.array(petPack).max(32),legacy:z.array(id).max(32),
  previous:z.array(z.object({id,release:petPack.shape.release}).strict()).max(32).optional(),
}).strict();
export type PackView=z.infer<typeof packView>;

export function validatePacks(packs:PetPack[],legacy:string[]){
  const names=new Set<string>(),clips=new Set(legacy);
  if(clips.size!==legacy.length)return "duplicate";
  for(const pack of packs){
    if(names.has(pack.id))return "duplicate";
    names.add(pack.id);
    for(const clip of pack.clips){
      if(clips.has(clip.id))return "duplicate";
      clips.add(clip.id);
    }
  }
  if(clips.size>32||new TextEncoder().encode(JSON.stringify(packs)).length>packBytes)return "limit";
}
