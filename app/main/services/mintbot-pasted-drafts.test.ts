import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createMintBotPastedDraftStore } from "./mintbot-pasted-drafts";

it("restores pasted drafts for their original MiBo generation and client only", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-mibo-pasted-draft-"));
  try {
    const saved = { id:"11111111-1111-4111-8111-111111111111", pastedTextId:"11111111-1111-4111-8111-111111111111",
      name:"pasted.txt", fingerprint:"digest", pastedTextLength:6000 };
    createMintBotPastedDraftStore(root, "generation", "client-a").save([saved]);
    expect(createMintBotPastedDraftStore(root, "generation", "client-a").read()).toEqual([saved]);
    expect(createMintBotPastedDraftStore(root, "generation", "client-b").read()).toEqual([]);
    expect(createMintBotPastedDraftStore(root, "another-generation", "client-a").read()).toEqual([]);
    createMintBotPastedDraftStore(root, "generation", "client-a").save([]);
    expect(createMintBotPastedDraftStore(root, "generation", "client-a").read()).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
