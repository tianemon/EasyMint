import {execFileSync} from "node:child_process";
import {createHash,randomUUID} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {createServer,request} from "node:https";
import {tmpdir} from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {once} from "node:events";
import {WebSocket,WebSocketServer} from "ws";
import {expect,it} from "vitest";
import {miBoBundleInstanceHeader,miBoUpdateDeviceHeader,miBoUpdateEventsPath} from "../../shared/mibo-host-update";
import {listenMiBoGuardEdge} from "./mibo-guard-edge";
import {listenMiBoUpdateEvents} from "./mibo-update-events";

it.skipIf(process.platform==="win32")("uses the original TLS origin for paired guard events through worker death and replacement",async()=>{
  const root=mkdtempSync(path.join(tmpdir(),"em-mibo-edge-"));
  const certFile=path.join(root,"cert.pem"),keyFile=path.join(root,"key.pem");
  let edge:Awaited<ReturnType<typeof listenMiBoGuardEdge>>|undefined;
  let events:Awaited<ReturnType<typeof listenMiBoUpdateEvents>>;
  const closes:Array<()=>Promise<void>>=[];
  const clients:WebSocket[]=[];
  try{
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","2","-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1","-keyout",keyFile,"-out",certFile],{stdio:"ignore"});
    const cert=readFileSync(certFile),key=readFileSync(keyFile);
    const instanceId=randomUUID(),desktop=randomUUID(),device=randomUUID();
    const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
    const db=new DatabaseSync(path.join(root,"mibo-links.sqlite"));
    try{
      db.exec("CREATE TABLE instance(id TEXT); CREATE TABLE clients(role TEXT,hash TEXT,device TEXT,label TEXT)");
      db.prepare("INSERT INTO instance VALUES (?)").run(instanceId);
      const client=db.prepare("INSERT INTO clients VALUES (?,?,?,?)");
      client.run("desktop",digest(desktop),"desk","Desk");client.run("device",digest(device),"desk","Desk");
    }finally{db.close();}
    const newWorker=async(version:string)=>{
      const server=createServer({cert,key},(req,res)=>{
        const pieces:Buffer[]=[];
        req.on("data",chunk=>pieces.push(chunk));
        req.on("end",()=>res.end(version+":"+Buffer.concat(pieces).toString()));
      });
      const sockets=new WebSocketServer({server});
      sockets.on("connection",peer=>peer.on("message",msg=>peer.send(version+":"+msg.toString())));
      server.listen(0,"127.0.0.1");await once(server,"listening");
      const address=server.address();
      if(!address||typeof address==="string")throw new Error("Missing test port");
      const close=async()=>{for(const sock of sockets.clients)sock.terminate();sockets.close();
        await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});};
      closes.push(close);
      return {port:address.port,close};
    };
    edge=await listenMiBoGuardEdge("0.0.0.0",0,certFile,keyFile);
    const port=edge.port;
    let state:"ready"|"starting"="ready";
    events=await listenMiBoUpdateEvents({root,businessHost:"0.0.0.0",proxy:false,edge:edge.server,guardVersion:"1.0.0",
      snapshot:()=>({state:{protocol:1,instanceId,current:"0.2.1",phase:"idle"},workerState:state,workerReady:state==="ready"})});
    expect(events?.capability).toEqual({protocol:1});
    const http=(body="")=>new Promise<[number|undefined,string]>((resolve,reject)=>{
      const req=request({host:"127.0.0.1",port,ca:cert,method:"PUT",path:"/host-update/bundle"},res=>{
        const chunks:Buffer[]=[];res.on("data",part=>chunks.push(part));res.on("end",()=>resolve([res.statusCode,Buffer.concat(chunks).toString()]));
      });req.on("error",reject);req.end(body);
    });
    const socket=(route:string,headers?:Record<string,string>)=>{
      const ws=new WebSocket("wss://127.0.0.1:"+port+route,{ca:cert,headers});
      clients.push(ws);return ws;
    };
    const headers={authorization:"Bearer "+desktop,[miBoUpdateDeviceHeader]:device,[miBoBundleInstanceHeader]:instanceId};
    const old=await newWorker("0.2.1");edge.setWorker(old.port);
    expect(await http("upload-bytes")).toEqual([200,"0.2.1:upload-bytes"]);
    const business=socket("/events");await once(business,"open");business.send("works");
    expect((await once(business,"message"))[0].toString()).toBe("0.2.1:works");
    for(const denied of [{...headers,origin:"https://localhost"},{...headers,[miBoUpdateDeviceHeader]:randomUUID()}]){
      const candidate=socket(miBoUpdateEventsPath,denied);candidate.on("error",()=>{});
      expect((await once(candidate,"unexpected-response"))[1].statusCode).toBe(403);candidate.terminate();
    }
    const guard=socket(miBoUpdateEventsPath,headers);
    const frame=async()=>JSON.parse(String((await once(guard,"message"))[0]));
    const first=await frame();expect(first).toMatchObject({workerReady:true,guardVersion:"1.0.0"});
    const lost=once(business,"close");
    state="starting";const during=frame();events?.changed();edge.setWorker();await old.close();await lost;
    expect(await http()).toEqual([503,""]);
    expect(await during).toMatchObject({epoch:first.epoch,workerReady:false});
    const updated=await newWorker("0.2.2");edge.setWorker(updated.port);state="ready";
    const again=frame();events?.changed();
    expect(await again).toMatchObject({epoch:first.epoch,workerReady:true});
    expect(await http("contents")).toEqual([200,"0.2.2:contents"]);

    const wrongCert=path.join(root,"other-cert.pem"),wrongKey=path.join(root,"other-key.pem");
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=127.0.0.1","-keyout",wrongKey,"-out",wrongCert],{stdio:"ignore"});
    let privateRequest=false;
    const impostor=createServer({cert:readFileSync(wrongCert),key:readFileSync(wrongKey)},(_req,res)=>{
      privateRequest=true;res.end();
    });
    impostor.listen(0,"127.0.0.1");await once(impostor,"listening");
    closes.push(()=>new Promise<void>(resolve=>{impostor.close(()=>resolve());impostor.closeAllConnections();}));
    const wrongAddress=impostor.address();
    if(!wrongAddress||typeof wrongAddress==="string")throw new Error("Missing impostor port");
    edge.setWorker(wrongAddress.port);
    expect(await http("never sent to the wrong TLS peer")).toEqual([502,""]);
    expect(privateRequest).toBe(false);
  }finally{
    for(const ws of clients)ws.terminate();
    await events?.close();await edge?.close();
    for(const close of closes)await close();
    rmSync(root,{recursive:true,force:true});
  }
},15000);
