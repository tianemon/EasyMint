import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, existsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { MiBoUpdateTransaction, newerMiBoUpdate } from "./mibo-supervised-update";
import { effectiveListenerPort } from "./mibo-supervisor";
import { cleanInterruptedMiBoUpdateFiles, updateFolder } from "./mibo-bundle-update";
import { miBoBundledRelease, miBoHostUpdateQuery, type MiBoBundledRelease } from "../../shared/mibo-host-update";

const dirs:string[]=[];
const root=()=>{const dir=mkdtempSync(path.join(os.tmpdir(),"mibo-update-state-"));dirs.push(dir);return dir;};
afterEach(()=>{while(dirs.length)rmSync(dirs.pop()!,{recursive:true,force:true});});
function gate(){let resolve!:()=>void;const wait=new Promise<void>(r=>{resolve=r;});return {wait,resolve};}
const bytes=Buffer.from("test bundle");
const asset:MiBoBundledRelease={schema:2,version:"0.4.1",sha256:createHash("sha256").update(bytes).digest("hex"),size:bytes.length};
const id=randomUUID(),client=randomUUID();
const witness=()=>({instanceId:id,version:"0.4.0"});
function staged(dir:string){
  const key=randomUUID();
  mkdirSync(path.join(dir,"uploads"),{recursive:true});
  writeFileSync(path.join(dir,"uploads",key+".upload"),bytes);
  return key;
}

it("offers a strictly newer local bundle without fetching, only begins after a complete authenticated upload",async()=>{
  const manager=new MiBoUpdateTransaction(root(),"0.4.0",{},witness,()=>true,vi.fn());
  const fetch=vi.spyOn(globalThis,"fetch");
  try{
    expect(await manager.handle(client,id)).not.toHaveProperty("available");
    expect(await manager.handle(client,id,asset)).toMatchObject({phase:"idle",available:asset.version,source:"bundle"});
    await expect(manager.handle(client,id,asset,randomUUID())).rejects.toThrow();
    for(const version of ["0.3.9","0.4.0","0.4.0-dev.1"]){
      expect(await manager.handle(client,id,{...asset,version})).not.toHaveProperty("available");
      await expect(manager.handle(client,id,{...asset,version},randomUUID())).rejects.toThrow("不比当前 MiBo 新");
    }
    expect(fetch).not.toHaveBeenCalled();
  }finally{fetch.mockRestore();}
});

it("compares the actual packaged SemVer, including the legacy runtime digest, and has no URL/path/command shape",()=>{
  expect(newerMiBoUpdate("0.4.1-rc.1","0.4.1-dev.1-deadbeef1234")).toBe(true);
  expect(newerMiBoUpdate("0.4.1","0.4.1-deadbeef1234")).toBe(false);
  expect(newerMiBoUpdate("0.4.1-dev.1","0.4.1")).toBe(false);
  expect(miBoHostUpdateQuery.safeParse({instanceId:id,bundle:asset}).success).toBe(true);
  for(const extra of [{url:"file:///not-a-source"},{path:"."},{command:"serve"},{signature:"no extra field"},{size:Number.MAX_SAFE_INTEGER}]){
    expect(miBoBundledRelease.safeParse({...asset,...extra}).success).toBe(false);
  }
});

