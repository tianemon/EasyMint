import {desktopRoutines} from "../../shared/mibo-pet-routines";
import {z} from "zod";
import {
  legacyPetActions,petActions,v2PetActions,petEmotions,isPetEmotion,isPetProp,petCommands,desktopPresets,petPresets,petRepertoire,petLayerActions,
  type PetAvatar,type PetPersona,type PetPerformance,type PetStep,
} from "../../shared/mibo-pet";
import {cleanPerformance,petBubble,timingFields,type PetMount} from "./mibo-pet-score";

export interface PetStage {
  avatar:PetAvatar;
  persona:PetPersona;
  protocol?:2;
  emotions?:true;
  props?:true;
  mobile?:boolean;
  mount?:PetMount;
  /** Omitted on isolated touch: only return the compiled plan to the caller. */
  deliver?:(plan:PetPerformance,signal:AbortSignal)=>Promise<void>;
}

const legacy=z.object({action:z.enum([...legacyPetActions,...petPresets])}).strict();
const advanced=z.object({action:z.enum(petCommands),...timingFields}).strict();
const expressive=advanced.extend({action:z.enum([...v2PetActions,...petEmotions,...desktopPresets])});
const classic=advanced.extend({action:z.enum([...v2PetActions,...desktopPresets])});
const phoneActions=[...petLayerActions,"wait","look_away","look_back"] as const;
const mobileStep=advanced.extend({action:z.enum([...phoneActions,"greet","peek","high_five"])});
const clip=z.object({action:z.literal("clip"),clipId:z.string().min(1).max(40)}).strict();
function input(stage:Pick<PetStage,"protocol"|"mount"|"mobile"|"emotions"|"props">) {
  const desktop=stage.emotions?(stage.props?advanced:expressive):classic;
  const step=stage.mobile?mobileStep:stage.protocol!==2?legacy:stage.mount?.clips.size?z.union([desktop,clip]):desktop;
  return z.object({steps:z.array(step).min(1).max(stage.protocol===2?16:8),bubble:petBubble}).strict();
}

const instructions="在当前桌宠上演出，每轮至多发送一次。wave 挥手、smile 微笑、shy 害羞；预设 greet 问好、peek 偷瞄、high_five 击掌、take_seat 搬椅坐下只填 action。椅子先 chair_in 再 sit，stand 后才能 chair_out。结束自动复位。可带简短公开气泡，不含工作或隐私内容。";
export function describePerformance(stage:Pick<PetStage,"protocol"|"mount"|"mobile"|"emotions"|"props">) {
  const schema=z.toJSONSchema(input(stage),{target:"draft-7"});
  return {
    name:"mibo_perform",
    description:(stage.mobile?"在本次手机对话中演出，最多一次。预设 greet/peek/high_five 只填 action。可带简短无敏感信息的气泡。":instructions)+(stage.protocol===2?
      " 展开后最多16步30秒。glance 必填 target；仅 wave/offer_hand/blink 有 side。parallel 叠加不同部位的瞬时动作，共用时长；仅瞬时动作支持 intensity 和 repeat，wait 也可 repeat。"+
      (!stage.mobile?" 还可只填 action 使用 thank_you 致谢、ponder 思考、cheer_on 加油、goodnight 道晚安。durationMs 为单次动作时长，delayMs 只在开头等一次，holdMs 每遍停在关键姿态。":"")+
      (stage.emotions&&!stage.mobile?" angry 皱眉跺脚后转身抱臂，sulk 抱臂生闷气，joy 欢喜，surprise 吃惊。四种动作站立时单独播放，不叠加 parallel，可调 intensity。":"")+
      (stage.props&&stage.emotions&&!stage.mobile?" 桌面道具独立站立播放，不叠加 parallel：offer_rose 递一枝玫瑰、offer_bouquet 双手捧花、rip_icon 撕纸图标、hammer_crack 从身后挥铁锤敲出裂纹、glass_climb 扒玻璃。碎片和裂纹短暂覆盖所在屏幕，不操作桌面或文件。":"")+
      (!stage.mobile&&stage.mount?.clips.size?" 已挂载动作可用 clip+clipId，先查清单。":""):" 展开后最多8步。"),
    parameters:{type:"object",properties:schema.properties,required:["steps"],additionalProperties:false},
  } as const;
}
export const petDescription=describePerformance({});
export const capabilityDescription={
  name:"mibo_pet_capabilities",
  description:"查看当前桌宠形象、人格、可用动作及预设展开；不执行动作。",
  parameters:{type:"object",properties:{},additionalProperties:false},
} as const;

