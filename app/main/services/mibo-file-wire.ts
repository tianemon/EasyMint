import { miBoClientTls } from "./mibo-client-tls";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type { MiBoConnection } from "../../shared/mibo-runtime";
import { parseMiBoAddress } from "./mibo-link";

/** Bytes use the existing pinned/authenticated host, never a public URL or chat payload. */
export async function uploadMiBoFile(connection:MiBoConnection, ticket:string, source:Readable, size:number, signal?:AbortSignal) {
  const url=new URL('/file-upload/'+encodeURIComponent(ticket),parseMiBoAddress(connection.url));
  const request=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{
    method:'PUT',...miBoClientTls(connection.certificate),signal,
    headers:{authorization:'Bearer '+connection.deviceCredential,'content-type':'application/octet-stream','content-length':size},
  });
  const result=new Promise<void>((resolve,reject)=>{
    request.on('error',reject);
    request.on('response',response=>{
      response.resume();
      response.on('end',()=> (response.statusCode===200?resolve():reject(new Error('MiBo 文件上传失败（'+response.statusCode+'）。'))));
      response.on('error',reject);
    });
    request.setTimeout(60_000,()=>request.destroy(new Error('文件传输超时。')));
  });
  // Observe both promises immediately so connection refusal cannot be unhandled.
  await Promise.all([pipeline(source,request,{signal}),result]);
}

/** Desktop equivalent of the Android pinned download, with bounded streaming and integrity. */
export async function downloadMiBoFile(connection:MiBoConnection, file:{id:string;size:number;sha256:string},target:string) {
  const {createWriteStream}=await import("node:fs");
  const {rename,rm}=await import("node:fs/promises");
  const {createHash,randomUUID}=await import("node:crypto");
  const {Transform}=await import("node:stream");
  const temp=target+".mibo-"+randomUUID()+".part";
  const hash=createHash("sha256");let size=0;
  const url=new URL('/files/'+encodeURIComponent(file.id),parseMiBoAddress(connection.url));
  try {
    const response=await new Promise<import("node:http").IncomingMessage>((resolve,reject)=>{
      const request=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{...miBoClientTls(connection.certificate),headers:{authorization:'Bearer '+connection.credential}},res=>{
        if(res.statusCode!==200){res.resume();reject(new Error('MiBo 文件下载失败（'+res.statusCode+'）。'));}else resolve(res);
      });
      request.on('error',reject);request.setTimeout(60_000,()=>request.destroy(new Error('文件下载超时。')));request.end();
    });
    await pipeline(response,new Transform({transform(chunk:Buffer,_encoding,callback){
      size+=chunk.length;
      if(size>file.size)return callback(new Error('下载内容超过文件回执声明的大小。'));
      hash.update(chunk);callback(null,chunk);
    }}),createWriteStream(temp,{flags:'wx',mode:0o600}));
    if(size!==file.size||hash.digest('hex')!==file.sha256)throw new Error('文件下载不完整，请重试。');
    await rename(temp,target);
  } finally {await rm(temp,{force:true});}
}
