// Desktop call adapter. GPT-Live sends the original request through the scoped MiBo handoff.
// No business RPC, device selector, file mounts, transcript triggers or code interpreter.
import {z} from "zod";

export type LivePet = {
  parameters:object;
  description:string;
  perform:(raw:unknown,current:()=>boolean)=>Promise<boolean>;
};

const clientPolicy="用户要你做角色动作时（如挥挥手、点点头、先眨眼再微笑），和其他工作共用客户端委派。把用户的完整请求委派一次，由 MiBo 判断是否使用 mibo_perform。入队不代表动作已送达，以实际结果为准。";
const nativePolicy="本通的角色表情和动作直接用前台 mibo_perform，一次组合好，不为单纯动作再派任务。工作仍按原流程委派。accepted 只说明角色接收了动作，不是播放完成。";
const unavailable="当前没有可用的角色互动入口，不声称已做动作。";
export const petCallPolicy=(native:boolean,enabled:boolean)=>enabled?(native?nativePolicy:clientPolicy):unavailable;
const frontend=z.object({
  type:z.literal("session.event"),
  event:z.object({
    type:z.enum(["response.output_item.added","response.output_item.done"]),
    item:z.object({type:z.literal("function_call"),call_id:z.string().min(1).max(200).regex(/^\S+$/u),
      name:z.string(),arguments:z.string(),status:z.literal("completed").optional()}),
  }),
});

export class LivePetRoute {
  private calls=new Set<string>();
  private busy=false;
  private readonly pet?:LivePet;
  constructor(pet?:LivePet){this.pet=pet;}
  get tool(){
    const pet=this.pet;
    return pet?{type:"function",name:"mibo_perform",parameters:pet.parameters,description:pet.description}:undefined;
  }
  async perform(raw:unknown,current:()=>boolean) {
    if(!this.pet||this.busy||!current())return false;
    this.busy=true;
    try{return await this.pet.perform(raw,current)===true;}
    catch{return false;}
    finally{this.busy=false;}
  }
  // Only call from the authenticated Qwen control socket, never from the RTC
  // renderer relay or the backend response.event channel. One receipt per call.
  async qwen(data:unknown,current:()=>boolean) {
    const parsed=frontend.safeParse(data);
    if(!parsed.success||!current())return;
    const item=parsed.data.event.item;
    if(this.calls.has(item.call_id)||this.calls.size>=1024)return;
    this.calls.add(item.call_id);
    let accepted=false;
    if(item.name==="mibo_perform"&&item.arguments.length<=16_384){
      try{accepted=await this.perform(JSON.parse(item.arguments),current);}catch{/* malformed arguments */}
    }
    if(current())return {type:"session.item.create",item:{
      type:"function_call_output",call_id:item.call_id,
      output:JSON.stringify({accepted,receipt:accepted?"received":"not_delivered"}),
    }};
  }
}
