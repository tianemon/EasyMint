import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { extract } from "tar-stream";
import { pipeline } from "node:stream/promises";
import { miBoRuntimeRef,miBoRuntimeComponents,type MiBoRuntimeRef,type MiBoBundledRelease,type MiBoHostUpdateStep } from "../../shared/mibo-host-update";
import { MiBoUpdateFault } from "./mibo-update-audit";

const maxExpanded=384*1024*1024;
const gunzipAsync=promisify(gunzip);
export const selectedRuntime=miBoRuntimeRef;
export type SelectedRuntime=MiBoRuntimeRef;

/** The paired desktop authorizes the installation. Verify integrity again
 * immediately before extraction; the digest does not identify an independent publisher. */
export async function prepareMiBoArchive(base:string,asset:MiBoBundledRelease,body:Buffer,env:NodeJS.ProcessEnv,signal:AbortSignal,report?:(step:MiBoHostUpdateStep)=>void){
  if(body.length!==asset.size||createHash("sha256").update(body).digest("hex")!==asset.sha256)
    throw new MiBoUpdateFault("MiBo 发布包大小或 SHA-256 不一致，未更换运行版本。");
  await mkdir(base,{recursive:true,mode:0o700});
  const stage=await mkdtemp(path.join(base,".prepare-"));
  try {
    report?.("unpacking");
    await extractMiBoArchive(body,stage);
    if((await readFile(path.join(stage,"version"),"utf8")).trim()!==asset.version ||
      !new RegExp("^"+asset.version.replace(/\./gu,"\\.")+"-[0-9a-f]{12}$","u").test((await readFile(path.join(stage,"runtime-id"),"utf8")).trim()))
      throw new MiBoUpdateFault("MiBo 包内版本与验证过的发布版本不一致。");
    try {
      const components=miBoRuntimeComponents.parse(JSON.parse(await readFile(path.join(stage,"runtime-components.json"),"utf8")));
      if(components.workerVersion!==asset.version||asset.guardVersion&&components.guardVersion!==asset.guardVersion)
        throw new MiBoUpdateFault("MiBo 守护或工作进程版本和随包清单不一致。");
    }catch(error){
      if(asset.guardVersion||(error as NodeJS.ErrnoException).code!=="ENOENT")
        throw new MiBoUpdateFault("MiBo 包内组件清单不正确，未更换运行版本。");
    }
    report?.("installing");
    // Fixed install/check entry points from the existing MiBo deployment format.
    await runRuntime(stage,["install-runtime.cjs"],env,signal,12*60_000);
    await runRuntime(stage,["mibo-host.cjs","check-runtime"],env,signal,60_000);
    signal.throwIfAborted();
    const target=path.join(base,asset.version+"-"+asset.sha256);
    // A stale prepared directory is not evidence of verification. Never run its preexisting contents.
    // Only the supervisor writes this directory, and strictly newer candidates cannot name the current runtime.
    await rm(target,{recursive:true,force:true});
    await rename(stage,target);
    return {version:asset.version,sha256:asset.sha256};
  } finally {await rm(stage,{recursive:true,force:true});}
}
async function extractMiBoArchive(archive:Buffer,folder:string){
  // tar-stream handles PAX names. Reject links, devices, parent traversal and Windows path aliases before any write.
  const raw=await gunzipAsync(archive,{maxOutputLength:maxExpanded});
  const tar=extract();
  const ended=new Promise<void>((res,rej)=>{tar.once("finish",res);tar.once("error",rej);});
  const seen=new Set<string>();let count=0;
  tar.on("entry",(h,stream,next)=>{
    void(async()=>{
      const parts=h.name.replace(/\/$/u,"").split("/");
      if(++count>20000||h.name.length>1536 || parts.some(x=>!x||x==="."||x===".."||/[<>:"\\|?*\x00-\x1f]/u.test(x)||/[. ]$/u.test(x)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(x)) || !["file","directory"].includes(h.type))
        throw new MiBoUpdateFault("MiBo 包包含不支持的归档条目。");
      const rel=parts.join("/").toLowerCase();
      if(seen.has(rel))throw new MiBoUpdateFault("MiBo 包含重复归档条目。");seen.add(rel);
      const dest=path.join(folder,...parts);
      if(h.type==="directory"){
        await mkdir(dest,{recursive:true,mode:0o700});stream.resume();
      } else {
        await mkdir(path.dirname(dest),{recursive:true,mode:0o700});
        const sink=createWriteStream(dest,{flags:"wx",mode:h.mode&0o111?0o700:0o600});
        await pipeline(stream as unknown as NodeJS.ReadableStream,sink);
      }
    })().then(()=>next(),e=>{tar.destroy(e);});
  });
  tar.end(raw);await ended;
}
async function runRuntime(cwd:string,args:string[],env:NodeJS.ProcessEnv,signal:AbortSignal,timeout:number){
  const stop=AbortSignal.any([signal,AbortSignal.timeout(timeout)]);
  await new Promise<void>((resolve,reject)=>{
    const sub=spawn(process.execPath,[path.join(cwd,args[0]),...args.slice(1)],{cwd,env,stdio:["ignore","ignore","pipe"],windowsHide:true,signal:stop});
    let tail="";sub.stderr.on("data",c=>{tail=(tail+c).slice(-900);});sub.once("error",reject);
    sub.once("exit",(code,signal)=>{ if(code===0)resolve();else reject(new MiBoUpdateFault("MiBo 候选运行件未通过准备检查（"+(signal??code)+"）。"+(tail.includes("npm")?"请检查主机的 npm 依赖安装环境。":""))); });
  });
}
