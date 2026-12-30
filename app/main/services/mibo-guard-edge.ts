import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { Agent, createServer, request } from "node:https";
import { Agent as HttpAgent,createServer as createHttpServer,request as requestHttp,type IncomingHttpHeaders,type IncomingMessage,type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { connect } from "node:tls";
import { miBoUpdateEventsPath,miBoHostRecoveryStatusPath,miBoHostRecoveryRestartPath } from "../../shared/mibo-host-update";

const hopHeaders=new Set(["connection","keep-alive","proxy-authenticate","proxy-authorization","proxy-connection","te","trailer","transfer-encoding","upgrade"]);
function forwarded(headers:IncomingHttpHeaders,upgrade=false):IncomingHttpHeaders{
  const nominated=new Set(headers.connection?.toLowerCase().split(",").map(v=>v.trim()));
  return Object.fromEntries(Object.entries(headers).filter(([name])=>
    (upgrade&&(name==="connection"||name==="upgrade"))||(!hopHeaders.has(name)&&!nominated.has(name))));
}
function reply(socket:Duplex,code:"502 Bad Gateway"|"503 Service Unavailable"){
  socket.end("HTTP/1.1 "+code+"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
}

/** Keep the established TLS entry point alive while the worker is replaced. No plaintext hops,
 * new remote listen ports, reusable proxy flags or forwarded auth are necessary. */
export async function listenMiBoGuardEdge(host:string,port:number,certFile?:string,keyFile?:string,options?:{
  separateGuard:boolean;updatesOnly?:boolean;
  localBridge?: { host:string; certificate:string; accept:(req:IncomingMessage,upgrade:boolean)=>boolean };
}){
  const tls=certFile&&keyFile?{cert:readFileSync(certFile),key:readFileSync(keyFile)}:undefined;
  const bridge=options?.localBridge;
  if(bridge && (!tls || host!=="127.0.0.1"))throw Error("Remote bridge requires loopback TLS");
  const fingerprint=tls&&new X509Certificate(bridge?.certificate ?? tls.cert).fingerprint256;
  type Target={port:number;agent:Agent|HttpAgent;active:Set<()=>void>};
  let upstream:Target|undefined,guard:Target|undefined;
  const route=(req:IncomingMessage)=>options?.separateGuard && ["/host-update/status","/host-update/bundle",miBoUpdateEventsPath,miBoHostRecoveryStatusPath,miBoHostRecoveryRestartPath].includes(req.url??"")
    ?guard:options?.updatesOnly?undefined:upstream;
  const handler=(req:IncomingMessage,res:ServerResponse)=>{
    if(bridge && !bridge.accept(req,false)){res.writeHead(403);res.end();return;}
    const target=route(req);
    if(!target&&!options?.separateGuard){res.writeHead(503).end();return;}
    if(!target){res.writeHead(503,{"content-type":"application/json","cache-control":"no-store"}).end(JSON.stringify({error:"MiBo 暂时不可用"}));return;}
    const proxy=toWorker(req,target);
    const abort=()=>{proxy.destroy();res.destroy();};
    target.active.add(abort);
    res.once("close",()=>{target.active.delete(abort);if(!res.writableFinished)proxy.destroy();});
    req.once("error",()=>proxy.destroy());
    proxy.once("error",()=>{if(res.headersSent)res.destroy();else res.writeHead(502).end();});
    proxy.once("response",source=>{
      res.writeHead(source.statusCode??502,forwarded(source.headers));
      source.once("error",()=>res.destroy());
      source.pipe(res);
    });
    req.pipe(proxy);
  };
  const edge=tls?createServer({...tls,minVersion:"TLSv1.3"},handler):createHttpServer(handler);
  function toWorker(req:IncomingMessage,target:Target,upgrade=false){
    return (tls?request:requestHttp)({host:"127.0.0.1",port:target.port,path:req.url,method:req.method,headers:forwarded(req.headers,upgrade),agent:target.agent});
  }
  edge.on("upgrade",(req,socket,head)=>{
    if(!options?.separateGuard&&req.url===miBoUpdateEventsPath)return; // The authenticated guard handler owns this one route.
    if(bridge && !bridge.accept(req,true)){socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");return;}
    const target=route(req);
    if(!target){reply(socket,"503 Service Unavailable");return;}
    const proxy=toWorker(req,target,true);
    let worker:Duplex|undefined;
    const abort=()=>{proxy.destroy();worker?.destroy();socket.destroy();};
    const drop=()=>{target.active.delete(abort);proxy.destroy();worker?.destroy();};
    target.active.add(abort);
    socket.once("close",drop);socket.once("error",abort);
    proxy.once("error",()=>{if(worker)abort();else if(!socket.destroyed)reply(socket,"502 Bad Gateway");});
    proxy.once("response",source=>{
      socket.write("HTTP/1.1 "+source.statusCode+" "+source.statusMessage+"\r\n");
      for(const [i,header] of source.rawHeaders.entries())if(i%2===0)socket.write(header+": "+source.rawHeaders[i+1]+"\r\n");
      socket.write("\r\n");source.pipe(socket);
    });
    proxy.once("upgrade",(source,peer,first)=>{
      worker=peer;
      worker.once("error",abort);worker.once("close",()=>socket.destroy());
      socket.write("HTTP/1.1 "+source.statusCode+" "+source.statusMessage+"\r\n");
      for(const [i,header] of source.rawHeaders.entries())if(i%2===0)socket.write(header+": "+source.rawHeaders[i+1]+"\r\n");
      socket.write("\r\n");if(first.length)socket.write(first);if(head.length)worker.write(head);
      socket.pipe(worker).pipe(socket);
    });
    proxy.end();
  });
  try{
    await new Promise<void>((resolve,reject)=>{
      edge.once("error",reject);
      edge.listen(port,host,()=>{edge.off("error",reject);resolve();});
    });
  }catch(error){edge.close();throw error;}
  edge.on("tlsClientError",(_error,socket)=>socket.destroy());
  const address=edge.address();
  if(!address||typeof address==="string"){edge.close();throw new Error("MiBo TLS listener did not return a port.");}
  function replace(previous:Target|undefined,next?:number){
    for(const abort of previous?.active??[])abort();
    previous?.agent.destroy();
    if(!next)return;
    if(!tls)return {port:next,agent:new HttpAgent({keepAlive:true}),active:new Set<()=>void>()};
    const agent=new Agent({keepAlive:true});
    // Development self-signed leafs and deployments with system-issued leafs are both
    // supported. No HTTP data is sent until this private TLS peer proves the exact leaf.
    agent.createConnection=(_options,done)=>{
      const peer=connect({host:bridge?.host??"127.0.0.1",port:next,minVersion:"TLSv1.3",rejectUnauthorized:false});
      const timer=setTimeout(()=>failure(new Error("MiBo private worker TLS handshake timed out.")),5_000);
      timer.unref();
      const failure=(error:Error)=>{clearTimeout(timer);peer.destroy();done?.(error,peer);};
      peer.once("error",failure);
      peer.once("secureConnect",()=>{
        clearTimeout(timer);
        if(peer.getPeerCertificate().fingerprint256!==fingerprint){
          peer.off("error",failure);failure(new Error("MiBo private worker TLS certificate mismatch."));return;
        }
        peer.off("error",failure);done?.(null,peer);
      });
      return undefined as never; // Supplying a socket synchronously would bypass the pin.
    };
    return {port:next,agent,active:new Set<()=>void>()};
  }
  // Probe the private listener with the same TLS pin as ordinary traffic.
  async function checkWorker(port:number) {
    const target=replace(undefined,port)!;
    try {
      await new Promise<void>((resolve,reject)=>{
        const probe=(tls?request:requestHttp)({host:"127.0.0.1",port,path:"/health",
          agent:target.agent,signal:AbortSignal.timeout(2000)},res=>{
          let body="";
          res.setEncoding("utf8");
          res.on("data",chunk=>{body+=chunk;});
          res.once("error",reject);
          res.once("end",()=>{
            try {
              if(res.statusCode===200 && JSON.parse(body)?.result===true) return resolve();
              reject(new Error("MiBo 业务健康检查失败"));
            } catch(error){reject(error);}
          });
        });
        probe.once("error",reject);
        probe.end();
      });
    } finally {target.agent.destroy();}
  }
  return {server:edge,port:address.port,checkWorker,setWorker(next?:number){upstream=replace(upstream,next);},
    setGuard(next?:number){guard=replace(guard,next);},async close(){
    upstream=replace(upstream);guard=replace(guard);
    await new Promise<void>(resolve=>{edge.close(()=>resolve());edge.closeAllConnections();});
  }};
}
