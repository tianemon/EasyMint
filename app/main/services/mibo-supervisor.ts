import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { z } from "zod";
import { miboWorkerReadyMs, miboWorkerStopMs, type MiBoHostUpdateActor } from "../../shared/mibo-host-update";
import { lockMiBoRuntimeDirectory } from "./native-config-storage";
import type { SelectedRuntime } from "./mibo-update-archive";
import { MiBoUpdateTransaction, generationPath } from "./mibo-supervised-update";
import { controlRequest } from "./mibo-update-control";
import { MiBoUpdateFault } from "./mibo-update-audit";
import { cleanInterruptedMiBoUpdateFiles, updateFolder } from "./mibo-bundle-update";
import {listenMiBoGuardEdge} from "./mibo-guard-edge";
import { listenMiBoUpdateEvents,type MiBoUpdateEventsOptions } from "./mibo-update-events";
import { miBoGuardVersion,miBoGuardIpcCompatibility } from "./mibo-version";
import { canRunMiBoWorker,effectiveListenerPort,installedComponents,withMiBoOption,type MiBoGuardLaunch,type MiBoGuardSwitch } from "./mibo-guard-control";
export { effectiveListenerPort } from "./mibo-guard-control";

const ready=z.object({type:z.literal("mibo-host/ready"),version:z.string(),workerIpc:z.int().positive().default(1),address:z.object({instanceId:z.uuid(),url:z.url()}).passthrough()});
type Witness=z.infer<typeof ready>;
export type SupervisorArgs={entry:string;baseVersion:string;root:string;args:string[];bootstrap:boolean;resources?:string;
  status?:Omit<MiBoUpdateEventsOptions,"root"|"guardVersion"|"snapshot"|"edge"> & {businessPort?:number};launched?:MiBoGuardLaunch};
type Live={child:ChildProcess;closed:Promise<void>;leaving:boolean; witness?:Witness; wait:Promise<Witness>};
const untilExit=(child:ChildProcess)=>new Promise<void>(resolve=>{child.once("close",()=>resolve());});
function updateActor(root:string,deviceId:string,instanceId:string):MiBoHostUpdateActor|undefined{
  const file=path.join(root,"mibo-links.sqlite");
  if(!existsSync(file))return;
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const row=db.prepare("SELECT c.label FROM clients c WHERE c.role='desktop' AND c.device=? AND EXISTS (SELECT 1 FROM instance WHERE id=?) AND EXISTS (SELECT 1 FROM clients d WHERE d.device=c.device AND d.role='device')").get(deviceId,instanceId);
    if(!row)return;
    // Only the existing paired record can name the initiator, not an upload field.
    const label=String(row.label??"").replace(/[\u0000-\u001f\u007f]/gu," ").trim().slice(0,128)||"已配对的桌面";
    return {deviceId,label};
  }finally{db.close();}
}
function installEnv(opts:SupervisorArgs):NodeJS.ProcessEnv{
  const env={...process.env};
  if(opts.bootstrap && process.versions.electron && opts.resources){
    const npm=process.platform==="win32"?path.join(opts.resources,"windows-runtime","node","node_modules","npm","bin","npm-cli.js"):
      path.join(opts.resources,"mibo-npm","bin","npm-cli.js");
    if(existsSync(npm))env.EASYMINT_MIBO_NPM_CLI=npm;
  }
  return env;
}

/** The service manager/container/Electron owns this process for its normal lifetime.
 * Hot updates replace only its one MiBo child. No SSH credentials, task rewrites or daemon sockets are exposed. */
