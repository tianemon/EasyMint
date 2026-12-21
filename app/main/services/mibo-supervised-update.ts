import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { readFile, readdir, rm } from "node:fs/promises";
import { atomicWrite } from "./native-config-storage";
import { type MiBoBundledRelease, type MiBoHostUpdateState, type MiBoHostUpdateStep, type MiBoHostUpdateActor, type MiBoHostUpdateRollback, type MiBoUpdateReceiveFailure } from "../../shared/mibo-host-update";
import { prepareMiBoArchive, type SelectedRuntime } from "./mibo-update-archive";
import { claimMiBoUpload, discardMiBoPartialUpload, miboReceiveErrors, realMiBoUpdateDir } from "./mibo-bundle-update";
import { MiBoUpdateAudit, MiBoUpdateFault } from "./mibo-update-audit";
import { randomUUID } from "node:crypto";
import { guardGenerationReferences,type MiBoGuardLaunch,type MiBoGuardSwitch } from "./mibo-guard-control";

import {generationPath,miBoSavedSelection,newerMiBoUpdate,type Saved} from "./mibo-update-selection";
export {generationPath,newerMiBoUpdate,reportStoppedMiBoGuardTrial} from "./mibo-update-selection";
type Prepare=(base:string,manifest:MiBoBundledRelease,archive:string,env:NodeJS.ProcessEnv,signal:AbortSignal,report:(step:MiBoHostUpdateStep)=>void)=>Promise<SelectedRuntime>;
const prepare:Prepare=async(base,manifest,archive,env,signal,report)=>
  prepareMiBoArchive(base,manifest,await readFile(archive,{signal}),env,signal,report);
