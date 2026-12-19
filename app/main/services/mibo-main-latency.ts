import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";
import { createHash } from "node:crypto";
import type { AgentSession } from "./pi-sdk";

type Fields = Record<string, number | boolean>;
type Write = (id:string, stage:string, fields?:Fields)=>void;
const httpScope = new AsyncLocalStorage<{dispatch:(request:object)=>void}>();
const requests = new WeakMap<object,(stage:string)=>void>();
let listening=false;
function observeTransport(){
  if(listening)return;
  listening=true;
  channel("undici:request:create").subscribe(value=>{
    const req=(value as {request?:object}).request;
    if(req)httpScope.getStore()?.dispatch(req);
  });
  for(const [name,stage] of [["undici:client:sendHeaders","http_send_headers"],["undici:request:headers","http_headers_received"],["undici:request:error","http_failed"]] as const){
    channel(name).subscribe(value=>{
      const req=(value as {request?:object}).request;
      if(req)requests.get(req)?.(stage);
    });
  }
}
// Opt-in host log; never record message content, URLs, raw errors, headers or credentials.
export function latencyWriter(enabled=process.env.MIBO_TRACE_LATENCY==="1"):Write|undefined{
  if(!enabled)return;
  const recent=new Map<string,{start:number; voiceReturned:boolean}>();
  return (id,stage,fields)=>{
    try {
      const monoMs=Math.round(performance.now());
      let entry=recent.get(id);
      if(!entry){
        if(recent.size>=256)recent.delete(recent.keys().next().value!);
        recent.set(id,entry={start:monoMs,voiceReturned:false});
      }
      if(stage==="voice_final_return_prepared"){
        if(entry.voiceReturned)return;
        entry.voiceReturned=true;
      }
      console.info("[mibo-latency]",JSON.stringify({turn:createHash("sha256").update(id).digest("hex").slice(0,20),
      stage,at:Date.now(),monoMs,elapsedMs:monoMs-entry.start,...fields}));}catch{/* diagnostics must not fail a turn */}
  };
}
export function attachMainLatency(session:AgentSession,owner:()=>string,write:Write|undefined){
  if(!write)return ()=>{};
  observeTransport();
  const agent=session.agent,original=agent.streamFunction;
  if(typeof original!=="function")return ()=>{};
  let attempt=0,firstText=false,firstSemantic=false,active=true,turn=owner();
  const wrapped:typeof original=function(model,ctx,options){
    const n=++attempt,id=turn=owner();firstText=false;firstSemantic=false;
    const emit=(stage:string,extra?:Fields)=>{if(active)write(id,stage,{attempt:n,...extra});};
    emit("provider_adapter_start",{messages:ctx.messages.length});
    let http=0;
    let providerOrigin="";
    try{providerOrigin=new URL(model.baseUrl).origin;}catch{/* adapters need not use HTTP */}

    return httpScope.run({dispatch(req){
      if(!providerOrigin || String((req as {origin?:string}).origin)!==providerOrigin)return;
      const index=++http;
      requests.set(req,stage=>emit(stage,{http:index}));
      emit("http_request_created",{http:index});
    }},()=>original.call(agent,model,ctx,{...options,
      onPayload:async(value,m)=>{const result=await options?.onPayload?.(value,m);emit("payload_ready");return result;},
      onResponse:async(response,m)=>{emit("provider_response_headers",{status:response.status});await options?.onResponse?.(response,m);}
    }));
  };
  const originalTransform=agent.transformContext;
  const transform:NonNullable<typeof originalTransform>=async(messages,signal)=>{
    const id=owner(),next=attempt+1;
    write(id,"context_transform_start",{attempt:next,messages:messages.length});
    const result=originalTransform?await originalTransform.call(agent,messages,signal):messages;
    write(id,"context_transform_end",{attempt:next,messages:result.length});
    return result;
  };
  if(originalTransform)agent.transformContext=transform;
  agent.streamFunction=wrapped;
  const toolIds=new Map<string,number>();
  let sequence=0;
  const off=session.subscribe(e=>{
    if(!attempt||("parentToolCallId" in e && e.parentToolCallId))return;
    if(e.type==="tool_execution_start"||e.type==="tool_execution_end"){
      if(e.type==="tool_execution_start")toolIds.set(e.toolCallId,++sequence);
      const tool=toolIds.get(e.toolCallId);
      write(turn,e.type,{attempt,...(tool?{tool}:{}),...(e.type==="tool_execution_end"?{failed:e.isError}:{})});
      if(e.type==="tool_execution_end")toolIds.delete(e.toolCallId);
    }else if(e.type==="message_update"){
      const d=e.assistantMessageEvent;
      if((d.type==="text_delta"||d.type==="thinking_delta"||d.type==="toolcall_delta")&&d.delta.trim()){
        if(!firstSemantic){firstSemantic=true;write(turn,"first_content_delta",{attempt});}
        if(!firstText&&d.type==="text_delta"){firstText=true;write(turn,"first_text_delta",{attempt});}
      }
    }else if(e.type==="message_end"&&e.message.role==="assistant"){
      const m=e.message,u=m.usage;
      const fields:Fields={attempt};
      if(u&&u.totalTokens>0&&m.stopReason!=="error"&&m.stopReason!=="aborted")
        for(const k of ["input","output","cacheRead","cacheWrite","totalTokens"] as const)
          if(Number.isFinite(u[k]))fields[k]=u[k];
      write(turn,m.stopReason==="error"?"model_failed":m.stopReason==="aborted"?"model_cancelled":"model_stream_complete",fields);
    }
  });
  return ()=>{active=false;off();if(agent.streamFunction===wrapped)agent.streamFunction=original;if(agent.transformContext===transform)agent.transformContext=originalTransform;};
}
