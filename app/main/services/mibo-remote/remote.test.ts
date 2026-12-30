import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { WebSocket } from "ws";
import { expect,it,vi } from "vitest";
import { miBoLanTls } from "../mibo-lan";
import { MiBoLink, rpcRequest, miBoFingerprint, miboSocket } from "../mibo-link";
import { RemoteAccess, hasRemote, phoneRoute } from "./controller";
import { selectRelays, type RemoteSlot, type RemoteConfig } from "./profiles";
import { hostConfig } from "./transport";

it("accepts only approved relay entries, with no config injection or arbitrary proxy destinations",()=>{
  const names=["tcp://127.0.0.1:11010（local / 可中转）","tcp://example.org:11010（untrusted / 可中转）","tcp://foo\n[flags]（bad / 可中转）"];
  expect(selectRelays({publicGroupList:[{monitorList:names.map(name=>({name}))}]})).toEqual([]);
  for(const url of ["/device","/pair","/invite","/remote-access/control","/host-update/bundle","/files/../status","/revoke"]){
    expect(phoneRoute({url,method:"POST"},false)).toBe(false);
    expect(phoneRoute({url,method:"GET"},true)).toBe(false);
  }
});

it.skipIf(process.platform==="win32")("dials the private port after a LAN change and still verifies the original LAN identity",async()=>{
  const home=mkdtempSync(join(tmpdir(),"em-remote-control-"));
  const tls=await miBoLanTls(home,"192.168.1.20");
  const host=new MiBoLink(home,{cert:readFileSync(tls.cert),key:readFileSync(tls.key)},vi.fn(),async()=>({}),()=>{});
  const owner=host.localOwner();
  host.enableRemoteProfiles(owner.deviceId);
  try{
    const port=await host.listen("127.0.0.1",0);
    const control=(ip:string)=>rpcRequest("https://"+ip+":1","/remote-access/control",owner.credential,
      {instanceId:owner.instanceId,enabled:false},tls.certificate,2000,undefined,port);
    await expect(control("192.168.1.20")).resolves.toBe(true);
    await expect(control("192.168.1.21")).rejects.toMatchObject({code:"ERR_TLS_CERT_ALTNAME_INVALID"});
  }finally{await host.close();rmSync(home,{recursive:true,force:true});}
});

