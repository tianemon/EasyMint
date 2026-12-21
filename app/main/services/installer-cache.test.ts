import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {afterEach,expect,it} from "vitest";
import {inspectInstallerCache,reclaimInstalledArtifact,clearInstallerDownloads,type InstallerState} from "./installer-cache";
const homes:string[]=[];
afterEach(()=>{for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});});
function fixture(options:Partial<InstallerState>={},target="1.2.3"){
  const home=mkdtempSync(path.join(os.tmpdir(),"em-updater-cache-fixture-"));homes.push(home);
  const root=path.join(home,"cache"),pending=path.join(root,"pending");mkdirSync(pending,{recursive:true});
  const state:InstallerState={root,version:"1.2.3",platform:"win32",arch:"x64",packaged:true,busy:()=>false,...options};
  const name=state.platform==="win32" ? `EasyMint-windows-${state.arch}-${target}.exe` : `EasyMint-macos-${state.arch}-${target}.zip`;
  const file=path.join(pending,name),info=path.join(pending,"update-info.json"),buf=Buffer.alloc(8192,17);
  writeFileSync(file,buf);
  writeFileSync(info,JSON.stringify({fileName:name,sha512:createHash("sha512").update(buf).digest("base64")}));
  return {home,root,pending,state,file,info,name,buf};
}
it.each(["win32","darwin"] as const)("reclaims only the installed, verified %s artifact and its own receipt",async platform=>{
  const f=fixture({platform});writeFileSync(path.join(f.root,platform==="win32"?"installer.exe":"update.zip"),"base");
  writeFileSync(path.join(f.pending,"temp-new"),"later");writeFileSync(path.join(f.root,"ignored.txt"),"old");
  const metaSize=readFileSync(f.info).length;
  expect(inspectInstallerCache(f.state)).toEqual({active:false,base:4,pending:5,inFlight:0,other:3,recovery:0,reclaimable:f.buf.length+metaSize,total:f.buf.length+metaSize+12,incomplete:false});
  expect(await reclaimInstalledArtifact(f.state)).toEqual({cleaned:[f.file,f.info],errors:[]});
  expect(inspectInstallerCache(f.state)).toMatchObject({base:4,pending:5,other:3,reclaimable:0,total:12});
  expect(await reclaimInstalledArtifact(f.state)).toEqual({cleaned:[],errors:[]});
});
it("retains retry, dev, future version, other architecture and download in flight",async()=>{
  for(const [changes,old] of [[{},"1.2.4"],[{packaged:false},"1.2.3"],[{busy:()=>true},"1.2.3"]] as const){
    const f=fixture(changes,old);expect(inspectInstallerCache(f.state).reclaimable).toBe(0);
    expect((await reclaimInstalledArtifact(f.state)).cleaned).toEqual([]);expect(existsSync(f.file)).toBe(true);
  }
  const f=fixture();f.state.arch="arm64";expect((await reclaimInstalledArtifact(f.state)).cleaned).toEqual([]);
});
it("keeps previous versions automatically; manual clear abandons all downloaded cache files",async()=>{
  const f=fixture({},"1.2.2");
  expect((await reclaimInstalledArtifact(f.state)).cleaned).toEqual([]);
  writeFileSync(path.join(f.root,"installer.exe"),"diff");
  writeFileSync(path.join(f.root,"arbitrary-cache-file"),"old");
  expect(clearInstallerDownloads(f.state).errors).toEqual([]);
  expect(inspectInstallerCache(f.state).total).toBe(0);
});
it.each(["1.2.3-dev.15","1.2.3-rc.1","1.2.3"])("manual clear works for %s including a pending newer update and an invalid receipt",version=>{
  const f=fixture({version},"1.2.4");
  writeFileSync(f.info,"invalid receipt");
  writeFileSync(path.join(f.root,"installer.exe"),"diff");
  expect(clearInstallerDownloads(f.state).errors).toEqual([]);
  expect(inspectInstallerCache(f.state).total).toBe(0);
});
it("leaves only Mac installation recovery records when explicitly clearing the downloads",()=>{
  const f=fixture({platform:"darwin",version:"1.2.3-dev.15"},"1.2.4");
  const work=path.join(f.root,"install-00000000-0000-4000-8000-000000000001");
  mkdirSync(work);
  writeFileSync(path.join(work,"install.json"),"recovery state");
  writeFileSync(path.join(f.root,"update.zip"),"diff");
  expect(clearInstallerDownloads(f.state).errors).toEqual([]);
  expect(inspectInstallerCache(f.state)).toMatchObject({total:14,recovery:14,pending:0,base:0});
  expect(readFileSync(path.join(work,"install.json"),"utf8")).toBe("recovery state");
});
it("does not follow links to files outside the updater cache during manual clear",()=>{
  const f=fixture(),outside=path.join(f.home,"outside"),alias=path.join(f.home,"cache-alias");
  writeFileSync(outside,"keep");
  symlinkSync(outside,path.join(f.pending,"link"));
  symlinkSync(f.root,alias,"dir");
  expect(clearInstallerDownloads({...f.state,root:alias}).errors).toHaveLength(1);
  expect(clearInstallerDownloads(f.state).errors).toEqual([]);
  expect(readFileSync(outside,"utf8")).toBe("keep");
});
it("does not delete files during an actual running updater operation",()=>{
  const f=fixture({busy:()=>true});
  expect(clearInstallerDownloads(f.state).errors).toHaveLength(1);
  expect(existsSync(f.file)).toBe(true);
});
it("does not delete when bytes, metadata, path ownership or lifecycle are uncertain",async()=>{
  const f=fixture();writeFileSync(f.file,"bad");expect((await reclaimInstalledArtifact(f.state)).errors).toHaveLength(1);expect(existsSync(f.info)).toBe(true);
  const outside=path.join(f.home,"outside");writeFileSync(outside,"precious");
  rmSync(f.file);symlinkSync(outside,f.file);expect(inspectInstallerCache(f.state).reclaimable).toBe(0);
  expect((await reclaimInstalledArtifact(f.state)).cleaned).toEqual([]);expect(readFileSync(outside,"utf8")).toBe("precious");
  rmSync(f.file);writeFileSync(f.file,f.buf);writeFileSync(f.info,JSON.stringify({fileName:"../"+f.name,sha512:"bad"}));
  expect((await reclaimInstalledArtifact(f.state)).cleaned).toEqual([]);
  writeFileSync(f.info,"{");expect(inspectInstallerCache(f.state).reclaimable).toBe(0);expect(existsSync(f.file)).toBe(true);
  const start=fixture();let calls=0;start.state.busy=()=>++calls>1;
  expect((await reclaimInstalledArtifact(start.state)).cleaned).toEqual([]);expect(existsSync(start.file)).toBe(true);
});
it("does not inspect a junction/symlinked pending folder or root",async()=>{
  const f=fixture(),alias=path.join(f.home,"alias");
  symlinkSync(f.root,alias,"dir");
  expect(inspectInstallerCache({...f.state,root:alias}).total).toBe(0);
  expect((await reclaimInstalledArtifact({...f.state,root:alias})).cleaned).toEqual([]);
  const other=path.join(f.home,"other");mkdirSync(other);symlinkSync(f.pending,path.join(other,"pending"),"dir");
  expect(inspectInstallerCache({...f.state,root:other}).total).toBe(0);
  expect((await reclaimInstalledArtifact({...f.state,root:other})).cleaned).toEqual([]);
});

