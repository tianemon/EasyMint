import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { MiBoLink, watchMiBoDevice, rpcRequest } from "./mibo-link";
import { uploadMiBoFile, downloadMiBoFile } from "./mibo-file-wire";
import { MiBoFileStore } from "./mibo-file-store";

it("commits device bytes before receipt, deduplicates and downloads after producer disconnects",async()=>{
  const root=mkdtempSync(path.join(os.tmpdir(),"mibo-file-channel-"));
  const store=new MiBoFileStore(path.join(root,"mintbot","delivered-files"));
  const published=new Set<string>();
  const host=new MiBoLink(root,undefined,(method,args)=>{
    if(method!=="delivery-download"||!published.has(String(args[0]))) throw new Error("文件不属于当前对话");
    return store.get(String(args[0]));
  },async()=>({}),()=>{});
  let peer:ReturnType<typeof watchMiBoDevice>|undefined;
  try {
    const url="http://127.0.0.1:"+await host.listen("127.0.0.1",0);
    const device=host.pair("producer");
    const reader=host.pair("reader");
    const connection={...device,url};
    const bytes=Buffer.from("synthetic PDF result only\n");
    const block=Buffer.alloc(1024*1024,7);
    peer=watchMiBoDevice(connection,async(action,raw)=>{
      expect(action).toBe("export-file");
      const {ticket,relative}=raw as {ticket:string;relative:string};
      if(relative==="large.zip") await uploadMiBoFile(connection,ticket,Readable.from(Array(21).fill(block)),21*block.length);
      else await uploadMiBoFile(connection,ticket,Readable.from([bytes]),bytes.length);
      return {stored:true};
    });
    await expect.poll(()=>host.devices().some(item=>item.id===device.deviceId&&item.online)).toBe(true);
    const request={id:randomUUID(),owner:randomUUID(),name:"result.pdf",projectId:"fixture",runId:randomUUID(),relative:"result.pdf"};
    const receipt=await host.exportFile(device.deviceId,request);
    expect(readFileSync(receipt.path)).toEqual(bytes);
    expect(await host.exportFile(device.deviceId,request)).toEqual(receipt);
    const hash=createHash("sha256");
    for(let i=0;i<21;i++)hash.update(block);
    const large=await host.exportFile(device.deviceId,{...request,id:randomUUID(),name:"large.zip",relative:"large.zip"});
    expect(large.size).toBe(21*block.length);
    expect(large.sha256).toBe(hash.digest("hex"));
    published.add(large.id);
    const copy=path.join(root,"large.zip");
    await downloadMiBoFile({...reader,url},large,copy);
    expect(createHash("sha256").update(readFileSync(copy)).digest("hex")).toBe(large.sha256);
    expect((await fetch(url+"/files/"+receipt.id,{headers:{authorization:"Bearer "+reader.credential}})).status).toBeGreaterThanOrEqual(400);
    published.add(receipt.id);
    peer.close();peer=undefined;
    const response=await fetch(url+"/files/"+receipt.id,{headers:{authorization:"Bearer "+reader.credential}});
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    const downloaded=path.join(root,"downloaded.pdf");
    await downloadMiBoFile({...reader,url},receipt,downloaded);
    expect(readFileSync(downloaded)).toEqual(bytes);
    await expect(downloadMiBoFile({...reader,url},{...receipt,sha256:"0".repeat(64)},downloaded)).rejects.toThrow("不完整");
    expect(readFileSync(downloaded)).toEqual(bytes);
    expect(readdirSync(root).some(name=>name.endsWith(".part"))).toBe(false);
    expect((await fetch(url+"/files/"+receipt.id)).status).toBe(401);
    expect((await fetch(url+"/file-upload/not-a-ticket",{method:"PUT",body:bytes,headers:{authorization:"Bearer "+device.deviceCredential}})).status).toBe(403);
    await rpcRequest(url,"/revoke",reader.credential,{deviceId:device.deviceId});
    expect((await fetch(url+"/files/"+receipt.id,{headers:{authorization:"Bearer "+device.credential}})).status).toBe(401);
  } finally {peer?.close();await host.close();rmSync(root,{recursive:true,force:true});}
});
