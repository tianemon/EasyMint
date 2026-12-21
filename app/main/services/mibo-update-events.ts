import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage,type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { WebSocketServer, WebSocket } from "ws";
import z from "zod";
import { miBoBundleInstanceHeader, miBoUpdateDeviceHeader, miBoUpdateEventsPath,
  type MiBoHostUpdateEvents, type MiBoHostUpdateEvent, type MiBoHostUpdateState } from "../../shared/mibo-host-update";

const loopback = (host: string) => ["127.0.0.1", "::1", "localhost"].includes(host);
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
type Peer = { instanceId: string; chatHash: string; deviceHash: string };

export function updateDeviceActor(root:string,instanceId:string,deviceId:string){
  let db:DatabaseSync|undefined;
  try{
    db=new DatabaseSync(path.join(root,"mibo-links.sqlite"),{readOnly:true});
    const row=db.prepare(`SELECT c.label FROM instance i JOIN clients c ON c.role='desktop' AND c.device=?
       WHERE i.id=? AND EXISTS(SELECT 1 FROM clients d WHERE d.device=c.device AND d.role='device')`).get(deviceId,instanceId);
    return row&&{deviceId,label:String(row.label??"").replace(/[\u0000-\u001f\u007f]/gu," ").trim().slice(0,128)||"已配对的桌面"};
  }catch{return undefined;}finally{db?.close();}
}
// The existing personal-client role grants management on both desktop and mobile.
 // Companion execution credentials have no management authority.
export function pairedManagementPeer(root:string,instanceId:string,credential:string){
  let db:DatabaseSync|undefined;
  try {
    db=new DatabaseSync(path.join(root,"mibo-links.sqlite"),{readOnly:true});
    return db.prepare(`SELECT c.device FROM instance i JOIN clients c ON c.role='desktop' AND c.hash=? WHERE i.id=?`)
      .get(digest(credential),instanceId) as {device:string}|undefined;
  }catch{return undefined;}finally{db?.close();}
}

export function pairedUpdatePeer(root: string, peer: Peer) {
  // Fresh, read-only queries still work while there is no worker and observe
  // revocation. No session registration, migration or cached bearer authority.
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path.join(root,"mibo-links.sqlite"), { readOnly: true });
    return db.prepare(`SELECT c.device,c.label FROM instance i
      JOIN clients c ON c.role='desktop' AND c.hash=?
      JOIN clients d ON d.role='device' AND d.hash=? AND d.device=c.device
      WHERE i.id=?`).get(peer.chatHash,peer.deviceHash,peer.instanceId) as {device:string;label:string}|undefined;
  } catch { return undefined; }
  finally { db?.close(); }
}

export function updatePeerFrom(req: IncomingMessage, instanceOverride?:string): Peer | undefined {
  const chat = req.headers.authorization, device = req.headers[miBoUpdateDeviceHeader];
  const instance = z.uuid().safeParse(instanceOverride??req.headers[miBoBundleInstanceHeader]);
  if (req.headers.origin!==undefined || typeof chat!=="string" || !chat.startsWith("Bearer ") || chat.length>512 ||
      typeof device!=="string" || device.length<24 || device.length>512 || !instance.success) return;
  return { instanceId: instance.data, chatHash: digest(chat.slice(7)), deviceHash: digest(device) };
}

export type MiBoUpdateEventsOptions = {
  root: string; businessHost: string; port?: number; proxy: boolean; tlsCert?: string; tlsKey?: string; edge?: import("node:http").Server; request?: (req:IncomingMessage,res:ServerResponse)=>void; trustForwardedTls?:boolean; guardVersion: string;
  snapshot: (instanceId: string) => { state: MiBoHostUpdateState; workerReady: boolean; workerState?:MiBoHostUpdateEvent["workerState"] };
};

