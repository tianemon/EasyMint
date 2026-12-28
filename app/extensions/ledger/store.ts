import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CurrentLedger } from "./current";
import { report, reportOptions, templateSchema } from "./report";
import { z } from "zod";
import { kinds, minor, format, summary, type Row } from "./model";
const text = z.string().trim().min(1),
  currency = z.string().regex(/^[A-Z]{3}$/),
  day = z.iso.date();
const details = {
  note: text,
  category: text,
  account: text,
  toAccount: text,
  originalId: z.uuid(),
  tags: z.array(text),
  refs: z.array(text),
};
const entry = z
  .strictObject(details)
  .partial()
  .extend({ kind: z.enum(kinds), amount: text, date: day, currency: currency.optional() });
const target = z.strictObject({ id: z.uuid(), revision: z.int().positive() });
const patch = entry.partial().extend({
  note: text.nullable().optional(),
  category: text.nullable().optional(),
  account: text.nullable().optional(),
  toAccount: text.nullable().optional(),
  originalId: z.uuid().nullable().optional(),
});
const batch = z.strictObject({ targets: z.array(target).min(1) });
const range = { from: day.optional(), until: day.optional() };
const filters = z.strictObject({
  ...range,
  ids: z.array(z.uuid()).optional(),
  status: z.enum(["active", "void", "all"]).optional(),
  currency: currency.optional(),
  kind: z.enum(kinds).optional(),
  tag: text.optional(),
  category: text.optional(),
  account: text.optional(),
  keyword: text.optional(),
  ref: text.optional(),
});
export const schemas = {
  add: z.strictObject({ entries: z.array(entry).min(1) }),
  update: z.strictObject({ changes: z.array(target.extend({ patch })).min(1) }),
  void: batch,
  restore: batch,
  query: filters.extend({
    limit: z.int().positive().optional(),
    cursor: z.int().nonnegative().optional(),
    history: z.boolean().optional(),
    ascending: z.boolean().optional(),
  }),
  summary: filters.extend({
    by: z.enum(["category", "month", "date", "account", "kind", "tag"]).optional(),
    compare: z.strictObject(range).optional(),
  }),
  export: filters.extend({ ...reportOptions, template: text.optional() }),
  template: z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("list") }),
    z.strictObject({
      action: z.literal("save"),
      name: text,
      revision: z.int().nonnegative(),
      settings: templateSchema,
    }),
    z.strictObject({ action: z.literal("delete"), name: text, revision: z.int().positive() }),
  ]),
};
export type Action = keyof typeof schemas;
type Receipt = { fileId: string; path?: string; sha256: string; size: number };
export type SaveExport = (name: string, body: string | Buffer, guard?: () => void) => Receipt | Promise<Receipt>;
export class LedgerStore {
  constructor(private base: string) {}
  run(action: Action, raw: unknown, op: string, source: string, save?: SaveExport) {
    const schema = Object.hasOwn(schemas, action) ? schemas[action] : undefined;
    if (!schema) throw Error("未知记账操作");
    const input = schema.parse(raw);
    mkdirSync(this.base, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(this.base, "personal-ledger.sqlite"));
    try {
      db.exec(
        "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS history(seq INTEGER PRIMARY KEY,id TEXT,revision INTEGER,body TEXT,UNIQUE(id,revision));CREATE TABLE IF NOT EXISTS receipts(op TEXT PRIMARY KEY,signature TEXT,result TEXT)",
      );
      if (action === "template" || action === "export")
        db.exec("CREATE TABLE IF NOT EXISTS templates(name TEXT PRIMARY KEY,revision INTEGER NOT NULL,settings TEXT)");
      const write =
        "entries" in input ||
        "changes" in input ||
        "targets" in input ||
        ("action" in input && input.action !== "list");
      db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
      const signature = JSON.stringify([action, input]);
      if (write) {
        const old = db.prepare("SELECT * FROM receipts WHERE op=?").get(op);
        if (old) {
          if (old.signature !== signature) throw Error("操作编号已用于其他内容");
          return { ...JSON.parse(String(old.result)), replayed: true };
        }
      }
      if ("action" in input) {
        if (input.action === "list")
          return {
            templates: db
              .prepare("SELECT * FROM templates WHERE settings IS NOT NULL ORDER BY name")
              .all()
              .map((row) => ({ ...row, settings: templateSchema.parse(JSON.parse(String(row.settings))) })),
          };
        const old = db.prepare("SELECT * FROM templates WHERE name=?").get(input.name);
        if (input.revision !== (old?.settings ? old.revision : 0))
          throw Error("模板版本冲突，当前版本 " + (old?.settings ? old.revision : 0));
        const revision = Number(old?.revision ?? 0) + 1;
        const settings = input.action === "save" ? input.settings : null;
        db.prepare("INSERT OR REPLACE INTO templates VALUES(?,?,?)").run(
          input.name,
          revision,
          settings ? JSON.stringify(settings) : null,
        );
        const result = { name: input.name, revision, settings };
        db.prepare("INSERT INTO receipts VALUES(?,?,?)").run(op, signature, JSON.stringify(result));
        db.exec("COMMIT");
        return result;
      }
      const version = Number(db.prepare("SELECT MAX(seq) AS v FROM history").get()?.v ?? 0);
      const ledger = new CurrentLedger(db, version);
      if (!("entries" in input || "changes" in input || "targets" in input)) {
        if (action === "summary") {
          const { by, compare, ...criteria } = schemas.summary.parse(raw);
          const { totals, groups } = ledger.summarize(criteria, by);
          const comparison = compare && {
            ...compare,
            ...ledger.summarize({ ...criteria, from: compare.from, until: compare.until }, by, true),
          };
          db.exec("COMMIT");
          return { version, criteria, totals, groups, comparison };
        }
        if (action === "export") {
          const {
            template,
            format,
            columns,
            metrics,
            groups,
            version: expected,
            ...criteria
          } = schemas.export.parse(raw);
          const stored = template
            ? db.prepare("SELECT * FROM templates WHERE name=? AND settings IS NOT NULL").get(template)
            : undefined;
          if (template && !stored) throw Error("找不到报表模板：" + template);
          const preset = stored ? templateSchema.parse(JSON.parse(String(stored.settings))) : undefined;
          const { rows } = ledger.page(criteria);
          db.exec("COMMIT");
          const totals = summary(rows);
          const selected = format ?? preset?.format ?? "csv";
          const { body, ext } = report(rows, version, criteria, {
            format: selected,
            version: expected,
            groups: groups ?? (selected === "csv" ? undefined : preset?.groups),
            metrics: metrics ?? (selected === "csv" ? undefined : preset?.metrics),
            columns: columns ?? (selected === "csv" ? preset?.columns : undefined),
          });
          const meta = {
            version,
            count: rows.length,
            format: selected,
            template,
            templateRevision: stored?.revision,
            totals,
          };
          const period = rows.length ? [...new Set([rows[rows.length - 1].date, rows[0].date])].join("_") : "空记录";
          const name = (selected === "csv" ? "收支明细" : "收支汇总") + "_" + period + "." + ext;
          if (ext === "png" || ext === "pdf") {
            return import("./render").then(async ({ render }) => {
              const bytes = await render(body, ext);
              if (save) return { ...meta, name, ...(await save(name, bytes)) };
              const dir = join(this.base, "ledger-exports");
              mkdirSync(dir, { recursive: true, mode: 0o700 });
              const path = join(dir, randomUUID() + "." + ext);
              writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
              return { ...meta, path };
            });
          }
          if (save) return Promise.resolve(save(name, body)).then((receipt) => ({ ...meta, name, ...receipt }));
          const dir = join(this.base, "ledger-exports");
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          const path = join(dir, randomUUID() + "." + ext);
          writeFileSync(path, body, { flag: "wx", mode: 0o600 });
          return { ...meta, path };
        }
        const page = ledger.page(schemas.query.parse(raw));
        db.exec("COMMIT");
        return { version, ...page };
      }
      const latest = ledger.lookup();
      const pending = new Map<string, Row>();
      const current = (id: string) => pending.get(id) ?? latest(id);
      const saved: Row[] = [],
        previous: Row[] = [];
      const changes = "entries" in input ? input.entries : "changes" in input ? input.changes : input.targets;
      for (const [index, c] of changes.entries()) {
        try {
          const old = "id" in c ? current(c.id) : undefined;
          if ("id" in c) {
            if (!old) throw Error("找不到流水 " + c.id);
            if (old.revision !== c.revision) throw Error("版本冲突，当前记录 " + JSON.stringify(old));
            if (old.voided !== (action === "restore")) throw Error("流水状态已改变");
            previous.push(old);
          }
          const values: Record<string, unknown> = old
            ? { ...old, ...("patch" in c ? patch.parse(c.patch) : {}) }
            : { ...c };
          for (const key of Object.keys(values)) if (values[key] === null) delete values[key];
          const data = entry.strip().parse(values);
          const linked = data.originalId ? current(data.originalId) : undefined;
          if (data.originalId && (!linked || linked.kind !== "expense" || data.kind !== "refund"))
            throw Error("关联退款需要有效的原支出");
          const code = data.currency ?? linked?.currency ?? "CNY";
          const row: Row = {
            ...data,
            currency: code,
            amount: format(minor(data.amount, code), code),
            id: old?.id ?? randomUUID(),
            revision: (old?.revision ?? 0) + 1,
            voided: action === "void",
            modified: Date.now(),
            source,
          };
          if (linked) {
            row.category ??= linked.category;
            row.tags ??= linked.tags;
          }
          if (row.kind === "transfer" && (!row.account || !row.toAccount || row.account === row.toAccount))
            throw Error("转账需要两个不同的账户");
          if (row.kind !== "transfer" && row.toAccount) throw Error("只有转账可填写转入账户");
          pending.set(row.id, row);
          saved.push(row);
        } catch (e) {
          throw Error("第 " + (index + 1) + " 项：" + String(e));
        }
      }
      const insert = db.prepare("INSERT INTO history(id,revision,body) VALUES(?,?,?)");
      for (const r of saved) insert.run(r.id, r.revision, JSON.stringify(r));
      ledger.appendSince(version);
      ledger.checkRefunds();
      const result = {
        rows: saved,
        previous,
        totals: summary(saved.filter((r) => !r.voided)),
        version: version + saved.length,
      };
      db.prepare("INSERT INTO receipts VALUES(?,?,?)").run(op, signature, JSON.stringify(result));
      db.exec("COMMIT");
      return result;
    } finally {
      db.close();
    }
  }
}
