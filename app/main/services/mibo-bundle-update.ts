import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { MiBoBundledRelease, MiBoUpdateReceiveFailure } from "../../shared/mibo-host-update";
const uploads = (folder: string) => path.join(folder, "uploads");
const uploadPath = (folder: string, uploadId: string, claimed = false) =>
  path.join(uploads(folder), uploadId + (claimed ? ".verified" : ".upload"));
export const updateFolder = (root: string) => path.join(root, ".mibo-host-updates");

// All paths below are children of the chosen host root. A moved cache, junction,
// or symlink is not proof of ownership of the replacement directory.
export async function realMiBoUpdateDir(dir:string) {
  return (await lstat(dir).catch(()=>undefined))?.isDirectory()===true;
}
export async function cleanMiBoJournalTemps(folder:string,owned:RegExp) {
  if(!await realMiBoUpdateDir(folder))return;
  for(const item of await readdir(folder,{withFileTypes:true}).catch(()=>[])) {
    if(item.isFile()&&owned.test(item.name))await rm(path.join(folder,item.name),{force:true}).catch(()=>{});
  }
}

export async function cleanInterruptedMiBoUpdateFiles(folder: string) {
  // The supervisor owns this update folder exclusively before starting its receiver.
  if(!await realMiBoUpdateDir(folder))return;
  await cleanMiBoJournalTemps(uploads(folder),/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:upload|verified)$/u);
  await cleanMiBoJournalTemps(folder,/^(?:state|progress)\.json\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/u);
}

/** Only the supervisor can claim a complete upload. A worker may clean up its
 * original name after the acknowledgment without racing the authoritative installer. */
export async function claimMiBoUpload(folder: string, uploadId: string, manifest: MiBoBundledRelease) {
  const from = uploadPath(folder, uploadId);
  const stat = await lstat(from);
  if (!stat.isFile() || stat.size !== manifest.size) throw new Error("未收到完整的 MiBo 更新包。");
  const dest = uploadPath(folder, uploadId, true);
  await rename(from, dest);
  return dest;
}

// An exited worker cannot finish its request's finally block. Only remove its
// still-unclaimed partial; the supervisor's installer owns any verified copy.
export const discardMiBoPartialUpload=(folder:string,uploadId:string)=>rm(uploadPath(folder,uploadId),{force:true});

export const miboReceiveErrors:Record<MiBoUpdateReceiveFailure,string>={
  interrupted:"MiBo 更新包传输中断，未开始安装。",
  permission:"桌面端配对已撤销，未开始安装。",
  integrity:"随包更新的 SHA-256 或大小不符，未更换运行版本。",
  storage:"MiBo 主机未能保存接收的更新包。",
};
export class MiBoBundleReceiveError extends Error {
  constructor(readonly reason:MiBoUpdateReceiveFailure){super(miboReceiveErrors[reason]);}
}
export function assertMiBoBundleUpload(req:IncomingMessage,manifest:MiBoBundledRelease) {
  if (req.headers["content-type"] !== "application/octet-stream" || req.headers["content-length"] !== String(manifest.size))
    throw new MiBoBundleReceiveError("integrity");
}
export async function withUploadedMiBoBundle<T>(
  folder:string, req:IncomingMessage, manifest:MiBoBundledRelease, id:string=randomUUID(),
  authorized:()=>boolean, reportBytes:(count:number)=>void, apply:(uploadId:string)=>Promise<T>,
):Promise<T> {
  const file=uploadPath(folder,id);
  const hash=createHash("sha256");
  const timer=setTimeout(()=>req.destroy(),5*60_000);timer.unref();
  let bytes=0;
  try {
    try{
      await mkdir(uploads(folder),{recursive:true,mode:0o700});
      async function* boundedBytes() {
        for await (const part of req) {
          if (!authorized()) throw new MiBoBundleReceiveError("permission");
          const chunk=part as Buffer;
          bytes+=chunk.length;
          if(bytes>manifest.size)throw new MiBoBundleReceiveError("integrity");
          hash.update(chunk);
          reportBytes(bytes);
          yield chunk;
        }
        if(bytes!==manifest.size || hash.digest("hex")!==manifest.sha256)throw new MiBoBundleReceiveError("integrity");
        if(!authorized())throw new MiBoBundleReceiveError("permission");
      }
      // Progress counts bytes actually read on the authorized server socket. Only
      // successful streaming + comparison marks the whole package as received.
      await pipeline(boundedBytes(),createWriteStream(file,{flags:"wx",mode:0o600}));
    }catch(error){
      if(error instanceof MiBoBundleReceiveError)throw error;
      if((error as NodeJS.ErrnoException).code==="ECONNRESET" || req.aborted)throw new MiBoBundleReceiveError("interrupted");
      throw new MiBoBundleReceiveError("storage");
    }
    clearTimeout(timer);
    return await apply(id);
  } finally { clearTimeout(timer);await rm(file,{force:true}).catch(()=>{}); }
}
