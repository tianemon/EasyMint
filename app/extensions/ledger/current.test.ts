import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it, expect, afterEach, beforeEach } from "vitest";
import { LedgerStore, type Action } from "./store";
import { summary, type Row } from "./model";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "em-ledger-index-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
function run(action: Action, input: unknown = {}, op: string = randomUUID()) {
  return new LedgerStore(home).run(action, input, op, "test");
}
function inspect<T>(work: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(join(home, "personal-ledger.sqlite"));
  try {
    return work(db);
  } finally {
    db.close();
  }
}
const expense = {
  amount: "22.10",
  currency: "CNY",
  kind: "expense",
  date: "2026-08-03",
  account: "账户A",
  category: "出行",
} as const;

it("backfills the append-only database, handles an older writer and rebuilds without touching history or receipts", () => {
  const row: Row = { ...expense, id: randomUUID(), revision: 1, modified: 1, voided: false, source: "existing" };
  const revise = (revision: number, amount: string) =>
    inspect((db) =>
      db
        .prepare("INSERT INTO history(id,revision,body) VALUES(?,?,?)")
        .run(row.id, revision, JSON.stringify({ ...row, amount, revision })),
    );
  inspect((db) =>
    db.exec("CREATE TABLE history(seq INTEGER PRIMARY KEY,id TEXT,revision INTEGER,body TEXT,UNIQUE(id,revision))"),
  );
  revise(1, "22.10");
  revise(2, "23.20");
  expect(run("query", { history: true })).toMatchObject({
    version: 2,
    total: 1,
    rows: [{ amount: "23.20" }],
    history: [[{ revision: 1 }, { revision: 2 }]],
  });
  revise(3, "24.30");
  expect(run("summary")).toMatchObject({ version: 3, totals: [{ net: "24.30" }] });
  const receipt = run("add", { entries: [expense] }, "same");
  inspect((db) => db.exec("DROP TABLE ledger_current"));
  expect(run("add", { entries: [expense] }, "same")).toEqual({ ...receipt, replayed: true });
  expect(run("query")).toMatchObject({ version: 4, total: 2 });
  expect(inspect((db) => db.prepare("SELECT COUNT(*) n FROM history").get()?.n)).toBe(4);
  expect(inspect((db) => db.prepare("SELECT COUNT(*) n FROM receipts").get()?.n)).toBe(1);
});

it("keeps exact multi-currency totals, tag deduplication, ordering, and literal Unicode searches", () => {
  const { rows } = run("add", {
    entries: [
      {
        ...expense,
        amount: "9999999999999999999999.99",
        tags: ["重复", "重复", "École"],
        refs: ["收据"],
        note: "MÄRZ 50%_",
      },
      { ...expense, amount: "100", currency: "JPY", kind: "income" },
      { ...expense, amount: "0.001", currency: "KWD", kind: "transfer", toAccount: "账户B" },
      { ...expense, amount: "0.01", date: "2026-08-01" },
    ],
  });
  const ordered = [rows[2], rows[1], rows[0], rows[3]];
  expect(run("query", { limit: 2 })).toMatchObject({ total: 4, rows: ordered.slice(0, 2), next: 2 });
  expect(run("query", { limit: 1, cursor: 8 })).toMatchObject({ total: 4, rows: [], next: undefined });
  expect(run("query", { ascending: true, cursor: 1, limit: 2 })).toMatchObject({
    rows: [rows[0], rows[1]],
    total: 4,
    next: 3,
  });
  expect(run("query", { ids: [] })).toMatchObject({ total: 0 });
  expect(run("query", { account: "账户B" })).toMatchObject({ rows: [rows[2]] });
  expect(run("query", { from: "2026-08-01", until: "2026-08-03" })).toMatchObject({ rows: [rows[3]] });
  for (const filter of [{ keyword: "märz 50%_" }, { keyword: "ÉCOLE" }, { ref: "收据" }, { tag: "重复" }]) {
    expect(run("query", { ...filter, limit: 1 })).toMatchObject({ rows: [rows[0]], total: 1 });
  }
  for (const by of ["tag", "category", "month", "date", "kind", "account"] as const) {
    expect(run("summary", { by, compare: { from: "2026-08-01" } })).toMatchObject({
      totals: summary(ordered),
      groups: summary(ordered, by),
      comparison: { totals: summary([...rows].reverse()), groups: summary([...rows].reverse(), by) },
    });
  }
  expect(run("summary", { currency: "CNY" }).totals[0].expense).toBe("10000000000000000000000.00");
});

it("rolls back failed batches and checks linked refunds against the final batch state", () => {
  const [original] = run("add", { entries: [expense] }).rows;
  const [first, second] = run("add", {
    entries: ["10", "11"].map((amount) => ({ ...expense, kind: "refund", amount, originalId: original.id })),
  }).rows;
  const prior = run("query", { history: true });
  const bad = {
    changes: [
      { id: first.id, revision: 1, patch: { amount: "11.10" } },
      { id: second.id, revision: 1, patch: { amount: "11.01" } },
    ],
  };
  expect(() => run("update", bad, "retry")).toThrow("累计退款");
  expect(run("query", { history: true })).toEqual(prior);
  expect(inspect((db) => db.prepare("SELECT MAX(seq) v FROM ledger_current").get()?.v)).toBe(3);
  const ok = { targets: [original, first, second].map(({ id, revision }) => ({ id, revision })) };
  expect(run("void", ok, "retry").version).toBe(6);
  expect(run("query")).toMatchObject({ total: 0 });
  expect(run("query", { status: "void" })).toMatchObject({ total: 3 });
  expect(() => run("restore", { targets: [{ id: first.id, revision: 2 }] })).toThrow("退款");
  expect(run("restore", { targets: ok.targets.map((v) => ({ ...v, revision: 2 })) }).version).toBe(9);
  expect(run("summary").totals[0].net).toBe("1.10");
});
