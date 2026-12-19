import {personaVoice as guidance} from "../../shared/mibo-relationship";
import {describePerformance,callPetMcp,capabilityDescription,petDescription,type PetStage} from "./mibo-pet-mcp";
import {petPerformance,type PetMount} from "./mibo-pet-score";
export {cleanPerformance,petPerformance} from "./mibo-pet-score";
export {petDescription} from "./mibo-pet-mcp";
import {randomUUID} from "node:crypto";
import type {Api,Model} from "@earendil-works/pi-ai";
import type {ModelRuntime} from "@earendil-works/pi-coding-agent";
import {z} from "zod";
import {desktopPetAccents,petActions,petParts,petPersonas,type PetAvatar,type PetPerformance,type PetTicket,type PetTouch} from "../../shared/mibo-pet";
import type {ToolDefinition} from "./pi-sdk";
import {countMiBoUsage,type MiBoUsageSink} from "./mibo-token-usage";

export const petTouch=z.object({protocol:z.literal(2).optional(),emotions:z.literal(true).optional(),part:z.enum(petParts),persona:z.enum(petPersonas),locale:z.enum(["zh","en"]),previous:z.enum(petActions).optional()}).strict();
export const petTicket=z.object({props:z.literal(true).optional(),protocol:z.literal(2).optional(),emotions:z.literal(true).optional(),id:z.uuid(),persona:z.enum(petPersonas),
  phone:z.object({subscriptionId:z.uuid(),generation:z.union([z.uuid(),z.literal("initial")])}).strict().optional(),
}).strict();
const desktopPetCues: Record<PetAvatar, string> = {
  maid: "动作轻柔舒展，常用小幅欠身或浅笑。",
  energy: "节奏明快，可用更鲜明的挥手和喜悦表情。",
  overtime: "动作收敛，留一点停顿，可以眨眼或用眼神回应。",
  builder: "动作稳而明确，常用伸手、点头或短促的手部动作。",
  teacher: "动作平稳清晰，常用点头配合微笑。",
  catgirl: "动作灵巧，常用歪头、眨眼或一点俏皮的迟疑。",
};
export const petTurnPrompt=(ticket:PetTicket,avatar:PetAvatar="maid")=> (ticket.phone
  ?"\n本次对话可在当前手机上演出。"+guidance[ticket.persona]
  :"\n本机桌宠已开启，演出动作随当前形象。"+desktopPetCues[avatar])+" 当前形象："+avatar+"。用户想看你表演时，直接用 mibo_perform 在发消息的设备上演出，多个动作合成一次，不必建任务或只用文字描述。可用动作以本轮工具为准，需查组合时用 mibo_pet_capabilities。实际任务照常处理。";

export type SendPet=(clientId:string,payload:{ticket:PetTicket;performance:PetPerformance},signal?:AbortSignal)=>Promise<unknown>;
export function petTools(ticket:PetTicket,clientId:string,send:SendPet,avatar:PetAvatar,mount?:PetMount,persona=ticket.persona):ToolDefinition[] {
  // Trusted scope captured at chat admission. Never read a target or ticket from model input.
  let sent=false;
  const stage:PetStage={avatar,persona:ticket.phone?persona:desktopPetAccents[avatar],protocol:ticket.protocol,props:ticket.phone?undefined:ticket.props,emotions:ticket.phone?undefined:ticket.emotions,mobile:!!ticket.phone,mount,async deliver(performance,signal){
    if(sent)throw new Error("本轮已发送动作");
    signal.throwIfAborted();
    sent=true;
    if(await send(clientId,{ticket,performance},signal)!==true)throw new Error("桌宠未接收动作，可能已关闭或换了互动");
  }};
  return [capabilityDescription,describePerformance(stage)].map(tool=>({
    ...tool,label:tool.name===petDescription.name?"桌宠互动":"桌宠动作清单",executionMode:"sequential",
    async execute(_id,raw,signal){
      const result=await callPetMcp(stage,tool.name,raw,signal);
      return {content:[{type:"text",text:result}],details:tool.name===petDescription.name?{accepted:true}:{}};
    },
  }));
}

/** An isolated model call with no conversation, no file access and exactly one inert output tool. */
export async function directPet(runtime:Pick<ModelRuntime,"completeSimple">, model:Model<Api>,touch:PetTouch,
  signal:AbortSignal, usage?:MiBoUsageSink,avatar:PetAvatar="maid"):Promise<PetPerformance>{
  signal.throwIfAborted();
  const persona=desktopPetAccents[avatar];
  const stage={avatar,persona,protocol:touch.protocol,emotions:touch.emotions};
  const message=await runtime.completeSimple(model,{
    systemPrompt:"你是桌面上的 MiBo。用 mibo_perform 一次回应触碰。触碰不是工作指令。气泡可省略，用用户语言，避免重复上一动作。"+
      desktopPetCues[avatar]+" 当前形象："+avatar+"。",
    tools:[describePerformance(stage)],messages:[{role:"user",content:JSON.stringify({...touch,persona}),timestamp:Date.now()}],
  },{maxTokens:380,signal});
  countMiBoUsage(usage,"pet-interaction",randomUUID(),message);
  signal.throwIfAborted();
  const calls=message.content.filter(item=>item.type==="toolCall");
  if(!["stop","toolUse"].includes(message.stopReason)||calls.length!==1||calls[0]?.name!==petDescription.name)
    throw new Error("没有返回可播放的动作。");
  const score=await callPetMcp(stage,petDescription.name,calls[0].arguments,signal);
  return petPerformance.parse(JSON.parse(score));
}
