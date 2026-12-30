import { createHash, randomUUID as uuid } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  checkTask,
  partSize,
  plain,
  reconcile,
  tasks,
  type Note,
  type Book,
  type Sheet,
  type Edit,
  type AssetRef,
  type Job,
} from "../../../shared/paper/model";
import { PaperClient, type LocalPages } from "../../../shared/paper/client";
import { PaperStore } from "./store";
import { journalTools, noteTool } from "./tools";
import { PaperService } from "./service";
import { MintBotInputs } from "../mintbot-inputs";

let folder: string, store: PaperStore, service: PaperService, generation: string;
const device = uuid(),
  page = uuid(),
  task = uuid(),
  other = uuid();
const scope = { device, guard: vi.fn(), send: vi.fn() };
const note = (title = "记录", body = "买橘子"): Note => ({
  kind: "note",
  title,
  body: {
    type: "doc",
    content: [
      {
        type: "taskList",
        content: [task, other].map((id) => ({
          type: "taskItem",
          attrs: { id, checked: false },
          content: [{ type: "paragraph", attrs: { id: uuid() }, content: [{ type: "text", text: body }] }],
        })),
      },
    ],
  },
});
const clients: PaperClient[] = [];
let enabled = { notes: true, journal: true, ledger:true, library:true };
function cache(): LocalPages {
  let contents: Parameters<LocalPages["save"]>[0] | undefined;
  const parts = new Map<string, string>();
  return {
    async load() {
      return structuredClone(contents);
    },
    async save(state) {
      if ((contents?.version ?? 0) + 1 !== state.version) return false;
      contents = structuredClone(state);
      return true;
    },
    async readPart(id, offset) {
      return parts.get(id + "/" + offset);
    },
    async writePart(id, offset, data) {
      parts.set(id + "/" + offset, data);
    },
  };
}
function paired(local = cache()) {
  const client = new PaperClient(local, uuid);
  clients.push(client);
  client.connect((q) => service.handle(q, scope), generation);
  return client;
}
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), "paper-store-"));
  generation = uuid();
  store = new PaperStore(folder);
  enabled = { notes: true, journal: true, ledger:true, library:true };
  service = new PaperService({
    enabled: (id) => enabled[id],
    store,
    generation,
    inputs: new MintBotInputs(folder, generation),
    changed: vi.fn(),
    scheduling: () => false,
    paint: vi.fn(),
  });
});
afterEach(() => {
  for (const c of clients) c.connect(undefined, "");
  clients.length = 0;
  rmSync(folder, { recursive: true, force: true });
});

it("recovers exactly once after a missing receipt and a later edit, without advancing over other devices", async () => {
  const persisted = cache(),
    phone = paired(persisted);
  await phone.sync();
  const first = note();
  await phone.command({ type: "edit", id: page, doc: first });
  phone.connect(async (q) => {
    const receipt = await service.handle(q, scope);
    if (q.action === "save") throw Error("disconnected");
    return receipt;
  }, generation);
  await phone.sync();
  expect(phone.view().error).toContain("disconnected");
  phone.connect(undefined, generation);
  await phone.command({ type: "edit", id: page, doc: { ...first, title: "二版" }, from: first });
  store.save({ id: uuid(), op: uuid(), base: 0, doc: note("来自桌面") });
  const restarted = paired(persisted);
  await restarted.sync();
  await restarted.sync();
  expect(restarted.view().items).toHaveLength(2);
  expect(store.read(page)).toMatchObject({ rev: 2, doc: { title: "二版" } });
  expect(restarted.view().items.every((i) => !i.pending)).toBe(true);
});

it("reconciles an offline title and one of two identically named tasks, retaining both competing texts", async () => {
  const first = note();
  store.save({ id: page, op: uuid(), base: 0, doc: first });
  const phone = paired(),
    desktop = paired();
  await phone.sync();
  await desktop.sync();
  phone.connect(undefined, generation);
  await phone.command({ type: "edit", id: page, doc: { ...first, title: "街角水果" }, from: first });
  await desktop.toggle(page, other, true);
  await desktop.sync();
  phone.connect((q) => service.handle(q, scope), generation);
  await phone.sync();
  await phone.sync();
  const merged = store.read(page)!.doc as Note;
  expect(merged.title).toBe("街角水果");
  expect(tasks(merged.body).map((t) => t.checked)).toEqual([false, true]);
  await desktop.sync();
  const mine = note("手机", "周一"),
    theirs = note("电脑", "周二");
  await phone.command({ type: "edit", id: page, doc: mine, from: merged });
  await desktop.command({ type: "edit", id: page, doc: theirs, from: merged });
  await desktop.sync();
  await phone.sync();
  expect(phone.view().items[0]).toMatchObject({ doc: mine, conflict: theirs });
  await phone.command({ type: "resolve", id: page, expected: theirs, choice: "both" });
  await phone.sync();
  expect(store.pull(0).entries.map((i) => plain((i.doc as Note).body))).toEqual(["周二\n周二", "周一\n周一"]);
});

