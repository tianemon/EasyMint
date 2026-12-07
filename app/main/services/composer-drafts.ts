import { createHash } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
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
    async savePasted(key: string, create: () => Promise<PastedTextFile>): Promise<PastedTextFile> {
      let done = () => {};
      const settled = new Promise<void>(resolve => { done = resolve; });
      const operation = { owner: key, settled, done };
      pending.add(operation);
      try {
        const file = await create();
        const existing = readPastedNow(operation.owner);
        writePasted(operation.owner, [...existing.filter(item => item.id !== file.id), file]);
        return file;
      } finally { pending.delete(operation); operation.done(); }
    },
    async readPasted(key: string): Promise<PastedTextFile[]> {
      await Promise.all([...pending].filter(operation => operation.owner === key).map(operation => operation.settled));
      return readPastedNow(key);
    },
    removePasted(key: string, ids: readonly string[]): void {
      const removed = new Set(ids);
      writePasted(key, readPastedNow(key).filter(file => !removed.has(file.id)));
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
