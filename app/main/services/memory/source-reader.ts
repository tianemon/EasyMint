import fs from "node:fs/promises";
import {constants} from "node:fs";
import path from "node:path";
import type {FileHandle} from "node:fs/promises";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { RoundPointer } from "./source";
import {hashText} from "./codec";
type Entry=Record<string,unknown> & {id:string;parentId?:string|null};
interface Position {offset:number;length:number;parentId?:string|null;type:string;targetId?:string}
interface FileIndex {identity:string;size:number;mtime:number;indexed:number;tailHash:string;version?:number;sessionId?:string;leaf?:string;entries:Map<string,Position>}
const indexes=new Map<string,FileIndex>();
const CHUNK=64*1024;
async function bytes(file:FileHandle,start:number,length:number):Promise<Buffer>{const buffer=Buffer.alloc(length);const read=await file.read(buffer,0,length,start);return buffer.subarray(0,read.bytesRead);}
async function indexFile(file:FileHandle,name:string):Promise<FileIndex>{
 const stat=await file.stat(),identity=`${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;let index=indexes.get(name);
 if(index && (index.identity!==identity || stat.size<index.size || stat.size===index.size && stat.mtimeMs!==index.mtime))index=undefined;
 if(index && stat.size>index.size && index.indexed){const tail=await bytes(file,Math.max(0,index.indexed-4096),Math.min(4096,index.indexed));if(hashText(tail.toString("base64"))!==index.tailHash)index=undefined;}
 index ??= {identity,size:0,mtime:0,indexed:0,tailHash:"",entries:new Map()};
 let start=index.indexed,offset=start,carry=Buffer.alloc(0);
 const add=(line:Buffer,length:number)=>{
  const text=line.toString("utf8").trim();if(!text){start+=length;return;}
  const raw=JSON.parse(text) as Entry;
  if(raw.type==="session"){if(raw.version!==3)throw new Error("来源会话版本不受支持，原始文件保留");if(typeof raw.id!=="string")throw new Error("来源日志缺少合法会话身份");index!.version=3;index!.sessionId=raw.id;start+=length;return;}
  if(index!.version!==3 || typeof raw.id!=="string")throw new Error("来源日志缺少合法会话身份");
  index!.entries.set(raw.id,{offset:start,length:line.length,parentId:raw.parentId,type:String(raw.type),...(typeof raw.targetId==="string"?{targetId:raw.targetId}:{})});index!.leaf=raw.id;start+=length;
 };
 while(offset<stat.size){const chunk=await bytes(file,offset,Math.min(CHUNK,stat.size-offset));if(!chunk.length)break;offset+=chunk.length;carry=Buffer.concat([carry,chunk]);let newline:number;
  while((newline=carry.indexOf(10))>=0){add(carry.subarray(0,newline),newline+1);carry=carry.subarray(newline+1);}
 }
 if(carry.length){try{add(carry,carry.length);carry=Buffer.alloc(0);}catch(error){if(!(error instanceof SyntaxError))throw error;}}
 index.indexed=start;index.size=stat.size;index.mtime=stat.mtimeMs;
 index.tailHash=hashText((await bytes(file,Math.max(0,start-4096),Math.min(4096,start))).toString("base64"));
 indexes.delete(name);indexes.set(name,index);while(indexes.size>8)indexes.delete(indexes.keys().next().value!);return index;
}

function textContent(content:unknown):unknown {
 return Array.isArray(content)?content.filter(value=>value?.type==="text" && typeof value.text==="string" || value?.type==="toolCall" && typeof value.id==="string").map(value=>value.type==="toolCall"?{type:"toolCall",id:value.id,name:value.name,arguments:value.arguments}:{type:"text",text:value.text}):typeof content==="string"?content:[];
}
async function verifySourceHandle(file:FileHandle,name:string,root:string):Promise<void> {
 if(!path.isAbsolute(root))throw new Error("来源会话缺少权威目录");
 // root 是定位前捕获的真实权威根；不能在此重新解析 root，否则会跟随已被替换的父目录。
 const actual=await fs.realpath(name),relative=path.relative(root,actual);
 if(relative===".."||relative.startsWith(`..${path.sep}`)||path.isAbsolute(relative))throw new Error("来源会话越出当前项目目录");
 const opened=await file.stat(),current=await fs.stat(actual);
 if(!opened.isFile()||!current.isFile()||opened.dev!==current.dev||opened.ino!==current.ino)throw new Error("来源会话在读取期间已替换");
}
/** Read only the pending turn and any edits to it from the active branch. */
export async function readPendingRound(pointer: RoundPointer, root: string): Promise<SessionEntry[]> {
 const file = await fs.open(pointer.sessionFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
 try {
  await verifySourceHandle(file, pointer.sessionFile, root);
  const index = await indexFile(file, pointer.sessionFile);
  if (index.sessionId !== pointer.sessionId) throw new Error("待整理会话身份不匹配");
  const targets = new Set([...pointer.messageEntryIds, pointer.entryId]);
  const branch: string[] = [];
  const seen = new Set<string>();
  let cursor = index.leaf;
  while (cursor && !seen.has(cursor)) {
   seen.add(cursor);
   branch.push(cursor);
   cursor = index.entries.get(cursor)?.parentId ?? undefined;
  }
  if ([...targets].some(id => !seen.has(id))) return [];
  const entries: Entry[] = [];
  for (const id of branch.reverse()) {
   const row = index.entries.get(id)!;
   if (!targets.has(id) && !(row.type === "context_edit" && row.targetId && targets.has(row.targetId))) continue;
   const raw = JSON.parse((await bytes(file, row.offset, row.length)).toString("utf8")) as Entry;
   const entry: Entry = { ...raw, parentId: entries.at(-1)?.id ?? null };
   if (row.type === "message") {
    const message = raw.message as { content: unknown };
    entry.message = { ...message, content: textContent(message.content) };
   } else if (row.type === "context_edit") {
    const replacement = raw.replacement as { content?: unknown } | null;
    entry.replacement = replacement === null ? null : { ...replacement, content: textContent(replacement?.content) };
   }
   entries.push(entry);
  }
  await verifySourceHandle(file, pointer.sessionFile, root);
  return entries as unknown as SessionEntry[];
 } finally {
  await file.close();
 }
}
