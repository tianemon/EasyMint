import {BackgroundCapacityError} from "./memory/context";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { maskSecrets } from "../utils/secret-mask";
import { atomicWrite, readText } from "./native-config-storage";

export const candidateLanes=["memory","growth"] as const;
export type CandidateLane=typeof candidateLanes[number];
export const candidateFile=(lane:CandidateLane)=>"personalization-"+lane+"-candidates.json";
const batchSize=96, recentLimit=192;
const short=z.string().trim().min(1).refine(value=>!/[\p{Cc}\p{Cf}]/u.test(value));
export const candidateBody=z.object({
  scene:short,action:short,response:short,reason:short,
}).strict().refine(value=>Object.values(value).every(text=>maskSecrets(text)===text&&!/-----BEGIN .*PRIVATE KEY-----/u.test(text)),"请勿记录凭据");
const candidate=z.object({
  id:z.string().length(64),requestId:z.uuid(),clientId:z.union([z.uuid(),z.literal("owner-dm")]),at:z.number().finite(),body:candidateBody,
}).strict();
const attemptSchema=z.object({
  id:z.uuid(),day:z.string(),ids:z.array(z.string().length(64)),digest:z.string().length(64).optional(),
}).strict();
const stateSchema=z.object({
  scope:z.string(),fence:z.string().default(""),pending:z.array(candidate),recent:z.array(z.string().length(64)).max(recentLimit),
  oversized:z.array(candidate).max(batchSize).default([]),
  attempt:attemptSchema.optional(),day:z.string().optional(),
}).strict();
export type CandidateBody=z.infer<typeof candidateBody>;
export type MiBoCandidate=z.infer<typeof candidate>;
type LaneState=z.infer<typeof stateSchema>;
export const candidateDigest=(value:string)=>createHash("sha256").update(value).digest("hex");
const day=(now:number)=>{
  const d=new Date(now);
  return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
};
const windowAt=(now:number,offset=0)=>{
  const d=new Date(now);d.setDate(d.getDate()+offset);return d.setHours(3,0,0,0);
};

export class CandidateFidelityError extends Error {}
export interface CandidateRecord { revision:string; text:string }
export interface CandidatePlan { next:string; used:readonly string[]; oversized?:readonly string[]; settled?:readonly string[]; commit():void }
interface Options {
  base:string;
  /** Includes the host/generation/reset identity and the current opt-in
   * epoch. Undefined means the lane is not allowed to store new candidates. */
  scope:(lane:CandidateLane)=>string|undefined;
  source:(row:Pick<MiBoCandidate,"clientId"|"requestId">,stage:"record"|"process")=>boolean;
  idle:()=>boolean;
  record:(lane:CandidateLane)=>CandidateRecord;
  plan:(lane:CandidateLane,record:CandidateRecord,rows:readonly MiBoCandidate[],reference:string,signal:AbortSignal)=>Promise<CandidatePlan>;
  now?:()=>number;
  settled?:()=>void;
}

/** One local 03:00 boundary, independent durable attempts and documents.
 * Only explicit short candidate records cross into a background request. */
