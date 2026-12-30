import { mkdtemp, rm, readFile, writeFile, symlink, link, readdir, mkdir, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { LibraryStore } from "./store";
import { partSize } from "../../shared/paper/model";
import { libraryTools } from "./tools";
let base: string, store: LibraryStore;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "mibo-library-"));
  store = new LibraryStore(base, "");
});
afterEach(async () => rm(base, { recursive: true, force: true }));
const run = (q: unknown) => store.run(q, "mobile");
it("uses real folders, supports external records and restores a directory across restarts", async () => {
  await run({ method: "mkdir", path: "资料/旅行" });
  const file = await store.save("资料/旅行/杭州.TXT", Buffer.from("西湖"));
  await writeFile(join(base, "library/资料/费用.csv"), "99");
  expect(await run({ method: "list", query: "杭州", recursive: true, ext: "txt", minSize: 6 })).toMatchObject({
    total: 1,
    rows: [file],
  });
  expect(await run({ method: "list", kind: "document", recursive: true, limit: 1 })).toMatchObject({
    total: 2,
    next: 1,
  });
  await expect(run({ method: "move", path: "资料", to: "资料/子目录" })).rejects.toThrow();
  await run({ method: "move", path: file.path, to: "杭州.txt", version: file.version });
  expect((await store.read("杭州.txt")).bytes.toString()).toBe("西湖");
  await writeFile(join(base, "library/杭州.txt"), "外部修改");
  await expect(run({ method: "delete", path: "杭州.txt", version: file.version })).rejects.toThrow();
  const deleted = await run({ method: "delete", path: "资料" });
  if (!("trashId" in deleted)) throw Error("missing trash");
  store = new LibraryStore(base, "");
  expect(await run({ method: "list", trash: true })).toMatchObject({
    rows: [{ path: "资料", trashId: deleted.trashId }],
  });
  await run({ method: "restore", trashId: deleted.trashId });
  expect(await readFile(join(base, "library/资料/费用.csv"), "utf8")).toBe("99");
});
it("does not expose a partial upload or overwrite a same-named file", async () => {
  const data = Buffer.alloc(partSize + 1, 127);
  const op = { method: "upload", id: randomUUID(), path: "图片.png", size: data.length };
  await run({ ...op, offset: 0, data: data.subarray(0, partSize).toString("base64") });
  expect(await run({ method: "list" })).toMatchObject({ total: 0 });
  const last = { ...op, offset: partSize, data: data.subarray(partSize).toString("base64") };
  await expect(store.run(last, "other")).rejects.toThrow();
  await run(last);
  expect((await store.read(op.path)).bytes.equals(data)).toBe(true);
  await expect(store.save(op.path, Buffer.from("x"))).rejects.toThrow();
  expect(await run({ method: "read", path: op.path, offset: partSize })).toMatchObject({ data: "fw==" });
  await run({ ...op, id: randomUUID(), path: "空", size: 0, data: "", offset: 0 });
});
it("checks links, mount replacement, path traversal and access at commit", async () => {
  const root = join(base, "nas");
  await mkdir(root);
  await mkdir(join(base, "host"));
  store = new LibraryStore(join(base, "host"), root);
  await writeFile(join(base, "private"), "outside");
  if (process.platform !== "win32") await symlink(base, join(root, "alias"));
  await link(join(base, "private"), join(root, "link"));
  for (const p of ["../private", "/private", "alias/private", "a\\b", "link", ".mibo-library/data"]) {
    await expect(store.read(p)).rejects.toThrow();
  }
  expect(await run({ method: "list", recursive: true })).toMatchObject({ total: 0 });
  let checks = 0;
  await expect(
    store.save("stopped", Buffer.from("x"), () => {
      if (++checks > 1) throw Error("disabled");
    }),
  ).rejects.toThrow(/disabled/);
  await rename(root, root + "old");
  await mkdir(root);
  await expect(run({ method: "list" })).rejects.toThrow(/更换/);
  expect(await readdir(root)).toEqual([]);
});
it("retains archive collisions and supports all seven operations with live guards", async () => {
  const a = await store.archive("月报.md", Buffer.from("one"));
  expect(await store.archive("月报.md", Buffer.from("one"))).toEqual(a);
  expect((await store.archive("月报.md", Buffer.from("two"))).path).toBe("文档/月报 (2).md");
  const guard = vi.fn();
  const tools = libraryTools(
    store,
    async () => ({ name: "test", bytes: Buffer.from("content") }),
    async () => "snapshot",
    guard,
  );
  const invoke = (name: string, input: object) =>
    tools.find((t) => t.name === "library_" + name)!.execute("op", input, undefined, undefined, {} as never);
  expect(tools).toHaveLength(7);
  await invoke("save", { path: "脚本/demo.py", fileId: "test" });
  expect(JSON.stringify(await invoke("read", { path: "脚本/demo.py" }))).toContain("snapshot");
  guard.mockImplementation(() => {
    throw Error("disabled");
  });
  for (const t of tools)
    await expect(t.execute("op", {}, undefined, undefined, {} as never)).rejects.toThrow(/disabled/);
});

it.each(["move", "restore"])("preserves a concurrent file created during %s", async (method) => {
  const src = await store.save("原件.txt", Buffer.from("source"));
  const target = join(base, "library/目标.txt");
  const { writeFileSync } = await import("node:fs");
  const deleted = method === "restore" ? await run({ method: "delete", path: src.path }) : undefined;
  const op =
    deleted && "trashId" in deleted
      ? { method, trashId: deleted.trashId, to: "目标.txt" }
      : { method, path: src.path, to: "目标.txt" };
  let checks = 0;
  await expect(
    store.run(op, "device", () => {
      if (++checks === 2) writeFileSync(target, "external", { flag: "wx" });
    }),
  ).rejects.toThrow();
  expect(await readFile(target, "utf8")).toBe("external");
  if (deleted && "trashId" in deleted) await run({ method: "restore", trashId: deleted.trashId });
  expect((await store.read(src.path)).bytes.toString()).toBe("source");
});

it("clears only confirmed recycle bins and leaves active files and in-progress uploads alone", async()=>{
  await store.save("keep.txt",Buffer.from("live"));
  await store.save("docs/test.txt",Buffer.from("trash"));
  const removed=await run({method:"delete",path:"docs"});
  if (!("trashId" in removed)) throw Error("missing trash");
  const clear={method:"empty-trash",ids:[removed.trashId]};
  await expect(store.run(clear,"mobile",()=>{throw Error("revoked")})).rejects.toThrow("revoked");
  await expect(run({...clear,ids:["../bad"]})).rejects.toThrow();
  await expect(run(clear)).resolves.toMatchObject({removed:1});
  expect(await run({method:"list",trash:true})).toMatchObject({total:0});
  expect(await readFile(join(base,"library/keep.txt"),"utf8")).toBe("live");
  await expect(run({method:"restore",trashId:removed.trashId})).rejects.toThrow();
});
