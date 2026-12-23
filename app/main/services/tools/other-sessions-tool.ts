import { pageToolText,searchExcerpt } from "../tool-text-page";
import fs from "node:fs";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {getDefineToolFn,type ToolDefinition} from "../pi-sdk";
import {emAgentDir} from "../../utils/paths";
import {discoverSessions,describeToolSessions,assistantText,sameProject,sessionProject,type ToolSessionHit} from "../memory/tool-sessions";
import {pathHitsAny,protectedCredentialPaths} from "../permission/access-policy";
interface AllowedSession {hit:ToolSessionHit;project:string;dev:number;ino:number}
/** Only descriptors returned by this tool instance can be read, never arbitrary paths. */
export async function createOtherSessionsTool(cwd:string,authorizeProject?:(projectPath:string)=>Promise<void>):Promise<ToolDefinition>{
 const define=await getDefineToolFn(true),allowed=new Map<string,AllowedSession>(),refs=new Map<string,string>();
 return define({name:"other_sessions",label:"会话读取",executionMode:"parallel",
  description:"按需读取 EM、Codex、Claude 的其他会话。默认当前项目，跨项目时用户需指定已登记的项目名、ID 或路径。list 列全部可见会话的标题（如有）、来源、时间和 sessionRef，query 可筛选标题。search 用 query 跨会话检索，默认 10 条预览、每条 500 字符，用 limit、maxChars 调整，matchOffset 接续。read 可传同一 query 及匹配序号 matchIndex 读取单条原文。需要已授权的会话正文时，用 read 按引用取回全部可见助手文字。read 时 query 筛选匹配的消息，textOffset 和 maxChars 选取正文范围。",
  parameters:{type:"object",properties:{action:{type:"string",enum:["list","search","read"]},sessionRef:{type:"string"},projectPath:{type:"string"},days:{type:"number",minimum:0},before:{type:"number",description:"list 或 search 的截止时间毫秒"},query:{type:"string"},limit:{type:"integer",minimum:1},matchOffset:{type:"integer",minimum:0},matchIndex:{type:"integer",minimum:0},textOffset:{type:"integer",minimum:0},maxChars:{type:"integer",minimum:1}},required:["action"]},
  async execute(_id:string,params:Record<string,unknown>,signal?:AbortSignal):Promise<{content:Array<{type:"text";text:string}>;details:Record<string,unknown>}>{
   signal?.throwIfAborted();
   const query=String(params.query??"").trim().toLowerCase();
   if(params.action==="search"&&!query)throw new Error("请提供检索关键词，或用 list 浏览会话。");
   if(params.action==="list"||params.action==="search"){
    const project=typeof params.projectPath==="string"?params.projectPath:cwd;
    if(!sameProject(project,cwd)){if(!authorizeProject)throw new Error("请先明确指定其他已登记项目");await authorizeProject(project);}
    const now=typeof params.before==="number"&&Number.isFinite(params.before)?params.before:Date.now();
    const hits=discoverSessions(os.homedir(),project,{days:typeof params.days==="number"?params.days:undefined,now,agentDir:emAgentDir()});
    const sessions=[];
    const visible:ToolSessionHit[]=[];
    let unavailable=0,total=0,returned=0;
    const limit=Number(params.limit??10),offset=Number(params.matchOffset??0),width=Number(params.maxChars??500);
    if(![limit,offset,width].every(Number.isSafeInteger)||limit<1||offset<0||width<1)throw new Error("无效的检索范围。");
    for(const hit of hits){
     if(params.action==="list"&&query&&!hit.title?.toLowerCase().includes(query))continue;
     if(params.action==="search")await new Promise<void>(resolve=>setImmediate(resolve));
     signal?.throwIfAborted();
     try{
      const real=fs.realpathSync(hit.file),stat=fs.lstatSync(real);
      if(!stat.isFile()||pathHitsAny(real,protectedCredentialPaths(),cwd))continue;
      const source={hit:{...hit,file:real},project,dev:stat.dev,ino:stat.ino};
      const matches:string[]=[],previews:unknown[]=[];
      if(params.action==="search"){
        let index=0;
        readAssistantMessages(source,cwd,query,signal,text=>{
          const matchIndex=index++;
          if(total++<offset||returned>=limit)return;
          const {text:part,...range}=searchExcerpt(text,query,width);
          matches.push(part);previews.push({matchIndex,...range});returned++;
        });
        if(!matches.length)continue;
      }
      const key=JSON.stringify([project,hit.tool,real,stat.dev,stat.ino]);
      const ref=refs.get(key)??randomUUID();
      refs.set(key,ref);
      allowed.set(ref,source);
      visible.push(hit);
      sessions.push({sessionRef:ref,tool:hit.tool,title:hit.title,at:new Date(hit.mtime).toISOString(),...(matches.length?{matches,previews}:{})});
     }catch{signal?.throwIfAborted();unavailable++;}
    }
    if(params.action==="search"&&!sameProject(project,cwd)){
     if(!authorizeProject)throw new Error("跨项目范围已失效");
     await authorizeProject(project);
    }
    const value={summary:describeToolSessions(visible),sessions,...(params.action==="search"?{total,hasMore:offset+returned<total,nextMatchOffset:offset+returned<total?offset+returned:undefined}:{}),...(unavailable?{unavailable}:{})};
    return {content:[{type:"text" as const,text:JSON.stringify(value)}],details:value};
   }
   if(params.action!=="read")throw new Error("未知会话读取操作");
   const source=allowed.get(String(params.sessionRef ?? ""));if(!source)throw new Error("sessionRef不存在或已过期，请先list");
   if(!sameProject(source.project,cwd)){if(!authorizeProject)throw new Error("跨项目范围已失效");await authorizeProject(source.project);}
   const results:string[]=[];
   let index=0;
   readAssistantMessages(source,cwd,query,signal,text=>{
     if(params.matchIndex===undefined||params.matchIndex===index)results.push(text);
     index++;
   });
   if(params.matchIndex!==undefined&&!results.length)throw new Error("没有对应命中，请核对 query 和 matchIndex。");
    const selected=pageToolText(results.join("\n\n"),Number(params.textOffset??0),params.maxChars===undefined?undefined:Number(params.maxChars));
    const value={tool:source.hit.tool,project:source.project,...selected,matches:index};
    return {content:[{type:"text" as const,text:JSON.stringify(value)}],details:value};

  },
 });
}

