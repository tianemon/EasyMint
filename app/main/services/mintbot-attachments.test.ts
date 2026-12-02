import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { attachmentHistory, attachmentPrompt, readMintBotAttachment } from "./mintbot-attachments";
import { mintBotCompaction } from "./mintbot-compaction";

it("adds selected text to the model request while chat history shows only its name", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mintbot-upload-"));
  try {
    const file = path.join(dir, "notes.md");
    await writeFile(file, "Attachment body");
    const selected = await readMintBotAttachment(file);
    const reselected = await readMintBotAttachment(file);
    expect(reselected.id).not.toBe(selected.id);
    expect(reselected.fingerprint).toBe(selected.fingerprint);
    const userText = "请解释这段文字\n\n[MintBot attachments v1 placeholder]";
    const prompt = attachmentPrompt(userText, [selected]);
    expect(prompt.text).toContain("Attachment body");
    const envelope = prompt.text.slice(userText.length);
    expect(envelope).toMatch(/^\n\n\[attachments v1 /u);
    expect(attachmentHistory(prompt.text)).toEqual({ text: userText, attachments: "notes.md" });
    const legacy = envelope.replace("[attachments v1 ", "[MintBot attachments v1 ");
    expect(attachmentHistory(userText + legacy)).toEqual({ text: userText, attachments: "notes.md" });
    expect(attachmentHistory(userText)).toEqual({ text: userText });
    await writeFile(file, Buffer.alloc(16 * 1024 + 1));
    await expect(readMintBotAttachment(file)).rejects.toThrow("16 KB");
  } finally {
    await rm(dir, { recursive: true });
  }
});

it("keeps the full recent-turn budget only when there is enough context left for the next reply", () => {
  expect(mintBotCompaction(64000, 4096, 4400)).toEqual({ enabled: true, reserveTokens: 12800, keepRecentTokens: 4400 });
  const pressure = mintBotCompaction(64000, 40960, 90000);
  expect(pressure.keepRecentTokens + pressure.reserveTokens).toBeLessThan(64000);
});
