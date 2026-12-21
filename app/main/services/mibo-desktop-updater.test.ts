import {afterEach,describe,expect,it,vi} from "vitest";
import {DesktopMiBoUpdater} from "./mibo-desktop-updater";
import {rpcRequest} from "./mibo-link";
import {uploadDesktopMiBoBundle,type DesktopMiBoBundle} from "./mibo-desktop-bundle";
vi.mock("./mibo-link",()=>({rpcRequest:vi.fn()}));
vi.mock("./mibo-desktop-bundle",()=>({uploadDesktopMiBoBundle:vi.fn()}));
const call=vi.mocked(rpcRequest);
const upload=vi.mocked(uploadDesktopMiBoBundle);
const instanceId="123e4567-e89b-42d3-a456-426614174000";
const version="0.2.2",old="0.2.1";
const client={url:"https://example.invalid",instanceId,credential:"control-fixture",deviceCredential:"device-fixture",deviceId:"test-desktop"};
const bundle={archive:"/fixture/mibo-deploy.tar.gz",manifest:{schema:2 as const,version,sha256:"a".repeat(64),size:10}};
const base={instanceId,protocol:1,phase:"idle",current:old,available:version,source:"bundle"};
const observers:DesktopMiBoUpdater[]=[];
function start(bundled:DesktopMiBoBundle|null=bundle){const item=new DesktopMiBoUpdater(client,old,vi.fn(),bundled??undefined);observers.push(item);return item;}
afterEach(()=>{for(const o of observers.splice(0))o.close();call.mockReset();upload.mockReset();});

