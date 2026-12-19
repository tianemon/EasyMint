import { lstatSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicWrite, readText } from "./native-config-storage";

const checkpoint=z.object({
  id:z.uuid(),generation:z.uuid(),through:z.number().int().nonnegative(),at:z.number().finite(),
  pending:z.boolean(),
}).strict();
export type MiBoPersonalizationReset=z.infer<typeof checkpoint>;
const destination=(base:string)=>path.join(base,"personalization-reset.json");

export function readMiBoPersonalizationReset(base:string):MiBoPersonalizationReset|undefined{
  const file=destination(base);
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if(!stat)return;
  if(!stat.isFile()||stat.nlink!==1)throw new Error("无法核对 MiBo 个性化重置记录。");
  const raw=readText(file);
  return raw===null?undefined:checkpoint.parse(JSON.parse(raw));
}
export function beginMiBoPersonalizationReset(base:string,generation:string,through:number){
  const prior=readMiBoPersonalizationReset(base);
  const reset=checkpoint.parse({id:randomUUID(),generation,through,
    at:Math.max(Date.now(),prior?.at??0),pending:true});
  atomicWrite(destination(base),JSON.stringify(reset));
  return reset;
}
export function finishMiBoPersonalizationReset(base:string,reset:MiBoPersonalizationReset){
  if(readMiBoPersonalizationReset(base)?.id!==reset.id)throw new Error("MiBo 个性化重置已变化。");
  atomicWrite(destination(base),JSON.stringify({...reset,pending:false}));
}

export function personalizationAllowsInput(reset:MiBoPersonalizationReset|undefined,generation:string,row?:number) {
  return !reset || (!reset.pending&&(generation!==reset.generation||(row!==undefined&&row>reset.through)));
}
