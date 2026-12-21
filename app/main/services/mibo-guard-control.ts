import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { miBoRuntimeRef,miBoRuntimeComponents,miBoUpdateVersion,type MiBoRuntimeRef } from "../../shared/mibo-host-update";

export const guardSwitch=z.object({
  updateId:z.uuid(),deviceId:z.uuid(),instanceId:z.uuid(),
  guard:miBoRuntimeRef,guardVersion:miBoUpdateVersion,
  worker:miBoRuntimeRef.optional(),workerVersion:miBoUpdateVersion,
  beforeWorker:miBoRuntimeRef.optional(),previousWorker:miBoRuntimeRef.optional(),beforeWorkerVersion:miBoUpdateVersion,
}).strict();
export type MiBoGuardSwitch=z.infer<typeof guardSwitch>;
export const guardBootMode=z.discriminatedUnion("mode",[
  z.object({mode:z.literal("trial"),plan:guardSwitch}).strict(),
  z.object({mode:z.literal("rollback"),plan:guardSwitch}).strict(),
  z.object({mode:z.literal("committed"),plan:guardSwitch}).strict(),
]);
export const guardLaunch=z.object({
  baseEntry:z.string(),baseVersion:miBoUpdateVersion,baseResources:z.string().optional(),
  transition:guardBootMode.optional(),
}).strict();
export type MiBoGuardLaunch=z.infer<typeof guardLaunch>;
export const guardJournal=z.object({schema:z.literal(1),active:miBoRuntimeRef.optional(),previous:miBoRuntimeRef.optional(),
  pending:guardSwitch.optional(),lastCommit:guardSwitch.optional(),
}).strict();
export type MiBoGuardJournal=z.infer<typeof guardJournal>;
export const guardJournalPath=(folder:string)=>path.join(folder,"guard-state.json");
export function readGuardJournal(folder:string):MiBoGuardJournal {
  try{return guardJournal.parse(JSON.parse(readFileSync(guardJournalPath(folder),"utf8")));}
  catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return {schema:1};throw error;}
}
export function guardGenerationReferences(folder:string,current?:MiBoRuntimeRef):MiBoRuntimeRef[]{
  const journal=readGuardJournal(folder);
  // After a later worker-only update the previous stable pair uses this same
  // active guard. A stale commit receipt is not another indefinitely pinned backup.
  const sameGeneration=journal.lastCommit?.worker?.sha256===current?.sha256;
  return [journal.active,(journal.pending||sameGeneration)?journal.previous:undefined,journal.pending?.guard,journal.pending?.worker,journal.pending?.beforeWorker,
    journal.pending?.previousWorker,sameGeneration?journal.lastCommit?.beforeWorker:undefined].filter((ref): ref is MiBoRuntimeRef=>!!ref);
}
export const guardReady=z.object({type:z.literal("mibo-guard/ready"),guardVersion:miBoUpdateVersion,workerVersion:miBoUpdateVersion,
  address:z.object({instanceId:z.uuid(),url:z.url()}).passthrough(), statusPort:z.int().min(1).max(65535).optional(),
}).strict();
export type MiBoGuardWitness=z.infer<typeof guardReady>;
export function installedComponents(dir:string){return miBoRuntimeComponents.parse(JSON.parse(readFileSync(path.join(dir,"runtime-components.json"),"utf8")));}
export function canRunMiBoWorker(range:readonly[number,number],version:number){return version>=range[0]&&version<=range[1];}
export function effectiveListenerPort(address:string):string {
  const url=new URL(address);
  return url.port || (url.protocol==="https:"?"443":url.protocol==="http:"?"80":"");
}
export function withMiBoOption(args:string[],key:string,value:string){
  const index=args.indexOf("--"+key);
  if(index>=0)args[index+1]=value;else args.push("--"+key,value);
}
