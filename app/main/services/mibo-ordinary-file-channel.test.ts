import {randomUUID} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {Readable} from "node:stream";
import {it,expect} from "vitest";
import {MiBoLink,watchMiBoDevice} from "./mibo-link";
import {MiBoFileStore} from "./mibo-file-store";
import {uploadMiBoFile} from "./mibo-file-wire";
import {ordinaryFileTool} from "./mibo-ordinary-file-tool";

it("sends the file actually found on a paired computer to the original chat, without project/session or shell",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"mibo-ordinary-e2e-"));
 const store=new MiBoFileStore(path.join(root,"mintbot","delivered-files"));
 const published=new Set<string>();
 const host=new MiBoLink(root,undefined,(method,args)=>{
   if(method!=="delivery-download"||!published.has(String(args[0])))throw new Error("not delivered");
   return store.get(String(args[0]));
 },async()=>({}),()=>{});
 let peer:ReturnType<typeof watchMiBoDevice>|undefined;
 try{
   const url="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
   const target=host.pair("PC"),reader=host.pair("phone",undefined,true),ref=randomUUID(),owner=randomUUID();
   const bytes=Buffer.from("ordinary file fixture"),connection={...target,url};
   let grant=false,revokeDuringExport=false;
   peer=watchMiBoDevice(connection,async(action,payload)=>{
      if(!grant)throw new Error("target file grant missing");
      if(action==="ordinary-file-search")return {files:[{ref,name:"open.txt",relative:"open.txt",location:"Desktop",size:bytes.length}],locations:["Desktop"],truncated:false};
      const args=payload as {ref:string;ticket:string};
      if(args.ref!==ref)throw new Error("unbound reference");
      if(action==="ordinary-file-read")return{name:"open.txt",text:bytes.toString(),truncated:false};
      if(action!=="ordinary-file-export")throw new Error("wrong action");
      const body=Readable.from((async function*(){
        yield bytes.subarray(0,2);
        if(revokeDuringExport){grant=false;throw new Error("target file grant revoked during export");}
        yield bytes.subarray(2);
      })());
      await uploadMiBoFile(connection,args.ticket,body,bytes.length);
      return {stored:true};
   });
   await expect.poll(()=>host.devices().some(d=>d.id===target.deviceId&&d.online)).toBe(true);
   let caller=true;
   const fileTool=ordinaryFileTool({
      search:(...args)=>host.ordinarySearch(...args),
      read:async(id,r)=>await host.request(id,"ordinary-file-read",{ref:r}) as {name:string;text:string;truncated:boolean},
      export:(...args)=>host.ordinaryExport(...args)
   },()=>{if(!caller)throw new Error("requesting device revoked");},owner,()=>randomUUID(),r=>{published.add(r.id);return r.id;});
   const call=(args:object)=>fileTool.execute(randomUUID(),{deviceId:target.deviceId,...args},undefined,undefined,{} as never);
   await expect(call({action:"search",query:"open"})).rejects.toThrow("grant");
   grant=true;
   const search=await call({action:"search",query:"open"});
   expect(search.content).toContainEqual({type:"text",text:expect.stringContaining(ref)});
   await expect(call({action:"send",deviceId:reader.deviceId,ref})).rejects.toThrow();
   expect((await call({action:"read",ref})).content).toContainEqual({type:"text",text:expect.stringContaining(bytes.toString())});
   await call({action:"send",ref});
   const [id]=published;
   const downloaded=await fetch(url+"/files/"+id,{headers:{authorization:"Bearer "+reader.credential}});
   expect(downloaded.status).toBe(200);expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(bytes);
   revokeDuringExport=true;
   await expect(call({action:"send",ref})).rejects.toThrow();
   expect(published.size).toBe(1);
   await expect(call({action:"send",ref})).rejects.toThrow("grant");
   caller=false;await expect(call({action:"search",query:"open"})).rejects.toThrow("revoked");
   expect(published.size).toBe(1);
 }finally{peer?.close();await host.close();await rm(root,{recursive:true,force:true});}
});
