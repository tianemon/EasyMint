import {setTimeout as delay} from "node:timers/promises";
import {spawn,type ChildProcess} from "node:child_process";
import {mkdirSync} from "node:fs";
import path from "node:path";
import {z} from "zod";
import {type MiBoRuntimeRef,miboWorkerReadyMs,miboWorkerStopMs} from "../../shared/mibo-host-update";
import {generationPath,newerMiBoUpdate,readMiBoWorkerSelection,readMiBoSelectionState,reportStoppedMiBoGuardTrial,reportStoppedMiBoWorkerTrial,reportStoppedMiBoSplitGuard} from "./mibo-update-selection";
import {canRunMiBoWorker,effectiveListenerPort,guardJournalPath,installedComponents,readGuardJournal,withMiBoOption,type MiBoGuardJournal,type MiBoGuardSwitch} from "./mibo-guard-control";
import {listenMiBoGuardEdge} from "./mibo-guard-edge";
import {updateFolder} from "./mibo-bundle-update";
import {atomicWrite,lockMiBoRuntimeDirectory} from "./native-config-storage";
import {updateDeviceActor} from "./mibo-update-events";
import {guardRestartRequest,workerRestartRequest,workerCommitted,replaceWorker,selectGuard,splitGuardReady,stopCandidate,workerWitness,type RuntimeStatus} from "./mibo-split-control";
import {miBoGuardVersion,miBoGuardIpcCompatibility} from "./mibo-version";

type Options={entry:string;version:string;root:string;args:string[];resources?:string;bootstrap:boolean;host:string;port:number;cert?:string;key?:string;statusPort?:number;proxy:boolean};
type Child={proc:ChildProcess;closed:Promise<void>;stopping:boolean};
const local=(host:string)=>["127.0.0.1","::1","localhost"].includes(host);
const transmit=(child:Child|undefined,message:object)=>{if(child?.proc.connected)child.proc.send(message,()=>{});};