it("retains a failed draft outside the durable copy and retries against the original base", async () => {
  const first = note();
  store.save({ id: page, op: uuid(), base: 0, doc: first });
  const disk = cache(), client = paired(disk);
  await client.sync();
  client.connect(undefined, generation);
  const change = { ...first, title: "未保存的标题" };
  vi.spyOn(disk, "save").mockRejectedValueOnce(new Error("disk full"));
  await expect(client.command({ type: "draft", id: page, from: first, doc: change })).rejects.toThrow("disk full");
  expect(client.view().items[0]).toMatchObject({ doc: first, draft: { doc: change, error: "Error: disk full" }, pending: false });
  expect((await disk.load())!.copies[page]!.doc).toEqual(first);
  const second = paired(disk);
  await second.sync();
  expect(second.view().items[0]!.draft).toBeUndefined();
  await second.toggle(page, other, true);
  await second.sync();
  await client.command({ type: "retry-draft", id: page });
  expect(client.view().items[0]!.draft).toBeUndefined();
  expect(client.view().items[0]!.doc).toEqual(checkTask(change, other, true));
  client.connect((q) => service.handle(q, scope), generation);
  await client.sync();
  expect(store.read(page)!.doc).toEqual(checkTask(change, other, true));
});

it("creates a journal and first canvas in one offline save and syncs them together after retry", async () => {
  const disk = cache(), client = paired(disk), id = uuid();
  await client.sync();
  client.connect(undefined, generation);
  const cmd = {
    type: "new-journal" as const,
    book: { kind: "book" as const, title: "旅行", color: "#527e65" },
    pageId: page,
    sheet: {
      kind: "sheet" as const, title: "", book: id, order: 1, date: "2026-12-24", color: "#fff9ed",
      width: 1200, height: 1200, paper: "dots" as const, annotations: [], layers: [], applied: [],
    },
  };
  const save = vi.spyOn(disk, "save").mockRejectedValueOnce(new Error("disk full"));
  await expect(client.command(cmd)).rejects.toThrow("disk full");
  expect(client.view().items).toHaveLength(0);
  await client.command(cmd);
  expect(save.mock.calls.at(-1)?.[1]).toEqual([id, page]);
  expect(client.view().items).toHaveLength(2);
  await expect(client.command({ ...cmd, pageId: uuid() })).rejects.toThrow("已经存在");
  const resumed = paired(disk);
  await resumed.sync();
  expect(store.read(id)?.doc).toEqual(cmd.book);
  expect(store.read(page)?.doc).toEqual(cmd.sheet);
});

it("does not lose a journal edit when writes finish late or another page is changed", async () => {
  const book = uuid();
  const sheet: Sheet = {
    kind: "sheet", title: "第一页", book, order: 0, date: "2026-12-24", color: "#fffffe",
    width: 900, height: 1200, paper: "dots", annotations: [], layers: [], applied: [],
  };
  store.save({ id: book, op: uuid(), base: 0, doc: { kind: "book", title: "旅行", color: "#f1e6cd" } });
  store.save({ id: page, op: uuid(), base: 0, doc: sheet });
  const disk = cache(), client = paired(disk);
  await client.sync();
  client.connect(undefined, generation);
  const read = () => client.view().items.find((i) => i.id === page)!;
  let fail!: (error: Error) => void;
  const wait = new Promise<boolean>((_, reject) => { fail = reject; });
  vi.spyOn(disk, "save").mockReturnValueOnce(wait).mockRejectedValueOnce(new Error("again"));
  const one = { ...sheet, title: "早晨" }, two = { ...one, title: "早晨的云" };
  const first = client.command({ type: "draft", id: page, from: sheet, doc: one });
  expect(read().draft?.doc).toEqual(one);
  const second = client.command({ type: "draft", id: page, from: one, doc: two });
  expect(read().draft?.doc).toEqual(two);
  fail(new Error("late"));
  await expect(first).rejects.toThrow("late");
  await expect(second).rejects.toThrow("again");
  await client.command({ type: "edit", id: uuid(), doc: note() });
  expect(read().draft).toEqual({ doc: two, error: "Error: again" });
  await client.command({ type: "retry-draft", id: page });
  expect(read().doc).toEqual(two);
  expect(read().draft).toBeUndefined();
  expect(client.view().items.filter((i) => i.doc.kind === "sheet")).toHaveLength(1);
  const restarted = paired(disk);
  await restarted.sync();
  expect(store.read(page)!.doc).toEqual(two);
});

it("forks competing same-field edits once even while the user keeps typing during retry", async () => {
  const first = note();
  store.save({ id: page, op: uuid(), base: 0, doc: first });
  const disk = cache(), client = paired(disk);
  await client.sync();
  client.connect(undefined, generation);
  const one = { ...first, title: "猫" }, two = { ...one, title: "猫咪" };
  vi.spyOn(disk, "save").mockRejectedValueOnce(new Error("busy"));
  await expect(client.command({ type: "draft", id: page, doc: one, from: first })).rejects.toThrow();
  const otherClient = paired(disk);
  await otherClient.sync();
  await otherClient.command({ type: "edit", id: page, doc: { ...first, title: "另一窗口" }, from: first });
  await Promise.all([
    client.command({ type: "retry-draft", id: page }),
    client.command({ type: "draft", id: page, doc: two, from: one }),
  ]);
  expect(client.view().items.map((i) => i.doc.title)).toEqual(["另一窗口", "猫咪 (副本)"]);
  expect(client.view().items.every((i) => !i.draft)).toBe(true);
});