export async function superviseMiBo(opts:SupervisorArgs):Promise<void>{
  const folder=updateFolder(opts.root);
  const unlock=await lockMiBoRuntimeDirectory(path.join(folder,"supervisor"));
  let live:Live|undefined, closing=false, pinnedPort:string|undefined, identity:string|undefined;
  let finish!:()=>void, fail!:(error:Error)=>void;
  const ended=new Promise<void>((resolve,reject)=>{finish=resolve;fail=reject;});
  void ended.catch(()=>{}); // also catches early child exit during startup
  let transaction:MiBoUpdateTransaction;
  const closeTransaction=()=>transaction?.close();
  let edge:Awaited<ReturnType<typeof listenMiBoGuardEdge>>|undefined;
  let events:Awaited<ReturnType<typeof listenMiBoUpdateEvents>>;
  const transition=opts.launched?.transition;
  let committing=transition?.mode==="trial",workerState:"starting"|"ready"|"stopping"|"failed"="starting";
  const changed=()=>events?.changed();
  const shutdown=()=>{
    if(closing)return;
    closing=true;void (async()=>{const cancelling=closeTransaction();await stop(live);await cancelling;finish();})().catch(fail);
  };
  const stop=async(r?:Live)=>{
    if(!r)return;
    r.leaving=true;
    workerState="stopping";
    changed();
    if(r.child.exitCode===null && r.child.signalCode===null) {
      // IPC avoids the unconditional Windows SIGTERM semantics; ask the worker to drain its SQLite/runtime first.
      if(r.child.connected){try{r.child.send({type:"mibo-host/stop"},()=>{});}catch{/* already exiting */}}
      const timer=setTimeout(()=>{if(r.child.exitCode===null&&r.child.signalCode===null)r.child.kill("SIGKILL");},miboWorkerStopMs);
      timer.unref();try{await r.closed;}finally{clearTimeout(timer);}
    }else await r.closed;
    if(live===r){edge?.setWorker();live=undefined;}
  };
  const ack=z.object({type:z.literal("mibo-guard/switch-ack"),updateId:z.uuid(),ok:z.boolean()}).strict();
  async function requestSwitch(plan:MiBoGuardSwitch){
    await new Promise<void>((resolve,reject)=>{
      const failure=()=>new MiBoUpdateFault("守护切换未写入启动选择，原版本继续运行。");
      const finish=(ok:boolean)=>{clearTimeout(timer);process.off("message",message);if(ok)resolve();else reject(failure());};
      const timer=setTimeout(()=>finish(false),12_000);
      function message(raw:unknown){const got=ack.safeParse(raw);if(got.success&&got.data.updateId===plan.updateId)finish(got.data.ok);}
      process.on("message",message);
      if(!process.connected || !process.send)finish(false);
      else process.send({type:"mibo-guard/switch",plan},e=>{if(e)finish(false);});
    });
  }
  function parentMessage(raw:unknown){
    if(!raw||typeof raw!=="object"||!("type" in raw))return;
    if(raw.type==="mibo-guard/stop"){shutdown();return;}
    if(!committing||transition?.mode!=="trial"||!("updateId" in raw)||raw.updateId!==transition.plan.updateId)return;
    if(raw.type==="mibo-guard/rejected"){
      void (async()=>{await stop(live);transaction.rejectGuardSwitch(transition.plan);workerState="failed";changed();})().catch(fail);
    }else if(raw.type==="mibo-guard/prepare-commit"){
      let ok=false;try{transaction.prepareGuardCommit(transition.plan);ok=true;}catch{/* Parent will restore the prior pair. */}
      process.send?.({type:"mibo-guard/prepared",updateId:raw.updateId,ok});
    }else if(raw.type==="mibo-guard/committed"){
      committing=false;
      try{transaction.finishGuardSwitch(transition.plan);}catch(error){fail(error as Error);}
    }
  }
  function launch(ref?:SelectedRuntime):Live{
    const version=ref?.version??opts.baseVersion;
    const dir=ref?generationPath(transaction.generations,ref):undefined;
    const entry=dir?path.join(dir,"mibo-host.cjs"):opts.entry;
    const args=opts.args.slice();
    withMiBoOption(args,"version",version);
    if(dir)withMiBoOption(args,"resources",path.join(dir,"resources"));
    if(edge){
      withMiBoOption(args,"host","127.0.0.1");
      withMiBoOption(args,"port","0");
    }else if(pinnedPort)withMiBoOption(args,"port",pinnedPort);
    const child=spawn(process.execPath,[entry,"serve",...args],{env:{...process.env,EASYMINT_MIBO_SUPERVISED:"1",EASYMINT_MIBO_HOST_UPDATE_PROTOCOL:"2",EASYMINT_MIBO_HOST_UPDATE_PROGRESS:"1",
      EASYMINT_MIBO_HOST_GUARD_VERSION:miBoGuardVersion,EASYMINT_MIBO_HOST_UPDATE_EVENTS:events?JSON.stringify(events.capability):"",
      EASYMINT_MIBO_HOST_UPDATE_COMPONENTS:opts.launched?"1":""},
      stdio:["ignore","inherit","inherit","ipc"],windowsHide:true});
    const ctx:Live={child,closed:untilExit(child),leaving:false,wait:undefined!};
    live=ctx;workerState="starting";changed();
    ctx.wait=new Promise<Witness>((resolve,reject)=>{
      const set=()=>{child.off("message",onReady);clearTimeout(timer);};
      const timer=setTimeout(()=>{set();reject(new Error("MiBo 新进程未在限定时间内启动。"));},miboWorkerReadyMs);
      function onReady(message:unknown){
        const result=ready.safeParse(message);
        if(!result.success)return;
        set();
        const v=result.data,port=effectiveListenerPort(v.address.url);
        if(v.version!==version || !canRunMiBoWorker(miBoGuardIpcCompatibility,v.workerIpc) || !port ||
           ((identity??transition?.plan.instanceId) && v.address.instanceId!==(identity??transition?.plan.instanceId)) || (!edge && pinnedPort && port!==pinnedPort)) {
          reject(new Error("重启的 MiBo 未返回原实例、监听端口和目标版本。"));return;
        }
        if(edge){
          const upstream=new URL(v.address.url);
          if(upstream.protocol!=="https:"||upstream.hostname!=="127.0.0.1"){reject(new Error("Unexpected private MiBo TLS listener."));return;}
          edge.setWorker(Number(port));
          const hostname=opts.status!.businessHost;
          v.address.url="https://"+(hostname.includes(":") ? "["+hostname+"]" : hostname)+":"+edge.port;
        }
        ctx.witness=v;workerState="ready";changed();resolve(v);
      }
      child.on("message",onReady);
      child.once("error",e=>{set();reject(e);});
      child.once("close",(code,signal)=>{
        set();reject(new Error("MiBo 进程在就绪前退出（"+(signal??code)+"）。"));
        if(!closing&&!ctx.leaving&&live===ctx){
          edge?.setWorker();workerState="failed";changed();
          void transaction.interruptReceive();
        }
        if(ctx.witness && !closing && !ctx.leaving && live===ctx){
          if(committing||!identity)fail(new Error("MiBo 服务意外退出（"+(signal??code)+"）。"));
          // Once stable, wait for the user. A later crash is not evidence against this version.
        }
      });
    });
    child.on("message",msg=>{
      const parsed=controlRequest.safeParse(msg);
      if(!parsed.success)return;
      const {id,deviceId,instanceId,bundle,uploadId,progress,components,update}=parsed.data;
      const respond=(result:Record<string,unknown>)=>{if(child.connected)try{child.send({type:"mibo-update/reply",id,...result},()=>{});}catch{/* The caller will reconnect and inspect the ledger. */}};
      // Dropping a status request during a restart would leave HTTP waiting
      // for its IPC timeout, blocking graceful worker shutdown. Resolve it now.
      if(closing || !ctx.witness || ctx!==live || ctx.leaving)return respond({error:"MiBo 正在重启或关闭。"});
      void (async()=>{
        if(instanceId!==ctx.witness?.address.instanceId)throw new MiBoUpdateFault("MiBo 主机已切换。");
        if(committing && (uploadId||update?.kind==="receive"))throw new MiBoUpdateFault("MiBo 守护正在确认版本。");
        if(update?.kind==="receive" && bundle)return transaction.reserve(deviceId,instanceId,bundle);
        if(update?.kind==="bytes")return transaction.receiveBytes(deviceId,instanceId,update.updateId,update.receivedBytes);
        if(update?.kind==="receive-failed")return transaction.receiveFailed(deviceId,instanceId,update.updateId,update.reason);
        return transaction.handle(deviceId,instanceId,committing?undefined:bundle,uploadId,progress,components);
      })().then(result=>respond({result}),e=>respond({error:e instanceof MiBoUpdateFault?e.message:"MiBo 更新未能完成。"}));
    });
    return ctx;
  }
  try{
    transaction=new MiBoUpdateTransaction(folder,opts.baseVersion,installEnv(opts),
      ()=>live?.witness && {instanceId:live.witness.address.instanceId,version:live.witness.version},
      (id,instance)=>!!updateActor(opts.root,id,instance),
      async(ref,id,instance,commit,_rollback,upgrade)=>{
        if(closing || !updateActor(opts.root,id,instance))throw new MiBoUpdateFault("配对已撤销或主机正在关闭，未切换版本。");
        const before=live?.witness;
        const dir=generationPath(transaction.generations,ref);
        let packaged:ReturnType<typeof installedComponents>|undefined;
        try{packaged=installedComponents(dir);}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
        if(upgrade.guard){
          const workerIpc=upgrade.worker?packaged?.workerIpc:before?.workerIpc;
          if(!opts.launched||!before||!packaged||packaged.guardVersion!==upgrade.guard||workerIpc===undefined||
            !canRunMiBoWorker(packaged.guardWorkerIpc,workerIpc))throw new MiBoUpdateFault("新守护与预期的工作进程协议不兼容，原版本继续运行。");
          await requestSwitch({updateId:upgrade.updateId,deviceId:id,instanceId:instance,guard:ref,guardVersion:upgrade.guard,
            worker:upgrade.worker?ref:transaction.active,workerVersion:upgrade.worker?ref.version:before.version,
            beforeWorker:transaction.active,previousWorker:transaction.previous,beforeWorkerVersion:before.version});
          return "handoff";
        }
        if(!canRunMiBoWorker(miBoGuardIpcCompatibility,packaged?.workerIpc??1))
          throw new MiBoUpdateFault("随包工作进程与当前守护协议不兼容，原版本继续运行。");
        await stop(live);
        if(closing)throw new MiBoUpdateFault("MiBo 关闭，未提交新版本。");
        try {
          if(!updateActor(opts.root,id,instance))throw new Error("升级启动前配对已撤销。");
          await launch(ref).wait;
          commit(); // Only commit a witnessed worker; retain the prior selection on disk.
        }catch(e){
          await stop(live);
          if(closing)throw e;
          workerState="failed";changed();
          throw new MiBoUpdateFault("新版本未能启动或确认，已保留原版本");
        }
      },undefined,undefined,(id,instance)=>updateActor(opts.root,id,instance),changed,
      opts.launched?{version:miBoGuardVersion,transition}:undefined);
    process.once("SIGINT",shutdown);process.once("SIGTERM",shutdown);
    if(opts.launched){process.on("message",parentMessage);process.once("disconnect",shutdown);}
    else if(opts.bootstrap)process.stdin.once("end",shutdown).resume();
    await transaction.prune();
    await cleanInterruptedMiBoUpdateFiles(folder);
    if(opts.status?.tlsCert&&opts.status.tlsKey&&!opts.status.proxy&&opts.status.businessPort!==undefined&&
      !["127.0.0.1","::1","localhost"].includes(opts.status.businessHost)){
      edge=await listenMiBoGuardEdge(opts.status.businessHost,opts.status.businessPort,opts.status.tlsCert,opts.status.tlsKey);
    }
    if(opts.status&&(edge||opts.bootstrap||opts.status.proxy))try{
      events=await listenMiBoUpdateEvents({...opts.status,edge:edge?.server,root:opts.root,guardVersion:miBoGuardVersion,
        snapshot:instanceId=>({state:transaction.snapshot(instanceId),workerReady:workerState==="ready"&&!closing,workerState})});
    }catch(error){if(edge)throw error;console.info(JSON.stringify({miboUpdateEvents:"unavailable"}));}
    // Parent loss or cancellation during ledger/sidecar startup must not launch
    // a new worker after shutdown has already drained the process.
    if(closing || (opts.launched&&!process.connected))return;
    // Guard -> launcher IPC. This is the first worker for this guard, not an
    // update event or readiness acknowledgement. No pre-pair network access.
    const reportBoot=(state:"worker-starting"|"recovering")=>{
      if(opts.bootstrap&&opts.launched&&process.connected)process.send?.({type:"mibo-boot/status",state},()=>{});
    };
    let initial:Witness;
    try{
      reportBoot("worker-starting");
      initial=await launch(transition?.mode==="trial"?transition.plan.worker:transaction.active).wait;
      if(transition?.mode==="committed")transaction.finishGuardSwitch(transition.plan);
    }catch(e){
      await stop(live);
      if(closing)return;
      if(transition?.mode==="trial")transaction.rejectGuardSwitch(transition.plan);
      workerState="failed";changed();
      if(opts.launched)process.send?.({type:"mibo-guard/awaiting-recovery"});
      // Keep real progress reachable. Do not launch a different selection on our own.
      if(!events)throw e;
      await ended;return;
    }
    identity=initial.address.instanceId;pinnedPort=effectiveListenerPort(initial.address.url);
    // Preserve the established Electron/bootstrap ready-line contract. Do not print credentials again after a hot update.
    if(opts.launched)process.send?.({type:"mibo-guard/ready",guardVersion:miBoGuardVersion,workerVersion:initial.version,address:initial.address,statusPort:events?.port});
    else console.log(JSON.stringify({miboReady:true,...initial.address}));
    await ended;
  }finally{
    closing=true;
    try{const cancelling=closeTransaction();await stop(live);await cancelling;}finally{
      await events?.close();
      await edge?.close();
      process.off("SIGINT",shutdown);process.off("SIGTERM",shutdown);process.stdin.off("end",shutdown);
      // An embedded Electron process keeps an open stdin pipe alive after SIGTERM even
      // after the child and its locks are gone. This supervisor exclusively owns its pipe.
      if(opts.launched){process.off("message",parentMessage);process.off("disconnect",shutdown);if(process.connected)process.disconnect?.();}
      else if(opts.bootstrap)process.stdin.destroy();
      unlock();
    }
  }
}
