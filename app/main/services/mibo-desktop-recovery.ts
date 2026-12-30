import { miBoClientTls } from "./mibo-client-tls";
import WebSocket from "ws";
import {miBoBundleInstanceHeader,miBoUpdateEventsPath,miBoUpdateDeviceHeader,miBoHostUpdateEvent,type MiBoHostUpdateEvents,type MiBoHostUpdateEvent} from "../../shared/mibo-host-update";
import type {MiBoConnection} from "../../shared/mibo-runtime";
import {loopback,parseMiBoAddress} from "./mibo-link";

function recoveryAddress(host:MiBoConnection, capability:MiBoHostUpdateEvents, localListener:boolean) {
  const address=new URL(miBoUpdateEventsPath,parseMiBoAddress(host.url));
  // The only separate listener we may dial is local. A remote proxy uses the
  // same origin and TLS trust already established by the authenticated status.
  if(capability.port!==undefined){
    if(!localListener||!loopback(address.hostname))return;
    address.port=String(capability.port);
  }
  address.protocol=address.protocol==="https:"?"wss:":"ws:";
  return address;
}

export function watchDesktopMiBoRecovery(host:MiBoConnection,capability:MiBoHostUpdateEvents,
  valid:()=>boolean, onFrame:(frame:MiBoHostUpdateEvent)=>void,onUnavailable:()=>void,
  options?:{localListener?:boolean;activeUpdate?:()=>boolean;timeoutMs?:number}){
  const endpoint=recoveryAddress(host,capability,options?.localListener===true);
  let stopped=false, active:WebSocket|undefined, retry:ReturnType<typeof setTimeout>|undefined;
  let attempt=0, greeting:ReturnType<typeof setTimeout>|undefined;
  let heartbeat:ReturnType<typeof setInterval>|undefined,pongDeadline:ReturnType<typeof setTimeout>|undefined;
  function stopHeartbeat(){clearInterval(heartbeat);clearTimeout(pongDeadline);}
  let budget:ReturnType<typeof setTimeout>|undefined;
  function armBudget(){
    if(budget)return;
    budget=setTimeout(()=>{close();onUnavailable();},options?.timeoutMs??90_000);
    budget.unref?.();
  }
  armBudget();
  function close(){
    stopped=true;
    clearTimeout(budget);
    clearTimeout(retry);
    clearTimeout(greeting);stopHeartbeat();
    active?.terminate();active=undefined;
  }
  function schedule(){
    if(stopped||!valid())return close();
    clearTimeout(retry);
    retry=setTimeout(open,Math.min(1250*2**attempt++,8_000));retry.unref?.();
  }
  function open(){
    if(stopped||!endpoint||!valid())return close();
    const ws=active=new WebSocket(endpoint,{
      ...miBoClientTls(host.certificate),followRedirects:false,handshakeTimeout:4_000,maxPayload:12_000,perMessageDeflate:false,
      headers:{authorization:"Bearer "+host.credential,[miBoUpdateDeviceHeader]:host.deviceCredential,[miBoBundleInstanceHeader]:host.instanceId},
    });
    let epoch:string|undefined,sequence=-1;
    function validSocket(){return !stopped&&valid()&&active===ws;}
    ws.on("open",()=>{
      if(!validSocket())return ws.terminate();
      greeting=setTimeout(()=>ws.terminate(),4_000);greeting.unref?.();
      heartbeat=setInterval(()=>{
        if(!validSocket())return ws.terminate();
        clearTimeout(pongDeadline);
        pongDeadline=setTimeout(()=>ws.terminate(),8_000);pongDeadline.unref?.();
        ws.ping();
      },20_000);heartbeat.unref?.();
    });
    ws.on("pong",()=>clearTimeout(pongDeadline));
    ws.on("message",bytes=>{
      if(!validSocket())return ws.terminate();
      try{
        const parsed=miBoHostUpdateEvent.parse(JSON.parse(bytes.toString()));
        if(parsed.state.instanceId!==host.instanceId || (epoch&&parsed.epoch!==epoch))return ws.close(1008);
        if(parsed.sequence<=sequence)return;
        clearTimeout(greeting);epoch=parsed.epoch;sequence=parsed.sequence;attempt=0;
        onFrame(parsed);
        // A connected observer may outlive the reconnect window only during an
        // actual accepted update. Transport loss re-arms the bounded retry budget.
        if(!stopped && options?.activeUpdate?.()){clearTimeout(budget);budget=undefined;}
        else if(!stopped)armBudget();
      }catch{ws.close(1003);}
    });
    // An old host, an unconfigured proxy, or a revoked pair is not a transient
    // readiness event. Leave the pre-existing reconnect path in control.
    ws.on("unexpected-response",(_request,response)=>{
      const code=response.statusCode??500;
      response.destroy();
      if(code<500&&code!==408&&code!==429){
        if(validSocket()){close();onUnavailable();}
      }else ws.terminate();
    });
    ws.on("error",()=>{if(validSocket())ws.terminate();});
    ws.on("close",()=>{
      if(active!==ws)return;
      active=undefined;clearTimeout(greeting);stopHeartbeat();
      if(!stopped&&valid()){armBudget();onUnavailable();}
      schedule();
    });
  }
  if(endpoint)open();else queueMicrotask(()=>{if(!stopped){close();onUnavailable();}});
  return close;
}

// Migration is complete only after the original pairing sees a live, ready guard.
export function witnessDesktopMiBoGuard(host:MiBoConnection,capability:MiBoHostUpdateEvents,
  workerVersion:string,guardVersion:string,valid:()=>boolean,timeoutMs=10_000):Promise<boolean>{
  return new Promise(resolve=>{
    let stop=()=>{},done=false;
    const finish=(ok:boolean)=>{
      if(done)return;
      done=true;clearTimeout(deadline);stop();resolve(ok);
    };
    const deadline=setTimeout(()=>finish(false),timeoutMs);
    stop=watchDesktopMiBoRecovery(host,capability,valid,frame=>{
      if(frame.workerReady && frame.guardVersion===guardVersion && frame.state.current===workerVersion &&
        (!frame.state.guardVersion || frame.state.guardVersion===guardVersion) &&
        (frame.state.phase==="idle" || frame.state.phase==="succeeded") && valid())finish(true);
    },()=>{}, {timeoutMs});
  });
}