it("freezes a paged snapshot, rejects a reused operation and replays a deletion after the high-water mark", () => {
  const initial: Edit = { id: page, op: uuid(), base: 0, doc: note() };
  store.save(initial);
  for (let i = 0; i < 65; i++) store.save({ ...initial, id: uuid(), op: uuid() });
  const first = store.pull(0);
  expect(first.more).toBe(true);
  const last = store.pull(first.next, first.until).entries.at(-1)!;
  store.save({ id: last.id, base: 1, op: uuid(), doc: { ...last.doc, trashed: true } });
  expect(store.pull(first.next, first.until).entries.at(-1)).toEqual(last);
  expect(store.pull(first.until).entries).toMatchObject([{ id: last.id, doc: { trashed: true } }]);
  expect(() => store.save({ ...initial, doc: note("变更") })).toThrow("内容已改变");
  expect(new PaperStore(folder).hello()).toEqual(store.hello());
});

it("permanently clears only the confirmed trash and sends a content-free revision to paired clients",async()=>{
  const guest=paired();
  const photo:AssetRef={id:uuid(),name:"paper.png",size:1,mime:"image/png"};
  store.putAsset(photo,0,"eA==");
  const doc={...note(),stationery:photo};
  store.save({id:page,op:uuid(),base:0,doc});
  store.save({id:page,op:uuid(),base:1,doc:{...doc,trashed:true}});
  await guest.sync();
  const request={action:"empty-trash",library:store.hello().library,section:"notes",entries:[{id:page,rev:2}]};
  await expect(service.handle({...request,entries:[{id:page,rev:1}]},scope)).rejects.toThrow("变化");
  await expect(service.handle(request,{...scope,guard:()=>{throw Error("revoked")}})).rejects.toThrow("revoked");
  expect(store.read(page)?.doc).toMatchObject({trashed:true,stationery:photo});
  await expect(service.handle(request,scope)).resolves.toBe(1);
  expect(store.read(page)?.doc).toMatchObject({title:"",purged:true});
  expect(store.previous(page,3)).toBeNull();
  expect(()=>store.getAsset(photo.id,0)).toThrow();
  await guest.sync();
  expect(guest.view().items).toHaveLength(0);
  expect(store.save({id:page,base:2,op:uuid(),doc})).toMatchObject({ok:false,current:{doc:{purged:true}}});
});

it("clears a trashed book and every page, but keeps assets shared with another note",async()=>{
  const book=uuid(), otherId=uuid(), photo={id:uuid(),size:1,mime:"image/png",name:"a.png"};
  store.putAsset(photo,0,"eA==");
  store.save({id:otherId,base:0,op:uuid(),doc:{...note(),stationery:photo}});
  store.save({id:book,base:0,op:uuid(),doc:{kind:"book",color:"#fafafa",title:"A",trashed:true}});
  const sheet:Sheet={kind:"sheet",title:"A",book,date:"2026-12-28",order:1,width:900,height:1200,
    paper:"plain",color:"#ffffff",layers:[{kind:"photo",asset:photo,id:uuid(),x:10,y:10,w:100,h:100}],annotations:[],applied:[]};
  store.save({id:page,base:0,op:uuid(),doc:sheet});
  expect(()=>store.emptyTrash("journal",[{id:book,rev:1}])).toThrow("变化");
  const phone = paired();
  await phone.sync();
  expect(phone.view().emptyTrash).toBe(true);
  await expect(phone.command({type:"remote",query:{
    action:"empty-trash",section:"journal",entries:[{id:book,rev:1},{id:page,rev:1}],
  }})).resolves.toBe(2);
  await phone.sync();
  expect(phone.view().items.map(row => row.id)).toEqual([otherId]);
  expect(store.getAsset(photo.id,0).data).toBe("eA==");
  expect(store.read(otherId)?.doc.kind).toBe("note");
  expect(()=>store.save({id:uuid(),op:uuid(),base:0,doc:sheet})).toThrow("手账");
});

it("stores backgrounds on individual notes and requires an uploaded image", async () => {
  const client = paired();
  await client.sync();
  expect(client.view().noteStationery).toBe(true);
  const photo: AssetRef = { id: uuid(), name: "paper.png", size: 1, mime: "image/png" };
  const edit: Edit = {id: page, op: uuid(), base: 0, doc: {...note(), stationery: photo}};
  expect(() => store.save(edit)).toThrow("完整");
  store.putAsset(photo, 0, "eA==");
  expect(store.save(edit).ok).toBe(true);
  expect(store.read(page)?.doc).toEqual(edit.doc);
  expect(() => store.save({...edit, id: uuid(), op: uuid(), doc:{...note(),stationery:{...photo,mime:"text/html"}}})).toThrow();
  const next = {...note(), stationery: "grid" as const};
  expect(store.save({id:page, op:uuid(),base:1,doc:next}).ok).toBe(true);
  expect(store.read(page)?.doc).toEqual(next);
});

