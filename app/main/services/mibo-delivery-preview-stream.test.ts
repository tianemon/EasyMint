import { EventEmitter } from "node:events";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { WebContents } from "electron";
import { expect,it,vi } from "vitest";
vi.mock("electron",()=>({protocol:{}}));
import { assetResponse } from "./chat-asset-stream";
import { previewMiBoDelivery,releaseMiBoDeliveryPreview } from "./mibo-delivery-preview";

it("serves both legacy and downloaded text through real asset leases under aliased temp roots",async()=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),"mibo-preview-path-test-")));
  const alias=root+"-alias";await symlink(root,alias,"dir");
  const tmp=vi.spyOn(os,"tmpdir").mockReturnValue(alias);
  const sender=Object.assign(new EventEmitter(),{id:19,isDestroyed:()=>false}) as unknown as WebContents;
  try{
    for(const name of ["legacy.txt","hosted.txt"]){
      let valid=true;let cached="";
      const preview=await previewMiBoDelivery(sender,name,async file=>{cached=file;await writeFile(file,"MiBo 文件预览："+name);},()=>valid);
      expect(cached).toBe(await realpath(cached));
      const response=await assetResponse(new Request(preview.url));
      expect(response.status).toBe(200);expect(await response.text()).toBe("MiBo 文件预览："+name);
      valid=false;expect((await assetResponse(new Request(preview.url))).status).toBe(403);
      await releaseMiBoDeliveryPreview(sender.id,preview.url);
      expect((await assetResponse(new Request(preview.url))).status).toBe(403);
    }
  }finally{tmp.mockRestore();await rm(alias);await rm(root,{recursive:true,force:true});}
});
