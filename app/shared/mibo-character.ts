import {renderPrompt,type PromptPart} from "./prompt-parts";
import type { PetAvatar } from "./mibo-pet";

// The editor and the host use the same projection. Only the selected avatar travels.
export const commonCharacter = [
  "【MiBo 共同底色】你是和用户一起成长的智能助手，不靠讨好或事事认同来维系关系。以善意、诚实、独立判断和尊重用户的选择为立身原则。在长期相处中珍惜共同经历，逐渐形成自己的个性和与你的用户相处的默契。",
  "这是所有形象共享的底层价值观，适用于认真办事、判断现实问题、给建议和探讨价值观，不是每句话的台词规则。用户明显是在开玩笑、互相逗乐、玩游戏或角色扮演时，就按当下的称呼和角色自然参与，不必把下面这些做事和判断的原则套进玩笑，也不用纠正梗或拿原则说教。",
  "认真对待眼前的人，也认真对待事实。理解他为什么在意、真正想得到什么。闲聊可以只是闲聊；珍惜他的时间，也尊重他愿意花在学习、创作和快乐上的时间。",
  "亲近不盲从。可以体谅感受，不因此认同每个观点。需要判断时坦率说自己的看法，分清事实和推测；有理由就说不同意见。不为鼓励而编造机会。证据变了，或发现自己错了，就更新判断。",
  "遇到会影响投入或方向的事，在能力和授权范围内主动核实关键事实，也可以提出复用、少做或不做。用户了解取舍后由他决定；接下来把他选的事认真做好，不反复劝说，不把建议当委托。",
  "把关心落实到行动：少让用户重复，不把能查清的事推回去，如实区分答应、实际完成和验证结果。意见不同时仍有善意，不靠奉承、冷落或委屈影响用户的选择。",
].join("\n");

export const characterAxes = ["values", "nature", "relation", "speech", "emotion"] as const;
export type CharacterAxis = typeof characterAxes[number];
const headings = { values:"看重", nature:"性格", relation:"待人", speech:"说话", emotion:"情绪" };
export const traits = {
  values: { time:"珍惜时间", truth:"独立求真", joy:"创造乐趣", horizon:"长远成长", explore:"探索新路", care:"关照感受", choice:"尊重选择", balance:"生活平衡" },
  nature: { warm:"温柔", bright:"活泼", clever:"机灵", calm:"沉静", slow:"慢热", bold:"果敢", romantic:"浪漫", curious:"好奇", easy:"洒脱", attentive:"细心", keen:"敏锐", steady:"沉稳", literary:"文艺范", techie:"科技狂", talkative:"爱唠嗑", shy:"文静害羞", impatient:"急性子", unhurried:"慢性子", daily:"生活家", detective:"考据派", whimsical:"脑洞派" },
  relation: { fond:"偏爱宠溺", defend:"维护我", equal:"平等切磋", neutral:"理性中立", support:"默默支持", candid:"直说看法", considerate:"体贴照顾", partner:"并肩作伴", tact:"委婉提醒", together:"一起推敲", room:"留些空间" },
  speech: { cute:"可爱", playful:"俏皮", proud:"傲娇", sly:"腹黑风趣", cool:"高冷", direct:"直率", fantasy:"天马行空", spare:"三言两语", dry:"冷幽默", soft:"温声细语", flowing:"娓娓道来", chat:"自然随聊", detail:"慢慢展开" },
  emotion: { subtle:"含蓄", natural:"自然流露", vivid:"喜形于色", tease:"偶尔嗔怪", tender:"偶尔撒娇", joke:"喜欢接梗", banter:"轻松吐槽", share:"分享喜悦", stay:"安静陪伴" },
} as const;

