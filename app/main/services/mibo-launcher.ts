import { spawn,type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { gt } from "semver";
import { z } from "zod";
import { miBoColdStartEvent,miboGuardBootMs,miboWorkerStopMs,type MiBoColdStartState,type MiBoRuntimeRef } from "../../shared/mibo-host-update";
import { cleanMiBoJournalTemps,updateFolder } from "./mibo-bundle-update";
import { atomicWrite,lockMiBoRuntimeDirectory } from "./native-config-storage";
import { effectiveListenerPort,guardJournalPath,guardReady,guardSwitch,installedComponents,readGuardJournal,withMiBoOption,
  type MiBoGuardJournal,type MiBoGuardLaunch,type MiBoGuardSwitch,type MiBoGuardWitness } from "./mibo-guard-control";
import { reportStoppedMiBoGuardTrial } from "./mibo-supervised-update";
import { miBoGuardVersion } from "./mibo-version";

const request=z.object({type:z.literal("mibo-guard/switch"),plan:guardSwitch}).strict();
const reply=z.object({type:z.literal("mibo-guard/prepared"),updateId:z.uuid(),ok:z.boolean()}).strict();
const workerDir=(folder:string,ref:MiBoRuntimeRef)=>path.join(folder,"versions",ref.version+"-"+ref.sha256);
type Launch={entry:string;version:string;root:string;args:string[];resources?:string;bootstrap:boolean};
type Running={child:ChildProcess;closed:Promise<void>;ready:Promise<MiBoGuardWitness>;witness?:MiBoGuardWitness;switch:Promise<MiBoGuardSwitch>};

/** The original systemd/task/container/Electron entry remains stable. Only
 * this small parent chooses a guard; the guard still owns business workers. */
export async function runMiBoLauncher(opts:Launch) {
  const folder=updateFolder(opts.root);
  mkdirSync(folder,{recursive:true,mode:0o700});
  const unlock=await lockMiBoRuntimeDirectory(path.join(folder,"launcher"));
  let live:Running|undefined, journal:MiBoGuardJournal, closing=false;
  let identity:string|undefined,port:string|undefined,statusPort:number|undefined;
  let initialBoot=true;
  function reportBoot(state:MiBoColdStartState){
    // Only the embedding desktop has this private channel. Plain CLI and
    // service managers keep their existing stdout/ready-line contract.
    if(initialBoot && opts.bootstrap && !closing && process.connected)process.send?.({type:"mibo-boot/status",state},()=>{});
  }
  let shutdownDone!:()=>void;
  const stopped=new Promise<void>(resolve=>{shutdownDone=resolve;});
  function persist(next:MiBoGuardJournal){atomicWrite(guardJournalPath(folder),JSON.stringify(next));journal=next;}
  function send(r:Running,message:object){if(r.child.connected)r.child.send(message,()=>{});}
  async function stop(r?:Running){
    if(!r)return;
    if(r.child.exitCode===null&&r.child.signalCode===null){
      send(r,{type:"mibo-guard/stop"});
      const force=setTimeout(()=>{if(r.child.exitCode===null&&r.child.signalCode===null)r.child.kill("SIGKILL");},miboWorkerStopMs+5_000);
      force.unref();try{await r.closed;}finally{clearTimeout(force);}
    }else await r.closed;
  }
  function shutdown(){if(closing)return;closing=true;shutdownDone();void stop(live);}
  function launch(ref:MiBoRuntimeRef|undefined,transition?:MiBoGuardLaunch["transition"]):Running{
    const dir=ref?workerDir(folder,ref):undefined;
    const components=dir?installedComponents(dir):undefined;
    const guardVersion=components?.guardVersion??miBoGuardVersion;
    const args=opts.args.slice();
    withMiBoOption(args,"version",ref?.version??opts.version);
    if(port)withMiBoOption(args,"port",port);
    if(statusPort)withMiBoOption(args,"update-status-port",String(statusPort));
    // The worker baseline belongs to the original installation, not to the
    // bundle from which the currently selected guard happens to run.
    const boot:MiBoGuardLaunch={baseEntry:opts.entry,baseResources:opts.resources,baseVersion:opts.version,transition};
    const child=spawn(process.execPath,[dir?path.join(dir,"mibo-host.cjs"):opts.entry,"mibo-guard",...args],{
      env:{...process.env,EASYMINT_MIBO_GUARD_BOOT:JSON.stringify(boot)},stdio:["ignore","inherit","inherit","ipc"],windowsHide:true});
    const closed=new Promise<void>(resolve=>child.once("close",()=>resolve()));
    let stage!: (plan:MiBoGuardSwitch)=>void;
    const r:Running={child,closed,ready:undefined!,switch:new Promise(resolve=>{stage=resolve;})};
    live=r;
    r.ready=new Promise<MiBoGuardWitness>((resolve,reject)=>{
      const clear=()=>{clearTimeout(timer);child.off("message",ready);};
      const timer=setTimeout(()=>{clear();reject(new Error("MiBo 守护进程未在限定时间内启动。"));},miboGuardBootMs);
      function ready(raw:unknown){
        if(initialBoot && live===r){
          const boot=miBoColdStartEvent.safeParse(raw);
          if(boot.success){
            // An individual guard is not the authority on terminal startup
            // failure: the launcher may still restore the previous guard.
            if(boot.data.state==="worker-starting"||boot.data.state==="recovering")
              reportBoot(transition?.mode==="rollback"?"recovering":boot.data.state);
            return;
          }
        }
        if(raw&&typeof raw==="object"&&"type" in raw&&raw.type==="mibo-guard/awaiting-recovery"){
          // The guard can serve authenticated manual recovery while its ordinary worker is unavailable.
          // No fake ready line and no cold rollback timer. SIGTERM still drains the waiting child.
          clearTimeout(timer);return;
        }
        const p=guardReady.safeParse(raw);if(!p.success)return;
        clear();const w=p.data;
        const target=transition?.mode==="trial"?transition.plan.workerVersion:transition?.mode==="rollback"?transition.plan.beforeWorkerVersion:undefined;
        // An unavailable status listener is deliberately omitted by the guard.
        // Keep the verified business worker; only a different advertised status port is inconsistent.
        if(w.guardVersion!==guardVersion || (target&&w.workerVersion!==target) ||
            ((identity??transition?.plan.instanceId)&&(identity??transition?.plan.instanceId)!==w.address.instanceId) ||
            (port&&effectiveListenerPort(w.address.url)!==port) || (statusPort&&w.statusPort&&w.statusPort!==statusPort)) {
          reject(new Error("MiBo 守护或工作进程没有回报原实例、监听和预期版本。"));return;
        }
        r.witness=w;resolve(w);
      }
      child.on("message",ready);child.once("error",err=>{clear();reject(err);});
      child.once("close",()=>{clear();reject(new Error("MiBo 守护进程在就绪之前退出。"));});
    });
    child.on("message",raw=>{
      const p=request.safeParse(raw);if(!p.success)return;
      const plan=p.data.plan;
      const answer=(ok:boolean)=>send(r,{type:"mibo-guard/switch-ack",updateId:plan.updateId,ok});
      const actual=r.witness;
      if(closing || live!==r || journal.pending || !actual || plan.instanceId!==actual.address.instanceId ||
         !gt(plan.guardVersion,actual.guardVersion))return answer(false);
      try {
        const proposed=installedComponents(workerDir(folder,plan.guard));
        if(proposed.guardVersion!==plan.guardVersion||proposed.workerVersion!==plan.guard.version)return answer(false);
        persist({...journal,pending:plan});
        answer(true);stage(plan);
      }catch{answer(false);}
    });
    return r;
  }
  async function prepare(r:Running,plan:MiBoGuardSwitch){
    await new Promise<void>((resolve,reject)=>{
      const stop=()=>{clearTimeout(timer);r.child.off("message",message);r.child.off("close",closed);};
      const closed=()=>{stop();reject(new Error("确认版本前守护进程已退出。"));};
      const timer=setTimeout(()=>{stop();reject(new Error("未收到 MiBo 工作进程的持久化确认。"));},12_000);
      function message(raw:unknown){
        const p=reply.safeParse(raw);if(!p.success||p.data.updateId!==plan.updateId)return;
        stop();if(p.data.ok)resolve();else reject(new Error("MiBo 工作进程选择未能写入。"));
      }
      r.child.on("message",message);r.child.once("close",closed);
      send(r,{type:"mibo-guard/prepare-commit",updateId:plan.updateId});
    });
  }
  try {
    reportBoot("guard-starting");
    journal=readGuardJournal(folder);
    // A power cut may leave the launcher's uniquely named uncommitted write.
    // Never clean the committed journal, worker files, or user data here.
    await cleanMiBoJournalTemps(folder,/^guard-state\.json\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/u);
    const stale=journal.pending;
    process.once("SIGTERM",shutdown);process.once("SIGINT",shutdown);
    if(opts.bootstrap)process.stdin.once("end",shutdown).resume();
    let running:Running,initial:MiBoGuardWitness;
    try{
      if(stale){
        // External cold start after an interrupted explicit trial. Discard its
        // uncommitted selection, retaining the last completed normal installation.
        reportStoppedMiBoGuardTrial(folder,stale);persist({...journal,pending:undefined});
      }
      running=launch(journal.active,journal.lastCommit?{mode:"committed",plan:journal.lastCommit}:undefined);
      initial=await running.ready;
    }catch(error){
      await stop(live);
      if(closing)return;
      // No live update transaction owns this failure. Do not replace a committed program.
      throw error;
    }
    if(closing)return;
    identity=initial.address.instanceId;port=effectiveListenerPort(initial.address.url);statusPort=initial.statusPort;
    initialBoot=false;
    console.log(JSON.stringify({miboReady:true,...initial.address}));
    while(!closing){
      const plan=await Promise.race([running.switch,running.closed.then(()=>undefined),stopped.then(()=>undefined)]);
      if(closing)break;
      if(!plan){
        // Only the external service manager owns normal service restarts.
        throw new Error("MiBo 守护进程已退出");
      }
      const original=journal.active;
      await stop(running);
      if(closing)break;
      let candidate:Running|undefined;
      try{
        candidate=launch(plan.guard,{mode:"trial",plan});
        await candidate.ready;
        await prepare(candidate,plan);
        if(closing)break;
        // The journal is the commit point. If killed earlier, next launch
        // selects the old guard and restores its verified worker combination.
        persist({schema:1,active:plan.guard,previous:original,lastCommit:plan});
        send(candidate,{type:"mibo-guard/committed",updateId:plan.updateId});
        running=candidate;
      }catch{
        if(closing)break;
        // Leave a reachable candidate guard to report the failure. If even the
        // guard died, record failure in the existing transaction receipt only.
        if(candidate && candidate.child.connected){
          send(candidate,{type:"mibo-guard/rejected",updateId:plan.updateId});
          await Promise.race([candidate.closed,stopped]);
        }
        if(!closing)reportStoppedMiBoGuardTrial(folder,plan);
        // An external restart uses the last committed selection; no process is
        // launched just because setup failed here.
        if(!closing)await stopped;
        break;
      }
    }
  }catch(error){
    reportBoot("failed");
    throw error;
  }finally{
    closing=true;
    try{await stop(live);}finally{
      process.off("SIGTERM",shutdown);process.off("SIGINT",shutdown);process.stdin.off("end",shutdown);
      if(opts.bootstrap)process.stdin.destroy();unlock();
    }
  }
}
