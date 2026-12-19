import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {createModels} from "@earendil-works/pi-ai";
import {fauxProvider,fauxAssistantMessage,fauxToolCall} from "@earendil-works/pi-ai/providers/faux";
import {expect,it,vi} from "vitest";
import {desktopPetAccents,localPet,petPersonas,petParts,sequence} from "../../shared/mibo-pet";
import {cleanPerformance,directPet,petDescription,petTools,petTouch} from "./mibo-pet";
import {MiBoLink,rpcRequest,watchMiBoDevice} from "./mibo-link";

const touch=petTouch.parse({part:"hand",persona:"cool",locale:"zh"});
it("validates the finite score vocabulary and chair lifecycle without accepting code or targets",()=>{
  for(const persona of petPersonas)for(const part of petParts)for(const i of [0,1])
    expect(()=>cleanPerformance(localPet({persona,part,locale:"zh"},i))).not.toThrow();
  for(const plan of [{steps:[]},{steps:[{action:"eval"}]},{...sequence("wave"),target:"other"},
    {steps:[{action:"wave",angle:-900}]},sequence("sit"),sequence("chair_in","sit","chair_out"),
    sequence("stand"),{steps:Array(17).fill({action:"wave"})},{...sequence("wave"),bubble:"a".repeat(49)}])
    expect(()=>cleanPerformance(plan)).toThrow();
  expect(()=>petTouch.parse({...touch,text:"send email"})).toThrow();
  expect(()=>petTouch.parse({...touch,part:"other"})).toThrow();
});
it("isolates touch in one real Pi provider request with a single inert tool",async()=>{
  const provider=fauxProvider({provider:"mibo-pet-fixture",models:[{id:"pet"}]});
  const runtime=createModels();runtime.setProvider(provider.provider);
  const plan={steps:[{action:"look_away"},{action:"wait"},{action:"look_back"}],bubble:"嗯？"};
  provider.setResponses([context=>{
    expect(context.messages.map(m=>m.role)).toEqual(["system","user"]);
    expect(context.messages[0]).toMatchObject({toolsAdded:[{name:"mibo_perform"}]});
    expect(context.messages[0]).toMatchObject({content:expect.stringContaining("当前形象：maid")});
    expect(context.messages[1]).toMatchObject({content:JSON.stringify({...touch,persona:desktopPetAccents.maid})});
    return fauxAssistantMessage(fauxToolCall(petDescription.name,plan),{stopReason:"toolUse"});
  }]);
  expect(await directPet(runtime,provider.getModel(),touch,new AbortController().signal)).toEqual(plan);
  expect(provider.state.callCount).toBe(1);
});
it("rejects wrong or multiple tools and ignores an aborted response",async()=>{
  const provider=fauxProvider({provider:"mibo-pet-invalid",models:[{id:"pet"}]});
  const controller=new AbortController();
  for(const reply of [fauxAssistantMessage("hello"),fauxAssistantMessage(fauxToolCall("send",{})),
    fauxAssistantMessage([fauxToolCall("mibo_perform",{}),fauxToolCall("write",{})])]){
    await expect(directPet({completeSimple:async()=>reply},provider.getModel(),touch,controller.signal)).rejects.toThrow();
  }
  controller.abort();
  const stub=vi.fn();
  await expect(directPet({completeSimple:stub},provider.getModel(),touch,controller.signal)).rejects.toThrow();
  expect(stub).not.toHaveBeenCalled();
});
it("routes only to the originating live device; paired desktops may use touches once online",async()=>{
  const root=mkdtempSync(path.join(tmpdir(),"mibo-pet-fixture-"));
  let sender:string|undefined;
  const host=new MiBoLink(root,undefined,(method,args,client)=>{
    sender=client;
    return method==="send"?args[0]:sequence("nod");
  },async()=>({}),()=>{});
  const peers:ReturnType<typeof watchMiBoDevice>[]=[];
  try{
    const url="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
    const owner=host.pair("owner","darwin"),other=host.pair("other","win32");
    const input={method:"pet-direct",args:[touch]};
    await expect(rpcRequest(url,"/chat",owner.credential,input)).rejects.toThrow("管理桌面");
    const own=vi.fn(async()=>true),foreign=vi.fn(async()=>true);
    peers.push(watchMiBoDevice({...owner,url},own),watchMiBoDevice({...other,url},foreign));
    await expect.poll(()=>host.devices().filter(d=>d.online).length).toBe(2);
    await expect(rpcRequest(url,"/chat",other.credential,input)).resolves.toEqual(sequence("nod"));
    await expect(rpcRequest(url,"/chat",owner.credential,input)).resolves.toEqual(sequence("nod"));
    const ticket={id:randomUUID(),persona:"free" as const};
    const typed={method:"send",args:[{text:"wave",petTicket:ticket}]};
    await expect(rpcRequest(url,"/chat","unpaired",typed)).rejects.toThrow();
    await expect(rpcRequest(url,"/chat",other.deviceCredential,{method:"pet-packs",args:[{kind:"list"}]})).rejects.toThrow("请先配对");
    const forged={...typed.args[0],clientId:owner.deviceId};
    await expect(rpcRequest(url,"/chat",other.credential,{method:"send",args:[forged]})).resolves.toEqual(forged);
    expect(sender).toBe(other.deviceId);
    const [,winTool]=petTools(ticket,sender!,host.performDesktopPet.bind(host),"maid");
    const wave=sequence("wave");
    await winTool.execute("gesture",wave,undefined,undefined,{} as never);
    expect(foreign).toHaveBeenCalledWith("perform-pet",{ticket,performance:wave},expect.any(Number),undefined);
    expect(own).not.toHaveBeenCalled();
    foreign.mockClear();
    await expect(rpcRequest(url,"/chat",owner.credential,typed)).resolves.toEqual(typed.args[0]);
    const [,tool]=petTools(ticket,owner.deviceId,(client,payload,s)=>host.request(client,"perform-pet",payload,s),"maid");
    const plan=sequence("wave","nod");
    await tool.execute("gesture",plan,undefined,undefined,{} as never);
    expect(own).toHaveBeenCalledWith("perform-pet",{ticket,performance:plan},expect.any(Number),undefined);
    expect(foreign).not.toHaveBeenCalled();
    peers[1].close();
    await expect.poll(()=>host.device(other.deviceId)?.online).toBe(false);
    await expect(rpcRequest(url,"/chat",other.credential,typed)).resolves.toEqual({text:"wave"});
    await rpcRequest(url,"/revoke",owner.credential,{deviceId:other.deviceId});
    await expect(host.performDesktopPet(other.deviceId,{ticket,performance:plan})).resolves.toBe(false);
  }finally{for(const peer of peers)peer.close();await host.close();rmSync(root,{recursive:true,force:true});}
});
