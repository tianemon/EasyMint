import { randomUUID } from "node:crypto";
import { z } from "zod";
import { miBoHostUpdateState, miBoBundledRelease, miBoBundleMaxBytes, miBoUpdateReceiveFailure,
  miBoHostUpdateEvents, miBoUpdateVersion, type MiBoHostUpdateEvents, type MiBoBundledRelease, type MiBoHostUpdateState } from "../../shared/mibo-host-update";

const uploadProgress=z.discriminatedUnion("kind",[
  z.object({kind:z.literal("receive")}).strict(),
  z.object({kind:z.literal("bytes"),updateId:z.uuid(),receivedBytes:z.number().int().nonnegative().max(miBoBundleMaxBytes)}).strict(),
  z.object({kind:z.literal("receive-failed"),updateId:z.uuid(),reason:miBoUpdateReceiveFailure}).strict(),
]);
export const controlRequest=z.object({
  type:z.literal("mibo-update/request"),id:z.uuid(),instanceId:z.uuid(),deviceId:z.uuid(),
  bundle:miBoBundledRelease.optional(),uploadId:z.uuid().optional(),
  progress:z.literal(true).optional(),components:z.literal(true).optional(),update:uploadProgress.optional(),
}).strict().refine(q=>(!q.uploadId||(!q.update&&!!q.bundle)) && (q.update?.kind!=="receive"||!!q.bundle));
export type UpdateRequest=z.infer<typeof controlRequest>;
export type HostUpdateControl={
  (deviceId:string,instanceId:string,bundle?:MiBoBundledRelease,uploadId?:string,options?:{
    progress?:true;components?:true;update?:z.infer<typeof uploadProgress>;
  }):Promise<MiBoHostUpdateState>;
  protocol:1|2;
  progress?:1;
  events?:MiBoHostUpdateEvents;
  components?:1;
  guardVersion?:string;
};
const reply=z.object({
  type:z.literal("mibo-update/reply"),id:z.uuid(),result:miBoHostUpdateState.optional(),error:z.string().optional(),
}).strict();
export function supervisorClient():HostUpdateControl|undefined {
  if(!process.send || process.env.EASYMINT_MIBO_SUPERVISED!=="1")return;
  const waiting=new Map<string,(err?:string,result?:MiBoHostUpdateState)=>void>();
  process.on("message",message=>{
    const p=reply.safeParse(message);
    if(p.success)waiting.get(p.data.id)?.(p.data.error,p.data.result);
  });
  process.once("disconnect",()=>{for(const finish of waiting.values())finish("MiBo 更新管理进程已断开。");});
  const dispatch:DispatchUpdate=async(deviceId,instanceId,bundle,uploadId,options)=>{
    const id=randomUUID();
    return new Promise((resolve,reject)=>{
      if(waiting.size>=32 || !process.connected)return reject(new Error("MiBo 更新管理进程不可用，请稍后重试。"));
      const timer=setTimeout(()=>finish("MiBo 更新检查暂未返回，请重新检查状态。"),24_000);
      function finish(err?:string,result?:MiBoHostUpdateState){
        waiting.delete(id);clearTimeout(timer);
        if(!err && result)resolve(result);else reject(new Error(err??"MiBo 更新没有返回结果。"));
      }
      waiting.set(id,finish);
      process.send?.({type:"mibo-update/request",id,instanceId,deviceId,bundle,uploadId,...options},
        e=>{if(e)finish("MiBo 更新管理进程已断开。");});
    });
  };
  // Installed workers may outlive a user upgrade; only advertise what their
  // actual supervisor knows. Older replies never include the new progress fields.
  let events:MiBoHostUpdateEvents|undefined;
  try{events=miBoHostUpdateEvents.parse(JSON.parse(process.env.EASYMINT_MIBO_HOST_UPDATE_EVENTS??"null"));}catch{/* An older guard has no event listener. */}
  return Object.assign(dispatch,{protocol:process.env.EASYMINT_MIBO_HOST_UPDATE_PROTOCOL==="2"?2 as const:1 as const},
    process.env.EASYMINT_MIBO_HOST_UPDATE_PROGRESS==="1"?{progress:1 as const}:{}, events?{events}:{},
    process.env.EASYMINT_MIBO_HOST_UPDATE_COMPONENTS==="1"?{components:1 as const}:{},
    {guardVersion:miBoUpdateVersion.safeParse(process.env.EASYMINT_MIBO_HOST_GUARD_VERSION).data});
}
type DispatchUpdate=(...args:Parameters<HostUpdateControl>)=>ReturnType<HostUpdateControl>;

let splitAvailability:{ok:boolean;version?:string}={ok:false};
export function splitGuardState(){return splitAvailability;}
const splitManagement=witnessClient();
function witnessClient(){
  const pending=new Map<string,(result:{ok:boolean;version?:string})=>void>();
  const schema=z.object({type:z.literal("mibo-runtime/guard-management"),id:z.uuid(),ok:z.boolean(),version:miBoUpdateVersion.optional()}).strict();
  if(process.env.EASYMINT_MIBO_SPLIT_WORKER==="1"&&process.send){
    const state=z.object({type:z.literal("mibo-runtime/guard-availability"),ok:z.boolean(),version:miBoUpdateVersion.optional()}).strict();
    process.on("message",raw=>{
      const latest=state.safeParse(raw);if(latest.success){splitAvailability=latest.data;return;}
      const reply=schema.safeParse(raw);
      if(reply.success)pending.get(reply.data.id)?.(reply.data);
    });
    process.once("disconnect",()=>{splitAvailability={ok:false};for(const finish of pending.values())finish({ok:false});});
  }
  return pending;
}
export function splitGuardManagement(device:{deviceId:string;instanceId:string}):Promise<{ok:boolean;version?:string}>{
  if(process.env.EASYMINT_MIBO_SPLIT_WORKER!=="1"||!process.connected||!process.send||splitManagement.size>=32)return Promise.resolve({ok:false});
  const id=randomUUID();
  return new Promise(resolve=>{
    const finish=(result:{ok:boolean;version?:string})=>{clearTimeout(timer);splitManagement.delete(id);resolve(result);};
    const timer=setTimeout(()=>finish({ok:false}),14_000);
    splitManagement.set(id,finish);
    process.send?.({type:"mibo-runtime/guard-restart",id,...device},e=>{if(e)finish({ok:false});});
  });
}