it("offers only a newer guard paired with the same or a newer worker, leaving the old status shape unchanged",async()=>{
  const dir=root(),candidate={...asset,version:"0.4.0",guardVersion:"0.1.1"};
  const manager=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,vi.fn(),undefined,undefined,undefined,undefined,
    {version:"0.1.0",transition:undefined});
  const legacy=await manager.handle(client,id,{...candidate,guardVersion:undefined});
  expect(legacy).not.toHaveProperty("available");expect(legacy).not.toHaveProperty("guardVersion");
  expect(await manager.handle(client,id,candidate,undefined,true,true)).toMatchObject({current:"0.4.0",available:"0.4.0",guardVersion:"0.1.0",availableGuard:"0.1.1"});
  expect(await manager.handle(client,id,{...candidate,version:"0.3.9"},undefined,true,true)).not.toHaveProperty("availableGuard");
  const mislabeledEarlierPreview=new MiBoUpdateTransaction(root(),"0.4.0",{},witness,()=>true,vi.fn(),undefined,undefined,undefined,undefined,
    {version:"1.0.0",transition:undefined});
  expect(await mislabeledEarlierPreview.handle(client,id,{...candidate,guardVersion:"0.1.0"},undefined,true,true))
    .toMatchObject({guardVersion:"1.0.0",current:"0.4.0"});
  expect(await mislabeledEarlierPreview.handle(client,id,{...candidate,guardVersion:"0.1.0"},undefined,true,true))
    .not.toHaveProperty("availableGuard");
  const accepted=await manager.reserve(client,id,candidate);
  expect(accepted).toMatchObject({target:"0.4.0",targetGuard:"0.1.1",step:"receiving"});
  expect(JSON.parse(readFileSync(path.join(dir,"progress.json"),"utf8")).last).toMatchObject({target:"0.4.0",targetGuard:"0.1.1"});
  await manager.close();
});

it("rejects revocation between staging and activation; an unrelated desktop can inspect and retry",async()=>{
  const barrier=gate(),promote=vi.fn(async()=>{});let permitted=true;
  const dir=root(),upload=staged(dir);
  const manager=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>permitted,promote,undefined,
    async()=>{await barrier.wait;return asset;});
  expect(await manager.handle(client,id,asset,upload)).toMatchObject({phase:"preparing",current:"0.4.0"});
  permitted=false;barrier.resolve();
  await vi.waitFor(()=>expect(JSON.parse(readFileSync(path.join(dir,"state.json"),"utf8")).phase).toBe("failed"));
  expect(promote).not.toHaveBeenCalled();expect(manager.active).toBeUndefined();
  await expect(manager.handle(client,id,asset)).rejects.toThrow();
  permitted=true;
  expect(await manager.handle(randomUUID(),id,asset)).toMatchObject({phase:"failed",available:asset.version,current:"0.4.0"});
  await manager.close();
  expect(readdirSync(path.join(dir,"uploads"))).toEqual([]);
});

it("repairs interrupted preparation on a fresh process without promoting an unanswered target",async()=>{
  const dir=root(),barrier=gate(),upload=staged(dir);
  const first=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,vi.fn(),undefined,
    async()=>{await barrier.wait;throw Error("stopped");});
  await first.handle(client,id,asset,upload);
  const restored=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,vi.fn());
  expect(await restored.handle(client,id)).toMatchObject({phase:"failed",current:"0.4.0",target:"0.4.1"});
  expect(restored.active).toBeUndefined();barrier.resolve();await first.close();await restored.close();
});

it("retains default 80/443 as well as the ephemeral port reported after --port 0",()=>{
  expect(effectiveListenerPort("https://127.0.0.1:443")).toBe("443");
  expect(effectiveListenerPort("http://[::1]:80")).toBe("80");
  expect(effectiveListenerPort("http://127.0.0.1:54321")).toBe("54321");
});

it("does not erase the previous launcher's selected worker before an in-place launcher replacement is verified",async()=>{
  const dir=root(),active={version:"0.4.1",sha256:"a".repeat(64)}, previous={version:"0.4.0",sha256:"b".repeat(64)};
  const file=path.join(dir,"state.json"),original={schema:1,phase:"succeeded",active,previous};
  writeFileSync(file,JSON.stringify(original));
  const manager=new MiBoUpdateTransaction(dir,"0.4.2",{},witness,()=>true,vi.fn());
  expect(manager.active).toBeUndefined(); // The new launcher should run its bundled worker.
  for(const ref of [active,previous])mkdirSync(path.join(manager.generations,ref.version+"-"+ref.sha256),{recursive:true});
  await manager.prune();
  expect(JSON.parse(readFileSync(file,"utf8"))).toEqual(original);
  expect(readdirSync(manager.generations)).toHaveLength(2);
  // Simulate the installer restoring the previous launcher after a failed start.
  const restored=new MiBoUpdateTransaction(dir,"0.3.9",{},witness,()=>true,vi.fn());
  expect(restored.active).toEqual(active);
});
it("keeps only active and fallback generations and never touches unrelated folders",async()=>{
  const dir=root(),current={version:"0.4.2",sha256:"a".repeat(64)},previous={version:"0.4.1",sha256:"b".repeat(64)};
  writeFileSync(path.join(dir,"state.json"),JSON.stringify({schema:1,phase:"succeeded",active:current,previous}));
  const manager=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,vi.fn());
  const names=[current.version+"-"+current.sha256,previous.version+"-"+previous.sha256,"0.4.0-"+("0".repeat(64)),
    "0.4.3-dev.1-"+("1".repeat(64)),".prepare-aB1234","unrelated"];
  for(const n of names)mkdirSync(path.join(manager.generations,n),{recursive:true});
  await manager.prune();expect(readdirSync(manager.generations).sort()).toEqual([names[0],names[1],"unrelated"].sort());
});