it("allows only complete assets and never replaces an acknowledged chunk", async () => {
  const asset: AssetRef = { id: uuid(), size: partSize + 1, mime: "image/png", name: "日记.png" };
  const body = {
    type: "doc",
    content: [{ type: "image", attrs: { assetId: asset.id, name: asset.name, mime: asset.mime, size: asset.size } }],
  };
  const input: Edit = { id: page, op: uuid(), base: 0, doc: { kind: "note", title: "图", body } };
  const chunk = Buffer.alloc(partSize).toString("base64");
  store.putAsset(asset, 0, chunk);
  expect(() => store.save(input)).toThrow("完整");
  expect(() => store.putAsset(asset, 0, Buffer.alloc(partSize, 2).toString("base64"))).toThrow("改变");
  store.putAsset(asset, partSize, "eA==");
  expect(store.save(input).ok).toBe(true);
  expect(store.getAsset(asset.id, partSize)).toEqual({ asset, data: "eA==" });
  await expect(service.handle({ action: "pull", since: 0, library: uuid() }, scope)).rejects.toThrow("切换");
});

it("imports a verified attachment independently of the chat archive and rechecks permission", async () => {
  const file = path.join(folder, "original");
  const bytes = Buffer.alloc(partSize + 1, 7);
  writeFileSync(file, bytes);
  const library = store.hello().library;
  const original = vi.fn(async () => ({
    path: file,
    id: other,
    owner: page,
    name: "照片.png",
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  }));
  const command = { action: "import", id: other, library };
  const received = (await service.handle(command, { ...scope, original })) as AssetRef;
  expect(received).toMatchObject({ name: "照片.png", mime: "image/png", size: bytes.length });
  expect(original).toHaveBeenCalledTimes(2);
  rmSync(file);
  expect(store.getAsset(received.id, partSize).data).toBe("Bw==");
  original.mockRejectedValueOnce(new Error("权限已收回"));
  await expect(service.handle(command, { ...scope, original })).rejects.toThrow("权限已收回");
});

it("keeps a confirmed offline submission through cold start and pins it to its conversation", async () => {
  const saved = cache(),
    phone = paired(saved);
  await phone.sync();
  const first = note();
  await phone.command({ type: "edit", id: page, doc: first });
  await phone.sync();
  phone.connect(undefined, "");
  const request = { id: uuid(), page, generation, data: { kind: "message" as const, text: "只提交第二条" } };
  await phone.command({ type: "submit", request });
  const send = vi.fn(async () => true);
  const resumed = new PaperClient(saved, uuid);
  clients.push(resumed);
  resumed.connect((q) => service.handle(q, { ...scope, send }), uuid());
  await resumed.sync();
  expect(send).not.toHaveBeenCalled();
  expect(resumed.view().pending).toHaveLength(1);
  resumed.connect((q) => service.handle(q, { ...scope, send }), generation);
  await resumed.sync();
  expect(send).toHaveBeenCalledWith(request.id, request.data.text);
  expect(resumed.view().pending).toHaveLength(0);
  await service.handle({ action: "submit", request, library: store.hello().library }, { ...scope, send });
  expect(send).toHaveBeenCalledTimes(1);
});

it("uses the entire active notebook including legacy rows and rejects stale writes", async () => {
  const first = note();
  store.save({ id: page, op: uuid(), base: 0, doc: first });
  const initial = store.hello();
  const old = new DatabaseSync(path.join(folder, "personal-pages.sqlite"));
  try {
    old.exec("ALTER TABLE settings ADD COLUMN agent INTEGER DEFAULT 0; ALTER TABLE settings ADD COLUMN rev INTEGER DEFAULT 4");
  } finally {
    old.close();
  }
  expect(store.hello().library).toBe(initial.library);
  const legacyId = uuid();
  const legacy = { ...note("旧版笔记"), personal: true };
  store.save({ id: legacyId, op: uuid(), base: 0, doc: legacy });
  store.save({ id: uuid(), op: uuid(), base: 0, doc: { ...note("回收站记录"), trashed: true } });
  const tool = noteTool(
    store,
    uuid(),
    () => {},
    () => {},
  );
  const run = (input: object) => tool.execute(uuid(), input, undefined, undefined, {} as never);
  const list = JSON.stringify(await run({ action: "list" }));
  expect(list).toContain("旧版笔记");
  expect(list).not.toContain("回收站记录");
  expect(JSON.stringify(await run({ action: "read", id: legacyId }))).toContain("旧版笔记");
  await run({ action: "append", id: legacyId, revision: 1, text: "追加内容" });
  expect(store.read(legacyId)?.rev).toBe(2);
  expect(JSON.stringify(await run({ action: "list", query: "追加内容" }))).toContain("旧版笔记");
  const change = { action: "check", id: page, itemId: other, checked: true, revision: 1 };
  await run(change);
  expect(store.read(page)?.doc).toEqual(checkTask(first, other, true));
  expect(JSON.stringify(await run(change))).toContain("conflict");
});

