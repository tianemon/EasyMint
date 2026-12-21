import { createHash } from "node:crypto";
import { renameSync, rmSync, readdirSync } from "node:fs";
import path from "node:path";
import { atomicWrite, readText } from "./native-config-storage";
import { restorePastedText, type PastedTextFile } from "../../shared/pasted-text";

export function createComposerDraftStore(directory: string) {
  const fileFor = (key: string) => path.join(directory, createHash("sha256").update(key).digest("hex") + ".txt");
  const pasteFileFor = (key: string) => path.join(directory, createHash("sha256").update(key).digest("hex") + ".pasted.json");
  const read = (key: string): string => readText(fileFor(key)) ?? "";
  const pending = new Set<{ owner: string; settled: Promise<void>; done: () => void }>();
  const readPastedNow = (key: string): PastedTextFile[] => {
    const raw = readText(pasteFileFor(key));
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) || value.some(file => !file || typeof file.id !== "string" || typeof file.path !== "string" || typeof file.name !== "string" || typeof file.size !== "number")) {
      throw new Error("粘贴附件草稿记录无效。");
    }
    return value;
  };
  const writePasted = (key: string, files: PastedTextFile[]) => {
    const file = pasteFileFor(key);
    if (files.length) atomicWrite(file, JSON.stringify(files));
    else rmSync(file, { force: true });
  };

  return {
    read,
    save(key: string, text: string): void {
      const file = fileFor(key);
      if (text) atomicWrite(file, text);
      else rmSync(file, { force: true });
    },
    async savePasted(key: string, create: () => Promise<PastedTextFile>,discardUnregistered?:(id:string)=>void): Promise<PastedTextFile> {
      let done = () => {};
      const settled = new Promise<void>(resolve => { done = resolve; });
      const operation = { owner: key, settled, done };
      pending.add(operation);
      let file:PastedTextFile|undefined;
      try {
        file = await create();
        const created=file;
        const existing = readPastedNow(operation.owner);
        writePasted(operation.owner, [...existing.filter(item => item.id !== created.id), created]);
        return created;
      } catch(error){
        if(file && discardUnregistered){try{const id=file.id;if(!readPastedNow(operation.owner).some(f=>f.id===id))discardUnregistered(id);}catch{/* unknown owner: retain */}}
        throw error;
      } finally { pending.delete(operation); operation.done(); }
    },
    async readPasted(key: string): Promise<PastedTextFile[]> {
      await Promise.all([...pending].filter(operation => operation.owner === key).map(operation => operation.settled));
      return readPastedNow(key);
    },
    publishPasted(key:string,ids:readonly string[],publish:(id:string)=>void,alreadyPublished:(id:string)=>boolean){
      const held=new Set(readPastedNow(key).map(f=>f.id));
      for(const id of ids){if(held.has(id))publish(id);else if(!alreadyPublished(id))throw new Error("粘贴附件草稿归属已改变。");}
    },
    removePasted(key: string, ids: readonly string[],discard?:(id:string)=>void): void {
      const removed = new Set(ids);
      const before=readPastedNow(key);
      writePasted(key, before.filter(file => !removed.has(file.id)));
      if(!discard)return;
      // A crash between the two manifest writes in move() may have left an
      // additional owner. An unreadable manifest must never authorize removal.
      const candidates=new Set(before.filter(f=>removed.has(f.id)).map(f=>f.id));
      if(!candidates.size)return;
      try{
        for(const item of readdirSync(directory,{withFileTypes:true})){
          if(!item.name.endsWith(".pasted.json"))continue;
          if(!item.isFile())return;
          const list=JSON.parse(readText(path.join(directory,item.name))??"[]");
          if(!Array.isArray(list)||list.some(f=>!f||typeof f.id!=="string"))return;
          for(const f of list)candidates.delete(f.id);
        }
      }catch{return;}
      for(const id of candidates)discard(id);
    },
    recoverPasted(key: string, original: string, pasted: string, start: number, end: number): void {
      const text = restorePastedText(read(key), original, pasted, start, end);
      if (text) atomicWrite(fileFor(key), text);
    },
    move(from: string, to: string): string {
      if (from !== to) {
        const sourceFiles = readPastedNow(from);
        if (sourceFiles.length) {
          const destinationFiles = readPastedNow(to);
          writePasted(to, [...new Map([...destinationFiles, ...sourceFiles].map(file => [file.id, file])).values()]);
          writePasted(from, []);
        }
        for (const operation of pending) if (operation.owner === from) operation.owner = to;
      }
      const destination = fileFor(to);
      const existing = readText(destination);
      if (existing !== null) return existing;
      try { renameSync(fileFor(from), destination); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      }
      return read(to);
    },
  };
}
