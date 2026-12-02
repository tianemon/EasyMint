/** Shared atomic file access for memory Markdown and the legacy role migration. */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {createRequire} from "node:module";

export const DOCUMENT_MAX_BYTES = 8 * 1024 * 1024;
export const DOCUMENT_SEED = "# MEMORY\n\n";
const lockfile=createRequire(path.join(__dirname,"memory-doc-lock.cjs"))("proper-lockfile") as {lockSync(file:string,options:{realpath:boolean;stale:number}):()=>void};
const lockSleeper=new Int32Array(new SharedArrayBuffer(4));
/** All document writers, including the role editor and worker, share this lock. */
export function documentTransaction<T>(file:string,run:(current:string|null,write:(next:string)=>void)=>T, durable = false):T {
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});let release:(()=>void)|undefined;
  for(let attempt=0;attempt<10;attempt++){
    try{release=lockfile.lockSync(file,{realpath:false,stale:30000});break;}
    catch(error){if((error as NodeJS.ErrnoException).code!=="ELOCKED" || attempt===9)throw error;Atomics.wait(lockSleeper,0,0,20);}
  }
  if(!release)throw new Error("MEMORY.md 当前被占用，请重试");
  try{return run(readDocument(file),next=>writeDocumentUnlocked(file,next,durable));}finally{release();}
}

function assertWritableTarget(file: string): void {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink()) throw new Error("MEMORY.md 不能是符号链接");
  if (!stat.isFile()) throw new Error("MEMORY.md 必须是普通文件");
}

export function readDocument(file: string): string | null {
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("MEMORY.md 必须是普通文件，不能是符号链接");
    if (stat.size > DOCUMENT_MAX_BYTES) throw new Error("MEMORY.md 超出安全读取大小，原文件已保留");
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if((error as NodeJS.ErrnoException).code==="ENOENT")return null;
    throw error;
  }
}

function writeDocumentUnlocked(file: string, content: string, durable: boolean): void {
  if (Buffer.byteLength(content, "utf8") > DOCUMENT_MAX_BYTES) throw new Error("MEMORY.md 超出大小上限");
  assertWritableTarget(file);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  let created = false;
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, content);
      if (durable) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, file);
    if (durable && process.platform !== "win32") {
      const directory = fs.openSync(path.dirname(file), fs.constants.O_RDONLY);
      try { fs.fsyncSync(directory); }
      finally { fs.closeSync(directory); }
    }
  } finally {
    if (created && fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}
export function writeDocument(file:string,content:string,durable = false):void {documentTransaction(file,(_current,write)=>write(content),durable);}
