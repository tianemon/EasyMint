import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { voiceArchiveFragmentLimit,voiceArchiveTextByteLimit,voiceRecord, type VoiceFragment, type VoiceRecord } from "../../shared/mibo-voice";
import type { AgentSession } from "./pi-sdk";

type Stored = VoiceRecord & { started:number; endedAt?:number; summary?:string; owner?:string };
type Context = ReturnType<AgentSession["sessionManager"]["buildSessionProjection"]>["messages"];
function scope(directory:string,generation:string) {
  // Host root is implicit; opaque generation identity never becomes a path segment.
  return path.join(directory,"voice-v2",Buffer.from(generation).toString("base64url"));
}
export function clearVoiceHistory(directory:string,generation:string) {
  rmSync(scope(directory,generation),{recursive:true,force:true});
}
export function voiceHistory(directory:string,generation:string) {
  const root=scope(directory,generation);
  function read(file:string): Stored {
    const {started,endedAt,summary,owner,...raw}=JSON.parse(readFileSync(file,"utf8"));
    const parsed=voiceRecord.parse(raw);
    if(parsed.generation!==generation||!Number.isFinite(started))throw new Error("Invalid voice history scope");
    return {...parsed,started,...(Number.isFinite(endedAt)&&endedAt>=started?{endedAt}:{}),summary:typeof summary==="string"?summary:undefined,
      ...(typeof owner==="string"&&owner?{owner}:{})};
  }
  function append(record: VoiceRecord, owner?:string) {
    if(record.generation!==generation)throw new Error("MiBo 对话已切换。");
    mkdirSync(root,{recursive:true,mode:0o700});
    const file=path.join(root,record.id+".json");
    const prior=existsSync(file)?read(file):undefined;
    if(prior&&owner!==undefined&&prior.owner!==owner)throw new Error("当前设备不拥有这场通话。");
    if(prior?.completed)return false;
    const fragments=new Map<string,VoiceFragment>((prior?.fragments??[]).map(x=>[x.id,x]));
    for (const fragment of record.fragments) if(!fragments.has(fragment.id))fragments.set(fragment.id,fragment);
    if(fragments.size>voiceArchiveFragmentLimit||[...fragments.values()].reduce((sum,fragment)=>sum+Buffer.byteLength(fragment.text),0)>voiceArchiveTextByteLimit)throw new Error("本次语音对话已达到记录上限。");
    const now=Date.now();
    const next:Stored={...record,owner:prior?.owner??owner,started:prior?.started??now,mediaStarted:prior?.mediaStarted??record.mediaStarted,
      ...(record.completed?{endedAt:Math.max(prior?.mediaStarted??record.mediaStarted??prior?.started??now,Math.min(record.mediaEnded??now,now))}:{}),
      fragments:[...fragments.values()]};
    save(file,next);
    // Missing session.closed marks the transcript partial, not unusable. Summarize only saved speech.
    return next.completed && next.fragments.some(fragment=>fragment.text.trim());
  }
  function save(file:string,next:Stored){
    const temp=path.join(root,randomUUID()+".tmp");
    writeFileSync(temp,JSON.stringify(next),{mode:0o600});
    renameSync(temp,file);
  }
  function completeSummary(id:string,summary:string){
    const file=path.join(root,id+".json");
    if(!existsSync(file))return false;
    const record=read(file);
    if(!record.completed||!record.fragments.length||record.summary||!summary.trim())return false;
    save(file,{...record,summary:summary.trim().slice(0,650)});
    return true;
  }
  function records(){
    if(!existsSync(root))return [];
    return readdirSync(root).filter(x=>/^[\da-f-]{36}\.json$/u.test(x)).flatMap(name=>{
      try{return [read(path.join(root,name))];}catch{return [];}
    });
  }
  function rows(until:number, hasCanonical:(requestId:string)=>boolean=()=>false, closedOnly=false, calls=records()) {
    return calls.flatMap(call=>{
      if(closedOnly&&!call.completed)return [];
      const mirrors=new Map(call.handoffs?.filter(h=>hasCanonical(h.requestId))
        .flatMap(h=>h.fragments.map(fragment=>[fragment,h.requestId] as const))??[]);
      return call.fragments.flatMap(fragment=>{
        const timestamp=(call.mediaStarted??call.started)+fragment.start;
        return timestamp<=until?[{...fragment,timestamp,callId:call.id,mirrored:mirrors.has(fragment.id),...(closedOnly?{canonicalRequestId:mirrors.get(fragment.id)}:{})}]:[];
      });
    }).sort((a,b)=>a.timestamp-b.timestamp||a.end-b.end);
  }
  function calls(owner?:string) {
    return records().filter(call=>(!owner||call.owner===owner)&&(call.fragments.length||(call.completed&&call.mediaStarted!==undefined))).map(call=>{
      const excerpts=(role:VoiceFragment["role"])=>call.fragments.filter(x=>x.role===role).sort((a,b)=>a.start-b.start||a.end-b.end).map(x=>x.text).join("").trim().slice(0,84);
      return {id:call.id,started:call.mediaStarted??call.started,...(call.endedAt===undefined?{}:{endedAt:call.endedAt}),completed:call.completed,complete:call.complete??false,
        summary:call.summary??[excerpts("user"),excerpts("assistant")].filter(Boolean).join(" / "), generated:!!call.summary, count:call.fragments.length};
    }).sort((a,b)=>(b.endedAt??b.started)-(a.endedAt??a.started)).slice(0,100);
  }
  function call(id:string,owner?:string) {
    const file=path.join(root,id+".json");
    if(!existsSync(file))return;
    const {generation:_generation,handoffs:_handoffs,diagnostics:_diagnostics,owner:storedOwner,...visible}=read(file);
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
  function requestContext(requestId:string,until:number,hasCanonical:(id:string)=>boolean,owner?:string) {
    const calls=owner?records().filter(call=>call.owner===owner):records();
    return {fromCall:isHandoff(requestId,calls),
      rows:rows(until,hasCanonical,false,calls)};
  }
  function rowsFor(owner:string|undefined,until:number,hasCanonical:(requestId:string)=>boolean){
    return rows(until,hasCanonical,true,owner?records().filter(call=>call.owner===owner):undefined);
  }
  return {append,rows,rowsFor,calls,call,completeSummary,requestContext,isHandoff,callHandoff};
}
type Row=ReturnType<ReturnType<typeof voiceHistory>["rows"]>[number] & {writtenReceipt?:true};
export function withVoiceReceipts(rows:Row[],published:{operation:string;callId:string;lineId:string;text:string;timestamp:number}[]):Row[]{
  if(!published.length)return rows;
  return [...rows,...published.map(p=>({id:"written/"+p.operation,callId:p.callId,role:"assistant" as const,mirrored:false,
    writtenReceipt:true as const,start:0,end:0,timestamp:p.timestamp,text:JSON.stringify(p.lineId==="pi/"+p.operation?{speaker:"assistant",channel:"text",purpose:"new-written-deliverable",excerpt:p.text.slice(0,160)}:{speaker:"assistant",channel:"voice",purpose:"publish-spoken-quote",sourceLine:p.lineId,excerpt:p.text.slice(0,160)})}))]
    .sort((a,b)=>a.timestamp-b.timestamp);
}
/** Preserve who spoke and on which channel; archived speech never becomes a fresh request or a tool receipt. */
export const voiceRowKey=(row:Row)=>row.callId+":"+row.id;
export function mergeVoiceChronology(messages:Context, rows:readonly Row[], before?:number):Context {
  if(!rows.length)return messages;
  const pieces: Array<{role:Row["role"]; callId:string; timestamp:number; end:number; text:string;writtenReceipt?:true}>=[];
  const typedTimes=messages.map(m=>m.timestamp);
  for(const row of rows) {
    if(row.mirrored) continue;
    const previous=pieces.at(-1);
    if(!row.writtenReceipt&&!previous?.writtenReceipt&&previous?.role===row.role && previous.callId===row.callId && row.timestamp-previous.timestamp<=15_000 &&
      !typedTimes.some(time=>time>previous.timestamp&&time<=row.timestamp) &&
      row.start<=previous.end+1250 && previous.text.length+row.text.length<=4000) {
      previous.text+=row.text;previous.end=Math.max(previous.end,row.end);
    } else pieces.push({role:row.role,callId:row.callId,timestamp:row.timestamp,end:row.end,text:row.text,writtenReceipt:row.writtenReceipt});
  }
  const result:Context=[];
  let i=0;
  function emitBefore(timestamp:number) {
    while(i<pieces.length&&pieces[i].timestamp<timestamp) {
      const p=pieces[i++];
      result.push({role:"custom",customType:"mibo-live-transcript",display:false,timestamp:p.timestamp,
        content:JSON.stringify({kind:p.writtenReceipt?"call_publication_history":"call_transcript_history",role:p.role,text:p.text})});
    }
  }
  for(let index=0;index<messages.length;index++) {
    const msg=messages[index];
    emitBefore(msg.timestamp);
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
      emitBefore(through);
    }
  }
  if(before!==undefined)emitBefore(before);
  return result;
}