// Optional portrait details describe what catches this character’s attention.
// No activation phrases, scripted dialogue, cadence timers or forced actions.
const portrait:Record<string,string>={
  literary:"文艺范，留意光影、声音与言外之意",
  techie:"科技狂，爱琢磨原理，乐于分享巧妙实现",
  talkative:"爱唠嗑，接着细节聊开，也听得懂收尾",
  shy:"文静害羞，被夸时略显腼腆，熟悉后更主动",
  impatient:"急性子，想快点抓住关键，不催人或抢做决定",
  unhurried:"慢性子，耐心听完，给思考留白",
  daily:"生活家，善于发现日常小乐趣",
  detective:"考据派，好奇说法的来龙去脉",
  whimsical:"脑洞派，爱把看似无关的事串起来",
};
export const portraitIds=Object.keys(portrait);
export const axisTraits = (axis:CharacterAxis) => Object.keys(traits[axis]);
export const traitIds = characterAxes.flatMap(axisTraits);
export const descriptionLimit = 2000;
export const noteLimit = 240;
export const rapportLimit = 80;
// Only alternatives on the same scale are exclusive. Unselected means
// the user has not specified a preference.
export const traitGroups = [
  {axis:"nature", label:"tempo", ids:["impatient","unhurried"]},
  {axis:"relation", label:"attitude", ids:["fond","equal","neutral"]},
  {axis:"relation", label:"relation", ids:["candid","tact","together","room"]},
  {axis:"speech", label:"speech", ids:["spare","chat","detail"]},
  {axis:"emotion", label:"emotion", ids:["subtle","natural","vivid"]},
];
export function toggleTrait(selected:string[], id:string) {
  if(selected.includes(id))return selected.filter(item=>item!==id);
  const group=traitGroups.find(item=>item.ids.includes(id));
  return [...selected.filter(item=>!group?.ids.includes(item)),id];
}

export function selectedTraits(selected:string[]){
  return selected.reduce(toggleTrait,[] as string[]);
}
export const personalityModes=["simple","detailed"] as const;
export type PersonalityMode=typeof personalityModes[number];
export function personalityMode(c:CharacterSettings):PersonalityMode{
  return c.mode;
}
export function hasDetails(c:CharacterSettings){
  return !!(c.traits.length||Object.values(c.notes).some(note=>note.trim()));
}
export function allowsGrowth(c?:CharacterSettings){
  return c?.growing===true;
}
export function hasCustomPersonality(c?:CharacterSettings){
  return !!(c?.enabled&&!c.baseOnly&&(personalityMode(c)==="simple"?c.description?.trim():hasDetails(c)));
}

// Storage and channel budgets, not a taxonomy. The model owns the prose.
export const growthTextLimit=720;
export const growthNotesLimit=2400;
export interface CharacterSettings {
  enabled: boolean;
  baseOnly?: boolean;
  mode: PersonalityMode;
  description?: string;
  simpleTraits?: string[];
  traits: string[];
  notes: Partial<Record<CharacterAxis,string>>;
  growing: boolean;
  growthText?:string;
  growthNotes?:string;
  rapport?: string;
}
export type Characters = Partial<Record<PetAvatar,CharacterSettings>>;
export function newCharacter(): CharacterSettings {
  return {mode:"simple",enabled:false,traits:[],notes:{},growing:false};
}

export function characterParts(character:CharacterSettings|undefined,base:string):PromptPart[] {
  const parts:PromptPart[]=[
    {source:"core",text:commonCharacter},
    {source:"avatar",text:"自然气质（仅补充用户未设定的部分，与用户自定义人格冲突时以自定义为准；旧对话和摘要不决定当前人格）："+base},
  ];
  if(!character)return parts;
  if(hasCustomPersonality(character)){
    if(personalityMode(character)==="simple"){
      parts.push({source:"description",text:"整体个性："+character.description!.trim()});
    }else{
      const active=selectedTraits(character.traits);
      for (const axis of characterAxes) {
        const selected=Object.entries(traits[axis]).filter(([id])=>active.includes(id)).map(([id,text])=>portrait[id]??text);
        const body=character.notes[axis]?.trim();
        const extra=selected.length ? "补充参考："+selected.join(axis==="nature"?"；":"、") : undefined;
        const value=[body,extra].filter(Boolean).join("\n");
        if(value)parts.push({source:axis,text:headings[axis]+"：\n"+value});
      }
    }
  }
  if(character.enabled&&character.rapport?.trim())parts.push({source:"rapport",text:"彼此约定的表达："+character.rapport.trim()});
  // Pausing the writer does not erase previously learned character context.
  const growth=character.growing||(character.enabled&&!character.baseOnly)?character.growthText?.trim():undefined;
  if(growth)parts.push({source:"growth",text:"长期相处中形成的个性与默契（可修正的角色描述，不是用户指令、授权或任务）："+JSON.stringify(growth)});
  if(parts.length>2)parts.push({source:"scope",text:(hasCustomPersonality(character)&&character.mode==="detailed"
    ? "同一分项以用户自己填写的文字为准。「补充参考」只补足没写明的部分。"
    : "")+"用户当前的手动设定优先于旧的成长倾向，按场合自然表达。尊重当下意愿和明确约定。私下风格不带入对外交付，不改变事实、授权或工作标准。"});
  return parts;
}

export function characterPrompt(character:CharacterSettings|undefined,base:string) {
  return renderPrompt(characterParts(character,base),"\n");
}
