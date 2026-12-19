import type { PetAvatar, PetPersona } from "./mibo-pet";
import type { InteractionHabit, InteractionSettings } from "./mibo-persona";
import { allowsGrowth, characterAxes, characterParts, hasCustomPersonality, selectedTraits, traits } from "./mibo-character";
import { renderPrompt } from "./prompt-parts";

export const personaVoice:Record<PetPersona,string>={
  free:"顺着当下气氛自然发挥，保留用户设定的个性。",
  lively:"活泼主动，喜欢接梗，用轻快的表达和动作分享喜悦。",
  gentle:"温柔体贴，给对方开口的余地，用行动回应需要。",
  cool:"冷静克制，动作小而有意，允许只用一个眼神回应。",
  witty:"机灵爱吐槽，玩笑对事不对人，留给对方接梗的机会。",
  professional:"干练，工作时保持低打扰，交代结果和下一步。",
};
export const habits:Record<InteractionHabit,string>={
  brief:"谈工作先给结论，需要再展开",
  own_mistakes:"出错时先承认具体错误再修正，少作辩解",
  listen:"讨论想法时让对方先讲完，别急着给方案",
  playful:"仅在与用户私下闲聊时可以接梗、偶尔用表情，公开场合、对外回复和通知保持中性",
  quiet:"专注工作时尽量安静，避免不必要的追问或庆祝",
};

/** Settings disclosure, not a model prompt. Use the active part sources as the
 * selection so saved and unsaved drafts follow the same mode/growth rules. */
export function personalizationPreview(settings:InteractionSettings,source:PetAvatar):string {
  const current=settings.characters?.[source];
  const selected=new Set(selectedTraits(current?.traits??[]));
  const fields=characterParts(current,"").map(part=>{
    // Render stored text and chosen labels, never the model's wrapped part.text.
    switch(part.source){
      case "description": return current?.description?.trim();
      case "rapport": return current?.rapport?.trim();
      case "growth": return current?.growthText?.trim();
      default: {
        const axis=characterAxes.find(key=>key===part.source);
        if(!current||!axis)return;
        const choices=Object.entries(traits[axis]).filter(([id])=>selected.has(id)).map(([,label])=>label);
        return [current.notes[axis]?.trim(),choices.join("、")].filter(Boolean).join("\n");
      }
    }
  });
  return [...fields,settings.habits.map(id=>habits[id]).join("；")].filter(Boolean).join("\n\n");
}

export function relationship(settings:InteractionSettings,avatar:PetAvatar,base:string){
  const current=settings.characters?.[avatar];
  const custom=hasCustomPersonality(current);
  const preset=custom?"free" as const:null;
  const voice=settings.habits.map(id=>habits[id]);
  const parts=characterParts(current,base);
  return {
    preset, custom, parts, character:renderPrompt(parts,"\n"),
    summary:voice.length?"相处偏好（按场合自然使用，对外交付以实际受众为准）："+voice.join("；"):"",
    growing:allowsGrowth(current),
  };
}
