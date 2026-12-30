import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { lstatSync, mkdirSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { PackageRef } from "../../../shared/mibo-package";
import type { CardItem, CardNode, ProjectCard } from "../../../shared/project-plugins";
import { packageRef } from "../../../shared/mibo-package";
import { enabledOp } from "../mibo-packages/store";
import type { PackageRuntime, PackageAuthority } from "../mibo-packages/runtime";
import { digest } from "../mibo-packages/schema";
import {
  basicContract,
  examples,
  changesExample,
  componentId,
  items,
  primitive,
  renderTree,
  type Resolved,
} from "./components";

const lookup = z.strictObject({
  target: z.literal("desktop").optional(),
  query: z.string().optional(),
  ids: z.array(z.string()).optional(),
  plugin: z.string().optional(),
  surface: z.literal("chat").optional(),
  detail: z.enum(["summary", "contract", "example"]).default("summary"),
  limit: z.int().positive().optional(),
  cursor: z.int().nonnegative().default(0),
});
const render = z.strictObject({
  opId: z.string().min(1).optional(),
  target: z.literal("desktop").optional(),
  uiId: z.uuid().optional(),
  expectedRevision: z.int().positive().optional(),
  root: z.record(z.string(), z.unknown()),
  fallback: z.string().trim().min(1),
});
const key = z.strictObject({ uiId: z.uuid(), revision: z.int().positive() });
const selection = z.record(z.string(), z.union([z.string(), z.array(z.string())]));
export const cardRequest = z.discriminatedUnion("action", [
  key.extend({ action: z.literal("card") }),
  key.extend({ action: z.literal("select"), version: z.int().nonnegative(), values: selection }),
  key.extend({ action: z.literal("act"), version: z.int().nonnegative(), button: z.string() }),
  key.extend({ action: z.literal("pin"), title: z.string().trim().min(1).nullable() }),
]);
type RecordKey = z.output<typeof key>;
type CardRecord = ProjectCard & {
  deps: PackageRef[];
  sources?: { ref: PackageRef; operation: string }[];
  actions: Record<string, { ref: PackageRef; operation: string }>;
};
function visit(n: CardNode, fn: (node: CardNode) => void) {
  fn(n);
  n.children?.forEach((c) => visit(c, fn));
}
function checkedValues(card: ProjectCard, raw: ProjectCard["values"]) {
  const remaining = new Set(Object.keys(raw));
  visit(card.root, (n) => {
    if (!n.id || !remaining.has(n.id)) return;
    const value = raw[n.id];
    if (n.type === "input" && typeof value === "string") remaining.delete(n.id);
    if (
      n.type === "checklist" &&
      Array.isArray(value) &&
      new Set(value).size === value.length &&
      value.every((id) => n.items?.some((i) => i.id === id))
    )
      remaining.delete(n.id);
  });
  if (remaining.size) throw Error("选项已失效，请重新打开");
  return raw;
}
// Preserve only matching controls. Never carry selections across datasets,
// component installations or a change from one control type to another.
function retainedValues(previous: CardRecord | undefined, root: CardNode, deps: PackageRef[]) {
  const values: ProjectCard["values"] = Object.create(null);
  if (!previous || previous.deps.length !== deps.length ||
      deps.some(ref => !previous.deps.some(p => p.installId === ref.installId && p.digest === ref.digest))) return values;
  const controls = new Map<string, CardNode>();
  visit(previous.root, n => {
    if (n.id && (n.type === "input" || n.type === "checklist")) controls.set(n.id, n);
  });
  visit(root, n => {
    if (!n.id) return;
    const old = controls.get(n.id);
    if (!old || old.type !== n.type || old.dataRef !== n.dataRef) return;
    const v = previous.values[n.id];
    if (n.type === "input" && typeof v === "string") values[n.id] = v;
    if (n.type === "checklist" && Array.isArray(v)) {
      const valid = new Set(n.items?.map(i => i.id));
      values[n.id] = v.filter(id => valid.has(id));
    }
  });
  return values;
}

export class CardStore {
  private connection?: DatabaseSync;
  private closed = false;
  constructor(
    private base: string,
    private runtime: PackageRuntime,
    private changed: (uiId: string, session: string) => void = () => {},
  ) {}
  private db() {
    if (this.closed) throw Error("界面存储已关闭");
    if (this.connection) return this.connection;
    mkdirSync(this.base, { recursive: true, mode: 0o700 });
    const file = path.join(this.base, "cards.sqlite");
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error("界面存储无效");
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE IF NOT EXISTS cards(session TEXT,id TEXT,revision INTEGER,body TEXT,pin TEXT,PRIMARY KEY(session,id));
      CREATE TABLE IF NOT EXISTS datasets(session TEXT,id TEXT,body TEXT,PRIMARY KEY(session,id));`);
    return (this.connection = db);
  }
  deleteSession(session: string) {
    const db = this.db();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM cards WHERE session=?").run(session);
      db.prepare("DELETE FROM datasets WHERE session=?").run(session);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  close() {
    this.closed = true;
    this.connection?.close();
    this.connection = undefined;
  }
  catalog(raw: unknown) {
    const q = lookup.parse(raw);
    const rows: {
      id: string;
      plugin: string;
      summary: string;
      title: string;
      aliases?: string[];
      contract?: unknown;
      example?: unknown;
    }[] = Object.entries(primitive).map(([id, summary]) => ({
      id,
      plugin: "core",
      summary,
      title: id,
      contract: basicContract,
      example: examples[id as keyof typeof examples],
    }));
    rows.push({
      id: "core/changes@1",
      plugin: "core",
      title: "回合文件变更",
      aliases: ["文件", "复核", "差异", "改动"],
      summary: "选择本会话已记录的变更文件交给 Mint 复核",
      contract: { turnId: "可选，省略取最近记录" },
      example: { type: "core/changes@1" },
    });
    const skipped = new Set<string>();
    const installed = this.runtime.store.all();
    const revision = digest(JSON.stringify(installed.map((r) => [r.id, r.revision, r.installId])));
    for (const row of installed)
      for (const c of row.manifest.components ?? []) {
        if (
          !row.enabled ||
          Object.values(c.actions ?? {}).some(
            (id) => !row.manifest.operations.some((op) => op.id === id && enabledOp(row, op)),
          )
        ) {
          skipped.add(componentId(row.id, c));
          continue;
        }
        rows.push({
          id: componentId(row.id, c),
          plugin: row.id,
          title: c.title,
          summary: c.summary,
          aliases: c.aliases,
          contract: { props: c.props, actions: c.actions, sources: row.manifest.dataSources },
          example: c.example,
        });
      }
    const tokens = (q.query ?? "")
      .toLowerCase()
      .split(/[\s，、]+/u)
      .filter(Boolean);
    const matches = rows
      .filter((r) => !q.plugin || r.plugin === q.plugin)
      .filter((r) => !q.ids || q.ids.includes(r.id))
      .map((r) => {
        const keys = [r.id, r.title, r.summary, ...(r.aliases ?? [])].map((s) => s.toLowerCase());
        const score = tokens.filter((t) => keys.some((k) => k.includes(t) || t.includes(k))).length;
        return { r, score };
      })
      .filter((x) => !tokens.length || x.score)
      .sort((a, b) => b.score - a.score)
      .map(({ r }) => r);
    const page = matches.slice(q.cursor, q.cursor + (q.limit ?? (q.ids ? matches.length : 5)));
    const missing = q.ids?.filter((id) => !matches.some((m) => m.id === id));
    return {
      revision,
      total: matches.length,
      matches: page.map(({ id, title, summary, contract, example }) => ({
        id,
        title,
        summary,
        contract: q.detail === "summary" ? undefined : contract,
        example: q.detail === "example" ? example : undefined,
      })),
      missing,
      issues: missing?.map((id) => ({
        id,
        reason: skipped.has(id)
          ? "disabled"
          : rows.some((r) => r.id === id)
            ? "filtered"
            : rows.some((r) => r.id.split("@")[0] === id.split("@")[0])
              ? "version"
              : "missing",
      })),
      next: q.cursor + page.length < matches.length ? q.cursor + page.length : undefined,
    };
  }
  dataset(session: string, ref: PackageRef, value: unknown, operation?: string) {
    const data = items.parse(value);
    const id = randomUUID();
    this.db()
      .prepare("INSERT INTO datasets VALUES(?,?,?)")
      .run(session, id, JSON.stringify({ ref, data, operation }));
    return { ref: id, count: data.length };
  }
  private loadData(session: string, id: string) {
    const row = this.db().prepare("SELECT body FROM datasets WHERE session=? AND id=?").get(session, id);
    if (!row) throw Error("本会话找不到数据引用");
    const data = JSON.parse(String(row.body)) as { ref: PackageRef; data: CardItem[]; operation?: string };
    const source = this.runtime.store.require(data.ref);
    if (data.operation && !source.manifest.operations.some((o) => o.id === data.operation && enabledOp(source, o)))
      throw Error("数据源已停用");
    return data;
  }
  readData(session: string, id: string) {
    return this.loadData(session, id).data;
  }
  pins() {
    return this.db()
      .prepare(
        "SELECT id,session AS sessionId,pin AS title,revision FROM cards WHERE pin IS NOT NULL ORDER BY rowid DESC",
      )
      .all() as unknown as { id: string; sessionId: string; title: string; revision: number }[];
  }
  private get(session: string, id: string) {
    const row = this.db().prepare("SELECT body FROM cards WHERE session=? AND id=?").get(session, id);
    if (!row) throw Error("找不到此会话的界面");
    return JSON.parse(String(row.body)) as CardRecord;
  }
  private current(card: CardRecord) {
    for (const ref of card.deps) this.runtime.store.require(ref);
    for (const { ref, operation } of [...Object.values(card.actions), ...(card.sources ?? [])]) {
      const row = this.runtime.store.require(ref),
        op = row.manifest.operations.find((x) => x.id === operation);
      if (!op || !enabledOp(row, op)) throw Error("组件操作已停用");
    }
  }
  render(session: string, raw: unknown, changes?: (id?: string) => { turnId: string; items: CardItem[] }) {
    const q = render.parse(raw);
    const uiId = q.uiId ?? randomUUID(),
      previous = q.uiId ? this.get(session, q.uiId) : undefined;
    if (previous?.revision !== q.expectedRevision) throw Error("卡片修订已变化");
    const deps = new Map<string, PackageRef>(),
      actions: CardRecord["actions"] = {};
    const sources: NonNullable<CardRecord["sources"]> = [];
    const resolve = (type: string, parent?: Resolved): Resolved => {
      if (type === "core/changes@1")
        return {
          id: type,
          definition: { id: "changes", title: "文件变更", version: "1.0.0", entry: "", summary: "" },
          template: changesExample,
        };
      const pkg = type.includes("/") ? type.split("/")[0] : parent?.id.split("/")[0];
      const row = pkg && this.runtime.store.get(pkg);
      const c =
        row && row.manifest.components?.find((c) => componentId(row.id, c) === type || (parent && c.id === type));
      if (!row || !row.enabled || !c) throw Error("组件不可用：" + type);
      deps.set(row.id, packageRef(row));
      return {
        id: componentId(row.id, c),
        definition: c,
        template: JSON.parse(this.runtime.artifact(row).source.files[c.entry]),
      };
    };
    const root = renderTree(
      q.root,
      resolve,
      (ref) => {
        if (ref === "changes" || ref.startsWith("changes/")) {
          const turn = changes?.(ref === "changes" ? undefined : ref.slice("changes/".length));
          if (!turn) throw Error("未找到文件变更");
          return { ref: "changes/" + turn.turnId, items: turn.items };
        }
        const data = this.loadData(session, ref);
        if (data.operation) sources.push({ ref: data.ref, operation: data.operation });
        deps.set(data.ref.id, data.ref);
        return { items: data.data, ref };
      },
      (c, operation) => {
        const id = randomUUID();
        actions[id] = { ref: deps.get(c.id.split("/")[0])!, operation };
        return id;
      },
    );
    const card: CardRecord = {
      uiId,
      revision: (previous?.revision ?? 0) + 1,
      root,
      actions,
      sources,
      deps: [...deps.values()],
      fallback: q.fallback,
      values: retainedValues(previous, root, [...deps.values()]),
      version: 0,
    };
    this.current(card);
    this.db()
      .prepare(
        `INSERT INTO cards(session,id,revision,body) VALUES(?,?,?,?) ON CONFLICT(session,id)
       DO UPDATE SET revision=excluded.revision,body=excluded.body`,
      )
      .run(session, uiId, card.revision, JSON.stringify(card));
    if (previous) this.changed(uiId, session);
    return { uiId, revision: card.revision, state: "stored", fallback: card.fallback };
  }
  read(session: string, k: RecordKey): ProjectCard {
    const card = this.get(session, k.uiId);
    if (card.revision !== k.revision) throw Error("该界面已有新版本");
    try {
      this.current(card);
    } catch {
      card.stale = true;
    }
    const { actions: _a, deps: _d, sources: _s, ...visible } = card;
    visible.pinned = !!this.db().prepare("SELECT pin FROM cards WHERE session=? AND id=?").get(session, k.uiId)
      ?.pin;
    return visible;
  }
  private save(session: string, card: CardRecord) {
    this.db()
      .prepare("UPDATE cards SET body=? WHERE session=? AND id=? AND revision=?")
      .run(JSON.stringify(card), session, card.uiId, card.revision);
    return this.read(session, card);
  }
  async request(session: string, q: z.output<typeof cardRequest>, auth: PackageAuthority) {
    auth.check();
    if (q.action === "card") return this.read(session, q);
    const card = this.get(session, q.uiId);
    if (card.revision !== q.revision) throw Error("界面版本已变化");
    if (q.action === "pin") {
      this.db().prepare("UPDATE cards SET pin=? WHERE session=? AND id=?").run(q.title, session, q.uiId);
      this.changed(q.uiId, session);
      return this.read(session, q);
    }
    this.current(card);
    if (q.version !== card.version) throw Error("选择已变化，请刷新后重试");
    if (q.action === "select") {
      card.values = checkedValues(card, q.values);
      card.version++;
      delete card.receipt;
      const saved = this.save(session, card);
      this.changed(q.uiId, session);
      return saved;
    }
    auth.manage();
    const command = card.actions[q.button];
    if (!Object.hasOwn(card.actions, q.button)) throw Error("未登记的操作");
    let fields: string[] = [];
    visit(card.root, (n) => {
      if (n.action === q.button) fields = n.fields ?? [];
    });
    const input = Object.fromEntries(
      fields.filter((k) => Object.hasOwn(card.values, k)).map((k) => [k, card.values[k]]),
    );
    const op = JSON.stringify(["ui", session, q.uiId, q.revision, q.version, q.button]);
    const progress = (value: unknown) => {
      try {
        auth.check();
        const live = this.get(session, q.uiId);
        if (live.version !== q.version || live.revision !== q.revision) return;
        this.current(live);
        live.receipt = JSON.stringify(value, null, 2);
        this.save(session, live);
        this.changed(q.uiId, session);
      } catch {
        /* The owner may have closed the page or retired the operation. */
      }
    };
    let result: unknown;
    try {
      result = await this.runtime.store.once(op, input, () =>
        this.runtime.execute(command.ref, command.operation, input, { ...auth, progress }),
      );
    } catch (error) {
      progress({ error: String(error) });
      throw error;
    }
    auth.check();
    const current = this.get(session, q.uiId);
    if (current.version !== q.version || current.revision !== q.revision)
      throw Error("操作已执行，界面已更新，请查看操作记录");
    current.receipt = JSON.stringify(result ?? null, null, 2);
    const saved = this.save(session, current);
    this.changed(q.uiId, session);
    return saved;
  }
}
