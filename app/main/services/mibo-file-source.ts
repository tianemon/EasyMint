import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { checkedFile } from "./agent-materials";
import type { ProjectDirectory } from "./project-directory";
import { maxMiBoFileBytes } from "./mibo-file-store";

/** Open only a regular, single-link file in an already authorized project. */
export async function openMiBoFile(root:ProjectDirectory, relative:string) {
  const target=checkedFile(root,relative);
  const handle=await open(target,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0));
  try {
    const stat=await handle.stat();
    if(!stat.isFile() || stat.nlink!==1 || stat.size>maxMiBoFileBytes) throw new Error("只能发送 20 MB 以内的普通文件。");
    if(checkedFile(root,relative)!==target) throw new Error("文件位置发生变化。");
    const current=await lstat(target);
    if(current.dev!==stat.dev||current.ino!==stat.ino||!current.isFile())throw new Error("文件在打开期间已替换。");
    return {handle,size:stat.size};
  } catch(error) {await handle.close();throw error;}
}

/** Previously authorized save_file receipt: re-open the same inode, not a model-supplied path. */
export async function openMiBoReceiptFile(file:{path:string;identity:string}) {
  const handle=await open(file.path,constants.O_RDONLY | (constants.O_NOFOLLOW??0) | (constants.O_NONBLOCK??0));
  try {
    const stat=await handle.stat({bigint:true});
    if(!stat.isFile()||stat.nlink!==1n||stat.dev+":"+stat.ino!==file.identity||stat.size>BigInt(maxMiBoFileBytes)) throw new Error("原交付文件已变化或超过20MB。");
    return {handle,size:Number(stat.size)};
  } catch(error){await handle.close();throw error;}
}


// Verify the exact bytes that will be returned, not a preliminary read of a mutable path.
export async function readMiBoReceiptBytes(file:{path:string;identity:string},digest?:string) {
  const source=await openMiBoReceiptFile(file);
  try {
    const bytes=Buffer.alloc(source.size);
    let at=0;
    while(at<bytes.length) {
      const chunk=await source.handle.read(bytes,at,bytes.length-at,at);
      if(!chunk.bytesRead) throw new Error("交付文件发生变化。");
      at+=chunk.bytesRead;
    }
    if(digest && createHash("sha256").update(bytes).digest("hex")!==digest) throw new Error("交付文件内容已变化。");
    return bytes;
  } finally {await source.handle.close();}
}
