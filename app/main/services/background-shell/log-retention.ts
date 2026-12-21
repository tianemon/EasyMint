// The old sweep deleted every *.log in the last project a shell used, including active,
// unrelated, and linked files. Record only this host's completed outputs; an idle tick
// can now maintain stopped projects without scanning their folders or needing a new shell.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { emHome } from "../../utils/paths";

const day=86_400_000;
const eligibleName=/^shell-\d+-[a-z0-9]{1,12}\.log$/;
const missing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==="ENOENT";
function isDir(p:string){return fs.lstatSync(p).isDirectory();}
function identity(s:fs.BigIntStats):string|undefined {
  if(!s.isFile() || s.nlink!==1n || s.ino===0n)return;
  return [s.dev,s.ino,s.birthtimeNs,s.mtimeNs,s.size].join(":");
}
function ownedDir(dir:string) {
  return path.isAbsolute(dir) && path.basename(dir)==="shell-logs" && path.basename(path.dirname(dir))===".easymint" &&
    fs.realpathSync.native(dir)===dir && isDir(dir) && isDir(path.dirname(dir));
}

// The receipt lives outside the writable project; never use paths/ids supplied by a chat or renderer.
export class ShellLogRetention {
  private db?:DatabaseSync;
  private stopped=false;
  private running=false;
  constructor(private readonly ledgerRoot:string) {}
  private connection(create:boolean) {
    if(this.db)return this.db;
    const parent=path.dirname(this.ledgerRoot);
    if(!fs.existsSync(parent)||!isDir(parent))return;
    if(create)fs.mkdirSync(this.ledgerRoot,{recursive:true,mode:0o700});
    if(!fs.existsSync(this.ledgerRoot) || !isDir(this.ledgerRoot) || !isDir(path.dirname(this.ledgerRoot)))return;
    const file=path.join(this.ledgerRoot,"closed.sqlite");
    const fresh=!fs.existsSync(file);
    if(!create && fresh)return;
    for(const p of [file,file+"-journal",file+"-wal",file+"-shm"]){
      try{const s=fs.lstatSync(p);if(!s.isFile()||s.nlink!==1)return;}catch(e){if(!missing(e))throw e;}
    }
    const db=new DatabaseSync(file);
    try{
      if(fresh)db.exec("PRAGMA auto_vacuum=INCREMENTAL");
      db.exec("CREATE TABLE IF NOT EXISTS closed(path TEXT PRIMARY KEY, identity TEXT NOT NULL, due INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS closed_due ON closed(due)");
      this.db=db;return db;
    } catch(e){db.close();throw e;}
  }
  remember(file:string,closedIdentity:string,at=Date.now()){
    if(!closedIdentity || !eligibleName.test(path.basename(file)) || !ownedDir(path.dirname(file)))return;
    if(identity(fs.lstatSync(file,{bigint:true}))!==closedIdentity)return;
    this.connection(true)?.prepare("INSERT OR REPLACE INTO closed VALUES(?,?,?)").run(file,closedIdentity,at+7*day);
  }
  async tick(now=Date.now()) {
    if(this.stopped||this.running)return 0;
    const db=this.connection(false); if(!db)return 0;
    const records=db.prepare("SELECT path,identity FROM closed WHERE due<=? ORDER BY due LIMIT 32").all(now);
    let removed=0; this.running=true;
    try { for(const row of records){
      if(this.stopped)break;
      const file=String(row.path), dir=path.dirname(file);
      try{
        if(eligibleName.test(path.basename(file)) && path.isAbsolute(dir) && path.basename(dir)==="shell-logs" &&
            path.basename(path.dirname(dir))===".easymint" && (await fs.promises.realpath(dir))===dir &&
            identity(await fs.promises.lstat(file,{bigint:true}))===row.identity && !this.stopped){
          await fs.promises.unlink(file);removed++;
        }
      }catch(e){
        if(this.stopped)break;
        if(!missing(e)){db.prepare("UPDATE closed SET due=? WHERE path=?").run(now+day,file);continue;}
      }
      if(this.stopped)break;
      db.prepare("DELETE FROM closed WHERE path=?").run(file);
    }
      if(!this.stopped && records.length)db.exec("PRAGMA incremental_vacuum(8)");
    } finally {this.running=false;}
    return removed;
  }
  close(){this.stopped=true;this.db?.close();this.db=undefined;}
}

let retention:ShellLogRetention|undefined;
// Production enables this only after first paint. Merely constructing a registry or
// fixture does not open the user's ledger. No directory is created until a log finishes.
export function startShellLogMaintenance(root=path.join(emHome(),"shell-log-maintenance")) {
  const owned=retention=new ShellLogRetention(root);
  const tick=()=>{void owned.tick().catch(()=>{/* retain on busy or unsupported filesystems */});};
  const initial=setTimeout(tick,30_000);
  const timer=setInterval(tick,15*60_000);
  initial.unref();timer.unref();
  return ()=>{if(retention===owned)retention=undefined;clearTimeout(initial);clearInterval(timer);owned.close();};
}

/** Wait for both writer finish *and* process completion (the 5-MiB cap can close the
 * writer while its process is still active). fstat the actual writer, not a replacement. */
export function watchCompletedLog(stream:fs.WriteStream,fd:number,file:string,onClosed?:(file:string,id:string)=>void) {
  let writerIdentity:string|undefined,processDone=false;
  const report=()=>{
    if(!processDone || !writerIdentity)return;
    try{if(onClosed)onClosed(file,writerIdentity);else retention?.remember(file,writerIdentity);}catch{/* retain on uncertainty */}
    writerIdentity=undefined;
  };
  stream.once("finish",()=>{try{writerIdentity=identity(fs.fstatSync(fd,{bigint:true}));report();}catch{/* retained */}});
  return ()=>{processDone=true;report();};
}

/** Resolve the requested cwd once. Never create the log outside it through a symlink/junction. */
export function shellLogDirectory(cwd:string) {
  const root=fs.realpathSync.native(cwd),config=path.join(root,".easymint"),dir=path.join(config,"shell-logs");
  for(const p of [config,dir]){
    try {fs.mkdirSync(p,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;}
    if(!isDir(p) || fs.realpathSync.native(p)!==p)throw new Error("Unsafe shell log directory");
  }
  return dir;
}
