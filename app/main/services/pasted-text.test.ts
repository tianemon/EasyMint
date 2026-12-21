import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { PASTED_TEXT_MAX_BYTES, isLargePastedText, isPastedTextPath, restorePastedText } from "../../shared/pasted-text";
import { createPastedTextStore } from "./pasted-text";

it("uses the number of Unicode characters in a single paste", () => {
  expect(isLargePastedText("中".repeat(4_999))).toBe(false);
  expect(isLargePastedText("中".repeat(5_000))).toBe(true);
  expect(isLargePastedText("😀".repeat(2_500))).toBe(false);
  expect(isLargePastedText("😀".repeat(5_000))).toBe(true);
});

it("restores a failed paste without discarding intervening edits", () => {
  expect(restorePastedText("abc", "abc", "粘贴", 1, 2)).toBe("a粘贴c");
  expect(restorePastedText("abc!", "abc", "粘贴", 1, 2)).toBe("abc!\n粘贴");
});

it("writes a unique file and reads all text in pages without splitting emoji", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "em-paste-file-"));
  try {
    const tracked: Array<[string, number]> = [];
    const store = createPastedTextStore(dir, (name, size) => { tracked.push([name, size]); });
    const text = "\ufeff" + "a".repeat(11_998) + "😀" + "中\n".repeat(7_000);
    const file = await store.save(text);
    const other = await store.save(text);
    expect(file.path).not.toBe(other.path);
    expect(isPastedTextPath(file.path)).toBe(true);
    expect(await readFile(file.path, "utf8")).toBe(text);
    expect(tracked[0]).toEqual([path.basename(file.path), Buffer.byteLength(text)]);
    expect(store.readAllSync(file.id)).toBe(text);
    let offset: number | null = 0, received = "";
    while (offset !== null) {
      const page = await store.read(file.id, offset);
      expect(page.text).not.toMatch(/[\uD800-\uDBFF]$/u);
      received += page.text;
      offset = page.nextOffset;
    }
    expect(received).toBe(text);
    await expect(store.read("../outside")).rejects.toThrow();
    await expect(store.save("x".repeat(PASTED_TEXT_MAX_BYTES + 1))).rejects.toThrow("8 MB");
    if (process.platform !== "win32") {
      const id = "00000000-0000-4000-8000-000000000000";
      await symlink(file.path, path.join(dir, `pasted-text-${id}.txt`));
      await expect(store.read(id)).rejects.toThrow();
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it("reads an older paste from the legacy upload directory without moving it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "em-paste-legacy-"));
  try {
    const legacy = createPastedTextStore(path.join(root, "uploads"));
    const file = await legacy.save("\ufeff旧记录");
    const current = createPastedTextStore(path.join(root, "pasted-text"), undefined, path.join(root, "uploads"));
    expect(await current.readAll(file.id)).toBe("\ufeff旧记录");
    expect(current.readAllSync(file.id)).toBe("\ufeff旧记录");
    expect(await readFile(file.path, "utf8")).toBe("\ufeff旧记录");
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("durably restores only the draft while pending, and removal never unlinks a published original", async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"em-paste-lifecycle-"));
  try{
    const one=createPastedTextStore(root),cancelled=await one.saveDraft("cancel"),sent=await one.saveDraft("send");
    const reopened=createPastedTextStore(root);
    expect(await reopened.preview(cancelled.id)).toBe("cancel");
    await expect(reopened.readAll(sent.id)).rejects.toMatchObject({code:"ENOENT"});
    reopened.discardDraft(cancelled.id);
    await expect(reopened.preview(cancelled.id)).rejects.toMatchObject({code:"ENOENT"});
    reopened.publishDraft(sent.id);reopened.publishDraft(sent.id);reopened.discardDraft(sent.id);
    expect(await readFile(sent.path,"utf8")).toBe("send");
    const old=await one.save("historic");reopened.discardDraft(old.id);
    expect(await reopened.readAll(old.id)).toBe("historic");
  }finally{await rm(root,{recursive:true,force:true});}
});