export async function listenMiBoUpdateEvents(opts: MiBoUpdateEventsOptions) {
  // Direct TLS uses the existing guard-owned public listener. A separate listener
  // remains loopback-only, with an optional explicitly configured HTTPS proxy route.
  if (!opts.edge && (opts.proxy ? !opts.port || process.env.EASYMINT_MIBO_MOBILE_TRUST_TLS_PROXY!=="1" : !loopback(opts.businessHost))) return;
  const bind = opts.businessHost==="::1"&&!opts.proxy ? "::1" : "127.0.0.1";
  const tls = !opts.edge && !opts.proxy && opts.tlsCert && opts.tlsKey ? { cert: readFileSync(opts.tlsCert), key: readFileSync(opts.tlsKey) } : undefined;
  const listener = opts.request??((_req:IncomingMessage,res:ServerResponse) => {res.writeHead(404).end();});
  const http = opts.edge ?? (tls ? createTlsServer({ ...tls, minVersion:"TLSv1.3" },listener) : createServer(listener));
  const ws = new WebSocketServer({ noServer:true, maxPayload:1024, perMessageDeflate:false });
  const peers = new Map<WebSocket,{ peer:Peer; heard:boolean }>();
  const epoch=randomUUID();
  let sequence=0, queued:ReturnType<typeof setImmediate>|undefined;
  const send = (socket:WebSocket,peer:Peer) => {
    if (socket.readyState!==WebSocket.OPEN) return;
    if (!pairedUpdatePeer(opts.root,peer)) {socket.close(1008,"Pairing ended"); return;}
    if (socket.bufferedAmount>64*1024) {socket.terminate(); return;}
    const event:MiBoHostUpdateEvent = { protocol:1, epoch, sequence, guardVersion:opts.guardVersion, ...opts.snapshot(peer.instanceId) };
    socket.send(JSON.stringify(event),error=>{if(error)socket.terminate();});
  };
  let heartbeat:ReturnType<typeof setInterval>|undefined,ping:ReturnType<typeof setInterval>|undefined;
  function stopTimers(){
    clearInterval(heartbeat);clearInterval(ping);heartbeat=undefined;ping=undefined;
  }
  function startTimers(){
    if(heartbeat)return;
    heartbeat=setInterval(()=>{
      for(const [socket,{peer}] of peers)if(!pairedUpdatePeer(opts.root,peer))socket.close(1008,"Pairing ended");
    },2_000);
    ping=setInterval(()=>{
      for(const [socket,connection] of peers){
        if(!connection.heard)socket.terminate();
        else if(socket.readyState===WebSocket.OPEN){connection.heard=false;socket.ping();}
      }
    },25_000);
    heartbeat.unref();ping.unref();
  }
  http.on("upgrade",(req,socket,head)=>{
    if(opts.edge && req.url!==miBoUpdateEventsPath)return;
    const peer=updatePeerFrom(req);
    const forwarded = ["forwarded","x-forwarded-for","x-forwarded-proto"].some(name=>req.headers[name]!==undefined);
    const verifiedHop = opts.edge ? (req.socket as import("node:tls").TLSSocket).encrypted === true : !!req.socket.remoteAddress && loopback(req.socket.remoteAddress) &&
      ((req.socket as import("node:tls").TLSSocket).encrypted===true || (opts.proxy ? req.headers["x-forwarded-proto"]==="https" : !forwarded||opts.trustForwardedTls===true&&req.headers["x-forwarded-proto"]==="https"));
    if (req.url!==miBoUpdateEventsPath || !verifiedHop || !peer || !pairedUpdatePeer(opts.root,peer) || peers.size>=32) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");return;
    }
    ws.handleUpgrade(req,socket,head,client=>{
      const connection={peer,heard:true};peers.set(client,connection);startTimers();
      client.on("close",()=>{peers.delete(client);if(!peers.size)stopTimers();});client.on("error",()=>client.terminate());
      client.on("message",()=>client.close(1008,"Read only"));
      client.on("pong",()=>{connection.heard=true;});
      send(client,peer);
    });
  });
  try {
    if(!opts.edge)await new Promise<void>((resolve,reject)=>{
      http.once("error",reject);http.listen(opts.port??0,bind,()=>{http.off("error",reject);resolve();});
    });
  } catch (error) {ws.close();http.close();throw error;}
  http.on("error",()=> {}); // Independent status transport cannot stop the business worker.
  const address=http.address();
  if(!address||typeof address==="string") {ws.close();http.close();return;}
  const capability: MiBoHostUpdateEvents = opts.edge || opts.proxy ? {protocol:1} : {protocol:1,port:address.port};
  return { capability, port:opts.edge ? undefined : address.port, changed(){
    sequence++;
    if(!peers.size || queued)return;
    // Batch synchronous ledger changes and deliver the latest authoritative snapshot.
    queued=setImmediate(()=>{queued=undefined;for(const [socket,{peer}] of peers)send(socket,peer);});
  }, async close(){
    if(queued)clearImmediate(queued);stopTimers();
    for(const socket of peers.keys())socket.terminate();
    ws.close();if(!opts.edge)await new Promise<void>(resolve=>{http.close(()=>resolve());http.closeAllConnections();});
  }};
}
