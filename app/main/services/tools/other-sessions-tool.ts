import { pageToolText } from "../tool-text-page";
import fs from "node:fs";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {getDefineToolFn,type ToolDefinition} from "../pi-sdk";
import {emAgentDir} from "../../utils/paths";
import {discoverSessions,describeToolSessions,readSessionPage,sameProject,sessionProject,type ToolSessionHit} from "../memory/tool-sessions";
import {pathHitsAny,protectedCredentialPaths} from "../permission/access-policy";
interface AllowedSession {hit:ToolSessionHit;project:string;dev:number;ino:number}
/** Only descriptors returned by this tool instance can be read, never arbitrary paths. */
export async function createOtherSessionsTool(cwd:string,authorizeProject?:(projectPath:string)=>Promise<void>):Promise<ToolDefinition>{
 const define=await getDefineToolFn(true),allowed=new Map<string,AllowedSession>();
 return define({name:"other_sessions",label:"会话读取",executionMode:"parallel",
  description:"按需读取 EM、Codex、Claude 的其他会话。默认当前项目，跨项目时用户需指定已登记的项目名、ID 或路径。先用 list 查询元信息及 sessionRef；需要已授权的会话正文时，用 read 按引用取回，不能传任意文件路径。结果分页，未读到不能编造。",
  promptGuidelines:["sessionRef来自本实例list；需要历史时用before翻页，正文用nextCursor继续向前，长消息用nextTextOffset和snapshotEnd继续，不全量搬入上下文。"],
  parameters:{type:"object",properties:{action:{type:"string",enum:["list","read"]},sessionRef:{type:"string"},projectPath:{type:"string"},days:{type:"number"},before:{type:"number",description:"list的截止时间毫秒；read的日志字节游标来自nextCursor"},offset:{type:"number"},textOffset:{type:"number"},snapshotEnd:{type:"number",description:"长消息翻页时固定为上次返回的snapshotEnd"}},required:["action"]},
  async execute(_id:string,params:Record<string,unknown>,signal?:AbortSignal):Promise<{content:Array<{type:"text";text:string}>;details:Record<string,unknown>}>{
   signal?.throwIfAborted();
   if(params.action==="list"){
    const project=typeof params.projectPath==="string"?params.projectPath:cwd;
    if(!sameProject(project,cwd)){if(!authorizeProject)throw new Error("请先明确指定其他已登记项目");await authorizeProject(project);}
    const now=typeof params.before==="number"&&Number.isFinite(params.before)?params.before:Date.now();
    const hits=discoverSessions(os.homedir(),project,{days:typeof params.days==="number"?params.days:14,now,agentDir:emAgentDir()}),offset=Math.max(0,Number(params.offset)||0);
    const sessions=hits.slice(offset,offset+10).flatMap(hit=>{
     const real=fs.realpathSync(hit.file),stat=fs.lstatSync(real);
     if(!stat.isFile()||pathHitsAny(real,protectedCredentialPaths(),cwd))return [];
     const ref=randomUUID();allowed.set(ref,{hit:{...hit,file:real},project,dev:stat.dev,ino:stat.ino});
     return [{sessionRef:ref,tool:hit.tool,at:new Date(hit.mtime).toISOString()}];
    });
    while(allowed.size>256)allowed.delete(allowed.keys().next().value!);
    const value={summary:describeToolSessions(hits),sessions,...(offset+10<hits.length?{nextOffset:offset+10}:{})};return {content:[{type:"text" as const,text:JSON.stringify(value)}],details:value};
   }
   if(params.action!=="read")throw new Error("未知会话读取操作");
   const source=allowed.get(String(params.sessionRef ?? ""));if(!source)throw new Error("sessionRef不存在或已过期，请先list");
   if(!sameProject(source.project,cwd)){if(!authorizeProject)throw new Error("跨项目范围已失效");await authorizeProject(source.project);}
   const real=fs.realpathSync(source.hit.file),stat=fs.lstatSync(source.hit.file);
   if(real!==source.hit.file||stat.isSymbolicLink()||!stat.isFile()||stat.dev!==source.dev||stat.ino!==source.ino||pathHitsAny(real,protectedCredentialPaths(),cwd))throw new Error("来源文件已变化或不允许读取，请重新list");
   const fd=fs.openSync(real,"r");
   try{
    const opened=fs.fstatSync(fd);if(opened.dev!==source.dev||opened.ino!==source.ino)throw new Error("会话文件在读取前已被替换");
    if(!sameProject(sessionProject(real,fd),source.project))throw new Error("会话所属项目已经变化，请重新list");
    const before=params.before ?? params.snapshotEnd;
    const end=typeof before==="number"&&Number.isFinite(before)?Math.max(0,Math.min(opened.size,Math.floor(before))):opened.size;
    const blockSize=1024*1024;
    const start=Math.max(0,end-blockSize),buffer=Buffer.alloc(end-start);
    const count=fs.readSync(fd,buffer,0,buffer.length,start);signal?.throwIfAborted();
    const bytes=buffer.subarray(0,count);
    const first=start>0 ? bytes.indexOf(10) : -1;
    let rawStart=start,raw=bytes;
    if(start>0 && first>=0 && first+1<bytes.length) {
      rawStart=start+first+1;
      raw=bytes.subarray(first+1);
    } else if(start>0){
      // The page begins within a single oversized JSONL record. Seek the start in
      // fixed-size I/O blocks, assemble exactly that record and paginate its text.
      const parts=[bytes];
      for(let cursor=start;cursor>0;){
        signal?.throwIfAborted();
        const from=Math.max(0,cursor-blockSize), chunk=Buffer.alloc(cursor-from);
        const length=fs.readSync(fd,chunk,0,chunk.length,from);
        if(length!==chunk.length)throw new Error("会话日志在读取期间变化，请重新读取。");
        const last=chunk.lastIndexOf(10);
        parts.push(last>=0?chunk.subarray(last+1):chunk);
        rawStart=last>=0?from+last+1:from;
        if(last>=0)break;
        cursor=from;
      }
      raw=Buffer.concat(parts.reverse());
    }
    const tail=readSessionPage(raw.toString("utf8"));
    const nextCursor=tail ? rawStart+tail.lineOffset : rawStart;
    const offset=Number(params.textOffset ?? 0);
    const page=pageToolText(tail?.text ?? "", offset, 1200);
    const value={tool:source.hit.tool,project:source.project,text:page.text,snapshotEnd:end,
      ...(page.nextOffset===undefined?{}:{nextTextOffset:page.nextOffset}),
      ...(nextCursor>0?{nextCursor}:{}),...(!tail?{notice:"本段没有已落盘的助手文字，可继续查看更早内容"}:{})};
    return {content:[{type:"text" as const,text:JSON.stringify(value)}],details:value};
   }finally{fs.closeSync(fd);}
  },
 });
}
