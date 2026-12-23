import {mkdtempSync,mkdirSync,readdirSync,readFileSync,writeFileSync,rmSync,symlinkSync,linkSync,renameSync} from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {expect,it,vi} from "vitest";
import {ordinaryDeviceFiles,validateOrdinaryFolder,isWindowsDataVolumeRoot} from "./mibo-ordinary-files";
import {miBoDeviceGrants} from "./mibo-device-grants";
const fixturePaths=vi.hoisted(()=>({desktop:""}));
vi.mock("electron",()=>({app:{isPackaged:false,getPath:(kind:string)=>kind==="desktop"&&fixturePaths.desktop?fixturePaths.desktop:path.join(process.cwd(),"temp","mock-user-data")}}));
it("keeps legacy project consent separate; only confirmed, same-device refs deliver and revoke",async()=>{
 const dir=mkdtempSync(path.join(process.cwd(),"mibo-fixture-"));
 try {
  const instance=randomUUID(),device=randomUUID(), grants=miBoDeviceGrants(dir,instance,device);
  const folder=path.join(dir,"synthetic");mkdirSync(folder);mkdirSync(grants.directory,{recursive:true});
  writeFileSync(path.join(grants.directory,"grants.json"),JSON.stringify({deviceId:device,manageProjects:true}));
  const files=ordinaryDeviceFiles(grants.fileGrant,()=>[folder]),sig=new AbortController().signal;
  expect(grants.read()).toBe(true);expect(grants.readFiles()).toBe(false);
  await expect(files.search("report",undefined,sig)).rejects.toThrow();
  grants.changeDevice(true);
  expect(miBoDeviceGrants(dir,instance,randomUUID()).readFiles()).toBe(false);
  writeFileSync(path.join(folder,"report.txt"),"synthetic report");
  const {files:[f]}=await files.search("report",undefined,sig);
  expect(await files.read(f.ref,sig)).toEqual({name:"report.txt",text:"synthetic report",truncated:false});
  grants.change(false);expect(grants.readFiles()).toBe(true);
  const opened=await files.open(f.ref);expect(await opened.handle.readFile("utf8")).toBe("synthetic report");await opened.handle.close();
  renameSync(path.join(folder,"report.txt"),path.join(folder,"original.txt"));writeFileSync(path.join(folder,"report.txt"),"replacement");
  await expect(files.read(f.ref,sig)).rejects.toThrow();
  const fresh=(await files.search("report",undefined,sig)).files[0];
  grants.changeDevice(false);grants.changeDevice(true);await expect(files.open(fresh.ref)).rejects.toThrow();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
it("never searches outside selected roots, protected locations, links or hardlinks",async()=>{
 const dir=mkdtempSync(path.join(process.cwd(),"mibo-fixture-"));
 try{
  const visible=path.join(dir,"visible"),privateDir=path.join(visible,".ssh");
  mkdirSync(privateDir,{recursive:true});writeFileSync(path.join(dir,"outside.txt"),"fixture");
  writeFileSync(path.join(privateDir,"hidden.txt"),"fixture");writeFileSync(path.join(visible,"secret.pem"),"fixture");
  symlinkSync(path.join(dir,"outside.txt"),path.join(visible,"alias.txt"));linkSync(path.join(dir,"outside.txt"),path.join(visible,"hard.txt"));
  const grant={generation:randomUUID(),folders:[validateOrdinaryFolder(visible)]},f=ordinaryDeviceFiles(()=>grant,()=>[]);
  expect((await f.search("txt",undefined,new AbortController().signal)).files).toEqual([]);
  expect((await f.search("pem",undefined,new AbortController().signal)).files).toEqual([]);
  for(const relative of ["../outside.txt","/outside.txt",".ssh/hidden.txt","secret.pem","alias.txt","hard.txt","C:\\outside.txt","file.txt:hidden"])
    await expect(f.read({location:visible,relative,lines:1},new AbortController().signal)).rejects.toThrow();
  await expect(f.open({location:dir,relative:"outside.txt"})).rejects.toThrow("已授权");
  const systemRoot=path.parse(process.platform==="win32" ? process.env.SystemRoot||"C:\\Windows" : dir).root;
  expect(()=>validateOrdinaryFolder(systemRoot)).toThrow(); expect(()=>validateOrdinaryFolder(privateDir)).toThrow();
 }finally{rmSync(dir,{recursive:true,force:true});}
});

it("routes host search, read and ticketed attachment transfer to a real paired worker with no project",async()=>{
 const {MiBoLink}=await import("./mibo-link"),{miBoDevice}=await import("./mibo-device");
 const {Store}=await import("./store"),{ProjectService}=await import("./project-service");
 const dir=mkdtempSync(path.join(process.cwd(),"mibo-fixture-")),store=new Store(path.join(dir,"device"));
 mkdirSync(path.join(dir,"host"));
 const host=new MiBoLink(path.join(dir,"host"),undefined,()=>({}),async()=>({}),()=>{});
 let worker:ReturnType<typeof miBoDevice>|undefined;
 try{
  const url="http://127.0.0.1:"+await host.listen("127.0.0.1",0),conn={...host.pair("fixture"),url};
  worker=miBoDevice(conn,store,new ProjectService(store),{} as import("./agent-service").AgentService);
  await expect.poll(()=>!!worker?.online()).toBe(true);
  await expect(host.ordinarySearch(conn.deviceId,"sample")).rejects.toThrow();
  const folder=path.join(dir,"docs");mkdirSync(folder);writeFileSync(path.join(folder,"sample.txt"),"synthetic bytes");
  const g=miBoDeviceGrants(store.getDataDir(),conn.instanceId,conn.deviceId);
  mkdirSync(g.directory,{recursive:true});
  writeFileSync(path.join(g.directory,"grants.json"),JSON.stringify({deviceId:conn.deviceId,manageProjects:true,
    ordinaryFiles:{generation:randomUUID(),folders:[validateOrdinaryFolder(folder)]},documentGrant:randomUUID()}));
  expect(g.commands()).toBe(false);expect(g.documentGrant()).toBeUndefined();expect(g.readFiles()).toBe(false);
  worker.changeDevice(true);
  mkdirSync(path.join(folder,"temp"));writeFileSync(path.join(folder,"temp","large.txt"),"longer");writeFileSync(path.join(folder,"temp","small.txt"),"a");
  expect(await host.request(conn.deviceId,"ordinary-file-search",{query:"",location:folder,dir:"temp",sort:"size-asc"})).toMatchObject({files:[{name:"small.txt"},{name:"large.txt"}]});
  const [result]=(await host.ordinarySearch(conn.deviceId,"sample")).files;
  expect((await host.request(conn.deviceId,"ordinary-file-read",{ref:result.ref}))).toMatchObject({text:"synthetic bytes"});
  writeFileSync(path.join(folder,"lines.txt"),"第一行\r\n第二行\r\n");
  writeFileSync(path.join(folder,"big.txt"),"x".repeat(1024*1024)+"\nneedle only");
  const found=await host.ordinarySearch(conn.deviceId,"big.txt",folder);
  const filtered=await host.request(conn.deviceId,"ordinary-file-read",{ref:found.files[0]!.ref,query:"needle"});
  expect(filtered).toMatchObject({text:"needle only",truncated:false});
  const head=await host.request(conn.deviceId,"ordinary-file-read",{location:folder,relative:"big.txt",lines:1}) as {text:string;nextOffset:number};
  expect(head).toMatchObject({truncated:true,notice:expect.stringContaining("nextOffset")});
  expect(head.text.length).toBe(head.nextOffset);
  expect(head.text.length).toBeLessThan(1024*1024);
  const direct={location:folder,relative:"lines.txt",lines:1};
  expect(await host.request(conn.deviceId,"ordinary-file-read",direct)).toEqual({name:"lines.txt",text:"第一行",truncated:true});
  expect(await host.request(conn.deviceId,"ordinary-file-read",{...direct,lines:2})).toEqual({name:"lines.txt",text:"第一行\r\n第二行",truncated:false});
  await expect(host.request(conn.deviceId,"ordinary-file-read",{...direct,ref:result.ref})).rejects.toThrow();
  const receipt=await host.ordinaryExport(conn.deviceId,result.ref,randomUUID(),randomUUID());
  expect(receipt.name).toBe("sample.txt");
  await expect((await import("node:fs/promises")).readFile(receipt.path,"utf8")).resolves.toEqual("synthetic bytes");
  worker.changeDevice(false);
  await expect(host.ordinaryExport(conn.deviceId,result.ref,randomUUID(),randomUUID())).rejects.toThrow();
  await expect(host.request(conn.deviceId,"ordinary-file-read",direct)).rejects.toThrow();
 }finally{worker?.close();await host.close();rmSync(dir,{recursive:true,force:true});}
});

it("distinguishes a selected Windows data volume from a system disk, profile disk, UNC or subdirectory",()=>{
 const system="C:\\Windows",home="E:\\Users\\tester";
 expect(isWindowsDataVolumeRoot("D:\\",system,home)).toBe(true);
 for(const folder of ["c:\\","E:\\","D:\\subdir","\\\\server\\share\\"])expect(isWindowsDataVolumeRoot(folder,system,home)).toBe(false);
});

it("phone fetches the selected PC desktop original with device_files, no project/temp staging or session agent",async()=>{
 const [{MiBoLink},{miBoDevice},{Store},{ProjectService},{ordinaryFileTool},{MiBoFileStore}]=await Promise.all([
   import("./mibo-link"),import("./mibo-device"),import("./store"),import("./project-service"),import("./mibo-ordinary-file-tool"),import("./mibo-file-store")]);
 const root=mkdtempSync(path.join(process.cwd(),"mibo-fixture-")),home=path.join(root,"host"),desktop=path.join(root,"重定向的桌面");
 mkdirSync(home);mkdirSync(desktop);fixturePaths.desktop=desktop;
 const project=path.join(root,"project","temp");mkdirSync(project,{recursive:true});
 const original=Buffer.from("synthetic desktop bytes");writeFileSync(path.join(desktop,"open.txt"),original);
 const deviceStore=new Store(path.join(root,"pc")),chatStore=new MiBoFileStore(path.join(home,"mintbot","delivered-files"));
 const owner=randomUUID(),published=new Set<string>();
 const host=new MiBoLink(home,undefined,(method,args)=>{
   const id=String(args[0]);if(method!=="delivery-download"||!published.has(id))throw new Error("not this chat");
   return chatStore.get(id);
 },async()=>({}),()=>{});
 let worker:ReturnType<typeof miBoDevice>|undefined;
 try{
   const url="http://127.0.0.1:"+await host.listen("127.0.0.1",0),pc={...host.pair("PC"),url},phone=host.pair("Android");
   worker=miBoDevice(pc,deviceStore,new ProjectService(deviceStore),{} as import("./agent-service").AgentService);
   await expect.poll(()=>!!worker?.online()).toBe(true);
   const tool=ordinaryFileTool({search:(...args)=>host.ordinarySearch(...args), read:()=>{throw new Error("send does not need a text preview");},
     export:(...args)=>host.ordinaryExport(...args)},()=>{if(!host.device(phone.deviceId))throw new Error("disconnected");},owner,()=>randomUUID(),r=>{published.add(r.id);return r.id;});
   const call=(params:object)=>tool.execute(randomUUID(),{deviceId:pc.deviceId,...params},undefined,undefined,{} as never);
   const direct=()=>host.ordinaryExportPath(pc.deviceId,{location:"desktop",relative:"资料\\清单.txt"},randomUUID(),owner);
   const folder=path.join(desktop,"资料");mkdirSync(folder);writeFileSync(path.join(folder,"清单.txt"),original);
   const search=()=>call({action:"search",location:"desktop",query:"open"});
   worker.change(true);await expect(search()).rejects.toThrow("读取本机文件");
   worker.changeDevice(true);
   const requests=vi.spyOn(host,"request");
   const directReceipt=await direct();
   expect(directReceipt).toMatchObject({name:"清单.txt",owner,size:original.length});
   expect(readFileSync(directReceipt.path)).toEqual(original);
   expect(requests.mock.calls.map(c=>c[1])).toEqual(["ordinary-file-export"]);
   requests.mockRestore();
   const message=(await search()).content[0];expect(message?.type).toBe("text");
   const result=JSON.parse((message as {text:string}).text);
   expect(result.files).toHaveLength(1);
   const file=result.files[0];expect(file.name).toBe("open.txt");expect(file.location).toBe(desktop);
   await call({action:"send",ref:file.ref});
   const [id]=published;expect(id).toBeDefined();
   const delivery=await fetch(url+"/files/"+id,{headers:{authorization:"Bearer "+phone.credential}});
   expect(delivery.status).toBe(200);expect(Buffer.from(await delivery.arrayBuffer())).toEqual(original);
   expect(readFileSync(path.join(desktop,"open.txt"))).toEqual(original);expect(readdirSync(project)).toEqual([]);
   worker.changeDevice(false);await expect(direct()).rejects.toThrow("读取本机文件");await expect(call({action:"send",ref:file.ref})).rejects.toThrow("读取本机文件");
 }finally{fixturePaths.desktop="";worker?.close();await host.close();rmSync(root,{recursive:true,force:true});}
});