it("limits the drawing input to authorized context, returns reviewable objects, and preserves unrelated edits", async () => {
  const mark = { id: uuid(), x: 15, y: 25, w: 70, h: 80, message: "车票" };
  const original: Sheet = {
    kind: "sheet",
    book: uuid(),
    order: 0,
    title: "私人标题",
    date: "2026-12-24",
    color: "#fffffe",
    width: 900,
    height: 1200,
    paper: "dots",
    layers: [
      { id: uuid(), kind: "text", text: "私人文字", x: 40, y: 40, w: 60, h: 20 },
      { id: uuid(), kind: "sun", x: 30, y: 40, w: 50, h: 50 },
    ],
    annotations: [mark],
    applied: [],
  };
  const draft = journalTools(original, { kind: "draw", marks: [mark], shareWords: false }, undefined, () => {});
  expect(draft.prompt).not.toMatch(/私人文字|私人标题/);
  const part = { kind: "ticket", x: 50, y: 50, w: 800, h: 500 };
  const send = (data: object) => draft.tool.execute("paint", data, undefined, undefined, {} as never);
  await expect(send({ index: 0, parts: [{ ...part, x: 750 }] })).rejects.toThrow();
  await expect(send({ index: 0, parts: [{ ...part, kind: "path", path: "<script>" }] })).rejects.toThrow();
  await send({ index: 0, parts: [part] });
  expect(draft.proofs.get(0)?.layers[0].kind).toBe("ticket");
  const [a, b] = original.layers;
  expect(
    reconcile(
      original,
      { ...original, layers: [{ ...a, x: 100 }, b] },
      { ...original, layers: [a, { ...b, y: 500 }] },
    ),
  ).toMatchObject({ layers: [{ x: 100 }, { y: 500 }] });
});

it("resumes drafts and restores skipped pages when the two extensions are reactivated independently", async () => {
  const phone = paired();
  const original = note("周末");
  store.save({ id: page, base: 0, op: uuid(), doc: original });
  await phone.sync();
  phone.connect(undefined, generation);
  await phone.command({ type: "edit", id: page, from: original, doc: { ...original, title: "离线改名" } });
  enabled.notes = false;
  const book = { kind: "book" as const, title: "旅行", color: "#f1e6cd" };
  const bookId = uuid();
  store.save({ id: bookId, base: 0, op: uuid(), doc: book });
  phone.connect(q => service.handle(q, scope), generation);
  await phone.sync();
  expect(phone.view().items.map(i=>i.id)).toEqual([bookId]);
  expect(store.read(page)?.doc.title).toBe("周末");
  const fresh = paired();
  await fresh.sync();
  expect(fresh.view().items.map(i=>i.id)).toEqual([bookId]);
  const send = (action:object) => service.handle({ ...action, library:store.hello().library },scope);
  await expect(send({ action:"save",edit:{id:uuid(),base:0,op:uuid(),doc:original} })).rejects.toThrow("笔记扩展");
  enabled.journal = false;
  await phone.sync();
  expect(phone.view().items).toHaveLength(0);
  enabled.notes = true;
  await phone.sync();
  await fresh.sync();
  expect(fresh.view().items.map(i=>i.doc.title)).toEqual(["离线改名"]);
  await expect(send({ action:"save",edit:{id:uuid(),base:0,op:uuid(),doc:book} })).rejects.toThrow("手账扩展");
  enabled.journal = true;
  await fresh.sync();
  expect(fresh.view().items.map(i=>i.doc.title).sort()).toEqual(["旅行","离线改名"].sort());
});

it("round-trips proposal units, text ink and texture seeds across two re-edits", async () => {
  const mark = { id:uuid(), x:0,y:0,w:900,h:1200,message:"只改背景，标题原样保留" };
  const sheet:Sheet = {kind:"sheet",title:"测试",book:uuid(),width:900,height:1200,order:0,date:"2026-12-24",
    paper:"plain",color:"#101111",layers:[],annotations:[mark],applied:[]};
  let prior:Job|undefined;
  for (let n=0;n<3;n++) {
    const draft=journalTools(sheet,{kind:"draw",marks:[mark],shareWords:false},prior,()=>{});
    const parts=JSON.parse(draft.prompt).requests[0].previous ?? [
      { kind:"text",x:10,y:20,w:650,h:86,size:730,text:"橘子",color:"#ffccaa" },
      { kind:"rain",x:0,y:135,w:300,h:360,amount:0.6 },
      { kind:"ellipse",label:"眼睛",x:40,y:50,w:26,h:19.5,weight:60 },
    ];
    const result=await draft.tool.execute("retry",{index:0,parts},undefined,undefined,{} as never);
    expect(result.content[0]).toMatchObject({type:"text",text:expect.stringContaining("眼睛")});
    const proof=draft.proofs.get(0)!;
    expect(proof.layers[0]).toMatchObject({size:62.78,ink:"#ffccaa"});
    if(prior) expect(proof.layers[1].seed).toBe(prior.proofs![0].layers[1].seed);
    prior={id:uuid(),page,created:Date.now(),status:"ready",kind:"draw",proofs:[proof]};
  }
});

it("does not acknowledge a filtered page if an extension was toggled after hello", async () => {
  store.save({ id: page, base: 0, op: uuid(), doc: note("不能漏掉") });
  const phone = paired();
  const cursors: number[] = [];
  phone.connect(async (request) => {
    if (request.action !== "pull") return service.handle(request, scope);
    cursors.push(request.since);
    if (cursors.length === 1) enabled.notes = false;
    try {
      return await service.handle(request, scope);
    } finally {
      enabled.notes = true;
    }
  }, generation);
  await phone.sync();
  await phone.sync();
  expect(cursors).toEqual([0, 0]);
  expect(phone.view().items.map(item => item.doc.title)).toEqual(["不能漏掉"]);
});

