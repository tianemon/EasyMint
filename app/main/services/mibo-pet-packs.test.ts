import {mkdtempSync,rmSync,writeFileSync,readFileSync,symlinkSync,linkSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {tmpdir} from "node:os";
import path from "node:path";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {callPetMcp} from "./mibo-pet-mcp";
import {loadPetMount,managePetPacks,petPackName} from "./mibo-pet-packs";

let base:string;
beforeEach(()=>{base=mkdtempSync(path.join(tmpdir(),"mibo-pack-"));});
afterEach(()=>rmSync(base,{recursive:true,force:true}));
const sample={version:1,id:"charm",release:1,clips:[{id:"greeting",steps:[{action:"wave"}]}]};
const list=()=>managePetPacks(base,{kind:"list"});
const install=(pack:unknown,revision=list().revision)=>managePetPacks(base,{kind:"install",pack,revision});

it("installs generated packs alongside legacy actions, replays via MCP and revokes existing mounts on uninstall",async()=>{
  const original=path.join(base,petPackName);
  const prior=JSON.stringify({version:1,clips:[{id:"original",steps:[{action:"nod"}]}]});
  writeFileSync(original,prior);
  // Only the repository's own fixed example generator runs in this test, outside the app.
  const generated=JSON.parse(execFileSync(process.execPath,["scripts/mibo-pet-pack-example.mjs"],{encoding:"utf8"}));
  install(generated);
  const both=install(sample);
  const deliver=vi.fn(async()=>{});
  const stage={avatar:"maid" as const,persona:"free" as const,protocol:2 as const,mount:await loadPetMount(base),deliver};
  const ids=JSON.parse(await callPetMcp(stage,"mibo_pet_capabilities",{})).clipIds;
  expect(ids).toEqual(["original","hello_left","hello_right","greeting"]);
  const plan={steps:[{action:"clip",clipId:"hello_left"}]};
  await callPetMcp(stage,"mibo_perform",plan);
  expect(deliver).toHaveBeenCalledWith({steps:generated.clips[0].steps},expect.any(AbortSignal));
  const removed=managePetPacks(base,{kind:"remove",revision:both.revision,id:"hello"});
  expect(removed.active).toEqual([sample]);
  await expect(callPetMcp(stage,"mibo_perform",plan)).rejects.toThrow();
  expect(deliver).toHaveBeenCalledOnce();
  expect((await loadPetMount(base)).clips.has("hello_left")).toBe(false);
  expect(managePetPacks(base,{kind:"undo",revision:removed.revision}).active).toEqual(both.active);
  expect(readFileSync(original,"utf8")).toBe(prior);
});

it("checks revision, release and aggregate clip limits; rolls back an update once",()=>{
  const first=install(sample);
  expect(()=>install(sample)).toThrow("更高版本");
  expect(()=>install({...sample,id:"other"})).toThrow("重复");
  const many={...sample,id:"extra",clips:Array.from({length:32},(_,i)=>({id:"clip"+i,steps:[{action:"nod"}]}))};
  expect(()=>install(many)).toThrow("容量");
  const update=install({...sample,release:2,clips:[{id:"new",steps:[{action:"blink"}]}]});
  expect(()=>managePetPacks(base,{kind:"remove",id:sample.id,revision:first.revision})).toThrow("刷新");
  expect(list().active[0].release).toBe(2);
  const restored=managePetPacks(base,{kind:"undo",revision:update.revision});
  expect(restored.active).toEqual([sample]);
  expect(()=>managePetPacks(base,{kind:"undo",revision:restored.revision})).toThrow("没有");
});
it("rejects executable fields, arbitrary names, recursive clips, invalid timelines and oversize content",()=>{
  const first=install(sample);
  for(const value of [{script:"hello"},{id:"../bad"},{version:2},{clips:[{id:"foo",url:"bad",steps:[{action:"nod"}]}]},
    {clips:[{id:"foo",steps:[{action:"clip",clipId:"foo"}]}]},{clips:[{id:"foo",steps:[{action:"sit"}]}]},
    {clips:[{id:"foo",steps:Array(3).fill({action:"wave",durationMs:3000,repeat:4})}]},
    {clips:Array.from({length:32},(_,i)=>({id:"large"+i,steps:Array(16).fill({action:"wave",durationMs:840,side:"left",
      intensity:.6,parallel:[{action:"blink",intensity:.45,side:"right"},{action:"smile"}]})}))}]){
    expect(()=>install({...sample,release:2,...value})).toThrow();
    expect(list()).toMatchObject({revision:first.revision,active:[sample]});
  }
});
it("leaves damaged or linked registries untouched",async()=>{
  const target=path.join(base,"mibo-pet-installed.json");
  writeFileSync(target,"not JSON");
  expect(()=>install(sample,"empty")).toThrow();
  expect(readFileSync(target,"utf8")).toBe("not JSON");
  rmSync(target);
  const unrelated=path.join(base,"other");
  writeFileSync(unrelated,"{}");
  linkSync(unrelated,target);
  expect(()=>install(sample,"empty")).toThrow();
  if(process.platform!=="win32"){
    rmSync(target);symlinkSync(unrelated,target);
    expect(()=>install(sample,"empty")).toThrow();
  }
  expect((await loadPetMount(base)).state).toBe("invalid");
  expect(readFileSync(unrelated,"utf8")).toBe("{}");
});

it("round-trips every showcase clip through the existing version 1 store and respects prop negotiation",async()=>{
  const pack=JSON.parse(execFileSync(process.execPath,["scripts/mibo-pet-pack-example.mjs","--stage"],{encoding:"utf8"}));
  const view=install(pack);
  expect(view.active[0]!.clips).toHaveLength(8);
  const mount=await loadPetMount(base);
  const stage={avatar:"builder",persona:"professional",protocol:2,emotions:true,props:true,mount} as const;
  for(const [clipId,steps] of mount.clips){
    const raw={steps:[{action:"clip",clipId}]};
    const response=await callPetMcp(stage,"mibo_perform",raw);
    expect(JSON.parse(response).steps).toEqual(steps);
    if(clipId==="stage_iron")await expect(callPetMcp({...stage,props:undefined},"mibo_perform",raw)).rejects.toThrow();
  }
  expect(mount.clips.size).toBe(8);
});
