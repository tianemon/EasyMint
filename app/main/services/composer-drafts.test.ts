import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createComposerDraftStore } from "./composer-drafts";

it("reopens the latest exact text from disk and keeps draft owners separate", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-composer-drafts-"));
  try {
    const drafts = createComposerDraftStore(root);
    const text = "  检查导出\n保留换行 🌿  ";
    drafts.save("project:one", "first edit");
    drafts.save("project:one", text);
    drafts.save("project:two", "other project");
    drafts.save("mibo", "MiBo draft");
    const reopened = createComposerDraftStore(root);
    expect(reopened.read("project:one")).toBe(text);
    expect(reopened.read("project:two")).toBe("other project");
    expect(reopened.read("mibo")).toBe("MiBo draft");

    reopened.save("project:one", "");
    expect(drafts.read("project:one")).toBe("");
    expect(drafts.read("mibo")).toBe("MiBo draft");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("moves the still-unsent text into a newly created conversation and preserves any existing draft", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-composer-drafts-"));
  try {
    const drafts = createComposerDraftStore(root);
    drafts.save("project:one", "next message");
    expect(drafts.move("project:one", "session:one")).toBe("next message");
    expect(drafts.read("project:one")).toBe("");
    expect(drafts.read("session:one")).toBe("next message");
    drafts.save("project:one", "separate draft");
    expect(drafts.move("project:one", "session:one")).toBe("next message");
    expect(drafts.read("session:one")).toBe("next message");
    expect(drafts.read("project:one")).toBe("separate draft");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("persists pasted attachments and moves an in-flight save to the newly bound session", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-composer-pasted-"));
  try {
    const drafts = createComposerDraftStore(root);
    let finish!: (file: {id:string;path:string;name:string;size:number}) => void;
    const pending = drafts.savePasted("project:one", () => new Promise(resolve => { finish = resolve; }));
    drafts.move("project:one", "session:one");
    let readFinished = false;
    const loaded = drafts.readPasted("session:one").then(files => { readFinished = true; return files; });
    await Promise.resolve();
    expect(readFinished).toBe(false);
    const first = {id:"one",path:"/paste-one.txt",name:"one.txt",size:5};
    finish(first);
    await pending;
    expect(await loaded).toEqual([first]);
    const reopened = createComposerDraftStore(root);
    expect(await reopened.readPasted("project:one")).toEqual([]);
    expect(await reopened.readPasted("session:one")).toEqual([first]);
    const second = {id:"two",path:"/paste-two.txt",name:"two.txt",size:7};
    await reopened.savePasted("session:one", async () => second);
    reopened.removePasted("session:one", [first.id]);
    expect(await createComposerDraftStore(root).readPasted("session:one")).toEqual([second]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("recovers a failed paste without overwriting other draft edits", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-composer-recover-"));
  try {
    const drafts = createComposerDraftStore(root);
    drafts.save("session:one", "new edit");
    drafts.recoverPasted("session:one", "old", "pasted", 1, 2);
    expect(drafts.read("session:one")).toBe("new edit\npasted");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("does not discard a paste with another manifest reference or unknown ownership",async()=>{
  const root=mkdtempSync(path.join(tmpdir(),"em-shared-paste-"));
  try{
    const drafts=createComposerDraftStore(root),discarded:string[]=[];
    const file={id:"same",path:"/fixture/same.txt",name:"same.txt",size:2};
    await drafts.savePasted("session:first",async()=>file);
    await drafts.savePasted("session:second",async()=>file);
    drafts.removePasted("session:first",[file.id],id=>discarded.push(id));
    expect(discarded).toEqual([]);
    const fs=await import("node:fs/promises");await fs.writeFile(path.join(root,"damaged.pasted.json"),"{");
    drafts.removePasted("session:second",[file.id],id=>discarded.push(id));
    expect(discarded).toEqual([]);
  }finally{rmSync(root,{recursive:true,force:true});}
});