it("creates a chat proposal without changing the page or disclosing its writing",async()=>{
 const {journalAccess}=await import("../mibo-agents/journal");
 const book=uuid();
 store.save({id:book,base:0,op:uuid(),doc:{kind:"book",title:"旅行",color:"#f1e6cd"}});
 const sheet:Sheet={kind:"sheet",title:"第一页",book,width:900,height:1200,order:0,date:"2026-12-24",
   paper:"plain",color:"#101111",layers:[{id:uuid(),kind:"text",text:"私人文字",x:40,y:40,w:60,h:20}],annotations:[],applied:[]};
 store.save({id:page,base:0,op:uuid(),doc:sheet});
 const tools=journalAccess(store,generation,uuid(),()=>{},()=>{});
 async function call(name:string,args:object,key:string=uuid()){
  const r=await tools.find(t=>t.name===name)!.execute(key,args,undefined,undefined,{} as never);
  const item=r.content[0];
  if(item.type!=="text")throw Error("Missing response");
  return JSON.parse(item.text);
 }
 expect((await call("list_journals",{})).items).toContainEqual(expect.objectContaining({pageId:page}));
 const layout=await call("read_journal",{pageId:page});
 expect(JSON.stringify(layout)).not.toContain("私人文字");
 const args={pageId:page,revision:layout.revision,parts:[{kind:"ticket",x:50,y:50,w:800,h:500}]};
 const key=uuid(),proposal=await call("journal_propose",args,key);
 expect(proposal).toMatchObject({state:"ready",applied:false});
 expect((await call("journal_propose",args,key)).proposalId).toBe(proposal.proposalId);
 await expect(call("journal_propose",{...args,parts:[{...args.parts[0],x:60}]},key)).rejects.toThrow();
 expect((await call("read_proposal",{proposalId:proposal.proposalId})).proofs[0].parts[0]).toMatchObject(args.parts[0]);
 expect(store.read(page)?.rev).toBe(layout.revision);
 const phone=paired();await phone.sync();
 expect(await service.handle({action:"jobs",page,library:store.hello().library},scope)).toContainEqual(expect.objectContaining({id:proposal.proposalId}));
 store.save({id:page,base:layout.revision,op:uuid(),doc:{...sheet,title:"新版"}});
 await expect(call("journal_propose",args)).rejects.toThrow(/核对新版/);
});

it("shares ledger receipts between devices and tools independently of document extensions", async () => {
  enabled.notes = enabled.journal = false;
  const phone = paired();
  await phone.sync();
  const query = {action:"ledger",method:"add",op:uuid(),input:{entries:[{date:"2026-12-24",amount:"19.90",kind:"expense"}]}} as const;
  await phone.command({type:"remote",query});
  expect(await phone.command({type:"remote",query})).toMatchObject({replayed:true});
  expect(store.ledger.run("query",{},uuid(),"agent")).toMatchObject({total:1});
  const other = paired();
  await other.sync();
  const read={...query,method:"query",input:{}} as const;
  expect(await other.command({type:"remote",query:read})).toMatchObject({total:1});
  await expect(service.handle({...read,library:uuid()},scope)).rejects.toThrow(/切换/);
  enabled.ledger=false;
  await expect(phone.command({type:"remote",query:read})).rejects.toThrow(/关闭/);
  enabled.ledger=true;
  expect(await other.command({type:"remote",query:read})).toMatchObject({total:1});
});

it("shares the library across paired devices without notes, ledger or journal and rechecks activation",async()=>{
 enabled.notes=enabled.journal=enabled.ledger=false;
 const a=paired(),b=paired();
 await a.sync();await b.sync();
 const query=(client:PaperClient,input:Record<string,unknown>)=>client.command({type:"remote",query:{action:"library",input}})
 await query(a,{method:"upload",id:uuid(),path:"收据/三月.txt",data:"YWJj",size:3,offset:0});
 expect(await query(b,{method:"list",recursive:true,query:"三月"})).toMatchObject({total:1})
 expect(await query(b,{method:"read",path:"收据/三月.txt",offset:0})).toMatchObject({data:"YWJj"})
 enabled.library=false;
 await expect(query(a,{method:"list"})).rejects.toThrow(/关闭/);
 enabled.library=true;
 await expect(service.handle({action:"library",library:uuid(),input:{method:"list"}},scope)).rejects.toThrow(/切换/)
 expect(await query(b,{method:"list"})).toMatchObject({total:1})
})

