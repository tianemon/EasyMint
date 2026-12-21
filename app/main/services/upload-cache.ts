// Published uploads can be the only copy of a conversation attachment. Only
// host-created, never-published extraction copies have a cleanup lifecycle.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { emHome } from "../utils/paths";
import { atomicWrite,lockConfigDirectory } from "./native-config-storage";

interface Temporary { pid:number; identity:string; released?:boolean }
export interface FileMeta { size:number;created:number; temporary?:Temporary }
export interface UploadStatsItem { name:string;size:number;created:number;isImage:boolean;reclaimable:boolean }
export interface UploadStats { totalSize:number;fileCount:number;files:UploadStatsItem[];retainedSize:number;reclaimableSize:number;complete:boolean }

const temporaryName=/^extract-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:docx?|xlsx?|pdf|pptx)$/;
const dir=()=>path.join(emHome(),"uploads");
const metaFile=()=>path.join(emHome(),"uploads",".meta.json");
const safe=(name:string)=>typeof name==="string" && !!name && !name.startsWith(".") && !/[\\/\0]/u.test(name);
const missing=(e:unknown)=>(e as NodeJS.ErrnoException).code==="ENOENT";

function ensureRoot(create:boolean){
  const root=dir();
  if(create)fs.mkdirSync(root,{recursive:true,mode:0o700});
  const st=fs.lstatSync(root);
  if(!st.isDirectory()||st.isSymbolicLink())throw new Error("Invalid uploads directory");
}
function metadata(){
  const entries:Record<string,FileMeta>=Object.create(null);
  try {
    const st=fs.lstatSync(metaFile());
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error("Invalid attachment index");
    const data:unknown=JSON.parse(fs.readFileSync(metaFile(),"utf8"));
    if(!data || typeof data!=="object" || Array.isArray(data))throw new Error("Invalid attachment index");
    for(const [name,value] of Object.entries(data)){
      const m=value as FileMeta;
      if(!safe(name)||!m|| !Number.isFinite(m.size)||m.size<0||!Number.isFinite(m.created)) throw new Error("Invalid attachment record");
      const t=m.temporary;
      if(t && (!temporaryName.test(name)||!Number.isSafeInteger(t.pid)||t.pid<=0||typeof t.identity!=="string"||
          (t.released!==undefined && typeof t.released!=="boolean")))throw new Error("Invalid attachment owner");
      entries[name]={size:m.size,created:m.created,...(t?{temporary:t}:{})};
    }
    return {entries,complete:true,repairable:false};
  }catch(e){return {entries:Object.create(null) as Record<string,FileMeta>,complete:missing(e),repairable:e instanceof SyntaxError};}
}
function identity(st:fs.BigIntStats){return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join("/");}
function current(name:string){
  const st=fs.lstatSync(path.join(dir(),name),{bigint:true});
  return {st,id:identity(st)};
}
function ownerGone(pid:number){
  if(pid===process.pid)return false;
  try {process.kill(pid,0);return false;} catch(e){return (e as NodeJS.ErrnoException).code==="ESRCH";}
}
function ownedTemp(name:string,m:FileMeta|undefined,id:string,st:fs.BigIntStats){
  const t=m?.temporary;
  return !!t && temporaryName.test(name) && st.isFile() && st.nlink===1n && t.identity===id && (t.released===true || ownerGone(t.pid));
}
function change<T>(fn:(m:Record<string,FileMeta>,complete:boolean)=>{value:T;dirty:boolean},afterDeletion=false){
  ensureRoot(true);const release=lockConfigDirectory(dir());
  try {
    ensureRoot(false);
    const {entries,complete,repairable}=metadata();
    // A damaged index cannot prove any existing entry was disposable. Rebuild
    // from actual directory entries on stats; mutations start a fresh index
    // with only the ownership facts they can prove now.
    if(!complete&&!repairable)throw new Error("Attachment index unavailable");
    const result=fn(entries,complete);
    if(result.dirty||repairable){
      try{atomicWrite(metaFile(),JSON.stringify(entries));}
      catch(error){if(!afterDeletion)throw error;} // A successfully unlinked file still counts.
    }
    return result.value;
  }finally{release();}
}

// A successful caller may publish the returned path, including into the SDK
// journal, queued prompt, project files or apps outside EM. Never guess that an
// old upload is unused by searching only a subset of these places.
function exclusiveWrite(file:string,bytes:Uint8Array){
  const fd=fs.openSync(file,"wx",0o600);
  try{fs.writeFileSync(fd,bytes);}
  catch(error){
    try {
      const created=fs.fstatSync(fd,{bigint:true}),now=fs.lstatSync(file,{bigint:true});
      if(now.isFile()&&now.ino===created.ino&&now.dev===created.dev)fs.unlinkSync(file);
    }catch{/* retain ambiguous failures */}
    throw error;
  }finally{fs.closeSync(fd);}
}
export function writePublishedUpload(name:string,bytes:Uint8Array){
  ensureRoot(true);
  const basename=name.replace(/[^a-zA-Z0-9._-]/g,"_").slice(-160);
  const filename=Date.now()+"-"+randomUUID()+"-"+basename;
  const location=path.join(dir(),filename);
  exclusiveWrite(location,bytes);
  // No permission-to-delete record is needed for a published original.
  return location;
}

