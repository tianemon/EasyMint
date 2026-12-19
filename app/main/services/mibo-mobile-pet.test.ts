import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {once} from "node:events";
import {tmpdir} from "node:os";
import path from "node:path";
import {WebSocket} from "ws";
import {expect,it,vi} from "vitest";
import {petTools} from "./mibo-pet";
import {callPetMcp} from "./mibo-pet-mcp";
import {MiBoLink,rpcRequest} from "./mibo-link";

it("offers only portable motions to the Android stage and rejects reserved events",async()=>{
  const deliver=vi.fn(async()=>{});
  const stage={avatar:"maid",protocol:2,persona:"free",mobile:true,deliver} as const;
  const caps=JSON.parse(await callPetMcp(stage,"mibo_pet_capabilities",{}));
  expect(caps.avatar).toBe("maid");
  expect(caps.actions).toContain("wave");
  expect(caps.actions).not.toContain("sit");
  expect(caps.presets.take_seat).toBeUndefined();
  for(const action of ["catch","chair_in","sit","clip","take_seat","working"])
    await expect(callPetMcp(stage,"mibo_perform",{steps:[{action}]})).rejects.toThrow();
  expect(deliver).not.toHaveBeenCalled();
  await expect(callPetMcp(stage,"mibo_perform",{steps:[{action:"greet"}]})).resolves.toContain("手机");
  expect(deliver.mock.calls[0]).toEqual([{steps:[{action:"bow"},{action:"smile"}]},expect.anything()]);
});

it("admits a phone only on its own paired foreground socket, waiting for the first-frame receipt",async()=>{
  const root=mkdtempSync(path.join(tmpdir(),"mibo-mobile-fixture-"));
  const host=new MiBoLink(root,undefined,(_method,args)=>args[0],async()=>({}),()=>{});
  let ws:WebSocket|undefined;
  try{
    const url="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
    const phone=host.pair("phone"),other=host.pair("other");
    ws=new WebSocket(url.replace("http","ws")+"/events",{headers:{authorization:"Bearer "+phone.credential}});
    await once(ws,"open");
    const id=randomUUID(),generation=randomUUID(),subscriptionId=randomUUID();
    const ticket={id,persona:"free",protocol:2,phone:{generation,subscriptionId}} as const;
    const data={text:"wave",requestId:id,boundary:{generation}};
    const post=(token:string)=>rpcRequest(url,"/chat",token,{method:"send",args:[{...data,petTicket:ticket}]});
    await expect(post(phone.credential)).resolves.toEqual(data);
    ws.send(JSON.stringify({channel:"mintbot:pet-throw-subscribe",value:{active:true,generation,subscriptionId,actions:true}}));
    await expect.poll(()=>post(phone.credential)).toEqual({...data,petTicket:ticket});
    await expect(post(other.credential)).resolves.toEqual(data);
    const [,tool]=petTools(ticket,phone.deviceId,(device,payload,signal)=>host.performMobilePet(device,payload,signal),"maid");
    const plan={steps:[{action:"wave",side:"both",parallel:[{action:"smile"}]}]};
    const frame=once(ws,"message");
    const delivery=tool.execute("action",plan,undefined,undefined,{} as never);
    const [message]=await frame;
    expect(JSON.parse(message.toString())).toEqual({channel:"mintbot:pet-perform",
      value:{id,subscriptionId,generation,performance:plan}});
    ws.send(JSON.stringify({channel:"mintbot:pet-receipt",value:{id,subscriptionId:randomUUID(),started:false}}));
    ws.send(JSON.stringify({channel:"mintbot:pet-receipt",value:{id,subscriptionId,started:true}}));
    expect((await delivery).details).toEqual({accepted:true});
    const waiting=once(ws,"message");
    const next=host.performMobilePet(phone.deviceId,{ticket:{...ticket,id:randomUUID()},performance:{steps:[{action:"nod"}]}});
    await waiting;
    ws.send(JSON.stringify({channel:"mintbot:pet-throw-subscribe",value:{active:false}}));
    await expect(next).resolves.toBe(false);
    await expect(post(phone.credential)).resolves.toEqual(data);
  }finally{ws?.terminate();await host.close();rmSync(root,{recursive:true,force:true});}
});
