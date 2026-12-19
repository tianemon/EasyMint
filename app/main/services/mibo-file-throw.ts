import type {PetTicket,PetPerformance} from "../../shared/mibo-pet";
import {WebSocket} from "ws";
import {z} from "zod";
import type {ThrowSignal,ThrowStatus} from "../../shared/mibo-file-throw";
const generation=z.union([z.uuid(),z.literal("initial")]);
export const throwCard=z.object({instanceId:z.uuid(),fileId:z.uuid(),messageRef:z.string().min(1).max(512),generation}).strict();
export const throwSignal=throwCard.extend({id:z.uuid()});
const control=z.object({channel:z.literal("mintbot:pet-throw-subscribe"),value:z.discriminatedUnion("active",[
  z.object({active:z.literal(true),generation,actions:z.literal(true).optional(),subscriptionId:z.string().regex(/^[a-zA-Z0-9_-]{8,96}$/)}).strict(),
  z.object({active:z.literal(false)}).strict(),
])}).strict();
const receipt=z.object({channel:z.literal("mintbot:pet-receipt"),value:z.object({
  id:z.uuid(),subscriptionId:z.uuid(),started:z.boolean(),
}).strict()}).strict();
const mobileAdmission=z.object({requestId:z.uuid(),boundary:z.object({generation}),petTicket:z.object({
  id:z.uuid(),persona:z.literal("free"),protocol:z.literal(2),phone:z.object({generation,subscriptionId:z.uuid()}).strict(),
}).strict()});
type Subscriber={device:string;generation:string;subscriptionId:string;actions?:true};

/** Socket-local opt-in. No event cursor, history row, push notification, or replay on reconnect. */
export class ThrowSubscribers{
  private readonly active=new Map<WebSocket,Subscriber>();
  private readonly seen=new Map<string,number>();
  private readonly cooldown=new Map<string,number>();
  private readonly waiting=new Map<WebSocket,{id:string;subscriptionId:string;finish:(started:boolean)=>void}>();
  watch(socket:WebSocket,device:string){
    socket.on("close",()=>{this.active.delete(socket);this.waiting.get(socket)?.finish(false);});
    socket.on("message",(frame,binary)=>{
      if(binary||!Buffer.isBuffer(frame)||frame.length>512)return;
      let raw:unknown;
      try{raw=JSON.parse(frame.toString());}catch{return;}
      const pending=this.waiting.get(socket);
      if(pending){
        const ack=receipt.safeParse(raw);
        if(ack.success){
          const {id,subscriptionId,started}=ack.data.value;
          if(id===pending.id&&subscriptionId===pending.subscriptionId)pending.finish(started);
          return;
        }
      }
      const parsed=control.safeParse(raw);
      if(!parsed.success)return;
      pending?.finish(false);
      const value=parsed.data.value;
      if(value.active)this.active.set(socket,{device,generation:value.generation,subscriptionId:value.subscriptionId,actions:value.actions});
      else this.active.delete(socket);
    });
  }
  private stage(device:string,phone:PetTicket["phone"]){
    if(!phone)return;
    const matches=[...this.active].filter(([ws,s])=>s.device===device&&s.actions&&
      s.generation===phone.generation&&s.subscriptionId===phone.subscriptionId&&ws.readyState===WebSocket.OPEN);
    return matches.length===1?matches[0]:undefined;
  }
  admits(device:string,raw:unknown){
    const parsed=mobileAdmission.safeParse(raw);
    if(!parsed.success)return false;
    const {requestId,boundary,petTicket}=parsed.data;
    return requestId===petTicket.id&&boundary.generation===petTicket.phone.generation&&
      !!this.stage(device,petTicket.phone);
  }
  /** A successful send is NOT a receipt. Wait for the subscribed Android surface to render. */
  async perform(device:string,ticket:PetTicket,performance:PetPerformance,allowed:()=>boolean,signal?:AbortSignal){
    const stage=this.stage(device,ticket.phone);
    if(!stage||!allowed()||signal?.aborted||ticket.protocol!==2)return false;
    const [ws,owner]=stage;
    if(this.waiting.has(ws)||ws.bufferedAmount>65536)return false;
    const {id}=ticket,{subscriptionId,generation}=owner;
    return new Promise<boolean>(resolve=>{
      const cancel=()=>finish(false);
      const timer=setTimeout(cancel,4000);
      const finish=(started:boolean)=>{
        if(this.waiting.get(ws)?.finish!==finish)return;
        clearTimeout(timer);
        signal?.removeEventListener("abort",cancel);
        this.waiting.delete(ws);
        resolve(started&&this.stage(device,ticket.phone)?.[1]===owner&&allowed());
      };
      this.waiting.set(ws,{id,subscriptionId,finish});
      signal?.addEventListener("abort",cancel,{once:true});
      try{
        ws.send(JSON.stringify({channel:"mintbot:pet-perform",value:{id,subscriptionId,generation,performance}}),
          error=>{if(error)cancel();});
      }catch{cancel();}
    });
  }
  private candidates(sender:string,generation:string){
    return [...this.active].filter(([ws,s])=>s.device!==sender&&s.generation===generation&&ws.readyState===WebSocket.OPEN);
  }
  async relay(sender:string,signal:ThrowSignal,canSend:()=>boolean,
    verify:(device:string)=>Promise<boolean>):Promise<ThrowStatus>{
    const now=Date.now();
    for(const [k,until] of this.seen)if(until<=now)this.seen.delete(k);
    for(const [k,until] of this.cooldown)if(until<=now)this.cooldown.delete(k);
    if(!canSend())return "unavailable";
    if(this.seen.has(signal.id))return "duplicate";
    if(this.cooldown.has(sender)||this.seen.size>=512)return "busy";
    this.seen.set(signal.id,now+60_000);
    this.cooldown.set(sender,now+1_800);
    const targets=this.candidates(sender,signal.generation);
    if(targets.length!==1)return targets.length?"multiple":"none";
    const [socket,chosen]=targets[0]!;
    if(!await verify(chosen.device))return "unavailable";
    if(!canSend()||Date.now()-now>3_000||this.active.get(socket)!==chosen||
      this.candidates(sender,signal.generation).length!==1||socket.readyState!==WebSocket.OPEN||socket.bufferedAmount>65536)
      return "unavailable";
    const {id,fileId,generation,instanceId}=signal;
    const value={id,fileId,generation,instanceId,subscriptionId:chosen.subscriptionId};
    socket.send(JSON.stringify({channel:"mintbot:pet-throw",value}));
    return "queued";
  }
}
