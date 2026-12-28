import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ModeChoice } from "../../../shared/mibo-plugins";
import type { PackageDirectory, PackageEntry, PackageRef } from "../../../shared/mibo-package";
import {
  digest,
  localized,
  type Artifact,
  type Manifest,
  type Project,
  type SkillEntry,
  type Operation,
} from "./schema";

export type Preferences = { mode?: ModeChoice; enabled?: boolean; epoch?: number };
export interface Installation extends PackageRef {
  activeSince?: number;
  builtin: boolean;
  enabled: boolean;
  version: string;
  generation: number;
  mode?: ModeChoice;
  rules: Record<string, Preferences>;
  dataFormat?: string;
  manifest: Manifest;
  skills: SkillEntry[];
  assets: Record<string, string>;
}
type Row = Record<string, unknown>;

// Some edits also change a setting in the current conversation's index.
// The caller supplies only a trusted, initialized database and a synchronous
// write. No listener can observe one edit without the other.
interface RelatedWrite {
  file: string;
  write(db: DatabaseSync): void;
}
function unpack(row: Row | undefined) {
  return row ? (JSON.parse(String(row.meta)) as Installation) : undefined;
}
const brief = (a: Artifact): Manifest => ({
  ...a.manifest,
  tests: [],
  operations: a.manifest.operations.map((op) =>
    !op.cli ? op : { ...op, cli: { command: op.cli.command, parameters: op.cli.parameters } },
  ),
});
function summary(id: string, version: string, seq: number) {
  return { id, version, revision: seq };
}
export function operationMode(install: Installation, op: Operation, global: Exclude<ModeChoice, "inherit">) {
  const group = install.mode ?? install.manifest.defaultMode ?? "deferred";
  const single = op.tool && (install.rules[op.tool.name]?.mode ?? op.tool.mode);
  return single && single !== "inherit" ? single : group === "inherit" ? global : group;
}
export function enabledOp(install: Installation, op: Operation) {
  return install.enabled && (!op.tool || install.rules[op.tool.name]?.enabled !== false);
}
export function projection(install: Installation): PackageEntry {
  const { id, installId, builtin, digest, revision, manifest: m, version, enabled } = install;
  const placements = m.placements.filter((p): p is typeof p & {slot:PackageEntry["placements"][number]["slot"]}=>p.slot.startsWith("mibo.")).map((p) => {
    const cmd = m.commands.find((c) => c.id === p.command)!;
    const v = m.views.find((v) => v.id === cmd.openView);
    return {
      slot: p.slot,
      command: p.command,
      icon: p.icon,
      title: localized(p.title ?? cmd.title ?? m.title),
      ...(v ? { view: { id: v.id, digest: install.assets[v.id], dialog: v.dialog, offline: v.offline } } : {}),
    };
  });
  return {
    id,
    installId,
    digest,
    revision,
    activeSince: install.activeSince ?? revision,
    version,
    builtin,
    enabled,
    title: localized(m.title),
    placements,
  };
}
export class PackageStore {
  readonly folder: string;
  private file: string;
  private db?: DatabaseSync;
  private cache?: Installation[];
  private listeners = new Set<(id: string) => void>();
  private pending = new Map<string, Promise<unknown>>();
  // Host factories know their exported names only at registration time. Keep
  // that information for this host lifetime, including a temporarily disabled module.
  private readonly hostTools = new Set<string>();
  reserveTools(names: Iterable<string>) {
    for (const name of names) if (name.startsWith("ext_")) this.hostTools.add(name);
  }
  hostOwns(name: string) {
    return this.hostTools.has(name);
  }
  private closed = false;
  constructor(
    base: string,
    private reserved: ReadonlySet<string> = new Set(),
  ) {
    this.folder = join(base, "plugins");
    this.file = join(this.folder, "catalog.sqlite");
  }
  private open() {
    if (this.closed) throw Error("插件库已关闭。");
    if (this.db) return this.db;
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const prior = lstatSync(this.file, { throwIfNoEntry: false });
    if (!lstatSync(this.folder).isDirectory() || (prior && (!prior.isFile() || prior.nlink !== 1)))
      throw Error("插件目录或索引已变化。");
    const db = new DatabaseSync(this.file);
    try {
      db.exec(`PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS active(id TEXT PRIMARY KEY,meta TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS releases(install TEXT, revision INTEGER, version TEXT, digest TEXT,PRIMARY KEY(install,revision));
 CREATE TABLE IF NOT EXISTS builds(digest TEXT PRIMARY KEY, content TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY,revision INTEGER,source TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,signature TEXT,result TEXT,failure TEXT);
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,plugin TEXT,at INTEGER,kind TEXT,detail TEXT);
 CREATE TABLE IF NOT EXISTS counters(id INTEGER PRIMARY KEY,revision INTEGER);
 INSERT OR IGNORE INTO counters VALUES(1,0);`);
      if (
        !db
          .prepare("PRAGMA table_info(operations)")
          .all()
          .some((col) => col.name === "failure")
      )
        db.exec("ALTER TABLE operations ADD COLUMN failure TEXT");
    } catch (e) {
      db.close();
      throw e;
    }
    this.db = db;
    return db;
  }
  close() {
    this.closed = true;
    this.db?.close();
    this.db = undefined;
    this.cache = undefined;
    this.listeners.clear();
  }
  subscribe(fn: (id: string) => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  private transaction<T>(fn: (db: DatabaseSync) => T, related?: RelatedWrite) {
    const db = this.open();
    if (related) db.prepare("ATTACH DATABASE ? AS related").run(related.file);
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn(db);
        related?.write(db);
        db.exec("COMMIT");
        return result;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    } finally {
      if (related) db.exec("DETACH DATABASE related");
    }
  }
  record(plugin: string, kind: string, detail: string) {
    this.open()
      .prepare("INSERT INTO events(plugin,at,kind,detail) VALUES(?,?,?,?)")
      .run(plugin, Date.now(), kind, detail);
  }
  logs(id: string, limit?: number, offset = 0) {
    const db = this.open();
    const n = Number(db.prepare("SELECT count(*) n FROM events WHERE plugin=?").get(id)?.n);
    const items = db
      .prepare("SELECT seq,at,kind,detail FROM events WHERE plugin=? ORDER BY seq DESC LIMIT ? OFFSET ?")
      .all(id, limit ?? -1, offset);
    return { items, total: n, next: offset + items.length < n ? offset + items.length : undefined };
  }
  all() {
    if (this.cache) return this.cache;
    if (!this.db && !existsSync(this.file)) return [];
    return (this.cache = this.open()
      .prepare("SELECT meta FROM active ORDER BY id")
      .all()
      .map((r) => unpack(r)!));
  }
  revision() {
    return !this.db && !existsSync(this.file)
      ? 0
      : Number(this.open().prepare("SELECT revision FROM counters WHERE id=1").get()?.revision);
  }
  directory(): PackageDirectory {
    return {
      protocol: 1,
      revision: this.revision(),
      items: this.all()
        .map(projection)
        .filter((e) => e.builtin || e.placements.length > 0),
    };
  }
  get(id: string) {
    return this.all().find((v) => v.id === id);
  }
  require(ref: PackageRef, enabled = true) {
    const item = this.get(ref.id);
    if (
      !item ||
      item.installId !== ref.installId ||
      item.digest !== ref.digest ||
      ref.revision < (item.activeSince ?? item.revision) ||
      ref.revision > item.revision
    )
      throw Error("插件已更新、卸载或重装，请重新打开。");
    if (enabled && !item.enabled) throw Error("插件已停用。");
    return item;
  }
  versions(id: string) {
    const item = this.get(id);
    return item
      ? this.open()
          .prepare("SELECT revision, version, digest FROM releases WHERE install=? ORDER BY revision DESC")
          .all(item.installId)
          .map((r) => ({ ...summary(id, String(r.version), Number(r.revision)), digest: String(r.digest) }))
      : [];
  }
  draft(id: string) {
    const row = this.open().prepare("SELECT revision,source FROM drafts WHERE id=?").get(id);
    if (!row) throw Error("找不到插件草稿。");
    return { revision: Number(row.revision), project: JSON.parse(String(row.source)) as Project };
  }
  writeDraft(value: Project, revision: number) {
    const id = value.manifest.id;
    return this.transaction((db) => {
      const prior = db.prepare("SELECT revision FROM drafts WHERE id=?").get(id);
      if ((prior?.revision ?? 0) !== revision) throw Error("草稿已更新，当前修订 " + (prior?.revision ?? 0));
      db.prepare("INSERT OR REPLACE INTO drafts VALUES(?,?,?)").run(id, revision + 1, JSON.stringify(value));
      return { id, revision: revision + 1, files: Object.keys(value.files) };
    });
  }
  stage(artifact: Artifact) {
    const json = JSON.stringify(artifact),
      hash = digest(json);
    this.open().prepare("INSERT OR IGNORE INTO builds VALUES(?,?)").run(hash, json);
    return hash;
  }
  artifact(hash: string): Artifact {
    const row = this.open().prepare("SELECT content FROM builds WHERE digest=?").get(hash);
    if (!row || digest(String(row.content)) !== hash) throw Error("插件包不存在或摘要不符。");
    return JSON.parse(String(row.content));
  }
  private switch(
    id: string,
    expected: number,
    make: (old: Installation | undefined, db: DatabaseSync, seq: number) => Installation | undefined,
    related?: RelatedWrite,
  ) {
    const result = this.transaction((db) => {
      const old = unpack(db.prepare("SELECT meta FROM active WHERE id=?").get(id));
      if ((old?.revision ?? 0) !== expected) throw Error("插件修订已变化，当前修订 " + (old?.revision ?? 0));
      const seq = Number(
        db.prepare("UPDATE counters SET revision=revision+1 WHERE id=1 RETURNING revision").get()?.revision,
      );
      const value = make(old, db, seq);
      if (value) db.prepare("INSERT OR REPLACE INTO active VALUES(?,?)").run(id, JSON.stringify(value));
      else db.prepare("DELETE FROM active WHERE id=?").run(id);
      this.record(
        id,
        value ? "activate" : "remove",
        JSON.stringify({ revision: seq, version: value?.version, enabled: value?.enabled }),
      );
      return value;
    }, related);
    this.cache = undefined;
    for (const listener of this.listeners)
      try {
        listener(id);
      } catch (e) {
        console.warn("[MiBo] plugin reload", id, String(e));
      }
    return result;
  }
  install(hash: string, revision: number, enabled?: boolean, builtin = false) {
    const a = this.artifact(hash),
      m = a.manifest,
      id = m.id;
    if (this.reserved.has(id)) throw Error("扩展 ID 冲突：" + id);
    return this.switch(id, revision, (old, db, seq) => {
      if (old && old.builtin !== builtin) throw Error("不能替换不同来源的插件。");
      const format = old?.dataFormat;
      if (format && format !== m.dataFormat && !m.readsDataFormats?.includes(format))
        throw Error("目标版本未声明兼容当前插件数据格式 " + format + "，已保留原版本。");
      const names = new Set(m.operations.flatMap((o) => (o.tool ? [o.tool.name] : [])));
      for (const other of this.all()) {
        if (other.id === id) continue;
        for (const o of other.manifest.operations)
          if (o.tool && names.has(o.tool.name)) throw Error("工具名称冲突：" + o.tool.name + " / " + other.id);
      }
      for (const name of names)
        if (this.hostOwns(name) || this.reserved.has(name)) throw Error("工具名称冲突：" + name);
      const installId = old?.installId ?? randomUUID();
      db.prepare("INSERT INTO releases VALUES(?,?,?,?)").run(installId, seq, m.version, hash);
      const meta = brief(a);
      // Do not invalidate already discovered tools for a pure UI change.
      const generation =
        old &&
        isDeepStrictEqual(meta.operations, old.manifest.operations) &&
        meta.defaultMode === old.manifest.defaultMode &&
        old.enabled === (enabled ?? old.enabled)
          ? old.generation
          : seq;
      return {
        id,
        version: m.version,
        installId,
        revision: seq,
        activeSince: seq,
        generation,
        dataFormat: m.dataFormat ?? format,
        mode: old?.mode,
        enabled: enabled ?? old?.enabled ?? m.defaultEnabled,
        builtin,
        digest: hash,
        manifest: meta,
        assets: Object.fromEntries(Object.entries(a.pages).map(([key, v]) => [key, digest(v)])),
        skills: a.skills,
        rules: old?.rules ?? {},
      };
    })!;
  }
  edit(
    id: string,
    revision: number,
    change: { name?: string; mode?: ModeChoice; enabled?: boolean },
    related?: RelatedWrite,
  ) {
    if (change.enabled === undefined && change.mode === undefined) throw Error("没有要更改的设置。");
    const prior = this.get(id);
    if (prior && prior.revision === revision && !change.name && !change.mode && change.enabled === prior.enabled)
      return prior;
    return this.switch(
      id,
      revision,
      (old, _db, seq) => {
        if (!old) throw Error("插件不存在。");
        if (old.builtin && (change.name !== undefined || change.mode)) throw Error("内置工具只读。");
        const next = { ...old, activeSince: old.activeSince ?? old.revision, revision: seq };
        if (change.name) {
          if (!old.manifest.operations.some((o) => o.tool?.name === change.name)) throw Error("无效工具。");
          next.rules[change.name] = {
            ...old.rules[change.name],
            ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
            ...(change.mode ? { mode: change.mode } : {}),
            epoch: seq,
          };
        } else {
          if (change.mode) next.mode = change.mode;
          if (change.enabled !== undefined && change.enabled !== old.enabled) {
            next.enabled = change.enabled;
            next.activeSince = seq;
          }
          next.generation = seq;
        }
        return next;
      },
      related,
    )!;
  }
  rollback(id: string, revision: number, target: number) {
    const old = this.get(id);
    if (!old || old.builtin) throw Error("插件不可回退。");
    const hash = this.versions(id).find((v) => v.revision === target)?.digest;
    if (!hash) throw Error("没有这个版本。");
    return this.install(hash, revision);
  }
  remove(id: string, revision: number, builtin = false) {
    this.switch(id, revision, (old, db) => {
      if (!old || old.builtin !== builtin) throw Error("不能移除此插件。");
      // Remove installed code, but never discard an independently authored draft
      // or the user's data directory. Reinstalling creates a new identity.
      const hashes = db.prepare("SELECT DISTINCT digest FROM releases WHERE install=?").all(old.installId);
      db.prepare("DELETE FROM releases WHERE install=?").run(old.installId);
      for (const { digest: hash } of hashes)
        db.prepare("DELETE FROM builds WHERE digest=? AND NOT EXISTS (SELECT 1 FROM releases WHERE digest=?)").run(
          hash,
          hash,
        );
      return undefined;
    });
    return { id, removed: true };
  }
  forgetReceipts(owner: readonly [string,string]) {
    const prefix = JSON.stringify(owner).slice(0,-1) + ",";
    this.open().prepare("DELETE FROM operations WHERE instr(id,?)=1").run(prefix);
  }
  async once<T>(id: string, request: unknown, run: () => Promise<T>) {
    const signature = digest(JSON.stringify(request)),
      db = this.open();
    const prior = db.prepare("SELECT * FROM operations WHERE id=?").get(id);
    if (prior) {
      if (prior.signature !== signature) throw Error("操作 ID 已用于不同参数。");
      if (prior.result === null) {
        const running = this.pending.get(id);
        if (running) return (await running) as T;
        throw Error("上一次执行结果未确认，请先核对。");
      }
      if (prior.failure) throw Error(String(prior.failure));
      return JSON.parse(String(prior.result)) as T;
    }
    db.prepare("INSERT INTO operations(id,signature) VALUES(?,?)").run(id, signature);
    const execution = Promise.resolve()
      .then(run)
      .then(
        (value) => {
          if (this.closed) throw Error("主机已关闭，请先核对执行结果。");
          db.prepare("UPDATE operations SET result=? WHERE id=?").run(JSON.stringify(value ?? null), id);
          return value;
        },
        (reason) => {
          if (!this.closed)
            db.prepare("UPDATE operations SET result='null',failure=? WHERE id=?").run(
              reason instanceof Error ? reason.message : String(reason),
              id,
            );
          throw reason;
        },
      );
    this.pending.set(id, execution);
    try {
      return await execution;
    } finally {
      this.pending.delete(id);
    }
  }
}