it("retains the previous stable pair, not its previous-previous worker",async()=>{
  const dir=root();
  const before={version:"0.4.1",sha256:"a".repeat(64)},earlier={version:"0.4.0",sha256:"b".repeat(64)};
  const guard={version:"0.4.2",sha256:"c".repeat(64)},current={version:"0.4.3",sha256:"d".repeat(64)};
  writeFileSync(path.join(dir,"state.json"),JSON.stringify({schema:1,phase:"succeeded",active:current,previous:before}));
  writeFileSync(path.join(dir,"guard-state.json"),JSON.stringify({schema:1,active:guard,lastCommit:{updateId:randomUUID(),deviceId:client,instanceId:id,guard,guardVersion:"1.0.1",worker:current,workerVersion:current.version,beforeWorker:before,beforeWorkerVersion:before.version,previousWorker:earlier}}));
  const manager=new MiBoUpdateTransaction(dir,"0.3.0",{},witness,()=>true,vi.fn());
  for(const ref of [guard,current,before,earlier])mkdirSync(path.join(manager.generations,ref.version+"-"+ref.sha256),{recursive:true});
  await manager.prune();expect(readdirSync(manager.generations).sort()).toEqual([guard,current,before].map(r=>r.version+"-"+r.sha256).sort());
});

it("recovers only updater-owned interrupted files, never the committed audit, system data or other downloads",async()=>{
  const data=root(),folder=updateFolder(data),uploads=path.join(folder,"uploads"),uuid=randomUUID();
  mkdirSync(uploads,{recursive:true});
  const keep=[path.join(data,`state.json.${uuid}.tmp`),path.join(folder,"state.json"),path.join(folder,"progress.json"),
    path.join(folder,`other.json.${uuid}.tmp`),path.join(uploads,"download.tar.gz")];
  for(const file of [...keep,path.join(folder,`state.json.${uuid}.tmp`),path.join(folder,`progress.json.${uuid}.tmp`),
    path.join(uploads,`${uuid}.upload`),path.join(uploads,`${uuid}.verified`)])writeFileSync(file,"fixture");
  await cleanInterruptedMiBoUpdateFiles(folder);
  for(const file of keep)expect(readFileSync(file,"utf8")).toBe("fixture");
  expect(readdirSync(uploads)).toEqual(["download.tar.gz"]);
  expect(readdirSync(folder).sort()).toEqual([`other.json.${uuid}.tmp`,"progress.json","state.json","uploads"].sort());
});

it("does not follow replaced update directories or unlink unrelated entries of the wrong type",async()=>{
  const dir=root(),outside=root(),key=randomUUID(),stage=".prepare-abC123",upload=key+".upload",target=path.join(outside,stage);
  mkdirSync(target);writeFileSync(path.join(target,"mine"),"keep");writeFileSync(path.join(outside,upload),"keep");
  const type=process.platform==="win32"?"junction":"dir";
  symlinkSync(outside,path.join(dir,"uploads"),type);symlinkSync(outside,path.join(dir,"versions"),type);
  const manager=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,vi.fn());
  await manager.prune();await cleanInterruptedMiBoUpdateFiles(dir);
  expect(readFileSync(path.join(target,"mine"),"utf8")).toBe("keep");expect(readFileSync(path.join(outside,upload),"utf8")).toBe("keep");
  const loose=root();mkdirSync(path.join(loose,"versions"));writeFileSync(path.join(loose,"versions",stage),"different type");
  const linked=path.join(loose,"versions",".prepare-zzz123");symlinkSync(target,linked,type);
  await new MiBoUpdateTransaction(loose,"0.4.0",{},witness,()=>true,vi.fn()).prune();expect(existsSync(linked)).toBe(true);
  expect(readFileSync(path.join(loose,"versions",stage),"utf8")).toBe("different type");
});

