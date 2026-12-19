import {randomUUID} from "node:crypto";
import {lstatSync, realpathSync} from "node:fs";
import {opendir, lstat} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {app} from "electron";
import type { OrdinaryExportPath, OrdinaryReadPath } from "../../shared/mibo-ordinary-file";
import {bindProjectDirectory,sameProjectDirectory,type ProjectDirectory} from "./project-directory";
import {checkedFile} from "./agent-materials";
import {openMiBoFile} from "./mibo-file-source";
import {emHome} from "../utils/paths";
import {isWithin,protectedCredentialPaths,protectedControlPaths,protectedWriteRoots} from "./permission/access-policy";

const reserved = /^(?:\.|\$|AppData$|Library$|Windows$|Program Files(?: \(x86\))?$|ProgramData$|System Volume Information$|Recovery$|Users$|Applications$|Keychains?$|Login Data$|Cookies$|Local State$|NTUSER\.DAT|System$|private$|Backups\.backupdb$|lost\+found$|PerfLogs$|Boot$|EFI$|credentials?(?:\.|$)|secrets?(?:\.|$)|(?:auth|tokens?|client_secret)\.json$|(?:id_rsa|id_ed25519|id_dsa|id_ecdsa)(?:\.|$))|\.(?:pem|pfx|p12|key|kdbx|keychain(?:-db)?)$/iu;
const safePart=(s:string)=>!!s&&!reserved.test(s)&&!/[<>:"|?*\x00-\x1f]/u.test(s);
/** Drive letters and volume roots are evaluated with Windows semantics even in cross-platform regression tests. */
export function isWindowsDataVolumeRoot(folder:string,windows:string,home:string) {
  if(!/^[A-Z]:\\$/i.test(folder))return false;
  const root=folder.toLowerCase();
  return root!==path.win32.parse(windows).root.toLowerCase() && root!==path.win32.parse(home).root.toLowerCase();
}
export function validateOrdinaryFolder(input:string):ProjectDirectory {
  if(!path.isAbsolute(input)||/^[\\/]{2}/.test(input)) throw new Error("请选择本机资料目录。");
  const cwd=path.resolve(input), root=path.parse(cwd).root,home=os.homedir();
  const dataVolume=process.platform==="win32" && isWindowsDataVolumeRoot(cwd,process.env.SystemRoot||"C:\\Windows",home);
  if((cwd===root&&!dataVolume)||isWithin(cwd,home)||path.relative(root,cwd).split(path.sep).some(p=>p.startsWith("."))) throw new Error("不能授权系统盘、用户主目录或隐藏目录。");
  const canonical=realpathSync.native(cwd);
  if(path.relative(root,canonical).split(path.sep).some(p=>/^(?:users|home)$/i.test(p))&&!isWithin(home,canonical))throw new Error("不能授权其他用户的个人目录。");
  const blocked=[emHome(),...protectedCredentialPaths(),...protectedWriteRoots(),path.join(home,"Library"),path.join(home,"AppData")];
  if(process.platform!=="win32") blocked.push("/System","/Applications","/Library","/usr","/dev","/proc","/sys","/etc","/private","/var","/boot","/bin","/sbin","/opt","/run","/root");
  if(blocked.some(p=>isWithin(p,canonical))||path.relative(root,canonical).split(path.sep).some(p=>p.startsWith(".")||(!["users","home"].includes(p.toLowerCase())&&reserved.test(p))))throw new Error("该目录包含受保护位置。");
  // Compare native real paths; reject junctions/symlinks even when their final target is ordinary.
  if(path.relative(canonical,cwd)!==""||lstatSync(cwd).isSymbolicLink())throw new Error("请选择真实资料目录，而非链接。");
  return bindProjectDirectory(cwd);
}
type Grant={generation:string;folders:ProjectDirectory[]};
type Entry={root:ProjectDirectory; relative:string; identity:string; generation:string; until:number};
const identity=(s:{dev:bigint;ino:bigint})=>s.dev+":"+s.ino;
export function ordinaryDeviceFiles(getGrant:()=>Grant|undefined, defaultLocations=()=>[
  app.getPath("desktop"),app.getPath("downloads"),app.getPath("documents")]) {
  const refs=new Map<string,Entry>();
  function grant(expected?:string) {
    const g=getGrant(); if(!g||expected&&expected!==g.generation) throw new Error("本设备未授权普通文件读取，或授权已变化。请在目标电脑的设备设置核对「操作电脑」是否开启以读取本机文件。");return g;
  }
  function roots(g:Grant) {
    const out=new Map<string,ProjectDirectory>();
    for(const value of [...defaultLocations(),...g.folders])try {
      const root=validateOrdinaryFolder(typeof value==="string"?value:value.cwd);
      if(typeof value!=="string"&&!sameProjectDirectory(root,value))continue;
      out.set(root.cwd,root);
    }catch{/* Missing, inaccessible, or protected folder. */}
    return [...out.values()];
  }
  function scopedRoots(g:Grant,location?:string) {
    const all=roots(g),locations=all.map(r=>r.cwd);
    const excluded=[emHome(),...protectedWriteRoots(),...protectedCredentialPaths(),...all.flatMap(r=>protectedControlPaths(r.cwd))];
    const rootDevices=new Map(all.map(r=>[r.cwd,BigInt(r.directoryId.split(":")[0])]));
    // Stable wire identifiers resolve through the OS known-folder API, including redirected/localized desktops.
    // Resolution never adds a root: the resulting path must still exist in the checked grant.
    if(location) {
      const index=["desktop","downloads","documents"].indexOf(location.toLowerCase());
      if(index!==-1)location=defaultLocations()[index]??location;
      if(!locations.includes(location))throw new Error("该位置不在当前设备已授权的资料目录中。search 省略 query 和 location 可查看位置。");
    }
    return {all,locations,excluded,rootDevices,location};
  }
  async function search(query:string,requestedLocation:string|undefined,signal:AbortSignal,dir?:string,sort?:"size-asc"|"size-desc") {
    const g=grant(),{all,locations,excluded,rootDevices,location}=scopedRoots(g,requestedLocation);
    const needle=query.trim().toLocaleLowerCase();
    if(dir!==undefined && (!location || (dir!=="" && dir!=="." && !dir.split(/[\\/]/).every(safePart)))) throw new Error("请选择资料位置内的相对目录。");
    if(!needle&&!location) return {files:[],locations,truncated:false};
    const selectedDir=dir==="."?"":dir;
    const files:Array<{root:ProjectDirectory;name:string;location:string;relative:string;size:number;identity:string}>=[];
    const queue=all.filter(r=>!location||r.cwd===location).map(root=>({root,dir:selectedDir??""}));
    let visited=0,truncated=false;
    for(let i=0;i<queue.length;i++) {
      signal.throwIfAborted();grant(g.generation);
      const {root,dir}=queue[i];
      try {
        if(!sameProjectDirectory(root,bindProjectDirectory(root.cwd)))continue;
        const directory=dir?checkedFile(root,dir):root.cwd;
        if(excluded.some(p=>isWithin(p,directory))||(await lstat(directory,{bigint:true})).dev!==rootDevices.get(root.cwd))continue;
        const iter=await opendir(directory);
        for await(const e of iter){
          signal.throwIfAborted();
          if(++visited>5000||(!sort&&files.length>=60)){truncated=true;break;}
          if(!safePart(e.name)||e.isSymbolicLink())continue;
          const relative=path.join(dir,e.name);
          const child=path.join(root.cwd,relative);
          if(excluded.some(p=>isWithin(p,child)))continue;
          try {
          if(e.isDirectory()){if(selectedDir===undefined&&(await lstat(child,{bigint:true})).dev===rootDevices.get(root.cwd))queue.push({root,dir:relative});continue;}
          if(!e.isFile()||!e.name.toLocaleLowerCase().includes(needle))continue;
          const target=checkedFile(root,relative),s=await lstat(target,{bigint:true});
          if(!s.isFile()||s.nlink!==1n||s.dev!==rootDevices.get(root.cwd))continue;
          files.push({root,name:e.name,location:root.cwd,relative,size:Number(s.size),identity:identity(s)});
          } catch { /* An individual unreadable file must not hide the rest of the directory. */ }
        }
      }catch{signal.throwIfAborted();/* unreadable folder: do not surface its contents */}
      if(truncated)break;
    }
    grant(g.generation);
    if(sort)files.sort((a,b)=>(sort==="size-asc"?a.size-b.size:b.size-a.size)||a.relative.localeCompare(b.relative));
    return {files:files.slice(0,60).map(({root,identity:stamp,...row})=>{
      const ref=randomUUID();while(refs.size>=512)refs.delete(refs.keys().next().value!);
      refs.set(ref,{root,relative:row.relative,identity:stamp,generation:g.generation,until:Date.now()+900_000});return {ref,...row};
    }),locations,truncated:truncated||files.length>60};
  }
  async function fromPath(file:OrdinaryExportPath):Promise<Omit<Entry,"until">>{
    const g=grant(),{all,location,excluded,rootDevices}=scopedRoots(g,file.location);
    const root=all.find(r=>r.cwd===location),parts=file.relative.split(/[\\/]/);
    if(!root||!parts.every(safePart))throw new Error("请选择资料位置内的普通文件。");
    const relative=parts.join(path.sep),target=checkedFile(root,relative);
    if(excluded.some(p=>isWithin(p,target))||!path.relative(root.cwd,target).split(path.sep).every(safePart))
      throw new Error("该文件位于受保护位置。");
    const stat=await lstat(target,{bigint:true});
    if(!stat.isFile()||stat.nlink!==1n||stat.dev!==rootDevices.get(root.cwd))throw new Error("请选择资料位置内的普通文件。");
    return {root,relative,identity:identity(stat),generation:g.generation};
  }
  async function open(file:string|OrdinaryExportPath) {
    const e=typeof file==="string"?refs.get(file):await fromPath(file);
    if(!e||("until" in e&&typeof e.until==="number"&&e.until<Date.now()))throw new Error("文件引用已过期，请重新查找。");
    const g=grant(e.generation);
    if(!roots(g).some(r=>sameProjectDirectory(r,e.root)))throw new Error("原文件位置已变化。");
    const source=await openMiBoFile(e.root,e.relative);
    try {
      if(identity(await source.handle.stat({bigint:true}))!==e.identity)throw new Error("原文件已被替换。");
      grant(e.generation);
      return {...source,name:path.basename(e.relative),check:()=>{grant(e.generation);}};
    }catch(err){await source.handle.close();throw err;}
  }
  async function read(file:string|OrdinaryReadPath,signal:AbortSignal){
    signal.throwIfAborted();
    const source=await open(file);
    try{
      signal.throwIfAborted();
      const buf=Buffer.alloc(Math.min(source.size,64*1024)),r=await source.handle.read(buf,0,buf.length,0);
      const text=buf.subarray(0,r.bytesRead);
      if(text.includes(0))throw new Error("二进制文件请直接发送。");
      const truncated=r.bytesRead<source.size;
      const decoded=new TextDecoder("utf-8",{fatal:true}).decode(text,{stream:truncated});
      let content=decoded, omitted=truncated;
      if(typeof file!=="string" && file.lines!==undefined) {
        const newlines=/\r\n|\n|\r/g;
        for(let i=0, match; i<file.lines && (match=newlines.exec(decoded)); i++){
          if(i===file.lines-1){
            content=decoded.slice(0,match.index);
            omitted=truncated || newlines.lastIndex<decoded.length;
          }
        }
      }
      source.check();signal.throwIfAborted();return {name:source.name,text:content,truncated:omitted};
    }finally{await source.handle.close();}
  }
  return {search,open,read};
}
