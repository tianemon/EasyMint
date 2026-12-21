import { miBoHostUpdateState,type MiBoHostUpdateState } from "../../shared/mibo-host-update";
import { miboProtocol, miBoHostRuntime, type MiBoConnection, type MiBoHostUpdate,type MiBoUpdateProgress } from "../../shared/mibo-runtime";
import { z } from "zod";
import { rpcRequest } from "./mibo-link";
import {uploadDesktopMiBoBundle,type DesktopMiBoBundle} from "./mibo-desktop-bundle";

const statusProof = z.object({ protocol:z.literal(miboProtocol), instanceId:z.uuid(), hostRuntime:miBoHostRuntime,hostGuardVersion:z.string().optional() });
const changed = () => new Error("主机状态已变化，请重新检查版本。");

// One observer per live connection. The host owns the transaction, including across
// desktop restarts. The bundled candidate uses the same paired connection;
// an old deployment receipt or SSH credentials are never used here.
export class DesktopMiBoUpdater {
  private disposed=false;
  private sequence=0;
  private timer?:ReturnType<typeof setTimeout>;
  private reading?:Promise<void>;
  private submitting=false;
  private observingTarget?:string;
  private upload?:AbortController;
  private previousAttempt?:string;
  private lastAttempt?:string;
  private progressProtocol=false;
  private componentsProtocol=false;
  private observingGuard?:string;
  private guardVersion?:string;
  private sent?:MiBoUpdateProgress["sent"];
  private sendFailure?:{target:string;targetGuard?:string;error:string;progress:MiBoUpdateProgress;previousAttempt?:string};
  private view:MiBoHostUpdate;
  constructor(private readonly target:MiBoConnection, current:string|undefined, private readonly notify:()=>void,
    private readonly bundled?:DesktopMiBoBundle) {
    this.view={instanceId:target.instanceId,current,actionable:false,detail:"mibo.update.checking"};
  }
  get offer(){return this.progressProtocol?{...this.view,liveProgress:true}:this.view;}
  isPreviousAttempt(id:string){return this.previousAttempt===id;}
  setProgressProtocol(enabled:boolean){const changed=enabled!==this.progressProtocol;this.progressProtocol=enabled;return changed;}
  setComponentsProtocol(enabled:boolean){
    const changed=enabled!==this.componentsProtocol;this.componentsProtocol=enabled;if(!enabled)this.guardVersion=undefined;return changed;
  }
  private wireBundle():DesktopMiBoBundle|undefined{
    if(!this.bundled||this.componentsProtocol||!this.bundled.manifest.guardVersion)return this.bundled;
    const {guardVersion:_guard,...manifest}=this.bundled.manifest;
    return {...this.bundled,manifest};
  }
  close(){this.disposed=true;this.sequence++;clearTimeout(this.timer);this.upload?.abort();}
  private publish(values:Omit<MiBoHostUpdate,"instanceId">){
    if(this.disposed)return;
    this.view={guardVersion:this.guardVersion,...values,instanceId:this.target.instanceId};
    this.notify();
  }
  private schedule(){
    clearTimeout(this.timer);
    if(this.disposed)return;
    this.timer=setTimeout(()=>{void this.refresh();},this.observingTarget?2500:5*60_000);
    this.timer.unref?.();
  }
  private requestStatus(){
    const c=this.target,bundle=this.wireBundle();
    return rpcRequest(c.url,"/host-update/status",c.credential,
      {instanceId:c.instanceId,...(bundle?{bundle:bundle.manifest}:{}),...(this.progressProtocol?{progress:true}:{}),...(this.componentsProtocol?{components:true}:{})},c.certificate,30_000,c.deviceCredential);
  }
  private progress(state:MiBoHostUpdateState):MiBoUpdateProgress|undefined{
    if(!state.updateId&&!state.step&&!state.failedStep&&!state.rollback&&!state.triggeredBy&&!this.sent)return undefined;
    const sending=state.target===this.observingTarget?this.sent:undefined;
    const received=state.transfer&&{ bytes:state.transfer.receivedBytes,total:state.transfer.totalBytes };
    return {updateId:state.updateId,step:state.step,failedStep:state.failedStep,rollback:state.rollback,
      triggeredBy:state.triggeredBy?.label,sent:sending,received};
  }
  private async observe(raw:unknown, epoch:number, applying=false){
    const state=miBoHostUpdateState.parse(raw);
    if(state.instanceId!==this.target.instanceId)throw changed();
    if(this.disposed||epoch!==this.sequence)return;
    const {current,available,availableGuard,phase,target,targetGuard,error}=state;
    if(!applying&&this.upload&&(!state.updateId||state.updateId===this.previousAttempt||target!==this.observingTarget||phase==="idle"))return;
    if(applying&&this.view.progress?.updateId&&phase!=="succeeded")return;
    const progress=this.progress(state);
    if(this.componentsProtocol&&state.guardVersion)this.guardVersion=state.guardVersion;
    if(!applying)this.lastAttempt=state.updateId;
    const candidate=available??(availableGuard?current:undefined);
    if(candidate&&(state.source!=="bundle"||candidate!==this.bundled?.manifest.version) ||
       availableGuard&&availableGuard!==this.wireBundle()?.manifest.guardVersion)throw changed();
    const ready=!!candidate && (candidate!==current||!!availableGuard&&availableGuard!==this.guardVersion);
    const sendFailure=this.sendFailure;
    // A same-worker guardian update may follow a successful worker update.
    // The previous terminal receipt is not an acknowledgment of the current failed upload.
    if(ready&&sendFailure&&candidate===sendFailure.target&&sendFailure.targetGuard===availableGuard&&
       (phase==="idle"||(phase==="failed"||phase==="succeeded")&&state.updateId!==undefined&&state.updateId===sendFailure.previousAttempt)){
      this.observingTarget=undefined;this.observingGuard=undefined;
      this.publish({current,available:candidate,availableGuard,actionable:true,target:sendFailure.target,targetGuard:sendFailure.targetGuard,
        detail:"mibo.update.failed",error:sendFailure.error,progress:sendFailure.progress});
      return;
    }
    const inProgress=phase==="preparing"||phase==="restarting";
    if(inProgress){
      this.observingTarget=target;
      this.observingGuard=targetGuard??this.observingGuard;
      this.sendFailure=undefined;
      this.publish({current,target,targetGuard:this.observingGuard,actionable:false,detail:phase==="preparing"?"mibo.update.preparing":"mibo.update.restarting",progress});
      return;
    }
    const watched=!!target&&target===this.observingTarget&&
      (!state.updateId||!this.view.progress?.updateId||this.view.progress.updateId===state.updateId);
    if(phase==="succeeded"){
      // Initial discovery may include the previous install's receipt alongside
      // a new offer. Verify it quietly unless this desktop saw the update run.
      const verifying=watched?(progress??(applying?this.view.progress:undefined)):undefined;
      const expectedGuard=targetGuard??(watched?this.observingGuard:undefined);
      if(watched&&(this.view.current!==target||this.view.detail!=="mibo.update.succeeded"||this.view.progress?.updateId!==state.updateId))
        this.publish({current:this.view.current,target,targetGuard:expectedGuard,actionable:false,detail:"mibo.update.verifying",progress:verifying&&{...verifying,step:"verifying"}});
      if(applying)return;
      const c=this.target;
      const proof=statusProof.parse(await rpcRequest(c.url,"/status",c.credential,undefined,c.certificate));
      if(proof.instanceId!==c.instanceId)throw changed();
      if(this.disposed||epoch!==this.sequence)return;
      if(this.componentsProtocol&&proof.hostGuardVersion)this.guardVersion=proof.hostGuardVersion;
      if(!target || current!==target || proof.hostRuntime.version!==target || expectedGuard&&proof.hostGuardVersion!==expectedGuard){
        this.publish(watched
          ? {current:proof.hostRuntime.version,target,targetGuard:expectedGuard,actionable:false,detail:"mibo.update.verifying",progress:verifying&&{...verifying,step:"verifying"}}
          : {current:proof.hostRuntime.version,actionable:false,detail:"mibo.update.checking"});
        return;
      }
      this.sendFailure=undefined;
    }
    this.observingTarget=undefined;this.observingGuard=undefined;
    this.publish({current,available:ready?candidate:undefined,availableGuard:ready?availableGuard:undefined,actionable:ready,
      ...(phase==="failed"?{target,targetGuard}:{}),error,
      detail:phase==="failed"?"mibo.update.failed":error?"mibo.update.lookupFailed":
        ready?"mibo.update.restart":phase==="succeeded"?"mibo.update.succeeded":this.bundled?"mibo.update.current":"mibo.update.noBundle",
      progress:watched&&phase==="failed"?progress:
        watched&&phase==="succeeded"&&!ready&&progress?{...progress,step:"verifying",confirmed:true}:undefined});
  }
  refresh():Promise<void>{
    if(this.disposed||this.upload&&!this.progressProtocol)return Promise.resolve();
    if(this.reading)return this.reading;
    const epoch=this.sequence;
    const task=(async()=>{
      try {await this.observe(await this.requestStatus(),epoch);}
      catch {
        if(!this.disposed && epoch===this.sequence&&!this.upload)this.publish({current:this.view.current,target:this.observingTarget,targetGuard:this.observingGuard,
          actionable:false,progress:this.observingTarget?this.view.progress:undefined,detail:this.observingTarget?"mibo.update.reconnecting":"mibo.update.lookupFailed"});
      }
    })().finally(()=>{if(this.reading===task)this.reading=undefined;this.schedule();});
    this.reading=task;return task;
  }
  async apply(version:string){
    if(this.disposed||this.submitting)throw changed();
    await this.refresh();
    const bundle=this.wireBundle();
    if(this.disposed||this.submitting||!bundle||bundle.manifest.version!==version||this.offer.available!==version||!this.offer.actionable)throw changed();
    this.submitting=true;
    ++this.sequence;
    clearTimeout(this.timer);
    this.observingTarget=version;
    this.observingGuard=this.offer.availableGuard;
    this.previousAttempt=this.lastAttempt;
    this.sendFailure=undefined;
    this.sent={bytes:0,total:bundle.manifest.size};
    this.publish({current:this.view.current,target:version,targetGuard:this.observingGuard,actionable:false,detail:"mibo.update.submitting",
      progress:{step:"sending",sent:this.sent}});
    const upload=new AbortController();
    this.upload=upload;
    let lastSent=0,accepted=false;
    try {
      if(this.progressProtocol)void this.refresh();
      const raw=await uploadDesktopMiBoBundle(this.target,bundle,upload.signal,(bytes,total)=>{
        if(this.disposed||this.upload!==upload)return;
        this.sent={bytes,total};
        const now=Date.now();
        if(bytes!==total&&now-lastSent<125)return;
        lastSent=now;
        const {instanceId:_instance,...rest}=this.view;
        this.publish({...rest,progress:{...rest.progress,sent:this.sent}});
      });
      if(this.disposed)throw changed();
      const ack=miBoHostUpdateState.parse(raw);
      if(ack.instanceId!==this.target.instanceId || ack.target!==version || ack.phase==="idle" || this.observingGuard&&ack.targetGuard!==this.observingGuard)throw changed();
      await this.observe(ack,++this.sequence,true);
      if(ack.phase==="failed")throw new Error(ack.error||"MiBo 主机更新失败。");
      accepted=true;
      return {status:"accepted" as const};
    } catch(error) {
      // A restart can close the initiating HTTP request after the host accepted
      // it. Reconcile by reading the same instance; never upload a second time.
      if(this.disposed)throw changed();
      this.upload=undefined;
      this.sendFailure={target:version,targetGuard:this.observingGuard,error:error instanceof Error?error.message:String(error),
        progress:{step:"sending",failedStep:"sending",sent:this.sent},previousAttempt:this.previousAttempt};
      await this.reading;
      await this.refresh();
      if(this.disposed)throw changed();
      if(this.offer.target===version && this.offer.detail==="mibo.update.reconnecting"){
        return {status:"unconfirmed" as const};
      }
      if((this.observingTarget===version && ["mibo.update.preparing","mibo.update.restarting","mibo.update.verifying"].includes(this.offer.detail)) ||
          this.offer.detail==="mibo.update.succeeded" && this.offer.current===version)return {status:"accepted" as const};
      throw error;
    } finally {
      if(this.upload===upload)this.upload=undefined;
      this.submitting=false;
      this.sent=undefined;
      // Accepted is not installed. Refresh even if the last in-flight read was
      // superseded by the acknowledgement, then verify the serving version.
      if(!this.disposed&&accepted)void Promise.resolve(this.reading).then(()=>this.refresh());
    }
  }
}
