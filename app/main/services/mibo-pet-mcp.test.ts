import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
import {expect,it,vi} from "vitest";
import {localPet,petAvatars,petPersonas,petParts,petPresets,petStepDuration,sequence} from "../../shared/mibo-pet";
import {petTools} from "./mibo-pet";
import {callPetMcp,petServer,type PetStage} from "./mibo-pet-mcp";
import {cleanPerformance,loadPetMount,petPackName} from "./mibo-pet-score";

const modern:PetStage={avatar:"catgirl",persona:"lively",protocol:2};
const dance={
  steps:[
    {action:"glance",target:"up",intensity:.45,delayMs:60,holdMs:200,easing:"ease_in"},
    {action:"wave",side:"left",intensity:.7,durationMs:980,repeat:2,easing:"smooth",
      parallel:[{action:"blink",side:"right"},{action:"smile",intensity:.5},{action:"nod"}]},
  ],bubble:"嘿！",
};
it("lists only the scoped MCP catalog and sends a timed, layered score through real tools/call",async()=>{
  const deliver=vi.fn(async()=>{});
  const server=await petServer({...modern,deliver});
  const client=new Client({name:"test",version:"1"});
  const [local,remote]=InMemoryTransport.createLinkedPair();
  try{
    await server.connect(remote);
    await client.connect(local);
    const {tools}=await client.listTools();
    expect(tools.map(t=>t.name)).toEqual(["mibo_pet_capabilities","mibo_perform"]);
    expect(JSON.stringify(tools[1].inputSchema)).toContain("parallel");
    const result=await client.callTool({name:"mibo_pet_capabilities",arguments:{}});
    expect(result.content).toEqual([{type:"text",text:expect.stringContaining('"avatar":"catgirl"')}]);
    expect(deliver).not.toHaveBeenCalled();
    await expect(client.callTool({name:"device_files",arguments:{}})).rejects.toThrow();
    await expect(client.callTool({name:"mibo_pet_capabilities",arguments:{clientId:"foreign"}})).rejects.toThrow();
    await client.callTool({name:"mibo_perform",arguments:dance});
    expect(deliver).toHaveBeenCalledExactlyOnceWith(dance,expect.any(AbortSignal));
    expect(cleanPerformance(dance).steps.reduce((n,s)=>n+petStepDuration(s),0)).toBe(2840);
  }finally{await Promise.allSettled([client.close(),server.close()]);}
});
it("cannot request work, files, statuses, or a different device from the touch stage",async()=>{
  await expect(callPetMcp(modern,"mibo_pet_capabilities",{})).rejects.toThrow();
  for(const action of ["eval","complete","working","throw_file","write_file"])
    await expect(callPetMcp(modern,"mibo_perform",{steps:[{action}]})).rejects.toThrow();
  await expect(callPetMcp(modern,"mibo_perform",{...dance,deviceId:"x"})).rejects.toThrow();
  expect(JSON.parse(await callPetMcp(modern,"mibo_perform",dance))).toEqual(dance);
});
it("rejects layer collisions, invalid arguments, impossible chair changes and excessive total time",()=>{
  for(const step of [
    {action:"wave",parallel:[{action:"offer_hand"}]},
    {action:"nod",parallel:[{action:"glance",target:"left"}]},
    {action:"blink",parallel:[{action:"blink",side:"left"}]},
    {action:"blink",parallel:[{action:"chair_out"}]},
    {action:"glance"},{action:"bow",side:"both"},{action:"wave",target:"right"},
    {action:"smile",durationMs:0},{action:"wait",intensity:.5},{action:"look_away",repeat:3},
    {action:"blink",intensity:1.1},{action:"wave",repeat:5},{action:"wave",js:"code()"},
    {action:"tilt",parallel:[{action:"blink",durationMs:300}]},
  ])expect(()=>cleanPerformance({steps:[step]})).toThrow();
  expect(()=>cleanPerformance({steps:[{action:"wave",side:"right",parallel:[{action:"offer_hand",side:"left"}]}]})).not.toThrow();
  const slow={action:"wave",durationMs:3000,holdMs:2000,repeat:3};
  expect(()=>cleanPerformance({steps:[slow,slow]})).not.toThrow();
  expect(()=>cleanPerformance({steps:[slow,slow,{action:"chair_in"}]})).toThrow();
  expect(()=>cleanPerformance({steps:[{action:"chair_in"},{action:"sit"},{action:"chair_out"}]})).toThrow();
});
it("preserves the old performer without sending it timing parameters or unsupported actions",async()=>{
  const stage={...modern,protocol:undefined,deliver:vi.fn(async()=>{})};
  for(const score of [dance,{steps:[{action:"glance",target:"left"}]},{steps:[{action:"wave",durationMs:720}]},
    {steps:Array(9).fill({action:"wave"})},{steps:[{action:"take_seat"},{action:"greet"}]}])
    await expect(callPetMcp(stage,"mibo_perform",score)).rejects.toThrow();
  expect(stage.deliver).not.toHaveBeenCalled();
  await callPetMcp(stage,"mibo_perform",sequence("wave","blink"));
  expect(stage.deliver).toHaveBeenCalledExactlyOnceWith(sequence("wave","blink"),expect.any(AbortSignal));
});
it("validates mounted packages, lists IDs, expands them and validates the combined timeline",async()=>{
  const base=mkdtempSync(path.join(tmpdir(),"mibo-clips-"));
  try{
    const file=path.join(base,petPackName);
    const clip={id:"hello",steps:dance.steps};
    expect((await loadPetMount(base)).state).toBe("empty");
    for(const pack of [{version:2,clips:[clip]},{version:1,clips:[clip,clip]},
      {version:1,clips:[{...clip,id:"../x"}]},{version:1,clips:[{...clip,script:"eval()"}]},
      {version:1,clips:[{...clip,steps:[{action:"clip",clipId:"hello"}]}]},"x".repeat(65537)]) {
      writeFileSync(file,JSON.stringify(pack));
      expect((await loadPetMount(base)).state).toBe("invalid");
    }
    writeFileSync(file,JSON.stringify({version:1,clips:[clip]}));
    const stage={...modern,mount:await loadPetMount(base),deliver:vi.fn(async()=>{})};
    const caps=JSON.parse(await callPetMcp(stage,"mibo_pet_capabilities",{}));
    expect(caps.clipIds).toEqual(["hello"]);
    const use={action:"clip",clipId:"hello"};
    await expect(callPetMcp(stage,"mibo_perform",{steps:[{...use,clipId:"../x"}]})).rejects.toThrow();
    await expect(callPetMcp(stage,"mibo_perform",{steps:Array(9).fill(use)})).rejects.toThrow();
    await callPetMcp(stage,"mibo_perform",{steps:[use,{action:"wave"}]});
    expect(stage.deliver).toHaveBeenCalledExactlyOnceWith({steps:[...dance.steps,{action:"wave"}]},expect.any(AbortSignal));
    if(process.platform!=="win32"){
      rmSync(file);symlinkSync("not-a-pack",file);
      expect((await loadPetMount(base)).state).toBe("invalid");
    }
  }finally{rmSync(base,{recursive:true,force:true});}
});
it("offers distinct avatar signatures while preserving all local fallback sequences",async()=>{
  const greetings=new Set();
  for(const avatar of petAvatars) {
    for(const persona of petPersonas)for(const part of petParts)for(let i=0;i<6;i++)
      cleanPerformance(localPet({persona,part,locale:"zh"},i,avatar));
    for(const action of petPresets){
      const result=await callPetMcp({...modern,avatar},"mibo_perform",{steps:[{action}]});
      if(action==="greet")greetings.add(result);
      cleanPerformance(JSON.parse(result));
    }
  }
  expect(greetings.size).toBe(6);
});
it("consumes at most one live turn ticket and propagates cancellation or explicit refusal",async()=>{
  const ticket={id:randomUUID(),persona:"free" as const,protocol:2 as const};
  const send=vi.fn(async()=>true);
  const [,perform]=petTools(ticket,"origin",send,"maid");
  const invoke=(signal?:AbortSignal)=>perform.execute("test",dance,signal,undefined,{} as never);
  await expect(invoke(AbortSignal.abort())).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  const attempts=await Promise.allSettled([invoke(),invoke()]);
  expect(attempts.filter(a=>a.status==="fulfilled")).toHaveLength(1);
  expect(send).toHaveBeenCalledExactlyOnceWith("origin",{ticket,performance:dance},expect.any(AbortSignal));
  const [,refuse]=petTools(ticket,"origin",async()=>false,"maid");
  await expect(refuse.execute("test",dance,undefined,undefined,{} as never)).rejects.toThrow();
});