it("attributes exact temporary downloads to active work and never clears them",async()=>{
  const f=fixture({busy:()=>true,downloading:()=>true});writeFileSync(path.join(f.pending,"temp-"+f.name),"stream");
  expect(inspectInstallerCache(f.state)).toMatchObject({inFlight:6,reclaimable:0,active:true});
  expect((await reclaimInstalledArtifact(f.state)).cleaned).toEqual([]);
});

it("only restores the Mac pending ZIP at its canonical SDK path",async()=>{
  const {isPendingMacArtifact}=await import("./installer-cache");
  const f=fixture({platform:"darwin"});expect(isPendingMacArtifact(f.root,"1.2.3",f.file)).toBe(true);
  expect(isPendingMacArtifact(f.root,"1.2.3",path.join(f.home,f.name))).toBe(false);
  expect(isPendingMacArtifact(f.root,"1.2.4",f.file)).toBe(false);
});

it("preserves electron-updater's actual persisted state for offline reattachment after a failed install",async()=>{
  const {createRequire}=await import("node:module");
  const load=createRequire(path.resolve("package.json"));
  const {DownloadedUpdateHelper}=load("electron-updater/out/DownloadedUpdateHelper");
  const f=fixture({version:"1.0.0"}),sha512=createHash("sha512").update(f.buf).digest("base64");
  const logger={info:()=>{},warn:()=>{},debug:()=>{}};
  const fileInfo={info:{sha512,url:f.name}},release={version:"1.2.3"};
  const downloader=new DownloadedUpdateHelper(f.root);
  await downloader.setDownloadedFile(f.file,null,release,fileInfo,f.name,true);
  expect((await reclaimInstalledArtifact(f.state)).cleaned).toEqual([]);
  const restart=new DownloadedUpdateHelper(f.root);
  expect(await restart.validateDownloadedPath(f.file,release,fileInfo,logger)).toBe(f.file);
  expect(inspectInstallerCache(f.state).pending).toBe(f.buf.length+readFileSync(f.info).length);
  f.state.version="1.2.3";expect((await reclaimInstalledArtifact(f.state)).cleaned).toEqual([f.file,f.info]);
});
