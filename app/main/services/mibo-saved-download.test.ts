import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, expect, it } from "vitest";
import { copyMiBoSavedDownload,MiBoSavedDownloads } from "./mibo-saved-download";

const tmp:string[]=[];
function fixture(){
  const dir=mkdtempSync(path.join(os.tmpdir(),"em-save-as-"));tmp.push(dir);
  const dest=path.join(dir,"user-files"),parent=path.join(dir,"mintbot");mkdirSync(dest);mkdirSync(parent);
  return {dest,parent,root:path.join(parent,".saved-downloads"),manager:new MiBoSavedDownloads(parent)};
}
afterEach(()=>{for(const dir of tmp.splice(0))rmSync(dir,{recursive:true,force:true});});
it("stages away from the selected directory, publishes atomically on success and preserves the old file on failure",async()=>{
  const f=fixture(),target=path.join(f.dest,"original.txt");writeFileSync(target,"before");
  await expect(f.manager.save(target,async p=>{writeFileSync(p,"short");expect(path.dirname(p)).not.toBe(f.dest);throw Error("canceled");})).rejects.toThrow("canceled");
  expect(readFileSync(target,"utf8")).toBe("before");
  await f.manager.save(target,async p=>{writeFileSync(p,"finished");});
  expect(readFileSync(target,"utf8")).toBe("finished");expect(readdirSync(f.root)).toEqual([]);
});
it("publishes cross-volume by a bounded copy without changing the source or leaving a partial",async()=>{
  const f=fixture(),target=path.join(f.dest,"result.bin"),source=Buffer.alloc(150000,11);
  writeFileSync(path.join(f.parent,"source"),source);
  await copyMiBoSavedDownload(f.parent,target);expect(readFileSync(target).equals(source)).toBe(true);
  expect(readdirSync(f.dest)).toEqual(["result.bin"]);
});
it("recovers only its dead-owner receipt and verified original prefix, never a live save, replacement, edit or user delivery",async()=>{
  const f=fixture(),original=path.join(f.dest,"report.txt"),source="verified downloaded document";
  const identity=(file:string)=>{const s=lstatSync(file,{bigint:true});return s.dev+":"+s.ino+":"+s.birthtimeNs;};
  writeFileSync(original,"user delivery");mkdirSync(f.root);
  function row(owner:number,suffix:string,bytes:string,replace=false){
    const dir=path.join(f.root,"save-"+owner+"-"+suffix),id=randomUUID(),pending=path.join(f.dest,".easymint-mibo-"+id+".part");
    mkdirSync(dir);writeFileSync(path.join(dir,"lease"),"EasyMint managed MiBo delivery v1");writeFileSync(path.join(dir,"source"),source);
    writeFileSync(pending,bytes);writeFileSync(path.join(dir,"partial.json"),JSON.stringify({id,parent:f.dest,directory:identity(f.dest),file:replace?"mismatch":identity(pending)}));
    return {dir,pending};
  }
  // macOS /var is an alias; the receipt always records the canonical parent.
  const {realpathSync}=await import("node:fs");f.dest=realpathSync(f.dest);
  const stale=row(999999999,"abc123","verified"),edit=row(999999999,"abc124","modified"),live=row(process.pid,"abc125","verified");
  const replaced=row(999999999,"abc126","verified",true),unknown=path.join(f.dest,".easymint-mibo-"+randomUUID()+".part");
  writeFileSync(unknown,"unregistered");
  await f.manager.recover();
  expect(existsSync(stale.pending)).toBe(false);expect(existsSync(stale.dir)).toBe(false);
  expect(existsSync(live.dir)).toBe(true);expect(readFileSync(live.pending,"utf8")).toBe("verified");
  expect(readFileSync(edit.pending,"utf8")).toBe("modified");expect(readFileSync(replaced.pending,"utf8")).toBe("verified");
  expect(readFileSync(original,"utf8")).toBe("user delivery");expect(readFileSync(unknown,"utf8")).toBe("unregistered");
});