function compile(stage:PetStage,raw:unknown):PetPerformance {
  const plan=input(stage).parse(raw);
  if(plan.steps.some(step=>step.action==="clip")&&stage.mount?.current&&!stage.mount.current())
    throw new Error("动作包已变更，请在新回合中重新选择");
  const modern=stage.protocol===2&&!stage.mobile;
  const routines=modern?desktopRoutines(stage.avatar,stage.persona):undefined;
  const steps:PetStep[]=[];
  for(const cue of plan.steps) {
    const action=cue.action;
    if(cue.action==="clip"){
      const mounted=stage.mount?.clips.get(cue.clipId);
      if(!mounted)throw new Error("未知的动作包条目");
      steps.push(...mounted);
      continue;
    }
    const preset=desktopPresets.find(key=>key===action);
    if(preset){
      if(Object.keys(cue).length!==1)throw new Error("预设步骤只接受 action");
      if(routines)steps.push(...routines[preset]);
      else{
        const portable=petPresets.find(key=>key===preset);
        if(!portable)throw new Error("当前客户端不支持该预设");
        steps.push(...petRepertoire(stage.avatar,stage.persona)[portable].map(verb=>({action:verb})));
      }
    }else steps.push({...cue,action:z.enum(petActions).parse(cue.action)});
  }
  if((stage.mobile||stage.protocol!==2||!stage.props||!stage.emotions)&&steps.some(step=>isPetProp(step.action)))
    throw new Error("当前客户端不支持道具动作");
  if(!stage.emotions&&steps.some(step=>isPetEmotion(step.action)))throw new Error("当前客户端不支持情绪动作");
  if(stage.protocol!==2&&steps.length>8)throw new Error("旧版桌宠最多支持 8 步");
  // Macros/clips cannot bypass the global budget, layer or chair lifecycle checks.
  return cleanPerformance({...plan,steps});
}

const text=(value:string)=>({content:[{type:"text" as const,text:value}]});

/** One private server per call, bound to the caller's stage. No network or device registry. */
export async function petServer(stage:PetStage,signal?:AbortSignal) {
  const [{Server},{CallToolRequestSchema,ListToolsRequestSchema}]=await Promise.all([
    import("@modelcontextprotocol/sdk/server/index.js"),import("@modelcontextprotocol/sdk/types.js"),
  ]);
  const server=new Server({name:"mibo-pet",version:"1"},{capabilities:{tools:{}}});
  const perform=describePerformance(stage);
  const catalog=stage.deliver?[capabilityDescription,perform]:[perform];
  server.setRequestHandler(ListToolsRequestSchema,async()=>({
    tools:catalog.map(({name,description,parameters})=>({name,description,inputSchema:parameters})),
  }));
  server.setRequestHandler(CallToolRequestSchema,async({params},context)=>{
    const active=signal?AbortSignal.any([signal,context.signal]):context.signal;
    active.throwIfAborted();
    if(stage.deliver&&params.name===capabilityDescription.name){
      z.object({}).strict().parse(params.arguments??{});
      return text(JSON.stringify({avatar:stage.avatar,persona:stage.persona,actions:stage.mobile?phoneActions:stage.protocol===2?(stage.emotions?(stage.props?petActions:[...v2PetActions,...petEmotions]):v2PetActions):legacyPetActions,
        presets:stage.mobile?{...petRepertoire(stage.avatar,stage.persona),take_seat:undefined}:
          stage.protocol===2?Object.fromEntries(Object.entries(desktopRoutines(stage.avatar,stage.persona))
            .map(([id,steps])=>[id,steps.map(step=>step.action)])):petRepertoire(stage.avatar,stage.persona),
        maxExpandedSteps:stage.protocol===2?16:8,maxBubbleLength:48,
        ...(stage.protocol===2?{parallel:petLayerActions,maxTimelineMs:30_000,
          clipStatus:stage.mount?.state??"empty",clipIds:[...(stage.mount?.clips.keys()??[])]}:{})}));
    }
    if(params.name!==petDescription.name)throw new Error("未知的桌宠动作工具");
    const plan=compile(stage,params.arguments);
    if(!stage.deliver)return text(JSON.stringify(plan));
    await stage.deliver(plan,active);
    return text(stage.mobile?"手机已开始播放动作。":"动作已送到桌宠窗口，不代表播放完成。");
  });
  return server;
}

export async function callPetMcp(stage:PetStage,name:string,raw:unknown,signal?:AbortSignal) {
  signal?.throwIfAborted();
  const [{Client},{InMemoryTransport},server]=await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),import("@modelcontextprotocol/sdk/inMemory.js"),petServer(stage,signal),
  ]);
  const client=new Client({name:"mibo",version:"1"});
  const [local,remote]=InMemoryTransport.createLinkedPair();
  try{
    signal?.throwIfAborted();
    await server.connect(remote);
    await client.connect(local,{signal});
    const response=await client.callTool({name,arguments:z.record(z.string(),z.unknown()).parse(raw)},undefined,{signal,timeout:15_000});
    const part=Array.isArray(response.content)&&response.content[0];
    if(response.isError||part?.type!=="text"||typeof part.text!=="string")throw new Error("桌宠动作调用失败");
    return part.text as string;
  }finally{
    await Promise.allSettled([client.close(),server.close()]);
  }
}
