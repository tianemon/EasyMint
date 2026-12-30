import { constants, type Stats } from "node:fs";
import {
  mkdir,
  lstat,
  readdir,
  open,
  readFile,
  realpath,
  rename,
  unlink,
  rmdir,
  rm,
  writeFile,
  link,
  copyFile,
} from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { category, categories, type Item } from "./model";
import { partSize } from "../../shared/paper/model";

const text = z.string(),
  version = text.optional(),
  natural = z.int().nonnegative();
const target = { path: text.min(1), version };
const filters = {
  path: text.optional(),
  query: text.optional(),
  kind: z.enum(categories).optional(),
  ext: text.optional(),
  from: natural.optional(),
  until: natural.optional(),
  minSize: natural.optional(),
  maxSize: natural.optional(),
  sort: z.enum(["name", "size", "modified"]).optional(),
  ascending: z.boolean().optional(),
  offset: natural.optional(),
  limit: z.int().positive().optional(),
};
const command = z.discriminatedUnion("method", [
  z.strictObject({
    method: z.literal("list"),
    ...filters,
    recursive: z.boolean().optional(),
    trash: z.boolean().optional(),
  }),
  z.strictObject({ method: z.literal("mkdir"), path: text.min(1) }),
  z.strictObject({ method: z.literal("move"), ...target, to: text.min(1) }),
  z.strictObject({ method: z.literal("delete"), ...target }),
  z.strictObject({ method: z.literal("empty-trash"), ids: z.array(z.uuid()).min(1) }),
  z.strictObject({ method: z.literal("restore"), trashId: z.uuid(), to: text.optional() }),
  z.strictObject({ method: z.literal("read"), ...target, offset: natural }),
  z.strictObject({
    method: z.literal("upload"),
    path: text.min(1),
    id: z.uuid(),
    size: natural,
    offset: natural,
    data: text.max((4 * partSize) / 3).base64(),
  }),
]);
function parts(raw: string) {
  const list = raw.split("/");
  if (
    list.some(
      (p) =>
        !p ||
        p.startsWith(".") ||
        /[\\:\u0000-\u001f<>|?*"]|[. ]$/u.test(p) ||
        /^(con|aux|nul|prn|com[1-9]|lpt[1-9])(\.|$)/i.test(p),
    )
  )
    throw Error("资料库仅接受普通相对路径，不允许隐藏文件或跨目录访问。");
  return list;
}
async function stat(file: string) {
  try {
    return await lstat(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
function valid(s: Stats) {
  return s.isDirectory() || (s.isFile() && s.nlink === 1);
}
function item(p: string, s: Stats): Item {
  const name = path.posix.basename(p);
  return {
    name,
    path: p,
    kind: s.isDirectory() ? "folder" : category(name),
    size: s.isDirectory() ? 0 : s.size,
    modified: s.mtimeMs,
    version: [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(":"),
  };
}
const normalize = (v: string) => v.normalize("NFKC").toLowerCase();
const noop = () => {};
// rename() may replace an entry created by Finder or a NAS client after the last stat.
// Create each destination exclusively. Roll back only entries we created, never a competing writer's file.
async function relocate(source: string, destination: string, guard: () => void, expected?: string) {
  const created: { src: string; dst: string; before: Stats; after: Stats }[] = [];
  const same = (a: Stats, b: Stats | undefined) => !!b && a.dev === b.dev && a.ino === b.ino;
  async function stage(src: string, dst: string) {
    const before = await lstat(src);
    if (before.isDirectory() && created.some((row) => same(row.after, before))) throw Error("不能移入自己的子目录");
    if (!valid(before) || (src === source && expected && item(src, before).version !== expected))
      throw Error("文件已变化，请刷新后操作。");
    guard();
    if (before.isDirectory()) {
      await mkdir(dst, { mode: before.mode & 0o777 });
      created.push({ src, dst, before, after: await lstat(dst) });
      for (const child of await readdir(src)) await stage(path.join(src, child), path.join(dst, child));
      return;
    }
    try {
      await link(src, dst);
    } catch (error) {
      if (!linkUnsupported(error)) throw error;
      await copyFile(src, dst, constants.COPYFILE_EXCL);
    }
    const after = await lstat(dst);
    created.push({ src, dst, before, after });
    if (!after.isFile() || after.size !== before.size) throw Error("文件已变化，请刷新后操作。");
  }
  async function remove(which: "src" | "dst") {
    for (let i = created.length - 1; i >= 0; i--) {
      const row = created[i],
        file = row[which];
      const original = which === "src" ? row.before : row.after;
      const now = await stat(file);
      if (!same(original, now)) continue;
      if (original.isDirectory()) await rmdir(file);
      else if (which === "dst" || same(row.before, row.after) || now?.mtimeMs === original.mtimeMs) await unlink(file);
      else throw Error("源文件已修改，已保留两份。");
    }
  }
  try {
    await stage(source, destination);
    guard();
    for (const row of created) {
      if (!same(row.before, await stat(row.src)) || !same(row.after, await stat(row.dst)))
        throw Error("文件已变化，请刷新后操作。");
    }
    guard();
  } catch (e) {
    await remove("dst").catch(noop);
    throw e;
  }
  await remove("src");
}
function linkUnsupported(e: unknown) {
  return ["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes((e as NodeJS.ErrnoException).code ?? "");
}
export class LibraryStore {
  private chain: Promise<unknown> = Promise.resolve();
  private identity?: string;
  private lastCleanup = 0;
  onChange?: () => void;
  private readonly custom: string | undefined;
  constructor(
    private base: string,
    custom = process.env.EASYMINT_MIBO_LIBRARY_ROOT,
  ) {
    this.custom = custom?.trim() || undefined;
  }
  private serial<T>(fn: () => Promise<T>) {
    const job = this.chain.then(fn);
    this.chain = job.then(noop, noop);
    return job;
  }
  private async root() {
    const root = this.custom ?? path.join(this.base, "library");
    if (!path.isAbsolute(root) || path.parse(root).root === root) throw Error("请指定独立的资料库绝对目录。");
    if (!this.custom && !this.identity) await mkdir(root, { recursive: true, mode: 0o700 });
    const s = await stat(root);
    if (!s?.isDirectory()) throw Error("资料库目录不可用，请检查主机路径或挂载状态。");
    const identity = s.dev + ":" + s.ino;
    if (this.identity && this.identity !== identity) throw Error("资料库目录已更换，请核对主机挂载。");
    const resolved = await realpath(root);
    if (this.custom) {
      const base = await realpath(this.base);
      if (
        resolved === path.parse(resolved).root ||
        resolved === base ||
        base.startsWith(resolved + path.sep) ||
        (resolved.startsWith(base + path.sep) && resolved !== path.join(base, "library"))
      )
        throw Error("资料库不能包含主机数据目录。");
    }
    this.identity = identity;
    return resolved;
  }
  private async dir(root: string, p: string, create = false) {
    let file = root;
    for (const segment of p ? parts(p) : []) {
      file = path.join(file, segment);
      if (create && !(await stat(file))) await mkdir(file, { mode: 0o700 });
      if (!(await stat(file))?.isDirectory()) throw Error("目录不存在或含有链接：" + p);
    }
    return file;
  }
  private async target(root: string, p: string, create = false) {
    const segments = parts(p),
      name = segments.pop()!;
    return path.join(await this.dir(root, segments.join("/"), create), name);
  }
  private async get(root: string, p: string, expected?: string) {
    const file = await this.target(root, p),
      s = await stat(file);
    if (!s || !valid(s)) throw Error("文件不存在或不是普通文件。");
    const info = item(p, s);
    if (expected && info.version !== expected) throw Error("文件已修改，请刷新后操作。");
    return { file, info };
  }
  private async internal(root: string) {
    const folder = path.join(root, ".mibo-library");
    if (!(await stat(folder))) await mkdir(folder, { mode: 0o700 });
    if (!(await lstat(folder)).isDirectory()) throw Error("资料库内部目录异常");
    if (Date.now() - this.lastCleanup > 3600000) {
      this.lastCleanup = Date.now();
      for (const key of await readdir(folder)) {
        if (!/^(?:[a-f0-9]{64}|[a-f0-9-]{36})[.]part$/.test(key)) continue;
        const file = path.join(folder, key),
          part = await stat(file);
        if (part?.isFile() && Date.now() - part.mtimeMs > 86400000) await unlink(file).catch(noop);
      }
    }
    return folder;
  }
  private async readPart(root: string, p: string, offset: number, expected?: string, whole = false) {
    const { file, info } = await this.get(root, p, expected);
    if (info.kind === "folder" || offset > info.size) throw Error("请选择有效文件和偏移量");
    const h = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const check = async () => {
        const s = await h.stat();
        if (!valid(s) || item(p, s).version !== info.version) throw Error("文件已变化，请重试。");
      };
      await check();
      const bytes = Buffer.alloc(whole ? info.size : Math.min(partSize, info.size - offset));
      for (let at = 0; at < bytes.length; ) {
        const { bytesRead } = await h.read(bytes, at, bytes.length - at, offset + at);
        if (!bytesRead) throw Error("文件读取中断");
        at += bytesRead;
      }
      await check();
      return { info, bytes };
    } finally {
      await h.close();
    }
  }
  read(p: string, expected?: string) {
    return this.serial(async () => this.readPart(await this.root(), p, 0, expected, true));
  }
  private async publish(root: string, p: string, tmp: string, guard: () => void) {
    const file = await this.target(root, p, true);
    if (await stat(file)) throw Error("已有同名文件或文件夹：" + p);
    guard();
    await relocate(tmp, file, guard);
    return (await this.get(root, p)).info;
  }
  archive(name: string, bytes: Uint8Array, guard = noop) {
    return this.archiveOutput(async () => ({ name, bytes }), guard);
  }
  async archiveOutput(load: () => Promise<{ name: string; bytes: Uint8Array }>, guard: () => void) {
    const result = await this.serial(async () => {
      guard();
      const { name, bytes } = await load();
      if (parts(name).length !== 1) throw Error("无效的归档名称");
      const kind = category(name);
      const folder = /^收支(明细|汇总)_/.test(name)
        ? "报表"
        : {
            image: "图片",
            document: "文档",
            code: "脚本",
            video: "视频",
            audio: "音频",
            archive: "压缩包",
            other: "其他",
            folder: "其他",
          }[kind];
      return this.write(folder + "/" + name, bytes, guard, true);
    });
    this.onChange?.();
    return result;
  }
  async save(p: string, bytes: Uint8Array, guard = noop) {
    const result = await this.serial(() => this.write(p, bytes, guard, false));
    this.onChange?.();
    return result;
  }
  private async write(p: string, bytes: Uint8Array, guard: () => void, archive: boolean) {
    guard();
    const root = await this.root();
    parts(p);
    if (archive) {
      const parsed = path.posix.parse(p);
      for (let i = 1; await stat(await this.target(root, p, true)); i++) {
        const old = await this.get(root, p);
        if (
          old.info.kind !== "folder" &&
          old.info.size === bytes.length &&
          (await this.readPart(root, p, 0, old.info.version, true)).bytes.equals(bytes)
        )
          return old.info;
        p = path.posix.join(parsed.dir, parsed.name + " (" + (i + 1) + ")" + parsed.ext);
      }
    }
    const tmp = path.join(await this.internal(root), randomUUID() + ".part");
    try {
      await writeFile(tmp, bytes, { flag: "wx", mode: 0o600 });
      return await this.publish(root, p, tmp, guard);
    } finally {
      await unlink(tmp).catch(noop);
    }
  }
  async run(raw: unknown, device: string, guard = noop) {
    const q = command.parse(raw);
    const result = await this.serial(async () => {
      guard();
      const root = await this.root();
      if (q.method === "list") {
        const entries: Item[] = [];
        const needle = normalize(q.query ?? "");
        const add = (row: Item) => {
          if (
            !normalize(row.name).includes(needle) ||
            (q.kind && q.kind !== row.kind) ||
            (q.ext && normalize(path.extname(row.name).slice(1)) !== normalize(q.ext.replace(/^\./, ""))) ||
            (q.from !== undefined && row.modified < q.from) ||
            (q.until !== undefined && row.modified >= q.until) ||
            (q.minSize !== undefined && row.size < q.minSize) ||
            (q.maxSize !== undefined && row.size > q.maxSize)
          )
            return;
          entries.push(row);
        };
        if (q.trash) {
          const dir = await this.internal(root);
          for (const id of await readdir(dir)) {
            if (!z.uuid().safeParse(id).success) continue;
            const bucket = path.join(dir, id);
            if (!(await stat(bucket))?.isDirectory()) continue;
            const data = await stat(path.join(bucket, "data"));
            if (data && valid(data)) add({ ...item(await this.original(bucket), data), trashId: id });
          }
        } else {
          const queue = [q.path ?? ""];
          while (queue.length) {
            guard();
            const p = queue.pop()!,
              folder = await this.dir(root, p);
            for (const name of await readdir(folder)) {
              try {
                parts(name);
              } catch {
                continue;
              }
              const child = p ? p + "/" + name : name;
              const s = await stat(path.join(folder, name));
              if (!s || !valid(s)) continue;
              add(item(child, s));
              if (q.recursive && s.isDirectory()) queue.push(child);
            }
          }
        }
        const sort = q.sort ?? "name",
          factor = (q.ascending ?? sort === "name") ? 1 : -1;
        const collator = new Intl.Collator("zh", { numeric: true });
        entries.sort(
          (a, b) =>
            Number(b.kind === "folder") - Number(a.kind === "folder") ||
            factor * (sort === "name" ? collator.compare(a.name, b.name) : a[sort] - b[sort]) ||
            a.path.localeCompare(b.path),
        );
        const start = q.offset ?? 0,
          rows = entries.slice(start, q.limit === undefined ? undefined : start + q.limit);
        guard();
        return {
          rows,
          total: entries.length,
          next: start + rows.length < entries.length ? start + rows.length : undefined,
        };
      }
      if (q.method === "read") {
        const { info, bytes } = await this.readPart(root, q.path, q.offset, q.version);
        guard();
        return { info, data: bytes.toString("base64") };
      }
      if (q.method === "upload") {
        parts(q.path);
        if (!q.offset && (await stat(await this.target(root, q.path, true)))) throw Error("文件已存在：" + q.path);
        const tmp = path.join(
          await this.internal(root),
          createHash("sha256")
            .update(JSON.stringify([device, q.id, q.path, q.size]))
            .digest("hex") + ".part",
        );
        const bytes = Buffer.from(q.data, "base64");
        if (q.offset > q.size || bytes.length !== Math.min(partSize, q.size - q.offset))
          throw Error("上传分片长度不匹配");
        const handle = await open(
          tmp,
          constants.O_WRONLY |
            constants.O_APPEND |
            (constants.O_NOFOLLOW ?? 0) |
            (q.offset ? 0 : constants.O_CREAT | constants.O_EXCL),
          0o600,
        );
        try {
          const s = await handle.stat();
          if (!s.isFile() || s.nlink !== 1 || s.size !== q.offset) throw Error("上传偏移量不匹配");
          guard();
          await handle.writeFile(bytes);
          if (q.offset + bytes.length === q.size) await handle.sync();
        } finally {
          await handle.close();
        }
        if (q.offset + bytes.length < q.size) return { received: q.offset + bytes.length };
        try {
          return await this.publish(root, q.path, tmp, guard);
        } finally {
          await unlink(tmp).catch(noop);
        }
      }
      if (q.method === "mkdir") {
        const dest = await this.target(root, q.path, true);
        guard();
        await mkdir(dest, { mode: 0o700 });
        return (await this.get(root, q.path)).info;
      }
      if (q.method === "empty-trash") {
        const parent = await this.internal(root);
        const buckets = [];
        for (const id of new Set(q.ids)) {
          const dir = path.join(parent, id);
          if (!(await stat(dir))?.isDirectory()) throw Error("回收记录已变化，请刷新。");
          await this.original(dir);
          const data = path.join(dir, "data");
          if (!valid(await lstat(data))) throw Error("回收记录异常");
          buckets.push({ dir, data });
        }
        for (const { dir, data } of buckets) {
          guard();
          await rm(data, { recursive:true });
          await unlink(path.join(dir, "path"));
          await rmdir(dir);
        }
        return { removed: buckets.length };
      }
      if (q.method === "restore") {
        const dir = path.join(await this.internal(root), q.trashId);
        if (!(await stat(dir))?.isDirectory()) throw Error("回收记录不存在");
        const p = q.to ?? (await this.original(dir)),
          target = await this.target(root, p, true);
        if (await stat(target)) throw Error("目标已存在");
        const data = path.join(dir, "data");
        if (!valid(await lstat(data))) throw Error("回收记录异常");
        guard();
        await relocate(data, target, guard);
        await unlink(path.join(dir, "path"));
        await rmdir(dir);
        return (await this.get(root, p)).info;
      }
      const { file, info } = await this.get(root, q.path, q.version);
      if (q.method === "move") {
        if (q.to.startsWith(q.path + "/")) throw Error("不能移入自己的子目录");
        const dest = await this.target(root, q.to);
        if (await stat(dest)) throw Error("目标已存在");
        guard();
        await relocate(file, dest, guard, info.version);
        return (await this.get(root, q.to)).info;
      }
      const trashId = randomUUID(),
        bucket = path.join(await this.internal(root), trashId);
      await mkdir(bucket, { mode: 0o700 });
      await writeFile(path.join(bucket, "path"), q.path, { flag: "wx", mode: 0o600 });
      guard();
      await rename(file, path.join(bucket, "data"));
      return { ...info, trashId };
    });
    if (q.method !== "list" && q.method !== "read" && !("received" in result)) this.onChange?.();
    return result;
  }
  private async original(bucket: string) {
    const file = path.join(bucket, "path");
    const s = await lstat(file);
    if (!s.isFile() || s.nlink !== 1) throw Error("回收记录异常");
    const original = await readFile(file, "utf8");
    parts(original);
    return original;
  }
}
