import {randomUUID} from "node:crypto";
import {constants,mkdtempSync,openSync,writeSync,unlinkSync,closeSync,rmdirSync} from "node:fs";
import {open} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {streamText,type TextRange} from "./stream-text";

// Keep small outputs inline. Only opaque, device-local, revocable IDs cross the link.
const inlineBytes=64*1024;
const diskBudget=256*1024*1024;
type Log={dir:string;file:string;size:number;fd?:number;project?:string;timer?:NodeJS.Timeout};
export class DeviceCommandLogs{
  private logs=new Map<string,Log>();
  private bytes=0;
  private remove(id:string){
    const log=this.logs.get(id);
    if(!log)return;
    clearTimeout(log.timer);
    if(log.fd!==undefined)closeSync(log.fd);
    this.logs.delete(id);
    this.bytes-=log.size;
    try{unlinkSync(log.file);rmdirSync(log.dir);}catch{/* OS temporary directory */}
  }
  clear(){for(const id of this.logs.keys())this.remove(id);}
  capture(project?:string){
    const ids:Partial<Record<"stdout"|"stderr",string>>={};
    const append=(stream:"stdout"|"stderr",current:string,chunk:string)=>{
      let id=ids[stream];
      if(!id&&Buffer.byteLength(current)+Buffer.byteLength(chunk)<=inlineBytes)return current+chunk;
      if(!id){
        const dir=mkdtempSync(path.join(os.tmpdir(),"mibo-command-")),file=path.join(dir,"output");
        try{
          const fd=openSync(file,"wx",0o600);
          id=ids[stream]=randomUUID();
          this.logs.set(id,{dir,file,fd,project,size:0});
          chunk=current+chunk;
        }catch(error){rmdirSync(dir);throw error;}
      }
      const log=this.logs.get(id);
      if(!log||log.fd===undefined)throw new Error("设备日志已撤销");
      const data=Buffer.from(chunk);
      if(this.bytes+data.length>diskBudget)throw new Error("设备临时日志空间已满");
      for(let n=0;n<data.length;){
        const written=writeSync(log.fd,data,n,data.length-n);
        if(!written)throw new Error("设备日志写入失败");
        n+=written;log.size+=written;this.bytes+=written;
      }
      return "";
    };
    return {append,finish:()=>{
      const logs=[];
      for(const [stream,ref] of Object.entries(ids)){
        const log=this.logs.get(ref);
        if(!log||log.fd===undefined)continue;
        closeSync(log.fd);log.fd=undefined;
        log.timer=setTimeout(()=>this.remove(ref),15*60_000);
        log.timer.unref();
        logs.push({stream,ref,bytes:log.size});
      }
      return logs;
    }};
  }
  async read(ref:string,range:TextRange,signal:AbortSignal,guard:(project?:string)=>void){
    const log=this.logs.get(ref);
    if(!log||log.fd!==undefined)throw new Error("日志引用无效、已过期或已撤销。");
    guard(log.project);
    const file=await open(log.file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try{
      const stat=await file.stat();
      if(!stat.isFile()||stat.nlink!==1||stat.size!==log.size)throw new Error("日志文件已变化。");
      const result=await streamText(file,range,signal);
      guard(log.project);
      if(this.logs.get(ref)!==log)throw new Error("日志已撤销。");
      return result;
    }finally{await file.close();}
  }
}
