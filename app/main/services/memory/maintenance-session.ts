import {miBoMaintenanceRequestsPerDay as dailyCallBudget} from "../../../shared/memory";
import {randomUUID} from "node:crypto";
import {z} from "zod";
import type {MintBotModelRef} from "../../../shared/mintbot";
import {growthSource} from "../mibo-growth";
import {hashText} from "./codec";
import {DOCUMENT_SEED} from "./document-store";

export const queuedRound = z.object({
  sessionId: z.string().min(1),
  sessionFile: z.string().min(1),
  entryId: z.string().min(1),
  messageEntryIds: z.array(z.string()).min(2),
  projectPath: z.string().min(1),
  projectId: z.string().optional(),
  hash: z.string().length(64),
  queuedAt: z.number().finite(),
  retryAt: z.number().finite().optional(),
  memoryScope: z.literal("bot").optional(),
  growth:growthSource.optional(),
  // A later opt-in cannot widen a queued exchange. Legacy rounds are facts-only.
  maintenanceScope:z.enum(["memory","portrait","both"]).optional(),
  mintBotMemoryHash: z.string().length(64).optional(),
  requestId:z.string().optional(),
});
export type QueuedRound=z.infer<typeof queuedRound>;

// A compact, persistent conversation for the maintainer. Its own notes and
// pointers are not user dialogue and are never indexed as a source of memory.
export const maintenanceSession=z.object({
  id:z.uuid(),
  generation:z.string(),
  memoryHash:z.string(),
  globalHash:z.string(),
  // An editable paragraph is identified by its exact contents. Unrecognized
  // text, including hand edits, cannot be replaced by background work.
  owned:z.array(z.string().length(64)),
  checkpoint:z.string().max(1200).optional(),
  sources:z.array(queuedRound),
  through:z.string().optional(),
  lastDay:z.string().optional(),
  lastAttempt:z.number().optional(),
  completedAt:z.number().optional(),
  status:z.enum(["running","interrupted","failed","updated","unchanged"]).optional(),
  callDay:z.string().optional(),
  calls:z.number().int().nonnegative().default(0),
  attempts:z.number().int().nonnegative().default(0),
  retryAt:z.number().optional(),
});
export type MaintenanceSession=z.infer<typeof maintenanceSession>;

export type MaintenanceGrants={memory:boolean;portrait:boolean};
export function maintenanceGrants(host:MaintenanceHost|undefined,turn?:QueuedRound):MaintenanceGrants {
  const grants=host?.grants?.()??{memory:true,portrait:false};
  const scope=turn ? turn.maintenanceScope??"memory" : "both";
  return {memory:grants.memory&&scope!=="portrait",portrait:grants.portrait&&scope!=="memory"};
}

export interface MaintenanceHost {
  grants?:()=>MaintenanceGrants;
  file:string;
  active:()=>boolean;
  model:()=>MintBotModelRef|undefined;
  /** Resolve published metadata only for a verified source from this generation. */
  context?:(requestId:string)=>unknown;
}

export {dailyCallBudget};

export function localDay(time:number){
  const d=new Date(time);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
}

function windowAt(now:number,offset:number){
  const d=new Date(now);
  d.setDate(d.getDate()+offset);
  return d.setHours(4,0,0,0);
}

/** Local calendar boundaries survive DST. A missed week yields one catch-up. */
export function nextMaintenanceAt(session:MaintenanceSession|undefined,now:number,queuedAt?:number){
  const today=localDay(now);
  if(session?.lastDay && session.lastDay>=today)return windowAt(now,1);
  if(session?.callDay===today&&session.calls>=dailyCallBudget)return windowAt(now,1);
  const last=session?.lastAttempt;
  if(session&&last!==undefined&&localDay(last)===today&&session.attempts>=3)return windowAt(now,1);
  const catchUp=(queuedAt===undefined||localDay(queuedAt)<today)&&(
    (!!session?.lastDay&&session.lastDay<localDay(windowAt(now,-1)))||
    (last!==undefined&&localDay(last)<today&&session?.status!=="updated"&&session?.status!=="unchanged")||
    (!session&&queuedAt!==undefined&&localDay(queuedAt)<today));
  return Math.max(catchUp?now:windowAt(now,0),session?.retryAt??0);
}

export const blockId=(s:string)=>hashText(s.trim().replace(/\r\n/g,"\n"));
export const memoryBlocks=(text:string)=>text.split(/\r?\n\s*\r?\n/u).map(row=>row.trim()).filter(Boolean);
export function unchangedOwned(owned:string[],body:string){
  const present=new Set(memoryBlocks(body).map(blockId));
  return owned.filter(id=>present.has(id));
}

export function resumeMaintenance(prior:MaintenanceSession|undefined,file:string,bot:string|null,global:string|null){
  const generation=hashText(file);
  const memoryHash=hashText(bot??DOCUMENT_SEED),globalHash=hashText(global??DOCUMENT_SEED);
  const session:MaintenanceSession=prior?{...prior}:{id:randomUUID(),generation,memoryHash,globalHash,owned:[],sources:[],attempts:0,calls:0};
  if(session.generation!==generation||session.memoryHash!==memoryHash||session.globalHash!==globalHash){
    session.checkpoint=undefined;
    session.sources=[];
    session.through=undefined;
    if(session.memoryHash!==memoryHash)session.owned=unchangedOwned(session.owned,bot??DOCUMENT_SEED);
  }
  return {...session,generation,memoryHash,globalHash};
}

export function beginMaintenance(session:MaintenanceSession,now:number):MaintenanceSession{
  const sameDay=session.lastAttempt!==undefined&&localDay(session.lastAttempt)===localDay(now);
  return {...session,status:"running",lastAttempt:now,attempts:sameDay?session.attempts+1:1,
    // Persist a bounded retry delay before contacting the provider, including
    // for a process exit between the provider response and the final commit.
    retryAt:now+60*60*1000};
}
