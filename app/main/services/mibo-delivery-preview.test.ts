import { EventEmitter } from "node:events";
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { WebContents } from "electron";
import { expect,it,vi } from "vitest";
const leases=vi.hoisted(()=>({lease:vi.fn(()=> "em-asset://preview/test"),release:vi.fn()}));
vi.mock("./chat-asset-stream",()=>({leaseAsset:leases.lease,releaseAsset:leases.release}));
import { previewMiBoDelivery,releaseMiBoDeliveryPreview } from "./mibo-delivery-preview";
const owner=()=>Object.assign(new EventEmitter(),{id:9,isDestroyed:()=>false}) as unknown as WebContents;

it("previews the exact cache file, keeps a long display name and cleans up only its owner lease",async()=>{
  const sender=owner();let file="";
  const name="long".repeat(150)+".md";
  const result=await previewMiBoDelivery(sender,name,async target=>{file=target;await writeFile(target,"exact bytes");},()=>true);
  expect(result.name).toBe(name);
  expect(path.basename(file)).toBe("content.md");
  expect(await readFile(file,"utf8")).toBe("exact bytes");
  expect(leases.lease).toHaveBeenLastCalledWith(expect.objectContaining({file,owner:9,mime:"text/markdown"}));
  await releaseMiBoDeliveryPreview(10,result.url);
  await expect(access(file)).resolves.toBeUndefined();
  await releaseMiBoDeliveryPreview(9,result.url);
  await expect(access(path.dirname(file))).rejects.toThrow();
  expect(sender.listenerCount("destroyed")).toBe(0);
});
it("removes partial cache on download failure or connection change",async()=>{
  for(const fail of [true,false]){
    let file="";
    await expect(previewMiBoDelivery(owner(),"test.txt",async target=>{
      file=target;await writeFile(target,"partial");if(fail)throw new Error("network failure");
    },()=>false)).rejects.toThrow();
    await expect(access(path.dirname(file))).rejects.toThrow();
  }
});
it("rejects unsupported types before downloading, and disposes cache when window closes",async()=>{
  const writer=vi.fn();
  await expect(previewMiBoDelivery(owner(),"archive.zip",writer,()=>true)).rejects.toThrow("保存按钮");
  expect(writer).not.toHaveBeenCalled();
  const sender=owner();let file="";
  await previewMiBoDelivery(sender,"test.txt",async target=>{file=target;await writeFile(target,"text");},()=>true);
  sender.emit("destroyed");
  await vi.waitFor(async()=>expect(await access(file).then(()=>true,()=>false)).toBe(false));
});