export function createExtractionCopy(ext:string,bytes:Uint8Array){
  const name="extract-"+randomUUID()+"."+ext;
  if(!temporaryName.test(name))throw new Error("Invalid temporary attachment extension");
  let createdId:string|undefined;
  try{return change(m=>{
    const file=path.join(dir(),name);
    exclusiveWrite(file,bytes);
    const {id}=current(name);createdId=id;
    m[name]={size:bytes.byteLength,created:Date.now(),temporary:{pid:process.pid,identity:id}};
    return {value:{file,release:()=>releaseExtractionCopy(name,id)},dirty:true};
  });}catch(error){
    try{if(createdId && current(name).id===createdId)fs.unlinkSync(path.join(dir(),name));}catch{/* retain ambiguous failures */}
    throw error;
  }
}
function releaseExtractionCopy(name:string,id:string){
  try{change(m=>{
    const record=m[name],t=record?.temporary;
    if(!t || t.pid!==process.pid||t.identity!==id) return {value:0,dirty:false};
    t.released=true;
    const removed=removeOne(name,m);
    return {value:removed,dirty:true};
  });}catch{/* The persisted lease is recoverable after process exit; keep rather than guess. */}
}

function scan(m:Record<string,FileMeta>,complete:boolean,sortBy:"size"|"time"):UploadStats{
  const result:UploadStats={totalSize:0,fileCount:0,files:[],retainedSize:0,reclaimableSize:0,complete};
  let names:string[];
  try {names=fs.readdirSync(dir());}catch(e){result.complete=missing(e)&&complete;return result;}
  for(const name of names){
    if(!safe(name))continue;
    try {
      const {st,id}=current(name);
      if(!st.isFile())continue; // do not follow links or traverse user additions.
      const size=Number(st.size),created=m[name]?.created??Number(st.mtimeMs);
      const reclaimable=complete && ownedTemp(name,m[name],id,st);
      result.files.push({name,size,created,isImage:/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name),reclaimable});
      result.totalSize+=size;
      if(reclaimable)result.reclaimableSize+=size;
    }catch(e){if(!missing(e))result.complete=false;}
  }
  if(!result.complete){result.reclaimableSize=0;for(const f of result.files)f.reclaimable=false;}
  result.fileCount=result.files.length;result.retainedSize=result.totalSize-result.reclaimableSize;
  result.files.sort((a,b)=>sortBy==="size"?b.size-a.size:b.created-a.created);
  return result;
}
export function getUploadStats(sortBy:"size"|"time"="time"):UploadStats{
  try{ensureRoot(false);const {entries,complete}=metadata();return scan(entries,complete,sortBy);}
  catch(e){return {totalSize:0,fileCount:0,files:[],retainedSize:0,reclaimableSize:0,complete:missing(e)};}
}
function removeOne(name:string,m:Record<string,FileMeta>){
  if(!safe(name)||!temporaryName.test(name))return 0;
  try{
    const {id,st}=current(name);
    if(!ownedTemp(name,m[name],id,st))return 0;
    fs.unlinkSync(path.join(dir(),name));delete m[name];return 1;
  }catch{return 0;}
}
function clean(choose:(files:UploadStatsItem[])=>string[]){
  try{
    ensureRoot(false);return change((m,complete)=>{
      if(!complete)return {value:0,dirty:false};
      // Maintenance has no reason to enumerate the uploads directory or read
      // transcripts: only the proven extraction leases even enter the scan.
      const candidates:UploadStatsItem[]=[];
      for(const [name,entry] of Object.entries(m)){
        if(!entry.temporary)continue;
        try{
          const {st,id}=current(name);
          if(ownedTemp(name,entry,id,st))candidates.push({name,size:Number(st.size),created:entry.created,isImage:false,reclaimable:true});
        }catch(e){if(!missing(e))return {value:0,dirty:false};}
      }
      const selected=new Set(choose(candidates));
      let deleted=0;
      for(const name of selected)deleted+=removeOne(name,m);
      return {value:deleted,dirty:deleted>0};
    },true);
  }catch{return 0;}
}
export function cleanFiles(filenames:string[]){const selected=new Set(filenames);return clean(files=>files.filter(f=>selected.has(f.name)).map(f=>f.name));}
export function cleanAll(){return clean(files=>files.map(f=>f.name));}

export function autoClean(maxAgeDays=60,maxSizeBytes=10*1024**3){
  const cutoff=Date.now()-maxAgeDays*86400000;
  return clean(files=>{
    const ordered=files.sort((a,b)=>a.created-b.created||a.name.localeCompare(b.name));
    const names:string[]=[];let left=ordered.reduce((n,f)=>n+f.size,0);
    for(const f of ordered)if(f.created<cutoff){names.push(f.name);left-=f.size;}
    if(left>maxSizeBytes)for(const f of ordered){
      if(f.created<cutoff)continue;
      names.push(f.name);left-=f.size;if(left<=maxSizeBytes*.8)break;
    }
    return names;
  });
}