it("re-homes offline pages after the whole journal is purged and re-uploads cached photos", async () => {
  const book = uuid(), extra = uuid(), local = cache(), phone = paired(local);
  const cover: Book = { kind: "book", title:"旅行",color:"#596f8f" };
  const photo: AssetRef = {id:uuid(),mime:"image/png",name:"a.png",size:1};
  const sheet: Sheet = {kind:"sheet",book,title:"A",date:"2026-12-28",order:1,width:900,height:1200,
    paper:"plain",color:"#ffffff",layers:[{kind:"photo",asset:photo,id:uuid(),x:10,y:10,w:100,h:100}],annotations:[],applied:[]};
  store.putAsset(photo,0,"eA==");
  store.save({id:book,base:0,op:uuid(),doc:cover});
  store.save({id:page,base:0,op:uuid(),doc:sheet});
  await phone.sync();
  await phone.command({type:"asset-read",asset:photo,offset:0});
  phone.connect(undefined,generation);
  await phone.command({type:"edit",id:page,from:sheet,doc:{...sheet,title:"离线编辑"}});
  await phone.command({type:"edit",id:extra,doc:{...sheet,title:"离线新增",order:2}});
  store.save({id:book,base:1,op:uuid(),doc:{...cover,trashed:true}});
  store.emptyTrash("journal",[{id:book,rev:2},{id:page,rev:1}]);
  expect(()=>store.getAsset(photo.id,0)).toThrow();
  phone.connect(q=>service.handle(q,scope),generation);
  await phone.sync();
  const expected=phone.view().items.find(r=>r.id===page)!.conflict!;
  expect(expected.purged).toBe(true);
  await phone.command({type:"resolve",id:page,choice:"both",expected});
  await phone.sync();
  expect(phone.view().error).toBeUndefined();
  const restored=phone.view().items.filter(r=>r.doc.kind==="book");
  expect(restored).toHaveLength(1);
  const pages=phone.view().items.filter(r=>r.doc.kind==="sheet");
  expect(pages).toHaveLength(2);
  for(const row of pages) {
    expect(row.pending).toBe(false);
    expect(store.read(row.id)?.doc).toMatchObject({book:restored[0]!.id});
  }
  expect(store.read(book)?.doc.purged).toBe(true);
  expect(store.read(page)?.doc.purged).toBe(true);
  expect(store.getAsset(photo.id,0).data).toBe("eA==");
});

it("keeps brand-new notes local until back, then publishes only meaningful edits", async () => {
  const disk = cache(), client = paired(disk);
  await client.sync();
  const blank: Note = { kind: "note", title: "", body: {type:"doc",content:[{type:"paragraph"}]} };
  const spaces = { ...blank, title:"  ", body:{ type:"doc", content:[{type:"paragraph",content:[{type:"text",text:"　 "}]}] } };
  const compose = (from:Note,doc:Note) => client.command({type:"draft",id:page,from,doc,composing:true});
  await compose(blank, spaces);
  expect(client.view().items).toHaveLength(0);
  const typed = { ...spaces, title:"先写几句" };
  await compose(spaces,typed);
  expect((await disk.load())?.copies[page]?.doc).toEqual(typed);
  await client.sync();
  expect(store.pull(0).entries).toHaveLength(0);
  await compose(typed,blank);
  await client.command({type:"finish-note",id:page});
  await client.sync();
  expect((await disk.load())?.copies[page]).toBeUndefined();
  expect(store.pull(0).entries).toHaveLength(0);
  const first = compose(blank,typed);
  const next = note("周末","花市");
  const last = compose(typed,next);
  await client.command({type:"finish-note",id:page});
  await Promise.all([first,last]);
  await client.sync();
  expect(store.pull(0).entries.map(row=>row.doc)).toEqual([next]);
  await client.command({type:"draft",id:page,from:next,doc:blank});
  await client.sync();
  expect(client.view().items[0]?.doc).toEqual(blank);
});

it("keeps an attachment-only first note and can retry a failed first write", async () => {
  const disk=cache(), client=paired(disk);
  await client.sync();
  client.connect(undefined,generation);
  const blank:Note={kind:"note",title:"",body:{type:"doc",content:[{type:"paragraph"}]}};
  const photo:Note={...blank,body:{type:"doc",content:[{type:"image",attrs:{assetId:uuid(),name:"花市.png",size:220,mime:"image/png"}}]}};
  vi.spyOn(disk,"save").mockRejectedValueOnce(new Error("disk full"));
  await expect(client.command({type:"draft",id:page,from:blank,doc:photo,composing:true})).rejects.toThrow("disk full");
  await client.command({type:"finish-note",id:page});
  expect(client.view().items[0]?.draft).toMatchObject({doc:photo,error:"Error: disk full"});
  await client.command({type:"retry-draft",id:page});
  expect((await disk.load())?.copies[page].doc).toEqual(photo);
});

const emptyNote = ():Note => ({kind:"note",title:"",body:{type:"doc",content:[{type:"paragraph"}]}});
function composeNote(client:PaperClient,from:Note,doc:Note,id=page){
  return client.command({type:"draft",id,from,doc,composing:true});
}

it.each(["sync","checkpoint-note"] as const)("drops an offline newly cleared note after %s without creating trash",async type=>{
  const disk=cache(),phone=paired(disk);
  await phone.sync();
  phone.connect(undefined,generation);
  const blank=emptyNote(), typed=note("周末清单");
  await composeNote(phone,blank,typed);
  await phone.command(type==="sync"?{type}:{type,id:page});
  expect((await disk.load())?.copies[page]?.doc).toEqual(typed);
  const clearing=composeNote(phone,typed,blank);
  await phone.command({type:"finish-note",id:page});
  await clearing;
  expect(phone.view().items).toEqual([]);
  expect((await disk.load())?.copies[page]).toBeUndefined();
  phone.connect(q=>service.handle(q,scope),generation);
  await phone.sync();
  expect(store.read(page)).toBeUndefined();
});

