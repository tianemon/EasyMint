import { createHash } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
import path from "node:path";
import { atomicWrite, readText } from "./native-config-storage";

export function createComposerDraftStore(directory: string) {
  const fileFor = (key: string) => path.join(directory, createHash("sha256").update(key).digest("hex") + ".txt");
  const read = (key: string): string => readText(fileFor(key)) ?? "";

  return {
    read,
    save(key: string, text: string): void {
      const file = fileFor(key);
      if (text) atomicWrite(file, text);
      else rmSync(file, { force: true });
    },
    move(from: string, to: string): string {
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
