import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { MintBotInputs } from "./mintbot-inputs";

it("preserves each client's identity without admitting inputs from an unbound queue", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-mibo-input-origin-"));
  const file = path.join(root, "inputs.sqlite");
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec(`CREATE TABLE inputs (
      id TEXT PRIMARY KEY,text TEXT NOT NULL,source TEXT,files TEXT,names TEXT,
      timestamp INTEGER NOT NULL,state TEXT NOT NULL,issue TEXT
    ); INSERT INTO inputs (id,text,files,timestamp,state) VALUES ('old','旧消息','[]',1,'queued');`);
    legacy.close();

    const mac = randomUUID(), win = randomUUID(), generation = randomUUID();
    const inputs = new MintBotInputs(root, generation);
    inputs.accept({ id: "first", clientId: mac, text: "Mac 发出的消息", files: [] });
    inputs.accept({ id: "second", clientId: win, text: "Windows 发出的消息", files: [] });
    const reopened = new MintBotInputs(root, generation);
    expect(reopened.current("old")).toBe(false);
    expect(reopened.claimNext()).toMatchObject({ id: "first", clientId: mac });
    expect(reopened.claimNext()).toMatchObject({ id: "second", clientId: win });
    expect(reopened.claimNext()).toBeUndefined();
    reopened.clearHistory();
    const cleared = new DatabaseSync(file);
    try { expect(cleared.prepare("SELECT client_id FROM inputs WHERE client_id IS NOT NULL").all()).toEqual([]); }
    finally { cleared.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("keeps one copy of a scheduled request through upgrades, repeated execution and clearing", () => {
  const root = mkdtempSync(path.join(tmpdir(), "em-mibo-request-ref-"));
  const file = path.join(root, "inputs.sqlite");
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec(`CREATE TABLE task_authorities (
      id TEXT PRIMARY KEY, generation TEXT NOT NULL, task_id TEXT NOT NULL, run_id TEXT NOT NULL,
      text TEXT NOT NULL, source TEXT, timestamp INTEGER NOT NULL
    )`);
    const generation = randomUUID();
    const text = "检查资料并按约定给出结果。".repeat(100);
    const source = { projectId: "em", sessionId: "original" };
    legacy.prepare("INSERT INTO task_authorities VALUES (?,?,?,?,?,?,?)")
      .run("earlier", generation, "plan", "earlier", text, JSON.stringify(source), 123);
    legacy.close();

    const inputs = new MintBotInputs(root, generation);
    inputs.accept({ id: "original", text, source, files: [] });
    const request = { id: "earlier", taskId: "plan", runId: "earlier", originRequestId: "original" };
    expect(inputs.rememberTaskRequest(request)).toMatchObject({ text, source, origin: "chat" });
    inputs.rememberTaskRequest(request);
    inputs.rememberTaskRequest({ id: "later", taskId: "plan", runId: "later", originRequestId: "earlier" });
    const other = new MintBotInputs(root, randomUUID());
    expect(() => other.rememberTaskRequest({ id: "unrelated", taskId: "plan", runId: "unrelated", originRequestId: "original" }))
      .toThrow("找不到原始委托");

    const db = new DatabaseSync(file);
    expect(db.prepare("SELECT text, source, origin_request_id AS origin FROM task_authorities ORDER BY id").all())
      .toEqual([{ text: "", source: null, origin: "original" }, { text: "", source: null, origin: "original" }]);
    db.close();
    const reopened = new MintBotInputs(root, generation);
    expect(reopened.originalRequest("earlier")).toEqual({ text, source, origin: "task", receivedAt: 123 });
    expect(reopened.originalRequest("later")).toMatchObject({ text, source, origin: "task" });
    reopened.clearHistory();
    expect(reopened.originalRequest("earlier")).toBeUndefined();
    expect(reopened.originalRequest("original")).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps the model-read receipt monotonic, per running input and generation, and removes it on clear",()=>{
  const root=mkdtempSync(path.join(tmpdir(),"em-mibo-model-read-"));
  try{
    const generation=randomUUID(), otherGeneration=randomUUID();
    const inputs=new MintBotInputs(root,generation),other=new MintBotInputs(root,otherGeneration);
    inputs.accept({id:"accepted",text:"first",files:[]});
    expect(inputs.markModelRead("accepted")).toBe(false);
    expect(inputs.claimNext()?.id).toBe("accepted");
    const bound={at:Date.now(),throughRow:inputs.lastHistoryPosition()};
    expect(inputs.getHistoryInput("accepted",bound)?.read).toBeUndefined();
    expect(other.markModelRead("accepted")).toBe(false);
    expect(inputs.markModelRead("accepted")).toBe(true);
    expect(inputs.markModelRead("accepted")).toBe(false);
    inputs.finish("accepted","stopped");
    const reopened=new MintBotInputs(root,generation);
    expect(reopened.getHistoryInput("accepted",bound)?.read).toBe(true);
    expect(reopened.markModelRead("accepted")).toBe(false);
    expect(other.getHistoryInput("accepted",bound)).toBeUndefined();
    reopened.clearHistory();
    expect(reopened.getHistoryInput("accepted",bound)).toBeUndefined();
    const db=new DatabaseSync(path.join(root,"inputs.sqlite"));
    try{expect(db.prepare("SELECT model_read_at FROM inputs").get()?.model_read_at).toBeNull();}
    finally{db.close();}
  }finally{rmSync(root,{recursive:true,force:true});}
});

it("an unrelated device cannot consume or repair the previous desktop call; failed sends do not steal its boundary",()=>{
  const root=mkdtempSync(path.join(tmpdir(),"em-mibo-private-mode-"));
  try{
    const inputs=new MintBotInputs(root,"main"),owner=randomUUID(),other=randomUUID(),id=randomUUID();
    inputs.callMode.started(owner,id);
    inputs.accept({id:"other",clientId:other,text:"别的设备",files:[]},{active:false});
    expect(inputs.callMode.context("other")).toBe("");
    expect(()=>inputs.accept({id:"other",clientId:owner,text:"冲突",files:[]},{active:false})).toThrow();
    const same=new MintBotInputs(root,"main");
    same.accept({id:"owner",clientId:owner,text:"我回来了",files:[]},{active:false});
    expect(same.callMode.context("owner")).toContain("进入语音模式；通话结束");
    expect(new MintBotInputs(root,"another").callMode.context("owner")).toBe("");
    inputs.clearHistory();expect(same.callMode.context("owner")).toBe("");
  }finally{rmSync(root,{recursive:true,force:true});}
});

it("publishes one host-file reference for duplicate completed deliveries and preserves metadata on reopen",()=>{
  const root=mkdtempSync(path.join(tmpdir(),"mibo-file-index-"));
  try {
    const generation=randomUUID(),owner=randomUUID();
    const inputs=new MintBotInputs(root,generation);
    inputs.accept({id:owner,text:"把结果发来",files:[]});
    const receipt={id:randomUUID(),owner,name:"result.pdf",size:32,sha256:"a".repeat(64)};
    expect(inputs.registerFile(receipt)).toBe(receipt.id);
    expect(inputs.registerFile({...receipt,id:randomUUID()})).toBe(receipt.id);
    const reopened=new MintBotInputs(root,generation);
    expect(reopened.deliveredFiles(owner,1)).toEqual([{id:receipt.id,path:"result.pdf",size:32}]);
    expect(reopened.deliveredFile(receipt.id)).toMatchObject({owner,identity:"host-blob"});
    expect(new MintBotInputs(root,randomUUID()).current(owner)).toBe(false);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it("replaces only the explicitly republished source card in the same message, retaining local receipts and legacy history",()=>{
  const root=mkdtempSync(path.join(tmpdir(),"mibo-publication-origin-"));
  try {
    const generation=randomUUID(), owner=randomUUID(), other=randomUUID(), db=new MintBotInputs(root,generation);
    const save=(who:string,dir:string)=>db.saveFile(who,1,path.join(root,dir,"note.md"),"create","body",()=>({identity:"11:22"}),()=>false);
    const first=save(owner,"one"),sameName=save(owner,"two"),otherMessage=save(other,"three");
    const blob={id:randomUUID(),owner,name:"note.md",size:4,sha256:"b".repeat(64)};
    db.registerFile(blob); // legacy history: source not recorded, don't guess from basename
    expect(db.deliveredFiles(owner,1).map(f=>f.id)).toEqual([first.id,sameName.id,blob.id]);
    expect(db.registerFile({...blob,id:randomUUID()},first.id)).toBe(blob.id);
    db.registerFile(blob,otherMessage.id);
    const reopened=new MintBotInputs(root,generation);
    expect(reopened.deliveredFiles(owner,1).map(f=>f.id)).toEqual([sameName.id,blob.id]);
    expect(reopened.deliveredFiles(other,1).map(f=>f.id)).toEqual([otherMessage.id]);
    expect(reopened.deliveredFile(first.id)?.path).toBe(first.path);
  }finally{rmSync(root,{recursive:true,force:true});}
});

it("records a channel introduction once per host and drops its reply reference on reset", () => {
  const root=mkdtempSync(path.join(tmpdir(),"em-mibo-welcome-"));
  try {
    const host=new MintBotInputs(root,"current");
    const msg=(id:string)=>({id,text:"你好",clientId:"paired",files:[]});
    host.accept(msg("failed"));
    expect(host.claimNext()?.id).toBe("failed");
    host.finish("failed","failed");
    host.accept(msg("first"));
    expect(host.claimNext()?.id).toBe("first");
    expect(host.recordChannelWelcome("first","assistant-entry","介绍")).toBe(true);
    expect(host.recordChannelWelcome("first","replacement","wrong")).toBe(false);
    expect(new MintBotInputs(root,"current").channelWelcome()).toEqual({entryId:"assistant-entry",text:"介绍"});
    host.clearHistory();
    expect(host.channelWelcome()).toBeUndefined();
    expect(new MintBotInputs(root,"fresh-generation").recordChannelWelcome("fresh","new-reply","介绍")).toBe(false);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it("does not introduce channels to an established owner chat on upgrade", () => {
  const root=mkdtempSync(path.join(tmpdir(),"em-mibo-welcome-upgrade-"));
  try {
    const host=new MintBotInputs(root,"current");
    host.accept({id:"old",text:"你好",clientId:"paired",files:[]});
    expect(host.claimNext()?.id).toBe("old");
    host.finish("old","done");
    expect(host.recordChannelWelcome("new","new-reply","介绍")).toBe(false);
    expect(host.channelWelcome()).toBeUndefined();
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it("lets an active private turn stage evidence but only a completed turn can authorize background use",()=>{
  const root=mkdtempSync(path.join(tmpdir(),"mibo-candidate-origin-"));
  try{
    const owner=randomUUID(),peer=randomUUID(),inputs=new MintBotInputs(root,randomUUID());
    inputs.accept({id:"ordinary",clientId:owner,text:"普通聊天",files:[]});
    expect(inputs.candidateInput("ordinary",owner,"record")).toBe(false);
    inputs.claimNext();
    expect(inputs.candidateInput("ordinary",owner,"record")).toBe(true);
    expect(inputs.candidateInput("ordinary",owner,"process")).toBe(false);
    expect(inputs.candidateInput("ordinary",peer,"record")).toBe(false);
    inputs.finish("ordinary","stopped");
    expect(inputs.candidateInput("ordinary",owner,"process")).toBe(false);
    inputs.accept({id:"steer",clientId:owner,text:"补充聊天",files:[]});
    inputs.markModelRead("steer",true);
    expect(inputs.candidateInput("steer",owner,"record")).toBe(true);
    expect(inputs.candidateInput("steer",owner,"process")).toBe(false);
    inputs.finishSteered("steer","done");
    expect(inputs.candidateInput("steer",owner,"process")).toBe(true);
    inputs.clearHistory();
    expect(inputs.candidateInput("steer",owner,"process")).toBe(false);
  }finally{rmSync(root,{recursive:true,force:true});}
});
