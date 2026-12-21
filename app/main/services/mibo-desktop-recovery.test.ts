import {once} from "node:events";
import {createServer,type IncomingMessage} from "node:http";
import {WebSocketServer} from "ws";
import {describe,expect,it,vi} from "vitest";
import {watchDesktopMiBoRecovery,witnessDesktopMiBoGuard} from "./mibo-desktop-recovery";

const instanceId="123e4567-e89b-42d3-a456-426614174000";
const wrong="321e4567-e89b-42d3-a456-426614174000";
const epoch="223e4567-e89b-42d3-a456-426614174000";
const otherEpoch="323e4567-e89b-42d3-a456-426614174000";
const updateId="423e4567-e89b-42d3-a456-426614174000";
const identity={instanceId,deviceId:epoch,credential:"isolated-desktop-credential",deviceCredential:"isolated-secondary-credential"};
const frame=(sequence:number,overrides:Record<string,unknown>={})=>({protocol:1,epoch,sequence,workerReady:false,guardVersion:"1.0.0",
  state:{protocol:1,instanceId,current:"0.2.2",phase:"restarting",target:"0.2.3",updateId,...overrides}});
async function fixture(handler?:(req:IncomingMessage)=>number){
  const server=createServer(),wss=new WebSocketServer({noServer:true});
  server.on("upgrade",(request,socket,head)=>{
    const status=handler?.(request)??101;
    if(status!==101){socket.end("HTTP/1.1 "+status+" Rejected\r\nConnection: close\r\n\r\n");return;}
    wss.handleUpgrade(request,socket,head,ws=>wss.emit("connection",ws,request));
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const address=server.address();
  if(typeof address==="string"||!address)throw Error("Missing loopback listener");
  return {wss,port:address.port,target:{...identity,url:"http://127.0.0.1:"+address.port},
    close:async()=>{for(const client of wss.clients)client.terminate();wss.close();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}

describe("independent desktop recovery transport",()=>{
  it("uses the original URL and paired headers and rejects replayed sequences and a changed epoch",async()=>{
    const request=vi.fn(),applicable=vi.fn(),unavailable=vi.fn();
    const service=await fixture(req=>{request(req);return 101;});
    const connected=once(service.wss,"connection");
    const close=watchDesktopMiBoRecovery(service.target,{protocol:1},()=>true,applicable,unavailable);
    try{
      const [ws]=await connected;
      const req=request.mock.calls[0][0] as IncomingMessage;
      expect(req.url).toBe("/host-update/events");
      expect(req.headers).toMatchObject({authorization:"Bearer "+identity.credential,
        "x-easymint-update-device":identity.deviceCredential,"x-easymint-update-instance":instanceId});
      expect(req.headers.origin).toBeUndefined();
      ws.send(JSON.stringify(frame(2)));
      ws.send(JSON.stringify(frame(1)));
      const ended=once(ws,"close");
      ws.send(JSON.stringify({...frame(3),epoch:otherEpoch}));
      await ended;
      expect(applicable.mock.calls.map(([value])=>value.sequence)).toEqual([2]);
      await vi.waitFor(()=>expect(unavailable).toHaveBeenCalledTimes(1));
    }finally{close();await service.close();}
  });

  it("never trusts a new local port for a saved SSH tunnel or another remote pair",async()=>{
    const request=vi.fn(),unavailable=vi.fn();
    const service=await fixture(req=>{request(req);return 101;});
    const target={...service.target,url:"http://127.0.0.1:1"};
    const close=watchDesktopMiBoRecovery(target,{protocol:1,port:service.port},()=>true,vi.fn(),unavailable);
    try{
      await vi.waitFor(()=>expect(unavailable).toHaveBeenCalledTimes(1));
      expect(request).not.toHaveBeenCalled();
      const connect=once(service.wss,"connection");
      const end=watchDesktopMiBoRecovery(target,{protocol:1,port:service.port},()=>true,vi.fn(),vi.fn(),{localListener:true});
      try{await connect;expect(request).toHaveBeenCalledTimes(1);}finally{end();}
    }finally{close();await service.close();}
  });

  it("treats stale instance and declined Upgrade as fallback, never as recovery",async()=>{
    const recv=vi.fn(),unavailable=vi.fn();
    const service=await fixture();
    const connected=once(service.wss,"connection");
    const close=watchDesktopMiBoRecovery(service.target,{protocol:1},()=>true,recv,unavailable);
    try{
      const [ws]=await connected;
      ws.send(JSON.stringify(frame(0,{instanceId:wrong})));
      await vi.waitFor(()=>expect(unavailable).toHaveBeenCalledTimes(1));
      expect(recv).not.toHaveBeenCalled();
    }finally{close();await service.close();}
    const rejects=vi.fn();
    const old=await fixture(()=>{rejects();return 404;});
    const fallback=watchDesktopMiBoRecovery(old.target,{protocol:1},()=>true,recv,unavailable);
    try{
      await vi.waitFor(()=>expect(unavailable).toHaveBeenCalledTimes(2));
      expect(rejects).toHaveBeenCalledTimes(1);
      expect(recv).not.toHaveBeenCalled();
    }finally{fallback();await old.close();}
  });

  it("keeps a verified socket through long accepted updates, then closes on controller cleanup",async()=>{
    const recv=vi.fn(),unavailable=vi.fn();
    const service=await fixture();
    const connected=once(service.wss,"connection");
    const close=watchDesktopMiBoRecovery(service.target,{protocol:1},()=>true,recv,unavailable,{timeoutMs:130,activeUpdate:()=>true});
    try{
      const [ws]=await connected;ws.send(JSON.stringify(frame(0)));
      await vi.waitFor(()=>expect(recv).toHaveBeenCalledTimes(1),{interval:10});
      await new Promise(resolve=>setTimeout(resolve,155));
      expect(service.wss.clients.size).toBe(1);
      expect(unavailable).not.toHaveBeenCalled();
      const ended=once(ws,"close");close();await ended;
      expect(service.wss.clients.size).toBe(0);
    }finally{close();await service.close();}
  });
});


it("requests a one-shot witness and ignores old or not-ready frames until the exact guard and worker answer",async()=>{
  const service=await fixture(req=>req.headers.authorization==="Bearer "+identity.credential &&
    req.headers["x-easymint-update-device"]===identity.deviceCredential &&
    req.headers["x-easymint-update-instance"]===instanceId ? 101 : 403);
  try{
    const conn=once(service.wss,"connection");
    const verified=witnessDesktopMiBoGuard(service.target,{protocol:1},"0.2.3","1.0.0",()=>true,1000);
    const [ws]=await conn; const end=once(ws,"close");
    ws.send(JSON.stringify(frame(0,{current:"0.2.3",phase:"idle"})));
    ws.send(JSON.stringify({...frame(1,{current:"0.2.2",phase:"idle"}),workerReady:true}));
    ws.send(JSON.stringify({...frame(2,{current:"0.2.3",phase:"idle"}),workerReady:true}));
    expect(await verified).toBe(true);
    await end;
  }finally{await service.close();}
  const old=await fixture(()=>404);
  try{expect(await witnessDesktopMiBoGuard(old.target,{protocol:1},"0.2.3","1.0.0",()=>true,90)).toBe(false);}
  finally{await old.close();}
});
