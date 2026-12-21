// Managed files have a fixed artifact name in package.json and an electron-updater
// receipt in pending/. Automatic reclamation never deletes unknown files.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gt, valid } from "semver";
import type { UpdateCacheSummary } from "../../shared/update-cache";
import {isMacInstallWorkName} from "./mac-installer";

export interface InstallerState {
  root: string; version: string; platform: NodeJS.Platform; arch: string;
  packaged: boolean; busy: () => boolean; downloading?:()=>boolean;
}
const receiptName = "update-info.json";
function regular(file:string) {
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  return st?.isFile() && !st.isSymbolicLink() ? st : undefined;
}
function realDir(dir:string) { return fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory() === true; }
function isRecoveryFile(state:InstallerState,file:string){
  if(state.platform!=="darwin")return false;
  const [folder,...rest]=path.relative(state.root,file).split(path.sep);
  return rest.length>0&&isMacInstallWorkName(folder);
}
function matching(state:InstallerState, allowSuperseded:boolean) {
  if(!state.packaged || (!/^\d+\.\d+\.\d+$/u.test(state.version) || valid(state.version)!==state.version) || !(state.platform==="darwin"?["arm64","x64","universal"]:["arm64","x64","ia32"]).includes(state.arch) ||
    !["darwin","win32"].includes(state.platform) || !realDir(state.root))return;
  const pending=path.join(state.root,"pending");
  if(!realDir(pending))return;
  const info=path.join(pending,receiptName);
  const meta=regular(info); if(!meta || meta.size>32768)return;
  const record:unknown=JSON.parse(fs.readFileSync(info,"utf8"));
  if(!record || typeof record!=="object" || !("fileName" in record) || typeof record.fileName!=="string" || !("sha512" in record) ||
    typeof record.sha512!=="string" || !/^[A-Za-z0-9+/]{86}==$/u.test(record.sha512))return;
  const name=record.fileName;
  const prefix=state.platform==="win32" ? `EasyMint-windows-${state.arch}-` : `EasyMint-macos-${state.arch}-`;
  const suffix=state.platform==="win32" ? ".exe" : ".zip";
  if(!name.startsWith(prefix) || !name.endsWith(suffix))return;
  const version=name.slice(prefix.length,-suffix.length);
  if(!/^\d+\.\d+\.\d+$/u.test(version)||valid(version)!==version ||
    !(state.version===version || (allowSuperseded && gt(state.version,version))))return;
  const file=path.join(pending,name), stat=regular(file); if(!stat)return;
  return {file,info,stat,meta,digest:record.sha512};
}
// A saved macOS badge is not authority to execute an arbitrary path from userData.
// Allow the real SDK receipt and exact platform artifact only; an invalid badge triggers a fresh SDK check.
export function isPendingMacArtifact(root:string,version:string,file:string){
  for(const arch of ["arm64","x64","universal"]){
    try{
      const state={root,version,arch,platform:"darwin" as const,packaged:true,busy:()=>false};
      const target=matching(state,false);
      if(target && target.file===file)return true;
    }catch{ /* Let electron-updater reacquire an invalid cache on the next check. */ }
  }
  return false;
}
export function inspectInstallerCache(state:InstallerState):UpdateCacheSummary {
  const result:UpdateCacheSummary={total:0,pending:0,inFlight:0,base:0,other:0,recovery:0,reclaimable:0,active:state.busy(),incomplete:false};
  let target: ReturnType<typeof matching>;
  try { if(!result.active)target=matching(state,true); } catch { /* Unrecognized receipts are protected. */ }
  // Scan only the updater's own tree. Do not follow symlinks or Windows junctions.
  const queue=[state.root]; let processed=0;
  try {
    if(!realDir(state.root)){result.incomplete=!!fs.lstatSync(state.root,{throwIfNoEntry:false});return result;}
    while(queue.length){
      const dir=queue.pop()!;
      if(!realDir(dir))continue;
      for(const item of fs.readdirSync(dir,{withFileTypes:true})){
        if(++processed>4096){result.incomplete=true;return result;}
        const file=path.join(dir,item.name);
        if(item.isDirectory()&&!item.isSymbolicLink()){queue.push(file);continue;}
        if(!item.isFile())continue;
        const stat=regular(file);if(!stat)continue;
        result.total+=stat.size;
        if(isRecoveryFile(state,file))result.recovery+=stat.size;
        else if(file===target?.file || file===target?.info)result.reclaimable+=stat.size;
        else if(dir===state.root && ["installer.exe","package.7z","update.zip","current.blockmap"].includes(item.name))result.base+=stat.size;
        else if(dir===path.join(state.root,"pending") && state.downloading?.() && /^(?:[0-2]-)?temp-/u.test(item.name))result.inFlight+=stat.size;
        else if(file.startsWith(path.join(state.root,"pending")+path.sep))result.pending+=stat.size;
        else result.other+=stat.size;
      }
    }
  } catch {result.incomplete=true;}
  return result;
}
/** Explicit clear abandons the cached download and differential data. No
 * version, checksum or receipt is required. Installation recovery records
 * are maintained separately by the Mac installer. */
export function clearInstallerDownloads(state:InstallerState){
  const cleaned:string[]=[],errors:string[]=[];
  try{
    if(state.busy())return {cleaned,errors:["Update is in progress"]};
    const root=fs.lstatSync(state.root,{throwIfNoEntry:false});
    if(!root)return {cleaned,errors};
    if(!root.isDirectory()||root.isSymbolicLink())
      return {cleaned,errors:["Updater cache is not a regular directory"]};
    for(const entry of fs.readdirSync(state.root,{withFileTypes:true})){
      if(state.platform==="darwin"&&entry.isDirectory()&&isMacInstallWorkName(entry.name))continue;
      const file=path.join(state.root,entry.name);
      try{fs.rmSync(file,{recursive:true,force:true});cleaned.push(file);}
      catch(error){errors.push(error instanceof Error?error.message:String(error));}
    }
  }catch(error){errors.push(error instanceof Error?error.message:String(error));}
  return {cleaned,errors};
}
const unchanged=(a:fs.Stats,b:fs.Stats)=>a.dev===b.dev && a.ino===b.ino && a.size===b.size && a.mtimeMs===b.mtimeMs && a.ctimeMs===b.ctimeMs;
export async function reclaimInstalledArtifact(state:InstallerState){
  const cleaned:string[]=[],errors:string[]=[];
  try {
    if(state.busy())return {cleaned,errors};
    const item=matching(state,false);if(!item)return {cleaned,errors};
    const hash=createHash("sha512");
    for await(const chunk of fs.createReadStream(item.file)){
      if(state.busy())return {cleaned,errors};
      hash.update(chunk);
    }
    if(hash.digest("base64")!==item.digest)throw new Error("Installer checksum does not match its receipt; cache retained.");
    const current=matching(state,false);
    if(state.busy() || !current || current.digest!==item.digest || !unchanged(item.stat,current.stat) || !unchanged(item.meta,current.meta))return {cleaned,errors};
    fs.unlinkSync(item.file);cleaned.push(item.file);
    fs.unlinkSync(item.info);cleaned.push(item.info);
  }catch(err){errors.push(err instanceof Error?err.message:String(err));}
  return {cleaned,errors};
}