it.each(["sync","checkpoint-note"] as const)("preserves the recoverable contents of a published new note after %s",async type=>{
  const disk=cache(),phone=paired(disk);
  await phone.sync();
  const blank=emptyNote(),first=note("第一版"),last=note("第二版");
  await composeNote(phone,blank,first);
  await phone.command(type==="sync"?{type}:{type,id:page});
  await phone.sync();
  expect(store.read(page)?.doc).toEqual(first);
  await composeNote(phone,first,blank);
  await phone.command({type:"checkpoint-note",id:page});
  await phone.sync();
  expect(store.read(page)?.doc).toEqual(first);
  expect(phone.view().items[0]?.draft?.doc).toEqual(blank);
  await composeNote(phone,blank,last);
  await phone.sync();
  expect(store.read(page)?.doc).toEqual(last);
  await composeNote(phone,last,blank);
  await phone.command({type:"finish-note",id:page});
  await phone.sync();
  expect(store.read(page)?.doc).toEqual({...last,trashed:true});
  const second=paired();
  await second.sync();
  expect(second.view().items.filter(i=>!i.doc.trashed)).toHaveLength(0);
  await second.command({type:"edit",id:page,from:{...last,trashed:true},doc:{...last,trashed:false}});
  await second.sync();
  expect(store.read(page)?.doc).toEqual({...last,trashed:false});
});

it("never discards a reopened note, nor an existing note even if a caller marks it fresh", async()=>{
  const disk=cache(),first=paired(disk),typed=note("保存的笔记"),blank=emptyNote();
  await first.sync();
  await composeNote(first,blank,typed);
  await first.command({type:"checkpoint-note",id:page});
  await first.sync();
  first.connect(undefined,generation);
  const reopened=paired(disk);
  await reopened.sync();
  await composeNote(reopened,typed,blank);
  await reopened.command({type:"finish-note",id:page});
  await reopened.sync();
  expect(store.read(page)?.doc).toEqual(blank);
  expect(reopened.view().items).toHaveLength(1);
});

it("does not trash a newer edit that arrived during a temporary clear",async()=>{
  const phone=paired(),blank=emptyNote(),typed=note(),remote=note("来自另一个设备");
  await phone.sync();
  await composeNote(phone,blank,typed);
  await phone.command({type:"sync"});
  await composeNote(phone,typed,blank);
  store.save({id:page,op:uuid(),base:1,doc:remote});
  await phone.sync();
  await phone.command({type:"finish-note",id:page});
  await phone.sync();
  expect(phone.view().items.map(r=>r.doc)).toEqual([remote]);
  expect(store.read(page)?.doc).toEqual(remote);
});

it("retains the original receipt when a clear races with first publication",async()=>{
  const phone=paired(),blank=emptyNote(),typed=note();
  await phone.sync();
  await composeNote(phone,blank,typed);
  let notify!:()=>void, resume!:()=>void;
  const sending=new Promise<void>(resolve=>{notify=resolve});
  const wait=new Promise<void>(resolve=>{resume=resolve});
  phone.connect(async q=>{
    const result=await service.handle(q,scope);
    if(q.action==="save"&&q.edit.base===0){notify();await wait}
    return result;
  },generation);
  const saving=phone.command({type:"sync"});
  await sending;
  await composeNote(phone,typed,blank);
  await phone.command({type:"finish-note",id:page});
  resume();
  await saving;
  await phone.sync();
  expect(store.read(page)).toMatchObject({rev:2,doc:{...typed,trashed:true}});
  expect(phone.view().items[0]?.conflict).toBeUndefined();
});

it("leaves the last saved text recoverable if closing an emptied published note fails",async()=>{
  const disk=cache(), phone=paired(disk);
  const blank=emptyNote(), typed=note("出门前的清单");
  await phone.sync();
  await composeNote(phone,blank,typed);
  await phone.command({type:"sync"});
  await composeNote(phone,typed,blank);
  vi.spyOn(disk,"save").mockRejectedValueOnce(new Error("disk full"));
  await expect(phone.command({type:"finish-note",id:page})).rejects.toThrow("disk full");
  expect((await disk.load())?.copies[page]?.doc).toEqual(typed);
  expect(phone.view().items[0]?.draft?.error).toContain("disk full");
  await phone.command({type:"retry-draft",id:page});
  await phone.sync();
  expect(store.read(page)?.doc).toEqual({...typed,trashed:true});
});

it("does not publish a cleared interim version, and preserves a nonempty replacement after reconnecting",async()=>{
  const disk=cache(), phone=paired(disk), blank=emptyNote();
  const first=note("首次发布"), interim=note("已清空的内容"), last=note("最后保留");
  await phone.sync();
  await composeNote(phone,blank,first);
  await phone.command({type:"sync"});
  await composeNote(phone,first,interim);
  await composeNote(phone,interim,blank);
  await phone.sync();
  expect(store.read(page)?.doc).toEqual(first);
  phone.connect(undefined,generation);
  await composeNote(phone,blank,last);
  await phone.command({type:"finish-note",id:page});
  const reopened=paired(disk);
  await reopened.sync();
  expect(store.read(page)?.doc).toEqual(last);
  expect(store.read(page)?.rev).toBe(2);
  expect(store.previous(page,2)?.doc).toEqual(first);
});
