import { miBoClientTls } from "./mibo-client-tls";
import {statSync} from "node:fs";
import {open} from "node:fs/promises";
import {request as httpRequest} from "node:http";
import {request as httpsRequest} from "node:https";
import path from "node:path";
import {Writable} from "node:stream";
import {z} from "zod";
import {miBoBundledRelease,miBoBundleInstanceHeader,miBoBundleOfferHeader,type MiBoBundledRelease} from "../../shared/mibo-host-update";
import type {MiBoConnection} from "../../shared/mibo-runtime";
import {parseMiBoAddress} from "./mibo-link";

export type DesktopMiBoBundle={manifest:MiBoBundledRelease;archive:string};

// The caller chooses only the app's packaged/staged resource directory, never a
// renderer-supplied path. The paired host checks the received bytes against this manifest.
export function readDesktopMiBoBundle(dir:string,release:{version:string;sha256:string;guardVersion?:string}|undefined):DesktopMiBoBundle|undefined{
  if(!release)return undefined;
  const archive=path.join(dir,"mibo-deploy.tar.gz");
  try{
    const stat=statSync(archive);
    if(!stat.isFile())return undefined;
    return {manifest:miBoBundledRelease.parse({schema:2,version:release.version,sha256:release.sha256,size:stat.size,...(release.guardVersion?{guardVersion:release.guardVersion}:{})}),archive};
  }catch{return undefined;}
}

export async function uploadDesktopMiBoBundle(connection:MiBoConnection,bundle:DesktopMiBoBundle,signal:AbortSignal,
  onSent?:(sentBytes:number,totalBytes:number)=>void):Promise<unknown>{
  const address=new URL("/host-update/bundle",parseMiBoAddress(connection.url));
  const manifest=miBoBundledRelease.parse(bundle.manifest);
  const header=Buffer.from(JSON.stringify(manifest)).toString("base64url");
  const ctl=AbortSignal.any([signal,AbortSignal.timeout(10*60_000)]);
  ctl.throwIfAborted();
  const file=await open(bundle.archive,"r");
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size!==manifest.size)throw new Error("本机 MiBo 部署包已变化，请重新检查版本。");
    ctl.throwIfAborted();
    return await new Promise((resolve,reject)=>{
      const request=(address.protocol==="https:"?httpsRequest:httpRequest)(address,{
        method:"PUT",...miBoClientTls(connection.certificate),signal:ctl,
        headers:{ authorization:"Bearer "+connection.credential,"x-easymint-platform":process.platform,
          "x-easymint-update-device":connection.deviceCredential,[miBoBundleInstanceHeader]:connection.instanceId,
          [miBoBundleOfferHeader]:header,"content-type":"application/octet-stream","content-length":String(manifest.size) },
      },response=>{
        // Do not keep uploading an archive after the server has rejected its headers.
        if((response.statusCode??500)>=400){stream.destroy();writer.destroy();}
        void (async()=>{
          const chunks:Buffer[]=[]; let count=0;
          for await(const chunk of response){
            count+=chunk.length;
            if(count>16_384)throw new Error("MiBo 返回了无效的更新回执。");
            chunks.push(chunk);
          }
          const answer=z.object({result:z.unknown().optional(),error:z.string().optional()}).parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          if((response.statusCode??500)>=400||answer.error)throw new Error(answer.error??"MiBo 主机未接收本机部署包。");
          return answer.result;
        })().then(resolve,error=>{request.destroy();reject(error);});
      });
      const stream=file.createReadStream({start:0,end:manifest.size-1,autoClose:false});
      let sent=0;
      const writer=new Writable({
        write(chunk:Buffer,_encoding,done){
          request.write(chunk,error=>{
            if(error){done(error);return;}
            sent+=chunk.length;
            // Node has flushed these request-body bytes, not proven the host received them.
            try{onSent?.(sent,manifest.size);}catch{/* Observer errors must not stop the transfer. */}
            done();
          });
        },
        final(done){request.end(done);},
      });
      request.once("error",error=>{stream.destroy();writer.destroy();reject(error);});
      request.setTimeout(30_000,()=>request.destroy(new Error("向 MiBo 主机发送部署包超时。")));
      stream.once("error",error=>request.destroy(error));
      writer.once("error",error=>request.destroy(error));
      stream.pipe(writer);
    });
  }finally{await file.close();}
}
