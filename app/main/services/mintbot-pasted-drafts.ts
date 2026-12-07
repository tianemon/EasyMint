import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { atomicWrite, readText } from "./native-config-storage";
import type { SelectedMintBotAttachment } from "./mintbot-attachments";

const item = z.object({ id: z.uuid(), name: z.string(), fingerprint: z.string(), pastedTextId: z.uuid(), pastedTextLength: z.number().int().nonnegative() }).strict()
  .refine(file => file.id === file.pastedTextId);

/** Per-generation and per-client draft ownership; only pasted-text references are persisted. */
export function createMintBotPastedDraftStore(base: string, generation: string, owner: string) {
  const key = createHash("sha256").update(generation).update("\0").update(owner).digest("hex");
  const file = path.join(base, "pasted-drafts", `${key}.json`);
  return {
    read(): SelectedMintBotAttachment[] {
      const raw = readText(file);
      return raw === null ? [] : z.array(item).parse(JSON.parse(raw));
    },
    save(files: readonly SelectedMintBotAttachment[]): void {
      const selected = files.filter(file => file.pastedTextId).map(({ id, name, fingerprint, pastedTextId, pastedTextLength }) =>
        item.parse({ id, name, fingerprint, pastedTextId, pastedTextLength }));
      if (selected.length) atomicWrite(file, JSON.stringify(selected));
      else rmSync(file, { force: true });
    },
  };
}
