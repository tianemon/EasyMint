import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { WebContents } from "electron";
import { openBrowserAsset } from "./asset-preview-service";
import { assetFormat, type AssetPreview } from "../../shared/chat-assets";
import { maxMiBoInlineBytes } from "./mibo-file-store";
import { leaseAsset, releaseAsset } from "./chat-asset-stream";

const previews = new Map<string, {owner:number; directory:string; detach:()=>void}>();

export async function releaseMiBoDeliveryPreview(owner:number,url:string) {
  const entry=previews.get(url);
  if(!entry || entry.owner!==owner)return;
  previews.delete(url);
  entry.detach();
  releaseAsset(owner,url);
  await rm(entry.directory,{recursive:true,force:true});
}

type PreviewArgs = [owner: WebContents, name: string, write: (target:string)=>Promise<void>, valid: ()=>boolean];
export function previewMiBoDelivery(...args: PreviewArgs): Promise<AssetPreview>;
export function previewMiBoDelivery(...args: [...PreviewArgs, boolean]): Promise<AssetPreview | void>;
export async function previewMiBoDelivery(...[owner,name,write,valid,browser]: [...PreviewArgs, boolean?]): Promise<AssetPreview | void> {
  const format=assetFormat(name);
  if(!format)throw new Error("此格式暂不支持预览，请使用保存按钮。");
  const [kind,mime]=format;
  // macOS temporary paths use /var aliases; asset leases require the canonical file path.
  const directory=await realpath(await mkdtemp(path.join(os.tmpdir(),"mibo-delivery-preview-")));
  try {
    // Never use an arbitrary/long remote filename as a cache path.
    const file=path.join(directory,"content"+path.extname(name).toLowerCase());
    await write(file);
    if(owner.isDestroyed()||!valid())throw new Error("文件来源连接已变化，请重新打开。");
    const identity=await stat(file);
    if(!identity.isFile()||identity.size>maxMiBoInlineBytes)throw new Error("文件超过预览限制，请使用保存按钮下载原件。");
    if (browser) {
      const tab = await openBrowserAsset(owner, undefined, file, () => !owner.isDestroyed() && valid(), true);
      if (!tab) throw new Error("内置浏览器不可用");
      tab.once("destroyed", () => { void rm(directory,{recursive:true,force:true}).catch(console.error); });
      return;
    }
    let extractedText:string|undefined;
    if(kind==="document"&&!mime.startsWith("text/")&&mime!=="application/pdf"&&!name.toLowerCase().endsWith(".docx")){
      const result=await (await import("./doc-extract")).extractDocumentText(file);
      if(!result?.ok)throw new Error(result?.message||"此格式暂不支持预览，请使用保存按钮。");
      extractedText=result.text;
    }
    if(owner.isDestroyed()||!valid())throw new Error("文件来源连接已变化，请重新打开。");
    const url=leaseAsset({file,mime,owner:owner.id,identity:{dev:identity.dev,ino:identity.ino},valid:()=>!owner.isDestroyed()&&valid()});
    const destroyed=()=>{void releaseMiBoDeliveryPreview(owner.id,url);};
    previews.set(url,{owner:owner.id,directory,detach:()=>{owner.removeListener("destroyed",destroyed);}});
    owner.once("destroyed",destroyed);
    return {kind,mime,name,path:name,url,extractedText,standalone:true};
  }catch(error){await rm(directory,{recursive:true,force:true});throw error;}
}