it("persists the authenticated actor and failure stage when the upload stops, without changing the legacy wire",async()=>{
  const dir=root(),name="Fixture second paired PC";
  const manager=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,vi.fn(),undefined,undefined,(deviceId)=>({deviceId,label:name}));
  const accepted=await manager.reserve(client,id,asset),updateId=accepted.updateId!;
  expect(accepted).toMatchObject({phase:"preparing",step:"receiving",triggeredBy:{deviceId:client,label:name}});
  expect(await manager.reserve(randomUUID(),id,asset)).not.toHaveProperty("updateId");
  manager.receiveBytes(randomUUID(),id,updateId,4);
  expect((await manager.handle(client,id,asset,undefined,true)).transfer?.receivedBytes).toBe(0);
  manager.receiveBytes(client,id,updateId,7);
  expect(await manager.handle(client,id,asset,undefined,true)).toMatchObject({updateId,transfer:{receivedBytes:7,totalBytes:bytes.length}});
  expect(await manager.handle(client,id,asset)).not.toHaveProperty("triggeredBy");
  manager.receiveFailed(client,id,updateId,"interrupted");
  const fresh=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,vi.fn());
  const failed=await fresh.handle(client,id,asset,undefined,true);
  expect(failed).toMatchObject({updateId,phase:"failed",failedStep:"receiving",triggeredBy:{deviceId:client,label:name}});
  expect(failed.rollback).toBeUndefined();
  expect(JSON.parse(readFileSync(path.join(dir,"progress.json"),"utf8")).events).toEqual([]);
});

it("records a worker lost during receive and lets its replacement accept a fresh upload",async()=>{
  const dir=root(),manager=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,vi.fn());
  const accepted=await manager.reserve(client,id,asset);
  const uploadDir=path.join(dir,"uploads");
  mkdirSync(uploadDir);
  writeFileSync(path.join(uploadDir,accepted.updateId+".upload"),bytes.subarray(0,3));
  const other=path.join(uploadDir,randomUUID()+".verified");
  writeFileSync(other,bytes);
  await manager.interruptReceive();
  expect(await manager.handle(client,id,asset,undefined,true)).toMatchObject({
    updateId:accepted.updateId,phase:"failed",failedStep:"receiving",available:asset.version,
  });
  expect(readdirSync(uploadDir)).toEqual([path.basename(other)]);
  const replacement=await manager.reserve(randomUUID(),id,asset);
  expect(replacement.updateId).toBeDefined();
  expect(replacement.updateId).not.toBe(accepted.updateId);
  await manager.close();
});

it("does not mark rollback successful before the supervisor witnesses a ready old worker",async()=>{
  const dir=root(),upload=staged(dir),during=gate();
  const first=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,
    async()=>{await during.wait;throw Error("simulated lost supervisor");},undefined,
    async(_base,_manifest,_archive,_env,_signal,step)=>{step("unpacking");step("installing");return asset;});
  await first.handle(client,id,asset,upload);
  await vi.waitFor(()=>expect(JSON.parse(readFileSync(path.join(dir,"state.json"),"utf8")).phase).toBe("restarting"));
  const restored=new MiBoUpdateTransaction(dir,"0.4.0",{},witness,()=>true,vi.fn());
  expect(restored.recoveryRequired).toBe(true);
  expect(await restored.handle(client,id,asset,undefined,true)).toMatchObject({failedStep:"restarting",phase:"failed"});
  expect((await restored.handle(client,id,asset,undefined,true)).rollback).toBeUndefined();
  // A later launch or an incoming status query must not manufacture a rollback result.
  expect(restored.snapshot(id).rollback).toBeUndefined();
  during.resolve();await first.close();
});