describe("MiBo desktop observes the host's transaction",()=>{
  it("does not post twice when the apply response is lost during restart; only the exact serving target confirms success",async()=>{
    const updater=start();
    let outage=false,installed=false;
    upload.mockImplementation(async()=>{outage=true;throw new Error("socket closed");});
    call.mockImplementation(async(_url,route)=>{
      if(outage)throw new Error("offline");
      if(route==="/status")return {protocol:1,instanceId,hostRuntime:{version:"mibo/"+version,hosting:"standalone",platform:"win32",listenScope:"network"}};
      return installed?{...base,phase:"succeeded",current:version,target:version,available:undefined,source:undefined}:base;
    });
    await updater.refresh();
    expect(await updater.apply(version)).toEqual({status:"unconfirmed"});
    expect(updater.offer).toMatchObject({detail:"mibo.update.reconnecting",actionable:false,target:version});
    outage=false;installed=true;await updater.refresh();
    expect(updater.offer).toMatchObject({detail:"mibo.update.succeeded",current:version,actionable:false});
    expect(upload).toHaveBeenCalledTimes(1);
  });
  it("two paired desktops observe one transaction on the same host, independent of who initiated it",async()=>{
    const a=start(),other={...client,credential:"second-control",deviceCredential:"second-device"};
    const b=new DesktopMiBoUpdater(other,old,vi.fn(),bundle);observers.push(b);
    let phase:"idle"|"preparing"|"succeeded"="idle";
    upload.mockImplementation(async()=>{phase="preparing";return {protocol:1,instanceId,current:old,phase,target:version};});
    call.mockImplementation(async(_url,route)=>{
      if(route==="/status")return {protocol:1,instanceId,hostRuntime:{version:"mibo/"+version,hosting:"easymint",platform:"darwin",listenScope:"network"}};
      return phase==="idle"?base:{protocol:1,instanceId,current:phase==="succeeded"?version:old,phase,target:version};
    });
    await Promise.all([a.refresh(),b.refresh()]);expect(a.offer).toEqual(b.offer);
    await b.apply(version);await a.refresh();expect(a.offer.detail).toBe("mibo.update.preparing");
    await expect(a.apply(version)).rejects.toThrow("状态已变化");
    phase="succeeded";await Promise.all([a.refresh(),b.refresh()]);
    expect(a.offer).toEqual(b.offer);expect(b.offer.detail).toBe("mibo.update.succeeded");
    expect(upload).toHaveBeenCalledExactlyOnceWith(other,bundle,expect.any(AbortSignal),expect.any(Function));
  });
  it("a failed discovery or mismatched instance is never 'current'; a failed installation stays distinct",async()=>{
    const updater=start();call.mockResolvedValueOnce({...base,error:"Official release unavailable",available:undefined});
    await updater.refresh();expect(updater.offer).toMatchObject({detail:"mibo.update.lookupFailed",actionable:false});
    call.mockResolvedValueOnce({...base,instanceId:"223e4567-e89b-42d3-a456-426614174001"});
    await updater.refresh();expect(updater.offer.actionable).toBe(false);
    call.mockResolvedValueOnce({...base,phase:"failed",target:version,error:"Update rolled back"});
    await updater.refresh();expect(updater.offer).toMatchObject({detail:"mibo.update.failed",error:"Update rolled back",current:old,target:version});
  });
  it("rejects a stale confirmation when switched to a different host while refreshing",async()=>{
    const updater=start();
    let release!:()=>void;
    call.mockImplementationOnce(()=>new Promise(ok=>{release=()=>ok(base);}));
    const action=updater.apply(version);
    updater.close();release();
    await expect(action).rejects.toThrow("状态已变化");
    expect(upload).not.toHaveBeenCalled();
  });
  it("advertises the local bundled metadata and uploads only when the host selects that same package",async()=>{
    const updater=start();
    call.mockResolvedValue(base);
    upload.mockResolvedValue({...base,available:undefined,source:undefined,phase:"preparing",target:version});
    await updater.refresh();
    expect(call).toHaveBeenCalledWith(client.url,"/host-update/status",client.credential,{instanceId,bundle:bundle.manifest},undefined,30_000,client.deviceCredential);
    expect(updater.offer).toMatchObject({current:old,available:version,actionable:true});
    expect(upload).not.toHaveBeenCalled();
    await expect(updater.apply(version)).resolves.toEqual({status:"accepted"});
    expect(upload).toHaveBeenCalledExactlyOnceWith(client,bundle,expect.any(AbortSignal),expect.any(Function));
    expect(call.mock.calls.filter(([,route])=>route==="/host-update/apply")).toHaveLength(0);
  });
  it("opts a same-worker guard upgrade in and confirms only the actually serving guardian version",async()=>{
    const guarded={...bundle,manifest:{...bundle.manifest,guardVersion:"1.0.1"}};
    const updater=start(guarded);
    updater.setComponentsProtocol(true);
    let guard="1.0.0",phase="idle";
    const state=()=>({protocol:1,instanceId,current:version,phase,guardVersion:guard,
      ...(phase==="idle"?{available:version,availableGuard:"1.0.1",source:"bundle"}:{target:version,targetGuard:"1.0.1"})});
    call.mockImplementation(async(_url,route)=>route==="/status"?{protocol:1,instanceId,hostGuardVersion:guard,
      hostRuntime:{version:"mibo/"+version,hosting:"standalone",platform:"linux",listenScope:"network"}}:state());
    upload.mockImplementation(async()=>{phase="preparing";return state();});
    await updater.refresh();
    expect(updater.offer).toMatchObject({current:version,available:version,guardVersion:"1.0.0",availableGuard:"1.0.1",actionable:true});
    expect(call).toHaveBeenCalledWith(client.url,"/host-update/status",client.credential,{instanceId,bundle:guarded.manifest,components:true},undefined,30_000,client.deviceCredential);
    await expect(updater.apply(version)).resolves.toEqual({status:"accepted"});
    expect(upload).toHaveBeenCalledExactlyOnceWith(client,guarded,expect.any(AbortSignal),expect.any(Function));
    phase="succeeded";await updater.refresh();
    expect(updater.offer).toMatchObject({detail:"mibo.update.verifying",targetGuard:"1.0.1",actionable:false});
    guard="1.0.1";await updater.refresh();
    expect(updater.offer).toMatchObject({detail:"mibo.update.succeeded",guardVersion:"1.0.1",current:version});
  });

  it("shows a new offer without replaying the last completed update while the settings page loads",async()=>{
    const oldAttempt="97dc1ec2-ae02-47e3-9bed-7b989fe8ad18";
    let resolveProof!: (raw:unknown)=>void;
    const proof=new Promise<unknown>(resolve=>{resolveProof=resolve;});
    const published:Array<DesktopMiBoUpdater["offer"]>=[];
    const item=new DesktopMiBoUpdater(client,old,()=>published.push(item.offer),bundle);
    observers.push(item);item.setProgressProtocol(true);
    call.mockImplementation(async(_url,route)=>route==="/status"?proof:{
      ...base,target:old,phase:"succeeded",updateId:oldAttempt,step:"restarting",
      triggeredBy:{deviceId:"523e4567-e89b-42d3-a456-426614174000",label:"Previous Mac"},
    });
    const reading=item.refresh();
    await vi.waitFor(()=>expect(call.mock.calls.some(([,route])=>route==="/status")).toBe(true));
    expect(item.offer.detail).toBe("mibo.update.checking");
    expect(item.offer.progress).toBeUndefined();
    expect(published).toHaveLength(0);
    resolveProof({protocol:1,instanceId,hostRuntime:{version:"mibo/"+old,hosting:"standalone",platform:"linux",listenScope:"network"}});
    await reading;
    expect(item.offer).toMatchObject({current:old,available:version,detail:"mibo.update.restart",actionable:true});
    expect(item.offer.progress).toBeUndefined();
    expect(upload).not.toHaveBeenCalled();
  });

  it("does not reuse a previous successful receipt when the newer guardian upload fails",async()=>{
    const guarded={...bundle,manifest:{...bundle.manifest,guardVersion:"1.0.1"}};
    const item=start(guarded);item.setComponentsProtocol(true);item.setProgressProtocol(true);
    const state={protocol:1,instanceId,current:version,target:version,phase:"succeeded",guardVersion:"1.0.0",targetGuard:"1.0.0",
      updateId:"97dc1ec2-ae02-47e3-9bed-7b989fe8ad18",available:version,availableGuard:"1.0.1",source:"bundle"};
    call.mockImplementation(async(_url,route)=>route==="/status"?{protocol:1,instanceId,hostGuardVersion:"1.0.0",
      hostRuntime:{version:"mibo/"+version,hosting:"standalone",platform:"linux",listenScope:"network"}}:state);
    upload.mockRejectedValue(new Error("upload interrupted"));
    await item.refresh();
    await expect(item.apply(version)).rejects.toThrow("upload interrupted");
    expect(item.offer).toMatchObject({detail:"mibo.update.failed",availableGuard:"1.0.1",targetGuard:"1.0.1",error:"upload interrupted",progress:{failedStep:"sending"}});
    expect(item.offer.progress?.updateId).toBeUndefined();
  });

  it("does not transmit a guard component or opt-in to a legacy bundle receiver",async()=>{
    const updater=start({...bundle,manifest:{...bundle.manifest,guardVersion:"1.0.1"}});
    call.mockResolvedValue(base);
    upload.mockResolvedValue({...base,available:undefined,source:undefined,phase:"preparing",target:version});
    await updater.refresh();await updater.apply(version);
    expect(call).toHaveBeenCalledWith(client.url,"/host-update/status",client.credential,{instanceId,bundle:bundle.manifest},undefined,30_000,client.deviceCredential);
    expect(upload).toHaveBeenCalledExactlyOnceWith(client,bundle,expect.any(AbortSignal),expect.any(Function));
  });

  it("never asks for an online release or uploads when the desktop has no bundled archive",async()=>{
    const updater=start(null);
    call.mockResolvedValue({...base,available:undefined,source:undefined});
    await updater.refresh();
    expect(call).toHaveBeenCalledWith(client.url,"/host-update/status",client.credential,{instanceId},undefined,30_000,client.deviceCredential);
    expect(updater.offer).toMatchObject({current:old,detail:"mibo.update.noBundle",actionable:false});
    await expect(updater.apply(version)).rejects.toThrow("状态已变化");
    expect(upload).not.toHaveBeenCalled();
    expect(call.mock.calls.filter(([,route])=>route==="/host-update/apply")).toHaveLength(0);
  });
  it("shares only real receive/install progress while the initiator continues writing bytes",async()=>{
    const a=start(),b=new DesktopMiBoUpdater({...client,credential:"paired-observer"},old,vi.fn(),bundle);
    observers.push(b);a.setProgressProtocol(true);b.setProgressProtocol(true);
    const previous="323e4567-e89b-42d3-a456-426614174000",updateId="423e4567-e89b-42d3-a456-426614174000";
    const trigger={deviceId:"523e4567-e89b-42d3-a456-426614174000",label:"Paired Mac"};
    const current={protocol:1,instanceId,current:old,target:version,updateId,triggeredBy:trigger};
    let reading:unknown={...base,target:version,phase:"failed",updateId:previous,step:"installing",failedStep:"installing",triggeredBy:{...trigger,label:"Previous desktop"}};
    call.mockImplementation(async()=>reading);
    let sent:(bytes:number,total:number)=>void=()=>{};
    let ack:(value:unknown)=>void=()=>{};
    upload.mockImplementation(async(_target,_bundle,_signal,progress)=>{
      sent=progress!;return new Promise(resolve=>{ack=resolve;});
    });
    const applying=a.apply(version);
    await vi.waitFor(()=>expect(upload).toHaveBeenCalledTimes(1));
    sent(6,10);
    await a.refresh();
    expect(a.offer.progress).toMatchObject({step:"sending",sent:{bytes:6,total:10}});
    expect(a.offer.progress?.triggeredBy).toBeUndefined();
    reading={...current,phase:"preparing",step:"receiving",transfer:{receivedBytes:4,totalBytes:10}};
    await Promise.all([a.refresh(),b.refresh()]);
    expect(a.offer.progress).toMatchObject({updateId,step:"receiving",triggeredBy:"Paired Mac",sent:{bytes:6,total:10},received:{bytes:4,total:10}});
    expect(b.offer.progress).toMatchObject({updateId,step:"receiving",triggeredBy:"Paired Mac",received:{bytes:4,total:10}});
    expect(b.offer.progress?.sent).toBeUndefined();
    expect(b.offer.progress).not.toHaveProperty("deviceId");
    expect(call).toHaveBeenCalledWith(client.url,"/host-update/status","paired-observer",{instanceId,bundle:bundle.manifest,progress:true},undefined,30_000,client.deviceCredential);
    reading={...current,phase:"preparing",step:"unpacking"};
    await a.refresh();
    ack({protocol:1,instanceId,current:old,phase:"preparing",target:version});
    await expect(applying).resolves.toEqual({status:"accepted"});
    expect(a.offer.progress).toMatchObject({updateId,step:"unpacking",triggeredBy:"Paired Mac"});
  });
  it("preserves the last known stage over disconnect, shows actual rollback, and verifies the exact post-restart version",async()=>{
    const item=start();item.setProgressProtocol(true);
    const updateId="623e4567-e89b-42d3-a456-426614174000";
    const state={protocol:1,instanceId,current:old,target:version,updateId,step:"restarting"};
    let online=true,actual=old;
    let reading:unknown={...state,phase:"restarting"};
    call.mockImplementation(async(_url,route)=>{
      if(!online)throw Error("disconnected");
      if(route==="/status")return {protocol:1,instanceId,hostRuntime:{version:"mibo/"+actual,hosting:"standalone",platform:"linux",listenScope:"network"}};
      return reading;
    });
    await item.refresh();
    online=false;await item.refresh();
    expect(item.offer).toMatchObject({detail:"mibo.update.reconnecting",progress:{updateId,step:"restarting"}});
    online=true;reading={...state,phase:"failed",failedStep:"restarting",rollback:"succeeded",error:"Update failed"};await item.refresh();
    expect(item.offer).toMatchObject({detail:"mibo.update.failed",progress:{updateId,failedStep:"restarting",rollback:"succeeded"}});
    const retry={...state,phase:"succeeded",current:version,updateId:"723e4567-e89b-42d3-a456-426614174000"};
    reading=retry;await item.refresh();
    expect(item.offer).toMatchObject({detail:"mibo.update.checking",actionable:false});
    expect(item.offer.progress).toBeUndefined();
    actual=version;await item.refresh();
    expect(item.offer).toMatchObject({detail:"mibo.update.succeeded",current:version,actionable:false});
    expect(item.offer.progress).toBeUndefined();
  });
  it("does not attribute a second send failure to the previous attempt or its device",async()=>{
    const item=start();item.setProgressProtocol(true);
    const previousAttempt="823e4567-e89b-42d3-a456-426614174000";
    call.mockResolvedValue({...base,target:version,phase:"failed",updateId:previousAttempt,step:"installing",failedStep:"installing",
      triggeredBy:{deviceId:"923e4567-e89b-42d3-a456-426614174000",label:"Previous Mac"},rollback:"succeeded"});
    upload.mockImplementation(async(_target,_bundle,_signal,sent)=>{sent?.(2,10);throw Error("Upload interrupted");});
    await expect(item.apply(version)).rejects.toThrow("Upload interrupted");
    await item.refresh();
    expect(item.offer).toMatchObject({detail:"mibo.update.failed",actionable:true,error:"Upload interrupted",
      progress:{step:"sending",failedStep:"sending",sent:{bytes:2,total:10}}});
    expect(item.offer.progress?.triggeredBy).toBeUndefined();
    expect(item.offer.progress?.rollback).toBeUndefined();
  });
});
