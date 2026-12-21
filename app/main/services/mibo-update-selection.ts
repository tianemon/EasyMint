import {existsSync,readFileSync} from "node:fs";
import path from "node:path";
import {gt,valid} from "semver";
import {z} from "zod";
import {miBoRuntimeRef as selectedRuntime,miBoUpdateVersion,type MiBoRuntimeRef as SelectedRuntime} from "../../shared/mibo-host-update";
import {atomicWrite} from "./native-config-storage";
import {MiBoUpdateAudit} from "./mibo-update-audit";
import type {MiBoGuardSwitch} from "./mibo-guard-control";

export const miBoSavedSelection=z.object({
  schema:z.literal(1),active:selectedRuntime.optional(),previous:selectedRuntime.optional(),
  phase:z.enum(["idle","preparing","restarting","succeeded","failed"]),
  target:miBoUpdateVersion.optional(),targetGuard:miBoUpdateVersion.optional(),updateId:z.uuid().optional(),error:z.string().max(768).optional(),
}).strict();
export type Saved=z.infer<typeof miBoSavedSelection>;
export const generationPath=(base:string,r:SelectedRuntime)=>path.join(base,r.version+"-"+r.sha256);
export function newerMiBoUpdate(candidate:string,current:string):boolean {
  // Some older launchers append a build fingerprint; unlike the version it has no ordering.
  const normalized=current.replace(/-[a-f0-9]{12}$/u,"");
  return miBoUpdateVersion.safeParse(candidate).success&&!!valid(candidate)&&!!valid(normalized)&&gt(candidate,normalized);
}

export function readMiBoSelectionState(folder:string){
  const file=path.join(folder,"state.json");
  if(!existsSync(file))return;
  return miBoSavedSelection.parse(JSON.parse(readFileSync(file,"utf8")));
}
export function readMiBoWorkerSelection(folder:string,baseVersion:string){
  const active=readMiBoSelectionState(folder)?.active;
  return active&&newerMiBoUpdate(active.version,baseVersion)?active:undefined;
}

/** Only the launcher calls this after the trial guard is confirmed stopped. There
 * is no second writer and no runnable-process selection change, just the existing
 * transaction receipt and last committed pointers. */
export function reportStoppedMiBoGuardTrial(folder:string,plan:MiBoGuardSwitch){
  const file=path.join(folder,"state.json");
  const state=miBoSavedSelection.parse(JSON.parse(readFileSync(file,"utf8")));
  if(state.updateId!==plan.updateId)return;
  const error="新版本未能启动或确认，已保留原版本";
  atomicWrite(file,JSON.stringify({...state,active:plan.beforeWorker,previous:plan.previousWorker,
    phase:"failed",error}));
  const audit=new MiBoUpdateAudit(folder);
  if(audit.last?.updateId===plan.updateId&&audit.last.outcome!=="failed")audit.finish("failed",error);
}


// Called only after the reporting child has actually exited. Keep the sole
// committed worker pointer and record the interrupted transaction, not recovery.
export function reportStoppedMiBoWorkerTrial(folder:string,updateId:string){
  const state=readMiBoSelectionState(folder);
  if(state?.updateId!==updateId||state.phase!=="restarting")return;
  const error="更新监控中断，未确认新版本";
  atomicWrite(path.join(folder,"state.json"),JSON.stringify({...state,phase:"failed",error}));
  const receipt=new MiBoUpdateAudit(folder);
  if(receipt.last?.updateId===updateId)receipt.finish("failed",error);
}


export function reportStoppedMiBoSplitGuard(folder:string,updateId:string){
  const saved=readMiBoSelectionState(folder);
  if(saved?.updateId!==updateId)return;
  const error="未确认更新监控，已保留原运行件";
  atomicWrite(path.join(folder,"state.json"),JSON.stringify({...saved,phase:"failed",error}));
  const audit=new MiBoUpdateAudit(folder);
  if(audit.last?.updateId===updateId)audit.finish("failed",error);
}
