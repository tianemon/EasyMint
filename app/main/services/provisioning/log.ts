/** A failed provisioning run must leave diagnostics even when the packaged app has no console.
 * Keep the latest 5 MiB and one bounded previous generation; never rotate arbitrary files. */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { emHome } from "../../utils/paths";

const LOG_DIR=path.join(emHome(),"logs");
export const PROVISIONING_LOG_PATH=path.join(LOG_DIR,"provisioning.log");
const maxBytes=5*1024*1024;
const locks=createRequire(path.join(__dirname,"provisioning-log.cjs"))("proper-lockfile") as {
  lockSync(file:string,options:{realpath:false;stale:number}):()=>void;
};

function openOwned(file:string):number {
  try {
    const s=fs.lstatSync(file);
    if(!s.isFile() || s.nlink!==1)throw new Error("Not a private log");
  } catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
  const fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_CREAT|(fs.constants.O_NOFOLLOW??0),0o600);
  const s=fs.fstatSync(fd);
  if(!s.isFile() || s.nlink!==1){fs.closeSync(fd);throw new Error("Not a private log");}
  return fd;
}

/** Path injection exists only for filesystem fixtures; it is not an IPC/tool argument. */
export function appendProvisioningAudit(file:string,line:string,limit=maxBytes) {
  const dir=path.dirname(file);
  let fd:number|undefined,old:number|undefined,release:(()=>void)|undefined;
  try{
    const parent=path.dirname(dir);
    if(fs.existsSync(parent) && !fs.lstatSync(parent).isDirectory())return;
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    if(!fs.lstatSync(dir).isDirectory())return;
    // Setup and command execution can come from separate processes using the same profile.
    release=locks.lockSync(file,{realpath:false,stale:30_000});
    const safeLine=line.length>8192 ? "… "+line.slice(-8192) : line;
    const encoded=Buffer.from(new Date().toISOString()+" "+safeLine+"\n");
    const bytes=encoded.subarray(Math.max(0,encoded.length-limit));
    fd=openOwned(file);
    let size=fs.fstatSync(fd).size;
    if(size && size+bytes.length>limit){
      // Also bound a legacy unrotated file. Finish writing the backup before truncating
      // the live file: failed rotation leaves the original intact and does not block setup.
      const tail=Buffer.alloc(Math.min(limit,size));
      const n=fs.readSync(fd,tail,0,tail.length,size-tail.length);
      if(n!==tail.length)return;
      old=openOwned(file+".1");
      fs.ftruncateSync(old,0);
      fs.writeFileSync(old,tail);
      fs.ftruncateSync(fd,0);size=0;
    }
    fs.writeSync(fd,bytes,0,bytes.length,size);
  } catch { /* logging can't break provisioning */ }
  finally {
    for(const handle of [old,fd])if(handle!==undefined)try{fs.closeSync(handle);}catch{/* logging is optional */}
    try{release?.();}catch{/* a lost log lock must not break setup */}
  }
}
export function logProvisioning(line:string):void {appendProvisioningAudit(PROVISIONING_LOG_PATH,line);}
