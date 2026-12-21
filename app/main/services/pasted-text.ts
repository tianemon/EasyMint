import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, lstatSync, linkSync, unlinkSync } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import path from "node:path";
import { PASTED_TEXT_MAX_BYTES } from "../../shared/pasted-text";
import { emHome } from "../utils/paths";

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const READ_PAGE_LENGTH = 12_000;

/** Recognize only host-managed paste files, not similarly named project files. */
export function pastedTextIdForPath(filePath: string): string | undefined {
  const resolved = path.resolve(filePath);
  const match = /^pasted-text-([0-9a-f-]{36})\.txt$/i.exec(path.basename(resolved));
  if (!match || !ID_PATTERN.test(match[1]!)) return;
  const parent = path.dirname(resolved);
  const roots = [path.join(emHome(), "pasted-text"), path.join(emHome(), "uploads")];
  return roots.some(root => path.relative(path.resolve(root), parent) === "") ? match[1] : undefined;
}

/** Pasted text is conversation content and must outlive the disposable upload cache. */
export function createPastedTextStore(directory: string, track?: (name: string, size: number) => void | Promise<void>, legacyDirectory?: string) {
  const filenameFor = (id: string) => {
    if (!ID_PATTERN.test(id)) throw new Error("粘贴文本附件标识无效。");
    return `pasted-text-${id}.txt`;
  };
  const pathFor = (id: string) => path.join(directory, filenameFor(id));
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const staging=path.join(directory,"drafts");
  const regularDir=(folder:string)=>{const info=lstatSync(folder);if(!info.isDirectory() || info.isSymbolicLink())throw new Error("Invalid pasted-text directory");};
  const absent=(error:unknown)=>(error as NodeJS.ErrnoException).code==="ENOENT";
  async function readAll(id: string, preview=false) {
    const name = filenameFor(id);
    let file;
    try { file = await open(path.join(directory, name), flags); }
    catch (error) {
      if (!absent(error)) throw error;
      if (preview) {
        try {regularDir(directory);regularDir(staging);file=await open(path.join(staging,name),flags);}
        catch(draftError){if(!absent(draftError))throw draftError;}
      }
      if(!file){if(!legacyDirectory)throw error;file=await open(path.join(legacyDirectory,name),flags);}
    }
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > PASTED_TEXT_MAX_BYTES) throw new Error("粘贴文本附件无法读取。");
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.readFile());
    } finally { await file.close(); }
  }
  async function save(text:string, draft=false){
      const data = Buffer.from(text, "utf8");
      if (data.length > PASTED_TEXT_MAX_BYTES) throw new Error("粘贴文本超过 8 MB，无法转换为附件。");
      const id = randomUUID();
      const canonical=pathFor(id);
      await mkdir(directory, { recursive: true, mode: 0o700 });regularDir(directory);
      if(draft){await mkdir(staging,{recursive:true,mode:0o700});regularDir(staging);}
      const filePath=draft?path.join(staging,filenameFor(id)):canonical;
      const file = await open(filePath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try {
        await file.writeFile(data);
        await file.close();
        if(!draft)await track?.(path.basename(filePath), data.length);
      } catch (error) {
        await file.close().catch(() => {});
        await unlink(filePath).catch(() => {});
        throw error;
      }
      return {id,path:canonical,name:`pasted-text-${id.slice(0,8)}.txt`,size:data.length};
  }
  function draftSource(id:string){
    const staged=path.join(staging,filenameFor(id));
    try{
      regularDir(directory);regularDir(staging);
      const info=lstatSync(staged);if(!info.isFile()||info.isSymbolicLink())throw new Error("Invalid pasted draft");
      return staged;
    }catch(error){if(!absent(error))throw error;return undefined;}
  }
  return {
    save:(text:string)=>save(text),
    saveDraft:(text:string)=>save(text,true),
    preview:(id:string)=>readAll(id,true),
    hasPublished(id:string){
      for(const root of [directory,legacyDirectory]){
        if(!root)continue;
        try {regularDir(root);if(lstatSync(path.join(root,filenameFor(id))).isFile())return true;}
        catch(error){if(!absent(error))throw error;}
      }
      return false;
    },
    publishDraft(id:string){
      const source=draftSource(id),target=pathFor(id);
      if(!source){if(!this.hasPublished(id))throw new Error("粘贴附件已失效。");return;} // Already published or legacy.
      try{linkSync(source,target);}
      catch(error){
        if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;
        const before=lstatSync(source,{bigint:true}),after=lstatSync(target,{bigint:true});
        if(!after.isFile() || before.dev!==after.dev || before.ino!==after.ino)throw error;
      }
      // The canonical inode is now an original. A crash here leaves a harmless
      // second link, which a retry or explicit discard can remove.
      try{unlinkSync(source);}catch(error){if(!absent(error))throw error;}
    },
    discardDraft(id:string){const source=draftSource(id);if(source){try{unlinkSync(source);}catch(error){if(!absent(error))throw error;}}},
    readAll:(id:string)=>readAll(id),
    readAllSync(id: string) {
      const name = filenameFor(id);
      let file: number;
      try { file = openSync(path.join(directory, name), flags); }
      catch (error) {
        if (!legacyDirectory || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        file = openSync(path.join(legacyDirectory, name), flags);
      }
      try {
        const info = fstatSync(file);
        if (!info.isFile() || info.size > PASTED_TEXT_MAX_BYTES) throw new Error("粘贴文本附件无法读取。");
        return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
      } finally { closeSync(file); }
    },
    async read(id: string, offset = 0) {
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("附件读取位置无效。");
      const text = await readAll(id);
      let start = Math.min(offset, text.length);
      if (start > 0 && start < text.length && /[\uDC00-\uDFFF]/u.test(text[start]!) && /[\uD800-\uDBFF]/u.test(text[start - 1]!)) start--;
      let end = Math.min(start + READ_PAGE_LENGTH, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1]!) && /[\uDC00-\uDFFF]/u.test(text[end]!)) end--;
      return { text: text.slice(start, end), offset: start, totalLength: text.length, nextOffset: end < text.length ? end : null };
    },
  };
}

export function pastedTextStore() {
  return createPastedTextStore(path.join(emHome(), "pasted-text"), undefined, path.join(emHome(), "uploads"));
}