it("negotiates whole-body emotions without exposing them to older or mobile renderers",async()=>{
  const stage={...modern,emotions:true as const};
  const plan={steps:[{action:"angry",intensity:.8},{action:"sulk"},{action:"surprise"},{action:"joy"}]};
  expect(JSON.parse(await callPetMcp(stage,"mibo_perform",plan))).toEqual(plan);
  for(const older of [modern,{...stage,mobile:true},{...modern,protocol:undefined}])
    await expect(callPetMcp(older,"mibo_perform",plan)).rejects.toThrow();
  expect(()=>cleanPerformance(sequence("chair_in","sit","angry"))).toThrow();
  expect(()=>cleanPerformance({steps:[{action:"sulk",parallel:[{action:"wave"}]}]})).toThrow();
});

it("only offers inert props to a negotiated desktop ticket (including mounted clips)",async()=>{
  const actions=sequence("offer_rose","offer_bouquet","rip_icon","hammer_crack","glass_climb");
  const old={...modern,emotions:true as const};
  const next={...old,props:true as const};
  expect(JSON.parse(await callPetMcp(next,"mibo_perform",actions))).toEqual(actions);
  for(const stage of [old,modern,{...next,mobile:true},{...next,protocol:undefined}]){
    await expect(callPetMcp(stage,"mibo_perform",actions)).rejects.toThrow();
    const caps=JSON.parse(await callPetMcp({...stage,deliver:vi.fn()},"mibo_pet_capabilities",{}));
    expect(caps.actions).not.toContain("offer_rose");
  }
  const mount={state:"ready" as const,clips:new Map([["roses",actions.steps]])};
  await expect(callPetMcp({...old,mount},"mibo_perform",{steps:[{action:"clip",clipId:"roses"}]})).rejects.toThrow();
  expect(()=>cleanPerformance(sequence("chair_in","offer_bouquet"))).toThrow();
  expect(()=>cleanPerformance({steps:[{action:"rip_icon",parallel:[{action:"smile"}]}]})).toThrow();
  expect(()=>cleanPerformance({steps:[{action:"rip_icon",path:"fake.txt"}]})).toThrow();
});

