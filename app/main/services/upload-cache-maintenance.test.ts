import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createExtractionCopy,writePublishedUpload,getUploadStats,autoClean,cleanFiles,cleanAll } from "./upload-cache";
let root:string,dir:string,meta:string;
beforeEach(()=>{root=fs.mkdtempSync(path.join(os.tmpdir(),"em-upload-life-"));vi.stubEnv("EASYMINT_HOME",root);dir=path.join(root,"uploads");meta=path.join(dir,".meta.json");});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();fs.rmSync(root,{recursive:true,force:true});});
const read=()=>JSON.parse(fs.readFileSync(meta,"utf8"));
function retired(bytes:number,at:number){
  const copy=createExtractionCopy("doc",Buffer.alloc(bytes));const name=path.basename(copy.file);
  const records=read();records[name].temporary.released=true;records[name].created=at;
  fs.writeFileSync(meta,JSON.stringify(records));return copy.file;
}
it("is read-only for a nonexistent uploads directory; excluding live work and history does not require a complete transcript crawl",()=>{
  expect(getUploadStats()).toMatchObject({complete:true,fileCount:0});expect(fs.existsSync(dir)).toBe(false);
  const a=writePublishedUpload("same.pdf",Buffer.from("original")),b=writePublishedUpload("same.pdf",Buffer.from("second"));
  const temp=createExtractionCopy("pdf",Buffer.from("live"));
  const kept=[a,b,temp.file];
  expect(new Set(kept).size).toBe(3);
  expect(autoClean(0,1)).toBe(0);
  expect(cleanFiles([...kept.map(x=>path.basename(x)),"../outside",".meta.json"])).toBe(0);
  expect(cleanAll()).toBe(0);
  expect(getUploadStats()).toMatchObject({retainedSize:18,reclaimableSize:0,fileCount:3});
  temp.release();expect(fs.existsSync(temp.file)).toBe(false);
  expect(fs.readFileSync(a,"utf8")).toBe("original");
});
it("recovers only unchanged, never-published decoder files, oldest first down to the low watermark",()=>{
  const now=Date.now();const old=retired(6,now-3000),medium=retired(3,now-2000),recent=retired(4,now);
  const original=writePublishedUpload("archive.pdf",Buffer.alloc(120));
  expect(autoClean(60,10)).toBe(1);
  expect([old,medium,recent,original].map(f=>fs.existsSync(f))).toEqual([false,true,true,true]);
  expect(getUploadStats()).toMatchObject({totalSize:127,reclaimableSize:7,retainedSize:120});
  expect(cleanFiles([path.basename(medium),path.basename(original)])).toBe(1);
  expect(cleanAll()).toBe(1);expect(fs.existsSync(original)).toBe(true);
});
it("applies age without quota pressure, leaves altered/unknown files intact, and releases failed or finished extraction",()=>{
  const at=Date.now()-70*86400000,old=retired(2,at),changed=retired(2,at);
  fs.writeFileSync(changed,"edited");fs.writeFileSync(path.join(dir,"unknown.docx"),"old-only-copy");
  expect(autoClean()).toBe(1);expect(fs.existsSync(old)).toBe(false);expect(fs.existsSync(changed)).toBe(true);
  expect(cleanAll()).toBe(0);
});
it("rebuilds a malformed index to a retain-only baseline without blocking startup, and uses actual bytes",()=>{
  const orphan=retired(7,0);fs.writeFileSync(meta,"{broken");
  expect(getUploadStats()).toMatchObject({complete:false,totalSize:7,reclaimableSize:0});
  expect(autoClean(0,1)).toBe(0);expect(getUploadStats()).toMatchObject({complete:true,totalSize:7,retainedSize:7});
  expect(fs.existsSync(orphan)).toBe(true);
  const replacement=retired(5,0);const m=read();m[path.basename(replacement)].size=50000;fs.writeFileSync(meta,JSON.stringify(m));
  expect(getUploadStats().reclaimableSize).toBe(5);expect(cleanAll()).toBe(1);
});
it("protects linked files, replaced objects, pasted originals and the outside of the controlled directory",()=>{
  const target=path.join(root,"precious");fs.writeFileSync(target,"safe");
  const a=retired(3,0);fs.unlinkSync(a);fs.linkSync(target,a);
  const b=retired(4,0);fs.renameSync(b,b+".moved");fs.writeFileSync(b,"new");
  const pasted=path.join(dir,"pasted-text-11111111-1111-4111-8111-111111111111.txt");
  fs.writeFileSync(pasted,"original");
  expect(cleanFiles([path.basename(a),path.basename(b),path.basename(pasted),"../precious"])).toBe(0);
  expect(fs.readFileSync(target,"utf8")).toBe("safe");expect(fs.existsSync(pasted)).toBe(true);
});
it.runIf(process.platform!=="win32")("never traverses a linked cache root or entry",()=>{
  fs.mkdirSync(dir);const outside=path.join(root,"outside");fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside,"keep"),"x");fs.symlinkSync(path.join(outside,"keep"),path.join(dir,"linked.doc"));
  expect(getUploadStats().fileCount).toBe(0);
  fs.renameSync(dir,dir+"-old");fs.symlinkSync(outside,dir);
  expect(getUploadStats().complete).toBe(false);expect(cleanAll()).toBe(0);
  expect(()=>writePublishedUpload("x",Buffer.alloc(3))).toThrow();expect(fs.readdirSync(outside)).toEqual(["keep"]);
});
it("does not enumerate historical files on startup, with or without an extraction lease",()=>{
  writePublishedUpload("archive.pdf",Buffer.from("original"));
  const scan=vi.spyOn(fs,"readdirSync");
  expect(autoClean()).toBe(0);
  const extraction=createExtractionCopy("pdf",Buffer.from("draft"));
  expect(autoClean()).toBe(0);
  expect(scan).not.toHaveBeenCalled();
  extraction.release();
});