it.skipIf(process.platform==="win32")("binds the real TLS edge to an existing pairing and revokes it without changing LAN or other phones",async()=>{
  const home=mkdtempSync(join(tmpdir(),"em-remote-test-"));
  const tls=await miBoLanTls(home,"127.0.0.1");
  const invoke=vi.fn(()=>({ok:true}));
  const host:MiBoLink=new MiBoLink(home,{cert:readFileSync(tls.cert),key:readFileSync(tls.key)},invoke,async()=>({instanceId:host.instanceId}),()=>{});
  const owner=host.localOwner(),phone=host.pair("phone"),other=host.pair("other");
  const desktop=host.pair("another desktop","darwin");
  const {instanceId}=owner;
  host.enableRemoteProfiles(owner.deviceId);
  const url="https://127.0.0.1:"+await host.listen("127.0.0.1",0);
  const launch=vi.fn((_bin:string,_s:RemoteSlot,_c:RemoteConfig,_exit:()=>void)=>({ready:true,stop:vi.fn()}));
  const controller=new RemoteAccess(home,process.execPath,()=>{},
    async()=>["tcp://easytier.weiai.org.cn:11010"],launch);
  const call=(route:string,token=phone.credential,body?:unknown)=>rpcRequest(url,route,token,body,tls.certificate);
  const read=(p=phone)=>call("/remote-access/profile",p.credential,{instanceId,deviceId:p.deviceId}) as Promise<RemoteConfig&RemoteSlot>;
  let ws: WebSocket|undefined;
  try{
    controller.attach({...owner,url,certificate:tls.certificate});
    expect(hasRemote(home)).toBe(false);
    await expect(read(desktop)).rejects.toThrow();
    await expect(call("/remote-access/control",desktop.credential,{instanceId,enabled:false})).rejects.toThrow();
    await controller.set(instanceId,true);
    expect(hasRemote(home)).toBe(true);
    expect(controller.snapshot.state).toBe("waiting");
    expect(controller.snapshot.pendingDevices?.sort()).toEqual([phone.deviceId,other.deviceId].sort());
    const first=await read();
    expect(await read()).toEqual(first);
    expect((await read(other)).network).not.toBe(first.network);
    expect(JSON.stringify(await call("/status"))).not.toContain(first.secret);
    await expect(call("/remote-access/profile",phone.credential,{instanceId,deviceId:other.deviceId})).rejects.toThrow();
    await expect(call("/remote-access/profile",phone.deviceCredential,{instanceId,deviceId:phone.deviceId})).rejects.toThrow();
    expect(await call("/remote-access/profile",phone.credential,{instanceId,deviceId:phone.deviceId,ack:first.revision})).toBe(true);
    const remoteCert=(await miBoLanTls(join(home,"mintbot"),"127.0.0.1")).certificate;
    expect(first.fingerprint).toBe(miBoFingerprint(remoteCert));
    const remote="https://127.0.0.1:"+first.port;
    await expect(rpcRequest(remote,"/status",phone.credential,undefined,remoteCert)).resolves.toMatchObject({instanceId});
    await expect(rpcRequest(remote,"/status",phone.credential,undefined,tls.certificate)).rejects.toThrow();
    await expect(rpcRequest(remote,"/pair",phone.credential,{},remoteCert)).rejects.toThrow();
    await expect(rpcRequest(remote,"/chat",phone.credential,{method:"view",args:[]},remoteCert)).resolves.toEqual({ok:true});
    expect(invoke).toHaveBeenCalledExactlyOnceWith("view",[],phone.deviceId);
    ws=miboSocket({...phone,url:remote,certificate:remoteCert},"/events?after=0","desktop");
    await once(ws,"open");
    await vi.waitFor(()=>expect(launch).toHaveBeenCalledTimes(2),{timeout:4000});
    const [,slot,cfg]=launch.mock.calls[0]!;
    const source=hostConfig(slot,cfg);
    expect(source).toContain("disable_relay_data = true");
    expect(source).toContain('tcp_whitelist = ["'+first.port+'"]');
    expect(source).not.toContain(phone.credential);
    const closed=once(ws,"close");
    expect(controller.snapshot.pendingDevices).toEqual([other.deviceId]);
    await call("/revoke",owner.credential,{deviceId:phone.deviceId});
    await closed;
    await expect(rpcRequest(remote,"/status",phone.credential,undefined,remoteCert)).rejects.toThrow();
    await expect(rpcRequest(remote,"/status",other.credential,undefined,remoteCert)).resolves.toMatchObject({instanceId});
    controller.close();
    await vi.waitFor(async()=>{await expect(rpcRequest(remote,"/status",other.credential,undefined,remoteCert)).rejects.toThrow();});
    controller.attach({...owner,url:"https://127.0.0.1:1",certificate:tls.certificate},Number(new URL(url).port));
    await vi.waitFor(async()=>{await expect(rpcRequest(remote,"/status",other.credential,undefined,remoteCert)).resolves.toMatchObject({instanceId});},{timeout:3000});
    await expect(rpcRequest(remote,"/status",phone.credential,undefined,remoteCert)).rejects.toThrow();
    await controller.set(instanceId,false);
    expect(hasRemote(home)).toBe(false);
    await expect(call("/status",other.credential)).resolves.toMatchObject({instanceId,remoteAccess:{enabled:false}});
    await expect(rpcRequest(remote,"/status",other.credential,undefined,remoteCert)).rejects.toThrow();
  }finally{ws?.terminate();controller.close();await host.close();rmSync(home,{recursive:true,force:true});}
},12000);