export class MiBoCandidates {
  private timer?:ReturnType<typeof setTimeout>;
  private control?:AbortController;
  private runningLane?:{lane:CandidateLane;scope:string};
  private work?:Promise<void>;
  private closed=false;
  private faults=new Set<CandidateLane>();
  constructor(private options:Options){}
  get busy(){return !!this.work;}
  private now(){return this.options.now?.()??Date.now();}
  private file(lane:CandidateLane){return path.join(this.options.base,candidateFile(lane));}
  private read(lane:CandidateLane):LaneState{
    const file=this.file(lane),stat=lstatSync(file,{throwIfNoEntry:false});
    if(stat&&(!stat.isFile()||stat.nlink!==1))throw new Error("无法核对 MiBo 候选档案。");
    const saved=stat?readText(file):null;
    return saved===null?{scope:"",fence:"",pending:[],recent:[],oversized:[]}:stateSchema.parse(JSON.parse(saved));
  }
  private write(lane:CandidateLane,state:LaneState){
    atomicWrite(this.file(lane),JSON.stringify(stateSchema.parse(state)));
  }
  private sync(lane:CandidateLane){
    const state=this.read(lane),scope=this.options.scope(lane)??"";
    if(state.scope!==scope){
      // Disable/re-enable, persona edits and reset irrevocably invalidate
      // old evidence. Keep only the already-consumed daily call allowance.
      const next={...state,scope,fence:randomUUID(),pending:[],recent:[],oversized:[],attempt:undefined};
      this.write(lane,next);
      return next;
    }
    return state;
  }
  private due(state:LaneState,now:number){
    if(!state.pending.length||!state.scope)return Infinity;
    const boundary=windowAt(now),latest=now<boundary?windowAt(now,-1):boundary;
    if(state.day&&state.day>=day(now))return windowAt(now,1);
    return state.pending.some(row=>row.at<=latest)?now:now<boundary?boundary:windowAt(now,1);
  }
  private healthy<T>(lane:CandidateLane,action:()=>T):T|undefined{
    try{
      const value=action();
      this.faults.delete(lane);
      return value;
    }catch{
      if(!this.faults.has(lane))console.warn("[mintbot] "+lane+" 候选档案不可用，已暂停本队列。");
      this.faults.add(lane);
    }
  }
  private clearTimer(){clearTimeout(this.timer);this.timer=undefined;}
  foreground(){
    this.clearTimer();
    this.control?.abort();
  }
  pause(){this.foreground();}
  close(){this.closed=true;this.foreground();return this.work;}
  grantsChanged(){
    this.clearTimer();
    if(this.runningLane&&this.options.scope(this.runningLane.lane)!==this.runningLane.scope)this.control?.abort();
    for(const lane of candidateLanes)this.healthy(lane,()=>this.sync(lane));
    this.wake();
  }
  wake(){
    if(this.closed||this.work||this.timer||!this.options.idle())return;
    try{
      const now=this.now(),at=Math.min(...candidateLanes.map(lane=>this.healthy(lane,()=>this.due(this.sync(lane),now))??Infinity));
      if(!Number.isFinite(at))return;
      this.timer=setTimeout(()=>{this.timer=undefined;void this.pump();},Math.max(1,at-now));
      this.timer.unref?.();
    }catch{console.warn("[mintbot] 暂时无法读取个性化候选档案。");}
  }
  grant(lane:CandidateLane){
    const state=this.healthy(lane,()=>this.sync(lane));
    return state?.scope?state.fence:undefined;
  }
  invalidate(lane:CandidateLane){
    const scope=this.options.scope(lane)??"";
    let state:LaneState;
    try{state=this.read(lane);}
    catch(error){
      if(!(error instanceof SyntaxError)&&!(error instanceof z.ZodError))throw error;
      // Explicit withdrawal can clear malformed candidate data in this lane.
      // Consume the current slot conservatively if its old watermark is lost.
      state={scope,fence:"",pending:[],recent:[],oversized:[],day:day(this.now())};
    }
    if(this.runningLane?.lane===lane)this.control?.abort();
    this.write(lane,{...state,scope,fence:randomUUID(),pending:[],recent:[],oversized:[],attempt:undefined});
    this.faults.delete(lane);
    this.clearTimer();this.wake();
  }
  put(lane:CandidateLane,authority:Pick<MiBoCandidate,"clientId"|"requestId">,input:unknown,expected:string){
    const body=candidateBody.parse(input);
    const state=this.sync(lane);
    if(!state.scope||state.fence!==expected||!this.options.source(authority,"record"))throw new Error("本轮没有保存此类候选的授权。");
    const id=candidateDigest(JSON.stringify([state.scope,authority.requestId,body]));
    if(state.oversized.some(row=>row.id===id))return {queued:false,id,duplicate:true,reason:"此候选超过当前模型窗口，已隔离。"};
    if(state.recent.includes(id)||state.pending.some(row=>row.id===id))return {queued:true,id,duplicate:true};
    const row=candidate.parse({...authority,id,at:this.now(),body});
    this.write(lane,{...state,pending:[...state.pending,row]});
    this.wake();
    return {queued:true,id};
  }
  usage(lane:CandidateLane){
    const state=this.healthy(lane,()=>this.read(lane));
    if(!state)return {pending:0,calls:0,failed:true};
    return {pending:state.pending.length,calls:Number(state.day===day(this.now())),
      failed:!!state.attempt&&state.pending.length>0&&this.runningLane?.lane!==lane};
  }
  pump(){
    if(this.work)return this.work;
    if(this.closed||!this.options.idle())return Promise.resolve();
    this.clearTimer();
    const control=new AbortController();
    this.control=control;
    this.work=this.run(control.signal).finally(()=>{
      if(this.control===control)this.control=undefined;
      this.work=undefined;
      this.wake();
      this.options.settled?.();
    });
    return this.work;
  }
  private async run(signal:AbortSignal){
    for(const lane of candidateLanes){
      if(signal.aborted||!this.options.idle())return;
      try{await this.settleLane(lane,signal);}
      catch(error){
        if(!signal.aborted) {
          try{
            const state=this.read(lane),today=day(this.now());
            if(state.pending.length&&state.day!==today)this.write(lane,{...state,day:today});
          }catch{/* A malformed queue remains blocked rather than replayed. */}
          console.warn("[mintbot] "+lane+" 候选未完成，本日不再请求。"+(error instanceof CandidateFidelityError||error instanceof BackgroundCapacityError?" "+error.message:""));
        }
      }finally{this.runningLane=undefined;}
    }
  }
  private async settleLane(lane:CandidateLane,signal:AbortSignal){
    let state=this.sync(lane);
    // The marker may survive a crash after writing the document, but before
    // acknowledging the batch. Comparing output makes that commit idempotent.
    if(state.attempt?.digest&&candidateDigest(this.options.record(lane).text)===state.attempt.digest){
      const ids=new Set(state.attempt.ids);
      state={...state,pending:state.pending.filter(row=>!ids.has(row.id)),
        recent:[...state.recent,...ids].slice(-recentLimit),attempt:undefined};
      this.write(lane,state);
    }
    const permitted=state.pending.filter(row=>this.options.source(row,"process"));
    if(permitted.length!==state.pending.length){state={...state,pending:permitted};this.write(lane,state);}
    const now=this.now();
    if(this.due(state,now)>now)return;
    const latest=now<windowAt(now)?windowAt(now,-1):windowAt(now);
    const selected=permitted.filter(row=>row.at<=latest).slice(0,batchSize);
    if(!selected.length)return;
    const record=this.options.record(lane);
    const attempt={id:randomUUID(),day:day(now),ids:selected.map(row=>row.id)};
    this.runningLane={lane,scope:state.scope};
    this.write(lane,{...state,day:attempt.day,attempt});
    signal.throwIfAborted();
    const plan=await this.options.plan(lane,record,selected,attempt.id,signal);
    signal.throwIfAborted();
    const current=this.sync(lane);
    if(!this.options.idle()||current.scope!==state.scope||current.fence!==state.fence||current.attempt?.id!==attempt.id||
       this.options.record(lane).revision!==record.revision)
      throw new Error("候选授权或目标内容已变化");
    const ids=new Set(plan.used),oversized=new Set(plan.oversized??[]),admitted=new Set(attempt.ids);
    if((!ids.size&&!oversized.size)||ids.size!==plan.used.length||
       oversized.size!==(plan.oversized?.length??0)||plan.used.some(id=>!admitted.has(id)||oversized.has(id))||
       [...oversized].some(id=>!admitted.has(id)))throw new Error("候选回执范围无效");
    const settled=new Set(plan.settled??ids);
    if(settled.size!==(plan.settled?.length??ids.size)||[...settled].some(id=>!ids.has(id))||(!settled.size&&plan.next!==record.text))
      throw new Error("整理结算范围无效");
    if(selected.some(row=>ids.has(row.id)&&!this.options.source(row,"process")))
      throw new Error("已发送候选的授权已变化");
    const quarantined={...current,pending:current.pending.filter(row=>!oversized.has(row.id)),
      oversized:[...current.oversized,...selected.filter(row=>oversized.has(row.id)&&this.options.source(row,"process"))].slice(-batchSize)};
    // Nothing was sent: keep an empty batch from consuming the daily model
    // allowance, never write the target record, and free the pending slots.
    if(!ids.size){
      if(plan.next!==record.text)throw new Error("空候选批次不可写入记录。");
      this.write(lane,{...quarantined,day:state.day,attempt:undefined});
      return;
    }
    this.write(lane,{...quarantined,attempt:{...attempt,ids:[...settled],digest:candidateDigest(plan.next)}});
    plan.commit();
    this.write(lane,{...quarantined,pending:[...quarantined.pending.filter(row=>!admitted.has(row.id)),
        ...quarantined.pending.filter(row=>admitted.has(row.id)&&!settled.has(row.id))],
      recent:[...current.recent,...settled].slice(-recentLimit),attempt:undefined});
  }
}
