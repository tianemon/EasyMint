import {desktopPetAccents,type PetAvatar,type PetPersona,type PetPerformance} from "../../shared/mibo-pet";
import {callPetMcp,describePerformance} from "./mibo-pet-mcp";
import type {LivePet} from "./mibo-live-pet";

export type VoiceStage={
  avatar:PetAvatar;
  persona:PetPersona;
  reserve:()=>((plan:PetPerformance)=>boolean)|undefined;
};

export function liveStage(binding:VoiceStage|undefined):LivePet|undefined {
  if(!binding)return;
  const persona=desktopPetAccents[binding.avatar];
  const protocol=2 as const;
  const {parameters,description}=describePerformance({protocol,emotions:true,props:true});
  return {parameters,description,async perform(raw,current){
    const send=binding.reserve();
    if(!send)return false;
    let delivered=false;
    await callPetMcp({avatar:binding.avatar,persona,protocol,emotions:true,props:true,async deliver(plan,signal){
      signal.throwIfAborted();
      if(!current()||!send(plan))throw new Error("角色互动已失效");
      delivered=true;
    }},"mibo_perform",raw);
    return delivered;
  }};
}