export class MiBoUpdateTransaction {
  private state:Saved;
  private superseded:readonly SelectedRuntime[]=[];
  private readonly file:string;
  private readonly gens:string;
  private job?:Promise<void>;
  private request?:Promise<MiBoHostUpdateState>;
  private readonly stop=new AbortController();
  private readonly audit:MiBoUpdateAudit;
  private receiving?:{deviceId:string;updateId:string;bundle:MiBoBundledRelease};
  readonly recoveryRequired:boolean;
  constructor(private readonly folder:string,private readonly baseVersion:string,
    private readonly env:NodeJS.ProcessEnv,private readonly witness:()=>{instanceId:string;version:string}|undefined,
    private readonly paired:(id:string,instanceId:string)=>boolean,
    private readonly promote:(candidate:SelectedRuntime,device:string,instanceId:string,commit:()=>void,rollback:(status:MiBoHostUpdateRollback)=>void,
      upgrade:{updateId:string;worker:boolean;guard?:string;bundle:MiBoBundledRelease})=>Promise<void|"handoff">,
    private readonly write:(file:string,value:string)=>void=atomicWrite,private readonly prepareRuntime:Prepare=prepare,
    private readonly actor:(deviceId:string,instanceId:string)=>MiBoHostUpdateActor|undefined=()=>undefined,
    private readonly changed:()=>void=()=>{},private readonly guard?:{version:string;transition:MiBoGuardLaunch["transition"];splitPending?:string;split?:true}){
    this.file=path.join(folder,"state.json");this.gens=path.join(folder,"versions");
    this.state=existsSync(this.file)?miBoSavedSelection.parse(JSON.parse(readFileSync(this.file,"utf8"))):{schema:1,phase:"idle"};
    this.audit=new MiBoUpdateAudit(folder,changed);
    const last=this.audit.last;
    const matching=last&&(this.state.updateId?last.updateId===this.state.updateId:last.target===this.state.target);
    const committed=matching && this.state.phase==="succeeded" && this.state.active?.version===last.target;
    this.recoveryRequired=this.state.phase==="restarting" ||
      (this.state.phase==="failed" && last?.failedStep==="restarting" && last.rollback!=="succeeded");
    // The pointer still selects the last committed runtime. At this point no
    // worker is healthy yet, so do not claim that the old version was restored.
    const guardTransition=this.guard?.transition;
    if((guardTransition&&guardTransition.plan.updateId===last?.updateId)||(this.guard?.splitPending&&this.guard.splitPending===last?.updateId)){
      // The stable launcher owns this intentionally interrupted transaction.
      // Keep pending data until the selected guard and worker return a witness.
    }else if(committed && !last.outcome){
      // Ready was observed and its selection persisted before the audit receipt could be flushed.
      this.audit.finish("succeeded");
    }else if(["preparing","restarting"].includes(this.state.phase) || (last && !last.outcome)){
      const error="上次更新在确认前中断，未提交新版本。";
      if(this.state.phase==="restarting" && matching)this.audit.step("restarting");
      this.change({...this.state,phase:"failed",target:last&&!last.outcome?last.target:this.state.target,error});
      if(matching)this.audit.finish("failed",error);
    }
    if(!guardTransition && this.state.active && !newerMiBoUpdate(this.state.active.version,baseVersion)){
      // An in-place installer can still roll its launcher back if the new
      // service fails to come up. Do not overwrite its effective worker pointer
      // or prune that generation before the new base does an update of its own.
      this.superseded=[this.state.active,...(this.state.previous?[this.state.previous]:[])];
      this.state={schema:1,phase:"idle"};
    }
  }
  private change(next:Saved){this.write(this.file,JSON.stringify(next));this.state=next;this.changed();}
  get active(){return this.state.active;}
  get previous(){return this.state.previous;}
  get generations(){return this.gens;}
  get busy(){return !!(this.receiving||this.request||this.job||this.state.phase==="preparing"||this.state.phase==="restarting");}
  async prune(){
    try{
      if(!await realMiBoUpdateDir(this.folder)||!await realMiBoUpdateDir(this.gens))return;
      const keep=new Set([this.active,this.previous,...this.superseded,...guardGenerationReferences(this.folder,this.active)]
        .filter((v):v is SelectedRuntime=>!!v).map(v=>path.basename(generationPath(this.gens,v))));
      for(const entry of await readdir(this.gens,{withFileTypes:true})){
        const name=entry.name;
        if(entry.isDirectory()&&!keep.has(name)&&(/^\.prepare-[a-zA-Z0-9]{6}$/u.test(name)||/^\d+\.\d+\.\d+(?:-(?:dev|rc)\.[1-9]\d*)?-[a-f0-9]{64}$/u.test(name)))
          await rm(path.join(this.gens,name),{recursive:true,force:true}).catch(()=>{/* Retry this entry next time. */});
      }
    }catch{/* Unreadable ownership or recovery state: retain all generations. */}
  }
  private checked(device:string,instanceId:string){
    if(this.stop.signal.aborted||!this.paired(device,instanceId)||this.witness()?.instanceId!==instanceId)
      throw new MiBoUpdateFault("MiBo 主机已切换、正在重启或桌面配对已撤销。");
  }
  private offer(bundle:MiBoBundledRelease){
    const version=this.witness()!.version,worker=newerMiBoUpdate(bundle.version,version);
    const guard=this.guard&&bundle.guardVersion&&newerMiBoUpdate(bundle.guardVersion,this.guard.version)&&(worker||bundle.version===version)
      ?bundle.guardVersion:undefined;
    return { worker,guard };
  }
  private view(instanceId:string,available?:string,progress=false,components=false,availableGuard?:string):MiBoHostUpdateState {
    return {protocol:1,instanceId,current:this.witness()?.version??this.active?.version??this.baseVersion,
      phase:this.state.phase,...(available?{available,source:"bundle"}:{}),...(this.state.target?{target:this.state.target}:{}),
      ...(this.state.error?{error:this.state.error}:{}),
      ...(components&&this.guard?{guardVersion:this.guard.version,...(availableGuard?{availableGuard}:{}),
        ...(this.state.targetGuard?{targetGuard:this.state.targetGuard}:{})}:{}),
      ...(progress&&(this.state.updateId?this.audit.last?.updateId===this.state.updateId:this.audit.last?.target===this.state.target)?this.audit.snapshot():{})};
  }
  // Only used by the independent listener after verifying the persisted pairing.
  // Do not require a live worker: the restart interval is what this stream observes.
  snapshot(instanceId:string,progress=true,components=true){return this.view(instanceId,undefined,progress,components);}
  prepareGuardCommit(plan:MiBoGuardSwitch){
    this.checked(plan.deviceId,plan.instanceId);
    if(this.audit.last?.updateId!==plan.updateId||this.witness()?.version!==plan.workerVersion||this.witness()?.instanceId!==plan.instanceId)
      throw new MiBoUpdateFault("新守护没有确认原实例的工作进程。");
    this.change({...this.state,active:plan.worker,previous:plan.beforeWorker,
      phase:"restarting",target:plan.workerVersion,targetGuard:plan.guardVersion,updateId:plan.updateId,error:undefined});
  }
  rejectGuardSwitch(plan:MiBoGuardSwitch){
    // Pointer preparation is provisional until the stable launcher's own commit.
    // Cancelling that uncommitted write never starts or changes a running process.
    const error="新版本未能启动或确认，已保留原版本";
    this.change({...this.state,active:plan.beforeWorker,previous:plan.previousWorker,phase:"failed",target:plan.workerVersion,
      targetGuard:plan.guardVersion,updateId:plan.updateId,error});
    if(this.audit.last?.updateId===plan.updateId)this.audit.finish("failed",error);
  }
  finishSplitGuard(updateId:string,retainPreviousWorker:boolean){
    const last=this.audit.last,alive=this.witness();
    if(last?.updateId!==updateId||last.targetGuard!==this.guard?.version||alive?.version!==last.target)return;
    this.change({...this.state,previous:retainPreviousWorker?this.state.previous:undefined,phase:"succeeded",error:undefined});
    this.audit.finish("succeeded");void this.prune();
  }
  finishGuardSwitch(plan:MiBoGuardSwitch){
    const related=this.audit.last?.updateId===plan.updateId;
    if(!related||this.audit.last?.outcome==="succeeded")return;
    if(this.witness()?.version!==plan.workerVersion||this.witness()?.instanceId!==plan.instanceId)
        throw new MiBoUpdateFault("新守护没有确认原实例的工作进程。");
    this.change({...this.state,phase:"succeeded",error:undefined});this.audit.finish("succeeded");
  }
  async reserve(device:string,instanceId:string,bundle:MiBoBundledRelease){
    this.checked(device,instanceId);
    if(this.job && this.state.phase==="failed"){await this.job;this.checked(device,instanceId);}
    if(this.receiving || this.request || this.job)return this.view(instanceId);
    const offer=this.offer(bundle);
    if(!offer.worker&&!offer.guard)throw new MiBoUpdateFault("随包版本不比当前 MiBo 新。");
    const updateId=randomUUID();
    this.audit.start(updateId,bundle.version,this.actor(device,instanceId)??{deviceId:device,label:"已配对的桌面"},bundle.size,offer.guard);
    try{this.change({...this.state,target:bundle.version,targetGuard:offer.guard,updateId,phase:"preparing",error:undefined});}
    catch(error){this.audit.finish("failed",miboReceiveErrors.storage);throw error;}
    this.receiving={deviceId:device,updateId,bundle};
    return this.view(instanceId,undefined,true,!!bundle.guardVersion);
  }
  receiveBytes(device:string,instanceId:string,updateId:string,count:number){
    if(this.receiving?.deviceId===device && this.receiving.updateId===updateId)this.audit.bytes(updateId,count);
    return this.view(instanceId);
  }
  receiveFailed(device:string,instanceId:string,updateId:string,reason:MiBoUpdateReceiveFailure){
    // The worker must be able to record the rejection even after the device was revoked.
    if(this.receiving?.deviceId===device && this.receiving.updateId===updateId){
      this.receiving=undefined;
      this.fail(miboReceiveErrors[this.paired(device,instanceId)?reason:"permission"]);
    }
    return this.view(instanceId);
  }
  async interruptReceive(){
    const pending=this.receiving;
    if(!pending)return;
    this.receiving=undefined;
    this.fail(miboReceiveErrors.interrupted);
    await discardMiBoPartialUpload(this.folder,pending.updateId).catch(()=>{/* Startup cleanup retries. */});
  }
  private fail(error:string){
    const failed:Saved={...this.state,phase:"failed",error};
    try{this.change(failed);}catch{this.state=failed;}
    this.audit.finish("failed",error);
  }
  async handle(device:string,instanceId:string,bundle?:MiBoBundledRelease,uploadId?:string,progress=false,components=false):Promise<MiBoHostUpdateState>{
    this.checked(device,instanceId);
    const uploading=!!(bundle&&uploadId);
    const version=bundle?.version;
    if(this.receiving && !uploading)return this.view(instanceId,undefined,progress,components);
    if(this.receiving && uploading && (this.receiving.deviceId!==device || this.receiving.updateId!==uploadId ||
      this.receiving.bundle.version!==version || this.receiving.bundle.sha256!==bundle?.sha256 || this.receiving.bundle.size!==bundle?.size||
      this.receiving.bundle.guardVersion!==bundle?.guardVersion))
      throw new MiBoUpdateFault("已接收的部署包与当前更新不符。");
    if(this.job){
      if(uploading && this.state.phase==="failed"){await this.job;return this.handle(device,instanceId,bundle,uploadId,progress,components);}
      if(uploading && version!==this.state.target)throw new Error("MiBo 已在更新另一个版本。");
      return this.view(instanceId,undefined,progress,components);
    }
    if(!bundle || !uploadId){
      const offer=bundle&&this.offer(bundle);
      return this.view(instanceId,offer&&(offer.worker||offer.guard)?version:undefined,progress,components,offer?.guard);
    }
    if(this.request){
      const result=await this.request;this.checked(device,instanceId);
      if(result.target!==version)throw new Error("MiBo 已在更新另一个版本。");
      return result;
    }
    this.request=this.begin(device,instanceId,bundle,uploadId).finally(()=>{this.request=undefined;});
    return this.request;
  }
  private async begin(device:string,instanceId:string,bundle:MiBoBundledRelease,uploadId:string){
    const {version}=bundle,prior=this.witness()!;
    const offer=this.offer(bundle);
    if(!offer.worker&&!offer.guard)throw new Error("随包版本不比当前 MiBo 新。");
    const claimed=await claimMiBoUpload(this.folder,uploadId,bundle);
    try{
      this.checked(device,instanceId);
      if(this.witness()?.version!==prior.version)throw new Error("主机版本已变化，请重新检查。");
      if(!this.receiving){
        this.audit.start(uploadId,version,this.actor(device,instanceId)??{deviceId:device,label:"已配对的桌面"},bundle.size,offer.guard);
        this.change({...this.state,target:version,targetGuard:offer.guard,updateId:uploadId,phase:"preparing",error:undefined});
      }
      this.receiving=undefined;
      this.audit.step("received");
    }catch(e){
      await rm(claimed,{force:true}).catch(()=>{});
      if(!this.receiving&&this.audit.last?.updateId===uploadId)this.audit.finish("failed",miboReceiveErrors.storage);
      throw e;
    }
    const accepted=this.view(instanceId,version,false,!!bundle.guardVersion,offer.guard);
    this.job=(async()=>{
      try{
        const ref=await this.prepareRuntime(this.gens,bundle,claimed,this.env,this.stop.signal,step=>this.audit.step(step));
        if(ref.version!==version||ref.sha256!==bundle.sha256)throw new MiBoUpdateFault("安装件不符合随包版本清单。");
        this.checked(device,instanceId);
        this.change({...this.state,phase:"restarting"});
        this.audit.step("restarting");
        const activation=await this.promote(ref,device,instanceId,()=>{
          const alive=this.witness();
          if(alive?.instanceId!==instanceId||alive.version!==version)throw new MiBoUpdateFault("原 MiBo 实例未确认新版本。");
          this.change({schema:1,active:ref,previous:this.active,target:version,targetGuard:offer.guard,updateId:uploadId,phase:offer.guard&&this.guard?.split?"restarting":"succeeded"});
        },status=>this.audit.rolledBack(status),{updateId:uploadId,...offer,bundle});
        if(activation!=="handoff")this.audit.finish("succeeded");
      }catch(e){
        // Only fixed errors from this update path are suitable for the durable log and UI.
        this.fail(e instanceof MiBoUpdateFault?e.message:"MiBo 更新未能完成。");
      }finally{
        await rm(claimed,{force:true}).catch(()=>{});
        await this.prune();
        this.job=undefined;
      }
    })();
    return accepted;
  }
  async close(){
    this.stop.abort();
    await this.interruptReceive();
    await this.job;
  }
}
