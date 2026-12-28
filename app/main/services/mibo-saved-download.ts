// A user-selected Save As destination is not a cache directory. Receive in our
// private staging area and publish with rename; only a cross-volume save needs
// an adjacent partial file. Register that exact file and keep the source until
// publication, so crash recovery can compare an incomplete copy without ever
// listing Downloads or touching the destination itself.
import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const receipt=z.object({id:z.uuid(),parent:z.string(),directory:z.string(),file:z.string()}).strict();
const leaseName=/^save-([1-9]\d{0,9})-[a-zA-Z0-9]{6}$/u;
const marker="EasyMint managed MiBo delivery v1";
const identity=(s:BigIntStats)=>s.dev+":"+s.ino+":"+s.birthtimeNs;
const enoent=(e:unknown)=>(e as NodeJS.ErrnoException).code==="ENOENT";
const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code!=="ESRCH";}};
async function ordinaryDir(name:string){return (await lstat(name).catch(()=>undefined))?.isDirectory()===true;}
async function syncReceipt(file:string,text:string) {
  const fd=await open(file,"wx",0o600);try {await fd.writeFile(text);await fd.sync();}finally{await fd.close();}
}
const partial=(dir:string,id:string)=>path.join(dir,".easymint-mibo-"+id+".part");

async function equalPrefix(file:string,source:string,expected:BigIntStats) {
  const compare=await open(file,"r");
  try{
    const local=await open(source,"r");try{
      const observed=await compare.stat({bigint:true}),ss=await local.stat({bigint:true});
      if(identity(observed)!==identity(expected)||observed.mtimeNs!==expected.mtimeNs||observed.size!==expected.size||
          !ss.isFile()||observed.size>ss.size||ss.size>BigInt(Number.MAX_SAFE_INTEGER))return false;
      const a=Buffer.allocUnsafe(64*1024),b=Buffer.allocUnsafe(a.length);
      for(let offset=0;offset<Number(observed.size);){
        const count=Math.min(a.length,Number(observed.size)-offset),x=await compare.read(a,0,count,offset);
        if(!x.bytesRead)return false;
        let got=0;
        while(got<x.bytesRead){const y=await local.read(b,got,x.bytesRead-got,offset+got);if(!y.bytesRead)return false;got+=y.bytesRead;}
        if(!a.subarray(0,x.bytesRead).equals(b.subarray(0,got)))return false;
        offset+=x.bytesRead;
      }
      return true;
    }finally{await local.close();}
  }finally{await compare.close();}
}
// Leave a replaced or externally edited partial file alone, including a same-size edit.
async function pruneExternal(dir:string):Promise<boolean>{
  const file=path.join(dir,"partial.json");
  try{
    const meta=await lstat(file);
    if(!meta.isFile()||meta.size>16384)return false;
    const data=receipt.parse(JSON.parse(await readFile(file,"utf8")));
    if(!path.isAbsolute(data.parent)||await realpath(data.parent)!==data.parent)return false;
    const parent=await lstat(data.parent,{bigint:true});
    if(!parent.isDirectory()||identity(parent)!==data.directory)return false;
    const pending=partial(data.parent,data.id),s=await lstat(pending,{bigint:true}).catch(e=>{if(enoent(e))return undefined;throw e;});
    if(!s)return true;
    if(!s.isFile()||!s.ino||s.nlink!==1n||identity(s)!==data.file)return true;
    const source=path.join(dir,"source"),ss=await lstat(source,{bigint:true});
    if(!ss.isFile()||s.size>ss.size||ss.size>BigInt(Number.MAX_SAFE_INTEGER))return false;
    if(!await equalPrefix(pending,source,s))return true;
    const now=await lstat(pending,{bigint:true});
    if(identity(now)!==data.file||now.mtimeNs!==s.mtimeNs||!now.isFile()||now.nlink!==1n)return true;
    await rm(pending);return true;
  }catch(e){return enoent(e)&&!await lstat(file).catch(()=>undefined);}
}

/** Kept separate to exercise cross-volume behavior without requesting a mounted test disk. */
export async function copyMiBoSavedDownload(dir:string,target:string){
  const parent=await realpath(path.dirname(target)),id=randomUUID(),file=partial(parent,id);
  const fd=await open(file,"wx",0o600);
  try{
    const s=await fd.stat({bigint:true});
    if(!s.ino)throw new Error("无法确认临时文件身份。");
    await syncReceipt(path.join(dir,"partial.json"),JSON.stringify({id,parent,directory:identity(await lstat(parent,{bigint:true})),file:identity(s)}));
    const source=await open(path.join(dir,"source"),"r");
    try{
      // Keep ownership of the descriptor until sync and identity verification.
      const buffer=Buffer.allocUnsafe(64*1024);
      for(;;){const {bytesRead}=await source.read(buffer);if(!bytesRead)break;
        let offset=0;while(offset<bytesRead){const {bytesWritten}=await fd.write(buffer,offset,bytesRead-offset);if(!bytesWritten)throw Error("文件写入失败");offset+=bytesWritten;}
      }
      await fd.sync();
    }finally{await source.close();}
    if(identity(await lstat(file,{bigint:true}))!==identity(s))throw Error("暂存文件已改变。");
  }finally{await fd.close();}
  await rename(file,path.join(parent,path.basename(target)));
}

/** Parent is the protected per-profile mintbot directory, not shared across accounts. */
export class MiBoSavedDownloads {
  private readonly root:string;
  constructor(private readonly parent:string){this.root=path.join(parent,".saved-downloads");}
  private async finish(dir:string){
    if(!await ordinaryDir(this.parent)||!await ordinaryDir(this.root)||!await ordinaryDir(dir))return;
    const lease=path.join(dir,"lease");
    const meta=await lstat(lease);if(!meta.isFile()||meta.size!==marker.length||await readFile(lease,"utf8")!==marker)return;
    const entries=await readdir(dir,{withFileTypes:true});
    if(entries.some(e=>!e.isFile()||!["lease","source","partial.json"].includes(e.name)&&!/^source\.mibo-[0-9a-f-]{36}\.part$/u.test(e.name)))return;
    if(await pruneExternal(dir))await rm(dir,{recursive:true,force:true});
  }
  async recover(){
    if(!await ordinaryDir(this.parent)||!await ordinaryDir(this.root))return;
    for(const e of await readdir(this.root,{withFileTypes:true})){
      const match=leaseName.exec(e.name);
      if(e.isDirectory()&&match&&!alive(Number(match[1])))await this.finish(path.join(this.root,e.name)).catch(()=>{});
    }
  }
  async save(target:string,receive:(file:string)=>Promise<void>){
    await mkdir(this.parent,{recursive:true,mode:0o700});if(!await ordinaryDir(this.parent))throw Error("MiBo 暂存目录不可用。");
    await mkdir(this.root,{recursive:true,mode:0o700});if(!await ordinaryDir(this.root))throw Error("MiBo 暂存目录不可用。");
    const dir=await mkdtemp(path.join(this.root,"save-"+process.pid+"-")),source=path.join(dir,"source");
    try{
      await writeFile(path.join(dir,"lease"),marker,{mode:0o600,flag:"wx"});
      await receive(source);
      try{await rename(source,target);}catch(e){if((e as NodeJS.ErrnoException).code!=="EXDEV")throw e;await copyMiBoSavedDownload(dir,target);}
    }finally{await this.finish(dir).catch(()=>{});}
  }
}
