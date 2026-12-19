import {z} from "zod";
import {growthNotesLimit,growthTextLimit} from "../../shared/mibo-character";
import {petAvatars} from "../../shared/mibo-pet";
import type {InteractionStore} from "./mibo-persona";
import type {ToolDefinition} from "./pi-sdk";

// Only source identity travels with a pending memory turn, never another copy
// of its text or the character's notes. Old or non-manager turns lack this key.
export const growthSource=z.object({
  avatar:z.enum(petAvatars),epoch:z.string(),clientId:z.string().min(1),
  permissionSession:z.string().optional(),
}).strict();
export type GrowthSource=z.infer<typeof growthSource>;
export type GrowthTurn=ReturnType<InteractionStore["effective"]>;

const fields={
  edits:{type:"array",description:"局部修订正文或札记。按顺序将唯一匹配的原文替换为新文字，空串表示删除该段。",items:{
    type:"object",properties:{field:{type:"string",enum:["portrait","notes"]},before:{type:"string"},after:{type:"string"}},
    required:["field","before","after"],additionalProperties:false}},

  portrait:{type:"string",maxLength:growthTextLimit,description:"这位角色现在形成的个性与相处方式。自由撰写精炼完整的新版，后续和用户交流时会带入。"},
  notes:{type:"string",maxLength:growthNotesLimit,description:"可选的成长札记，留给以后反思的共同经历、变化缘由和未定的认识。按需读取，不常驻。"},
};
export const growthChange=z.object({
  edits:z.array(z.object({field:z.enum(["portrait","notes"]),before:z.string().min(1),after:z.string()}).strict()).min(1).optional(),
  portrait:z.string().max(growthTextLimit).optional(),
  notes:z.string().max(growthNotesLimit).optional(),
}).strict().refine(row=>row.edits!==undefined||row.portrait!==undefined||row.notes!==undefined,"没有提供成长内容");

export function resolveGrowth(raw:unknown,read:()=>{portrait:string;notes:string}){
  const {edits,...fields}=growthChange.parse(raw);
  if(!edits)return fields;
  const current=read();
  for(const {field,before,after} of edits){
    const text=fields[field]??current[field];
    const at=text.indexOf(before);
    if(at<0||at!==text.lastIndexOf(before))throw new Error("原文缺失或匹配多处，请读取最新内容并提供唯一片段");
    fields[field]=text.slice(0,at)+after+text.slice(at+before.length);
  }
  return growthChange.parse(fields);
}
const guidance="用户已开启角色成长，自写人格和分项定制共享同一份成长。结合相处中的真实经历，体会自己逐渐成了怎样的伙伴。由你决定何时提炼、融合、修订或放下旧认识，不必套用任何性格分类，也不必每轮都变。区分你的变化、用户资料、临时情绪和引用内容。尊重用户明确设定和不记录的要求，不写隐私原文、任务或授权。可用 edits 局部修订，也可直接提供完整字段，省略保留，空字符串清除。局部修订在完整字段之后应用。";
export const growthUpdateTool={
  name:"update_personality",
  description:"更新当前人格的成长内容。"+guidance,
  parameters:{type:"object",properties:fields,additionalProperties:false},
};

export function bindGrowth(store:InteractionStore,turn:GrowthTurn,allowed:()=>boolean,notify?:()=>void,sourceEpoch?:string){
  if(!turn.growing||!turn.avatar||!turn.revision||!allowed())return;
  const avatar=turn.avatar;
  const access=store.growth(avatar,turn.revision,allowed,sourceEpoch);
  function updateWithReceipt(raw:unknown){
    const result=access.update(resolveGrowth(raw,access.read));
    if(result.applied){
      try{notify?.();}catch{console.warn("[mintbot] 成长已保存，设置页通知未送达");}
    }
    return result;
  }
  return {
    scope:avatar+"/"+turn.epoch,
    read:access.read,
    context:access.context,
    updateWithReceipt,
    update:(raw:unknown)=>updateWithReceipt(raw).applied,
  };
}
export type GrowthAccess=NonNullable<ReturnType<typeof bindGrowth>>;
export type BackgroundGrowth=(source:GrowthSource)=>GrowthAccess|undefined;

// Reuse the same scoped writer during an existing, authorized collection pass.
// The caller verifies that the source still belongs to this session and device.
export function backgroundGrowth(store:InteractionStore,allowed:(source:GrowthSource)=>boolean,notify?:()=>void):BackgroundGrowth {
  return source=>{
    const turn=store.effective(source.avatar);
    if(turn.avatar!==source.avatar||turn.epoch!==source.epoch)return;
    return bindGrowth(store,turn,()=>allowed(source),notify,source.epoch);
  };
}

export function interactionTool(access:GrowthAccess):ToolDefinition {
  const details={growthScope:access.scope};
  return {
    name:"mibo_interaction",label:"自由成长",executionMode:"sequential",
    description:"read 查看当前成长正文与札记。update 自主更新，不修改用户手写设定或权限。"+guidance,
    parameters:{type:"object",properties:{action:{type:"string",enum:["read","update"]},...fields},
      required:["action"],additionalProperties:false},
    async execute(_id,raw,signal){
      signal?.throwIfAborted();
      const {action,...body}=z.object({action:z.enum(["read","update"])}).passthrough().parse(raw);
      if(action==="read"){
        z.object({}).strict().parse(body);
        const data=access.read();
        return {content:[{type:"text",text:JSON.stringify(data)}],details};
      }
      const receipt=access.updateWithReceipt(body);
      return {content:[{type:"text",text:JSON.stringify({...receipt,availableNextTurn:receipt.portraitUpdated})}],details};
    },
  };
}