function readAssistantMessages(source:AllowedSession,cwd:string,query:string,signal:AbortSignal|undefined,visit:(text:string)=>void){
   const real=fs.realpathSync(source.hit.file),stat=fs.lstatSync(source.hit.file);
   if(real!==source.hit.file||stat.isSymbolicLink()||!stat.isFile()||stat.dev!==source.dev||stat.ino!==source.ino||pathHitsAny(real,protectedCredentialPaths(),cwd))throw new Error("来源文件已变化或不允许读取，请重新list");
   const fd=fs.openSync(real,"r");
   try{
    const opened=fs.fstatSync(fd);if(opened.dev!==source.dev||opened.ino!==source.ino)throw new Error("会话文件在读取前已被替换");
    if(!sameProject(sessionProject(real,fd),source.project))throw new Error("会话所属项目已经变化，请重新list");
    // Read the authorized descriptor only. File-system chunks never become model pages.

    const accept=(line:string)=>{
      let entry:unknown;
      try{entry=JSON.parse(line);}catch{return;}
      const text=assistantText(entry,true);
      if(text?.trim()&&(!query||text.toLowerCase().includes(query)))visit(text);
    };
    const decoder=new TextDecoder();
    const buffer=Buffer.alloc(Math.min(1024*1024,opened.size));
    let carry="";
    for(let pos=0;pos<opened.size;){
      signal?.throwIfAborted();
      const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,opened.size-pos),pos);
      if(!n)throw new Error("会话日志在读取期间变化，请重新读取。");
      pos+=n;
      const lines=(carry+decoder.decode(buffer.subarray(0,n),{stream:pos<opened.size})).split("\n");
      carry=lines.pop()!;
      for(const line of lines)accept(line);
    }
    if(carry)accept(carry);
    if(!sameProject(sessionProject(real,fd),source.project))throw new Error("会话所属项目已经变化，请重新list");
   }finally{fs.closeSync(fd);}
}
