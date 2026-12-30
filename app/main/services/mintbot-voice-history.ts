import { voicePreview } from "./mibo-voice-summary";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { voiceArchiveFragmentLimit,voiceArchiveTextByteLimit,voiceRecord, type VoiceFragment, type VoiceRecord } from "../../shared/mibo-voice";
import { mintBotSteerInput } from "./mintbot-event-journal";
import type { AgentSession } from "./pi-sdk";

type Stored = VoiceRecord & { started:number; endedAt?:number; finalizedAt?:number; summary?:string; owner?:string; ingested?:[string,number][]; supplements?:[string,number][] };
type ClosedBounds = { owner?:string; first:number; last:number };
type SeedFile = { filename:string; position:number; key:string; bounds?:ClosedBounds };
type SeedRow = VoiceFragment & { timestamp:number; callId:string; mirrored:boolean; canonicalRequestId?:string; ingestedAt?:number; archivedAfter?:number; supplementAt?:number; liveSuffix?:true };
const chronological=(a:SeedRow,b:SeedRow)=>a.timestamp-b.timestamp||a.end-b.end;

type Context = ReturnType<AgentSession["sessionManager"]["buildSessionProjection"]>["messages"];
function arrivalEntries(rows:unknown):[string,number][]|undefined {
  return Array.isArray(rows)?rows.filter((x):x is [string,number]=>Array.isArray(x)&&typeof x[0]==="string"&&Number.isSafeInteger(x[1])):undefined;
}
function scope(directory:string,generation:string) {
  // Host root is implicit; opaque generation identity never becomes a path segment.
  return path.join(directory,"voice-v2",Buffer.from(generation).toString("base64url"));
}
export function clearVoiceHistory(directory:string,generation:string) {
  rmSync(scope(directory,generation),{recursive:true,force:true});
}
export function voiceHistory(directory:string,generation:string) {
  const root=scope(directory,generation);
  // A process-local scan cache, not authoritative history. Media time determines
  // order; file identity only invalidates cached bounds on replacement.
  const seedBounds = new Map<string,{key:string; bounds?:ClosedBounds}>();
  function fileKey(file:string) {
    const info=statSync(file,{bigint:true,throwIfNoEntry:false});
    if(info?.isFile())return [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join("/");
  }
  function bounds(call:Stored):ClosedBounds|undefined {
    if(!call.completed||!call.fragments.length)return;
    const start=call.mediaStarted??call.started;
    let first=Infinity,last=-Infinity;
    for(const fragment of call.fragments){
      const timestamp=start+fragment.start;
      first=Math.min(first,timestamp);
      last=Math.max(last,timestamp);
    }
    return {owner:call.owner,first,last};
  }
  function read(file:string): Stored {
    const {started,endedAt,finalizedAt,summary,owner,ingested,supplements,...raw}=JSON.parse(readFileSync(file,"utf8"));
    const parsed=voiceRecord.parse(raw);
    if(parsed.generation!==generation||!Number.isFinite(started))throw new Error("Invalid voice history scope");
    return {...parsed,started,...(Number.isFinite(endedAt)&&endedAt>=started?{endedAt}:{}),...(Number.isSafeInteger(finalizedAt)?{finalizedAt}:{}),summary:typeof summary==="string"?summary:undefined,
      ...(typeof owner==="string"&&owner?{owner}:{}),
      ingested:arrivalEntries(ingested),supplements:arrivalEntries(supplements)};
  }
  function append(record: VoiceRecord, owner?:string) {
    if(record.generation!==generation)throw new Error("MiBo 对话已切换。");
    mkdirSync(root,{recursive:true,mode:0o700});
    const file=path.join(root,record.id+".json");
    const prior=existsSync(file)?read(file):undefined;
    if(prior&&owner!==undefined&&prior.owner!==owner)throw new Error("当前设备不拥有这场通话。");
    if(prior?.completed&&!record.fragments.some(fragment=>!prior.fragments.some(old=>old.id===fragment.id)))return false;
    const fragments=new Map<string,VoiceFragment>((prior?.fragments??[]).map(x=>[x.id,x]));
    const previousIds=new Set(fragments.keys());
    for (const fragment of record.fragments) if(!fragments.has(fragment.id))fragments.set(fragment.id,fragment);
    if(fragments.size>voiceArchiveFragmentLimit||[...fragments.values()].reduce((sum,fragment)=>sum+Buffer.byteLength(fragment.text),0)>voiceArchiveTextByteLimit)throw new Error("本次语音对话已达到记录上限。");
    const now=Date.now();
    // Arrival is server-owned. Preserve the first durable observation across cumulative
    // upload retries; migration keeps legacy placement instead of redating old fragments.
    const ingested=new Map(prior?.ingested);
    // A completed record's original batch (and every sealed supplement) is immutable.
    // Distinguish rapid successive writes even when Date.now() is the same.
    const supplements=new Map(prior?.supplements);
    let lastSeal=prior?.finalizedAt??prior?.endedAt??0;
    for(const at of supplements.values())lastSeal=Math.max(lastSeal,at);
    const supplementAt=prior?.completed?Math.max(now,lastSeal+1):undefined;
    for(const fragment of record.fragments)if(!ingested.has(fragment.id)&&!previousIds.has(fragment.id)){
      ingested.set(fragment.id,now);
      if(supplementAt!==undefined)supplements.set(fragment.id,supplementAt);
    }
    // An archive flush can race a newer inline handoff. Preserve its original binding.
    const handoffs=new Map(prior?.handoffs?.map(h=>[h.requestId,h]));
    for(const h of prior?.completed?[]:record.handoffs??[])if(!handoffs.has(h.requestId))handoffs.set(h.requestId,h);
    if(handoffs.size>voiceArchiveFragmentLimit||[...handoffs.values()].reduce((n,h)=>n+h.fragments.length,0)>voiceArchiveFragmentLimit)
      throw new Error("本次语音对话已达到记录上限。");
    const next:Stored={...record,...(prior?.completed?{completed:true,complete:prior.complete,summary:prior.summary,mediaEnded:prior.mediaEnded}:{}),...(handoffs.size?{handoffs:[...handoffs.values()]}:{}),
      diagnostics:record.diagnostics??prior?.diagnostics,owner:prior?.owner??owner,started:prior?.started??now,mediaStarted:prior?.completed?prior.mediaStarted:prior?.mediaStarted??record.mediaStarted,
      ...(prior?.completed?{endedAt:prior.endedAt}:record.completed?{endedAt:Math.max(prior?.mediaStarted??record.mediaStarted??prior?.started??now,Math.min(record.mediaEnded??now,now))}:{}),
      fragments:[...fragments.values()],ingested:[...ingested],supplements:[...supplements],
      finalizedAt:prior?.completed?prior.finalizedAt:record.completed?now:undefined};
    save(file,next);
    // Missing session.closed marks the transcript partial, not unusable. Summarize only saved speech.
    return !prior?.completed && next.completed && next.fragments.some(fragment=>fragment.text.trim());
  }
  function save(file:string,next:Stored){
    const temp=path.join(root,randomUUID()+".tmp");
    writeFileSync(temp,JSON.stringify(next),{mode:0o600});
    renameSync(temp,file);
    // A cache failure must not turn a successful transcript write into a failed save.
    try {
      const key=fileKey(file);
      if(key)seedBounds.set(path.basename(file),{key,bounds:bounds(next)});
    } catch {seedBounds.delete(path.basename(file));}
  }
  function completeSummary(id:string,summary:string){
    const file=path.join(root,id+".json");
    if(!existsSync(file))return false;
    const record=read(file);
    if(!record.completed||!record.fragments.length||record.summary||!summary.trim())return false;
    save(file,{...record,summary:summary.trim()});
    return true;
  }
  function filenames(){
    if(!existsSync(root))return [];
    return readdirSync(root).filter(x=>/^[\da-f-]{36}\.json$/u.test(x));
  }
  function records(){
    return filenames().flatMap(name=>{
      try{return [read(path.join(root,name))];}catch{return [];}
    });
  }
  function callRows(call:Stored,until:number,hasCanonical:(requestId:string)=>boolean,closedOnly:boolean):SeedRow[] {
    if(closedOnly&&!call.completed)return [];
    const mirrors=new Map(call.handoffs?.filter(h=>hasCanonical(h.requestId))
      .flatMap(h=>h.fragments.map(fragment=>[fragment,h.requestId] as const))??[]);
    const arrivals=new Map(call.ingested);
    const supplements=new Map(call.supplements);
    return call.fragments.flatMap(fragment=>{
      const timestamp=(call.mediaStarted??call.started)+fragment.start;
      return timestamp<=until?[{...fragment,timestamp,ingestedAt:arrivals.get(fragment.id),...(supplements.has(fragment.id)?{supplementAt:supplements.get(fragment.id)}:{}),callId:call.id,mirrored:mirrors.has(fragment.id),...(closedOnly?{canonicalRequestId:mirrors.get(fragment.id)}:{})}]:[];
    });
  }
  function rows(until:number,hasCanonical:(requestId:string)=>boolean=()=>false,closedOnly=false,calls=records()) {
    return calls.flatMap(call=>callRows(call,until,hasCanonical,closedOnly)).sort(chronological);
  }
  function* closedCalls(owner:string|undefined,until:number,oldest:()=>number) {
    const names=filenames(), present=new Set(names);
    for(const name of seedBounds.keys())if(!present.has(name))seedBounds.delete(name);
    const candidates:SeedFile[]=[];
    for(const [position,filename] of names.entries()){
      try{
        const key=fileKey(path.join(root,filename));
        if(!key)continue;
        const cached=seedBounds.get(filename);
        if(cached?.key===key){
          const b=cached.bounds;
          if(!b || owner&&owner!==b.owner || b.first>until)continue;
          candidates.push({filename,position,key,bounds:b});
        }else candidates.push({filename,position,key});
      }catch{/* unavailable archive */}
    }
    // Unknown legacy files must be inspected once. A cached file whose latest
    // possible row strictly precedes the cutoff cannot contribute. Keep ties so
    // the original end-time and traversal-order tiebreakers still apply.
    const upper=(file:SeedFile)=>Math.min(until,file.bounds?.last??Infinity);
    candidates.sort((a,b)=>upper(b)-upper(a));
    for(const file of candidates){
      if(upper(file)<oldest())break;
      let call:Stored;
      try{call=read(path.join(root,file.filename));}catch{continue;}
      const actual=bounds(call);
      seedBounds.set(file.filename,{key:file.key,bounds:actual});
      if(!actual || owner&&owner!==actual.owner || actual.first>until ||
        actual.last<oldest())continue;
      yield {call,file};
    }
  }
  function recentRowsFor(owner:string|undefined,until:number,hasCanonical:(requestId:string)=>boolean,limit:number) {
    if(limit<=0)return [];
    let latest:{row:SeedRow;position:number}[]=[];
    for(const {call,file} of closedCalls(owner,until,()=>latest.length===limit?latest[0]!.row.timestamp:-Infinity)){
      const added=callRows(call,until,hasCanonical,true).map(row=>({row,position:file.position}));
      if(added.length)latest=[...latest,...added].sort((a,b)=>chronological(a.row,b.row)||a.position-b.position).slice(-limit);
    }
    return latest.map(({row})=>row);
  }
  // The cutoff is supplied by the merged conversation, never by file or fragment count.
  function conversationRows(owner:string|undefined,until:number,hasCanonical:(requestId:string)=>boolean,
    covered:ReadonlySet<string>,windowStart:(rows:SeedRow[])=>number){
    const rows:SeedRow[]=[];
    let from=windowStart(rows);
    for(const {call,file} of closedCalls(owner,until,()=>from)){
      const added=callRows(call,until,hasCanonical,true).filter(row=>!covered.has(voiceRowKey(row)));
      if(!added.length)continue;
      rows.push(...added);
      if(file.bounds)from=windowStart(rows.sort(chronological));
    }
    return rows.sort(chronological);
  }
  function calls(owner?:string) {
    return records().filter(call=>(!owner||call.owner===owner)&&(call.fragments.length||(call.completed&&call.mediaStarted!==undefined))).map(call=>{
      const excerpts=(role:VoiceFragment["role"])=>voicePreview(call.fragments.filter(x=>x.role===role).sort((a,b)=>a.start-b.start||a.end-b.end).map(x=>x.text).join(""),48);
      return {id:call.id,started:call.mediaStarted??call.started,...(call.endedAt===undefined?{}:{endedAt:call.endedAt}),completed:call.completed,complete:call.complete??false,
        summary:call.summary??[excerpts("user"),excerpts("assistant")].filter(Boolean).join(" / "), generated:!!call.summary, count:call.fragments.length};
    }).sort((a,b)=>(b.endedAt??b.started)-(a.endedAt??a.started)).slice(0,100);
  }
  function call(id:string,owner?:string) {
    const file=path.join(root,id+".json");
    if(!existsSync(file))return;
    const {generation:_generation,handoffs:_handoffs,diagnostics:_diagnostics,supplements:_supplements,owner:storedOwner,...visible}=read(file);
    if(owner&&storedOwner!==owner)return;
    return {...visible,complete:visible.complete??false};
  }
  // A handoff records provenance, not an inferred intent. Use the same generation snapshot
  // for the exact request ID and its chronological voice context, even after a restart.
  function isHandoff(requestId:string,calls=records()){
    return calls.some(call=>call.handoffs?.some(h=>h.requestId===requestId));
  }
  function callHandoff(id:string,requestId:string){
    const file=path.join(root,id+".json");
    if(existsSync(file))return read(file).handoffs?.find(h=>h.requestId===requestId);
  }
  // boundCall is stamped by the host at input acceptance, never taken from a chat client hint.
  type BoundCall = {id:string;owner:string};
  function modelRows(until:number,hasCanonical:(id:string)=>boolean,owner?:string,liveRequest?:string,snapshot=records(),boundCall?:BoundCall) {
    const calls=snapshot.filter(call=>!owner||call.owner===owner);
    return calls.flatMap(call=>{
      const end=call.finalizedAt??call.endedAt;
      const ready=call.completed&&end!==undefined&&end<=until;
      const live = liveRequest && (call.handoffs?.some(h=>h.requestId===liveRequest) ||
        (!call.completed && boundCall?.id===call.id && boundCall.owner===call.owner));
      if(!ready&&!live)return [];
      return callRows(call,until,hasCanonical,false).filter(row=>row.ingestedAt===undefined||row.ingestedAt<=until)
        .map(row=>ready?{...row,archivedAfter:end,
          // Old archives already have durable first-arrival stamps. Treat fragments
          // received strictly after finalization as legacy supplements, without migrating files.
          supplementAt:row.supplementAt??(row.ingestedAt!==undefined&&row.ingestedAt>end?row.ingestedAt:undefined)}:{...row,liveSuffix:true as const})
        .filter(row=>voiceProjectionTime(row)<=until);
    }).sort(chronological);
  }
  function requestContext(requestId:string,until:number,hasCanonical:(id:string)=>boolean,owner?:string,boundCall?:BoundCall) {
    const calls=owner?records().filter(call=>call.owner===owner):records();
    return {fromCall:isHandoff(requestId,calls),
      get rows(){return rows(until,hasCanonical,false,calls);},
      forModel:()=>modelRows(until,hasCanonical,owner,requestId,calls,boundCall)};
  }
  function rowsFor(owner:string|undefined,until:number,hasCanonical:(requestId:string)=>boolean){
    return rows(until,hasCanonical,true,owner?records().filter(call=>call.owner===owner):undefined);
  }
  return {append,rows,rowsFor,recentRowsFor,conversationRows,calls,call,completeSummary,requestContext,modelRows,isHandoff,callHandoff};
}
type Row=ReturnType<ReturnType<typeof voiceHistory>["rows"]>[number] & {writtenReceipt?:true};
export function withVoiceReceipts(rows:Row[],published:{operation:string;callId:string;lineId:string;text:string;timestamp:number}[]):Row[]{
  if(!published.length)return rows;
  return [...rows,...published.map(p=>({id:"written/"+p.operation,callId:p.callId,role:"assistant" as const,mirrored:false,
    writtenReceipt:true as const,start:0,end:0,timestamp:p.timestamp,text:JSON.stringify(p.lineId==="pi/"+p.operation?{speaker:"assistant",channel:"text",purpose:"new-written-deliverable",excerpt:p.text}:{speaker:"assistant",channel:"voice",purpose:"publish-spoken-quote",sourceLine:p.lineId,excerpt:p.text})}))]
    .sort((a,b)=>a.timestamp-b.timestamp);
}
/** Preserve who spoke and on which channel; archived speech never becomes a fresh request or a tool receipt. */
export const voiceRowKey=(row:Row)=>row.callId+":"+row.id;
export const voiceProjectionTime=(row:Row)=>Math.max(row.timestamp,row.ingestedAt??row.timestamp,row.archivedAfter??row.timestamp,row.supplementAt??row.timestamp);
function crossesBoundary(sorted:number[],first:number,last:number){
  let left=0,right=sorted.length;
  while(left<right){const mid=(left+right)>>>1;if(sorted[mid]!<=first)left=mid+1;else right=mid;}
  return left<sorted.length&&sorted[left]!<=last;
}
export function mergeVoiceChronology(messages:Context, rows:readonly Row[], before?:number, stable=false):Context {
  if(!rows.length)return messages;
  const pieces: Array<{role:Row["role"]; callId:string; timestamp:number; spokenAt?:number; continuedThrough?:number; end:number; text:string;writtenReceipt?:true; seal?:number}>=[];
  // Original timestamps are for speaker chronology and crossing a typed interruption;
  // durable archive timestamps alone decide when each block enters the model prefix.
  const typedTimes=(stable?messages.filter(m=>m.role==="user"||m.role==="custom"&&m.customType===mintBotSteerInput):messages).map(m=>m.timestamp);
  if(stable)for(const row of rows)if(row.writtenReceipt||row.mirrored)typedTimes.push(row.timestamp);
  typedTimes.sort((a,b)=>a-b);
  const position=(row:Row)=>stable?voiceProjectionTime(row):row.timestamp;
  const scoped=stable?rows.filter(row=>row.liveSuffix&&!row.mirrored):[];
  const liveAt=scoped.length?messages.map(msg=>msg.role==="user").lastIndexOf(true):-1;
  const sorted=stable?rows.filter(row=>!row.liveSuffix).sort((a,b)=>position(a)-position(b)||a.timestamp-b.timestamp):rows;
  for(const row of sorted) {
    if(row.mirrored) continue;
    const previous=pieces.at(-1);
    const seal=row.supplementAt??row.archivedAfter;
    const canMerge=!stable||(seal!==undefined&&previous?.seal===seal&&previous.timestamp===position(row));
    if(canMerge&&!row.writtenReceipt&&!previous?.writtenReceipt&&previous?.role===row.role && previous.callId===row.callId && row.timestamp-(previous.spokenAt??previous.timestamp)<=15_000 &&
      !crossesBoundary(typedTimes,previous.spokenAt??previous.timestamp,row.timestamp) &&
      row.start<=previous.end+1250 && previous.text.length+row.text.length<=4000) {
      previous.text+=row.text;previous.end=Math.max(previous.end,row.end);
      if(stable)previous.continuedThrough=row.timestamp;
    } else pieces.push({role:row.role,callId:row.callId,timestamp:position(row),...(stable?{spokenAt:row.timestamp,seal}:{}),end:row.end,text:row.text,writtenReceipt:row.writtenReceipt});
  }
  const result:Context=[];
  let i=0;
  function emitBefore(timestamp:number) {
    while(i<pieces.length&&pieces[i].timestamp<timestamp) {
      const p=pieces[i++];
      result.push({role:"custom",customType:"mibo-live-transcript",display:false,timestamp:p.timestamp,
        content:JSON.stringify({kind:p.writtenReceipt?"call_publication_history":"call_transcript_history",role:p.role,...(p.spokenAt===undefined?{}:{originalAt:p.spokenAt}),...(p.continuedThrough===undefined?{}:{originalThrough:p.continuedThrough}),text:p.text})});
    }
  }
  for(let index=0;index<messages.length;index++) {
    const msg=messages[index];
    // Stable model projection only introduces sideband at new input boundaries;
    // later archival data cannot wedge itself inside a finished assistant/tool exchange.
    if(!stable||msg.role==="user")emitBefore(msg.timestamp);
    if(stable&&index===liveAt)for(const row of scoped)result.push({role:"custom",customType:"mibo-live-transcript",display:false,timestamp:msg.timestamp,
      content:JSON.stringify({kind:"call_transcript_history",role:row.role,originalAt:row.timestamp,text:row.text})});
    result.push(msg);
    if(msg.role!=="assistant"||!msg.content.some(part=>part.type==="toolCall"))continue;
    // Pi maps custom transcript messages to user turns. Inserting one inside a tool
    // exchange makes its provider synthesize missing results, then replay the real
    // results as orphans. Keep all genuine results together, including parallel calls.
    // Native system changes are transparent to Pi's tool accounting; leave them untouched.
    let last=index, through=msg.timestamp;
    for(let j=index+1;j<messages.length;j++) {
      const next=messages[j];
      if(next.role==="system")continue;
      if(next.role!=="toolResult")break;
      last=j;through=Math.max(through,next.timestamp);
    }
    if(last>index) {
      for(let j=index+1;j<=last;j++)result.push(messages[j]);
      index=last;
      if(!stable)emitBefore(through);
    }
  }
  if(before!==undefined)emitBefore(before);
  return result;
}

export function coveredVoiceRows(branch:ReturnType<AgentSession["sessionManager"]["getBranch"]>){
  return new Set(branch.flatMap(entry=>{
      if(entry.type==="custom" && entry.customType==="mibo-voice-coverage" && Array.isArray(entry.data))return entry.data.filter((v):v is string=>typeof v==="string");
      if(entry.type!=="compaction" || !entry.details || typeof entry.details!=="object")return [];
      const refs=(entry.details as {miboVoiceCoverage?:unknown}).miboVoiceCoverage;
      return Array.isArray(refs)?refs.filter((id):id is string=>typeof id==="string"):[];
    }));
}