export async function runSplitMiBoLauncher(opts:Options){
  if(Boolean(opts.cert)!==Boolean(opts.key)||!opts.cert&&!local(opts.host))throw new Error("跨设备监听必须配置 TLS");
  const folder=updateFolder(opts.root),versions=path.join(folder,"versions");
  mkdirSync(folder,{recursive:true,mode:0o700});
  const unlock=await lockMiBoRuntimeDirectory(path.join(folder,"launcher"));
  let edge:Awaited<ReturnType<typeof listenMiBoGuardEdge>>|undefined;
  let legacy:typeof edge;
  let privateEdge:typeof edge;
  let worker:Child|undefined,guard:Child|undefined,guardStopped=false,guardServing=false,closing=false,activating:string|undefined,restartingGuard=false,restartingWorker=false;
  let journal:MiBoGuardJournal,identity:string|undefined;
  let awaitingCommit:{guard:Child;candidate:MiBoRuntimeRef;updateId:string}|undefined;
  let runningGuardVersion=miBoGuardVersion;
  let state:RuntimeStatus={type:"mibo-runtime/status",workerState:"starting"};
  let finish!:()=>void;
  const ended=new Promise<void>(resolve=>{finish=resolve;});
  const shutdown=()=>{if(!closing){closing=true;finish();}};
  const persist=(next:MiBoGuardJournal)=>{atomicWrite(guardJournalPath(folder),JSON.stringify(next));journal=next;};
  const available=()=>guardStopped&&!guard&&!activating&&!restartingGuard&&state.workerState==="ready"&&!restartingWorker&&!closing;
  const notify=()=>{
    transmit(guard,state);
    transmit(worker,{type:"mibo-runtime/guard-availability",ok:available(),
      version:guardServing?runningGuardVersion:undefined});
  };
  function guardTarget(port?:number){edge?.setGuard(port);legacy?.setGuard(port);privateEdge?.setGuard(port);}
  function start(ref:MiBoRuntimeRef|undefined,command:string,args:string[],env:NodeJS.ProcessEnv):Child{
    const dir=ref?generationPath(versions,ref):undefined;
    withMiBoOption(args,"version",ref?.version??opts.version);
    if(dir)withMiBoOption(args,"resources",path.join(dir,"resources"));
    const proc=spawn(process.execPath,[dir?path.join(dir,"mibo-host.cjs"):opts.entry,command,...args],{env:{...process.env,...env},stdio:["ignore","inherit","inherit","ipc"],windowsHide:true});
    return {proc,stopping:false,closed:new Promise(resolve=>proc.once("close",()=>resolve()))};
  }
  async function stop(child:Child|undefined,type:string){
    if(!child)return;
    child.stopping=true;
    if(child.proc.exitCode===null&&child.proc.signalCode===null){
      transmit(child,{type});
      const timeout=setTimeout(()=>child.proc.kill("SIGKILL"),miboWorkerStopMs);
      timeout.unref();try{await child.closed;}finally{clearTimeout(timeout);}
    }else await child.closed;
  }
  function waitFor<T>(child:Child,schema:z.ZodType<T>,budget:number){
    return new Promise<T>((resolve,reject)=>{
      const clean=()=>{clearTimeout(timer);child.proc.off("message",msg);child.proc.off("error",failure);child.proc.off("close",exit);};
      const failure=(e:Error)=>{clean();reject(e);};
      const exit=()=>failure(new Error("MiBo 进程退出，未确认启动"));
      const timer=setTimeout(()=>failure(new Error("MiBo 进程启动超时")),budget);
      function msg(raw:unknown){const reply=schema.safeParse(raw);if(reply.success){clean();resolve(reply.data);}}
      child.proc.once("error",failure);child.proc.once("close",exit);child.proc.on("message",msg);
    });
  }
  async function startWorker(ref?:MiBoRuntimeRef,owner?:Child,deadline=Date.now()+miboWorkerReadyMs){
    state={...state,workerState:"starting"};notify();
    const args=opts.args.slice();
    withMiBoOption(args,"host","127.0.0.1");withMiBoOption(args,"port","0");
    const w=start(ref,"serve",args,{EASYMINT_MIBO_SUPERVISED:"1",EASYMINT_MIBO_HOST_UPDATE_PROTOCOL:"2",EASYMINT_MIBO_HOST_UPDATE_PROGRESS:"1",
      EASYMINT_MIBO_HOST_GUARD_VERSION:runningGuardVersion,EASYMINT_MIBO_HOST_UPDATE_EVENTS:JSON.stringify({protocol:1}),
      EASYMINT_MIBO_HOST_UPDATE_COMPONENTS:"1",EASYMINT_MIBO_UPGRADE_PROBE:"1",EASYMINT_MIBO_SPLIT_WORKER:"1",EASYMINT_MIBO_HOST_RECOVERY_PROTOCOL:"1",EASYMINT_MIBO_ORIGINAL_LISTEN:opts.host});
    worker=w;
    w.proc.once("close",()=>{
      if(worker!==w)return;
      edge?.setWorker();privateEdge?.setWorker();worker=undefined;
      state={...state,workerState:w.stopping?"stopping":state.workerState==="ready"?"stopped":"failed"};notify();
    });
    w.proc.on("message",raw=>{
      if(worker!==w||closing)return;

      const restart=guardRestartRequest.safeParse(raw);
      if(!restart.success)return;
      const {id,deviceId,instanceId}=restart.data;
      const respond=(ok:boolean)=>transmit(w,{type:"mibo-runtime/guard-management",id,ok});
      if(!available()||instanceId!==identity||!updateDeviceActor(opts.root,instanceId,deviceId)){respond(false);return;}
      restartingGuard=true;notify();
      void startGuard(journal.active).then(()=>respond(true),()=>respond(false)).finally(()=>{restartingGuard=false;notify();});
    });
    try{
      const ready=await waitFor(w,workerWitness,Math.max(1,deadline-Date.now()));
      const url=new URL(ready.address.url),port=effectiveListenerPort(ready.address.url);
      if(owner&&guard!==owner||worker!==w||url.hostname!=="127.0.0.1"||!port||url.protocol!==(opts.cert?"https:":"http:")||
        ready.version!==(ref?.version??opts.version)||identity&&identity!==ready.address.instanceId||
        !canRunMiBoWorker(miBoGuardIpcCompatibility,ready.workerIpc))throw new Error("MiBo 未报告原实例与预期版本");
      const assertLive=()=>{
        if(closing || (owner && guard!==owner) || worker!==w || w.stopping ||
           !w.proc.connected || w.proc.exitCode!==null || w.proc.signalCode!==null || Date.now()>=deadline)
          throw new Error("MiBo 启动确认中断");
      };
      const probe=async()=>{
        for(;;){
          assertLive();
          try { await edge!.checkWorker(Number(port)); return; }
          catch(error) {
            // Busy startup callbacks can delay the private listener after IPC ready.
            // Never retry a rejected certificate, invalid response or dead process.
            if((error as NodeJS.ErrnoException)?.code!=="ABORT_ERR" || Date.now()+2250>=deadline)throw error;
            assertLive();
            console.warn("[MiBo] private health probe timed out; retrying within startup deadline");
            await delay(200);
          }
        }
      };
      assertLive();
      await probe();
      // Startup callbacks (including deferred SQLite writes) run after IPC ready.
      await delay(1000);
      assertLive();
      await probe();
      assertLive();
      identity=ready.address.instanceId;
      state={type:"mibo-runtime/status",workerState:"ready",instanceId:identity,version:ready.version,ipc:ready.workerIpc};
      edge!.setWorker(Number(port));privateEdge?.setWorker(Number(port));notify();
      const hostname=opts.host.includes(":")?"["+opts.host+"]":opts.host;
      return {...ready.address,url:(opts.cert?"https://":"http://")+hostname+":"+edge!.port};
    }catch(e){await stop(w,"mibo-host/stop");state={...state,workerState:"failed"};notify();throw e;}
  }
  async function startGuard(ref?:MiBoRuntimeRef,trial?:MiBoGuardSwitch){
    const version=ref?installedComponents(generationPath(versions,ref)).guardVersion:miBoGuardVersion;
    const child=start(ref,"mibo-update-guard",opts.args.slice(),{EASYMINT_MIBO_SPLIT_BOOT:JSON.stringify({
      baseVersion:opts.version,baseResources:opts.resources,bootstrap:opts.bootstrap,pendingUpdateId:trial?.updateId})});
    guard=child;
    child.proc.once("close",()=>{
      if(guard!==child)return;
      guardTarget();guard=undefined;guardServing=false;guardStopped=!child.stopping;notify();
      const pending=awaitingCommit;
      if(pending?.guard===child){
        awaitingCommit=undefined;
        // The requested activation is underway, but its owner has exited. Do not
        // keep exposing an uncommitted candidate, and never launch another version.
        try{
          if(readMiBoWorkerSelection(folder,opts.version)?.sha256!==pending.candidate.sha256){
            if(state.version===pending.candidate.version)void stop(worker,"mibo-host/stop");
            reportStoppedMiBoWorkerTrial(folder,pending.updateId);
          }
        }catch{/* No changes to earlier committed program files. */}
      }
    });
    child.proc.on("message",raw=>{
      if(guard!==child||closing)return;
      const committed=workerCommitted.safeParse(raw);
      if(committed.success&&awaitingCommit?.guard===child&&committed.data.updateId===awaitingCommit.updateId){
        if(readMiBoWorkerSelection(folder,opts.version)?.sha256===awaitingCommit.candidate.sha256)awaitingCommit=undefined;
        return;
      }
      const recovery=workerRestartRequest.safeParse(raw);
      if(recovery.success){
        const {updateId,instanceId,deviceId}=recovery.data;
        const respond=(ok:boolean)=>transmit(child,{type:"mibo-runtime/reply",updateId,ok});
        if(worker||activating||awaitingCommit||restartingGuard||restartingWorker||journal.pending||
          (state.workerState!=="stopped"&&state.workerState!=="failed")||
          identity&&identity!==instanceId||!updateDeviceActor(opts.root,instanceId,deviceId)){respond(false);return;}
        restartingWorker=true;
        identity=instanceId;
        void (async()=>{
          const selected=readMiBoWorkerSelection(folder,opts.version);
          if(!updateDeviceActor(opts.root,instanceId,deviceId)||closing)throw new Error("Recovery authority is gone");
          await startWorker(selected,child);
        })().then(()=>respond(true),()=>respond(false)).finally(()=>{restartingWorker=false;notify();});
        return;
      }
      const promote=replaceWorker.safeParse(raw),choose=selectGuard.safeParse(raw),abort=stopCandidate.safeParse(raw);
      if(promote.success){
        const {updateId,candidate,instanceId,deviceId}=promote.data;
        const respond=(ok:boolean)=>transmit(child,{type:"mibo-runtime/reply",updateId,ok});
        if(activating||awaitingCommit||restartingWorker||instanceId!==identity||!updateDeviceActor(opts.root,instanceId,deviceId)||!newerMiBoUpdate(candidate.version,state.version??opts.version)){respond(false);return;}
        activating=updateId;notify();
        void (async()=>{
          const installed=installedComponents(generationPath(versions,candidate));
          if(installed.workerVersion!==candidate.version||!canRunMiBoWorker(miBoGuardIpcCompatibility,installed.workerIpc))throw new Error("Worker component mismatch");
          await stop(worker,"mibo-host/stop");
          // A dying guard does not implicitly restart or replace a ready worker.
          if(closing||guard!==child||!updateDeviceActor(opts.root,instanceId,deviceId))throw new Error("Update authority is gone");
          awaitingCommit={guard:child,updateId,candidate};
          const deadline=Date.now()+miboWorkerReadyMs;
          for(let attempt=1; ;attempt++){
            if(closing || guard!==child || !updateDeviceActor(opts.root,instanceId,deviceId))
              throw new Error("Update authority is gone");
            try {
              await startWorker(candidate,child,deadline);
              break;
            } catch(error) {
              if(attempt>=3 || closing || guard!==child || Date.now()+3000>=deadline)throw error;
              await delay(500*attempt);
            }
          }
          if(guard!==child){
            if(readMiBoWorkerSelection(folder,opts.version)?.sha256!==candidate.sha256)await stop(worker,"mibo-host/stop");
            throw new Error("Guard exited during update");
          }
        })().then(()=>respond(true),()=>{
          if(awaitingCommit?.updateId===updateId)awaitingCommit=undefined;
          if(guard!==child){try{reportStoppedMiBoWorkerTrial(folder,updateId);}catch{/* Preserve the original selection. */}}
          respond(false);
        }).finally(()=>{activating=undefined;notify();});
      }else if(abort.success){
        const {updateId,version}=abort.data;
        if(awaitingCommit?.updateId===updateId)awaitingCommit=undefined;
        if(state.version===version&&readMiBoWorkerSelection(folder,opts.version)?.version!==version)
          void stop(worker,"mibo-host/stop").then(()=>transmit(child,{type:"mibo-runtime/reply",updateId,ok:true}));
      }else if(choose.success){
        const req=choose.data;
        const respond=(ok:boolean)=>transmit(child,{type:"mibo-runtime/reply",updateId:req.updateId,ok});
        if(restartingGuard||restartingWorker||req.instanceId!==identity||!state.version||!updateDeviceActor(opts.root,req.instanceId,req.deviceId)||
          !newerMiBoUpdate(req.version,runningGuardVersion)){respond(false);return;}
        const meta=installedComponents(generationPath(versions,req.candidate));
        if(meta.guardVersion!==req.version||!canRunMiBoWorker(meta.guardWorkerIpc,state.ipc??0)){respond(false);return;}
        const written=readMiBoSelectionState(folder),selected=readMiBoWorkerSelection(folder,opts.version);
        const plan:MiBoGuardSwitch={updateId:req.updateId,instanceId:req.instanceId,deviceId:req.deviceId,guard:req.candidate,guardVersion:req.version,
          worker:selected,workerVersion:state.version,beforeWorker:req.workerChanged?written?.previous:selected,previousWorker:written?.previous,beforeWorkerVersion:req.workerChanged?(written?.previous?.version??opts.version):state.version};
        try{persist({...journal,pending:plan});}catch{respond(false);return;}
        restartingGuard=true;notify();respond(true);
        void (async()=>{
          await stop(child,"mibo-guard/stop");
          if(!closing)await startGuard(plan.guard,plan);
        })().catch(()=>{
          guardStopped=true;
          reportStoppedMiBoSplitGuard(folder,plan.updateId);
          persist({...journal,pending:undefined});
        }).catch(()=>{/* Retain prior durable references if receipt cannot be written. */}).finally(()=>{restartingGuard=false;notify();});
      }
    });
    try{
      const ready=await waitFor(child,splitGuardReady,12_000);
      if(guard!==child||ready.version!==version)throw new Error("未确认更新监控进程");
      if(trial){
        if(trial.workerVersion!==trial.beforeWorkerVersion && !worker && !closing)
          await startWorker(trial.worker,child);
        if(closing || guard!==child || state.workerState!=="ready" || state.version!==trial.workerVersion ||
           state.instanceId!==trial.instanceId || !worker?.proc.connected)
          throw new Error("更新期间未确认业务服务正常运行");
        persist({schema:1,active:trial.guard,previous:journal.active,lastCommit:trial});
      }
      runningGuardVersion=version;guardStopped=false;guardServing=true;guardTarget(ready.port);notify();
      if(trial)transmit(child,{type:"mibo-runtime/guard-committed",updateId:trial.updateId,retainPreviousWorker:trial.beforeWorker?.sha256!==trial.worker?.sha256});
    }catch(e){await stop(child,"mibo-guard/stop");guardStopped=true;throw e;}
  }
  process.once("SIGTERM",shutdown);process.once("SIGINT",shutdown);
  if(opts.bootstrap)process.stdin.once("end",shutdown).resume();
  try{
    journal=readGuardJournal(folder);
    if(journal.pending){
      if(journal.pending.beforeWorkerVersion===journal.pending.workerVersion||
        readMiBoSelectionState(folder)?.active?.sha256===journal.pending.worker?.sha256)reportStoppedMiBoSplitGuard(folder,journal.pending.updateId);
      else reportStoppedMiBoGuardTrial(folder,journal.pending);
      persist({...journal,pending:undefined});
    }
    edge=await listenMiBoGuardEdge(opts.host,opts.port,opts.cert,opts.key,{separateGuard:true});
    // Keep a private path to the same worker and guard if the laptop loses its LAN address.
    // A failed optional bind must not prevent local startup.
    if (opts.bootstrap && process.platform==="darwin" && opts.cert && !local(opts.host)) {
      privateEdge = await listenMiBoGuardEdge("127.0.0.1",0,opts.cert,opts.key,{separateGuard:true}).catch(()=>undefined);
    }
    // Existing custom reverse proxy configs may already target this private side port.
    if(opts.proxy&&opts.statusPort&&local(opts.host)&&process.env.EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY==="1")
      legacy=await listenMiBoGuardEdge("127.0.0.1",opts.statusPort,opts.cert,opts.key,{separateGuard:true,updatesOnly:true});
    function boot(stage:"guard-starting"|"worker-starting"){if(opts.bootstrap&&process.connected)process.send?.({type:"mibo-boot/status",state:stage},()=>{});}
    boot("guard-starting");
    const activeGuard=journal.active;
    const selectedGuard=activeGuard&&newerMiBoUpdate(installedComponents(generationPath(versions,activeGuard)).guardVersion,miBoGuardVersion)?activeGuard:undefined;
    if(activeGuard&&!selectedGuard)persist({schema:1,previous:activeGuard});
    const initialGuard= startGuard(selectedGuard).catch(()=>{/* A stalled or failed guard never delays normal MiBo. */});
    if(closing)return;
    boot("worker-starting");
    try{
      const address=await startWorker(readMiBoWorkerSelection(folder,opts.version));
      if(!closing)console.log(JSON.stringify({miboReady:true,...address,privatePort:privateEdge?.port}));
    }catch(error){
      console.error("[MiBo] worker startup failed",error);
      // Keep the guard available for recovery.
    }
    await ended;
    void initialGuard;
  }finally{
    closing=true;
    try{await Promise.all([stop(worker,"mibo-host/stop"),stop(guard,"mibo-guard/stop")]);}
    finally{await Promise.all([edge?.close(),legacy?.close(),privateEdge?.close()]);process.off("SIGTERM",shutdown);process.off("SIGINT",shutdown);
      if(opts.bootstrap){process.stdin.off("end",shutdown);process.stdin.destroy();}unlock();}
  }
}
