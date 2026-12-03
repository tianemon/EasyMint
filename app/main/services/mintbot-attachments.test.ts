import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { attachmentHistory, attachmentPrompt, readMintBotAttachment, uploadedAttachment } from "./mintbot-attachments";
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

it("uses the same fingerprint and image checks for pasted and picked files",async () => {
  const dir=await mkdtemp(path.join(tmpdir(),"mibo-paste-"));
  try {
    const data=Uint8Array.from([137,80,78,71,13,10,26,10]);
    const file=path.join(dir,"screen.png");
    await writeFile(file,data);
    const picked=await readMintBotAttachment(file,"image");
    const pasted=uploadedAttachment({name:"screen.png",type:"image/png",data:data.buffer});
    expect(pasted.fingerprint).toBe(picked.fingerprint);
    expect(pasted.image).toEqual(picked.image);
    expect(()=>uploadedAttachment({name:"screen.png",type:"image/png",data:new ArrayBuffer(4*1024*1024+1)})).toThrow("4 MB");
    expect(()=>uploadedAttachment({name:"image.svg",type:"image/svg+xml",data:data.buffer})).toThrow("支持的图片");
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it("separates old inline image names from text attachments using the saved image count", () => {
  const png=Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6pG0AAAAASUVORK5CYII=","base64"));
  const image=uploadedAttachment({name:"截图",type:"image/png",data:png.buffer});
  const file=uploadedAttachment({name:"文本、备注.txt",type:"text/plain",data:new TextEncoder().encode("(image)").buffer});
  const payload=attachmentPrompt("资料",[file,image]);
  const older=payload.text.replace('"image":true','"text":"(image)"');
  expect(attachmentHistory(older,1)).toMatchObject({text:"资料",attachedFileNames:[file.name]});
});