it("shares desktop routines between preview, wheel and MCP without leaking them to legacy or mobile clients",async()=>{
  const {wheelGroups,petRoutine}=await import("../../shared/mibo-pet-choices");
  const {desktopPetAccents,desktopPresets}=await import("../../shared/mibo-pet");
  for(const avatar of petAvatars){
    const persona=desktopPetAccents[avatar],stage={...modern,avatar,persona};
    for(const id of Object.values(wheelGroups).flat())cleanPerformance(petRoutine(id,avatar,persona,"zh"));
    for(const action of desktopPresets){
      const expected=petRoutine(action,avatar,persona,"zh");
      const result=JSON.parse(await callPetMcp(stage,"mibo_perform",{steps:[{action}]}));
      expect(result.steps).toEqual(expected.steps);
    }
  }
  const deliver=vi.fn(async()=>{});
  for(const stage of [{...modern,mobile:true},{...modern,protocol:undefined}]){
    const caps=JSON.parse(await callPetMcp({...stage,deliver},"mibo_pet_capabilities",{}));
    for(const action of wheelGroups.routines){
      expect(caps.presets[action]).toBeUndefined();
      await expect(callPetMcp({...stage,deliver},"mibo_perform",{steps:[{action}]})).rejects.toThrow();
    }
  }
  expect(deliver).not.toHaveBeenCalled();
});
