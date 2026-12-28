import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { minor, type Dimension, type Row, type SummaryRow, summary } from "./model";

export type Filter = Partial<Pick<Row, "kind" | "currency" | "category" | "account">> & {
  from?: string;
  until?: string;
  ids?: string[];
  status?: "active" | "void" | "all";
  keyword?: string;
  tag?: string;
  ref?: string;
};

type Page = Filter & { cursor?: number; limit?: number; history?: boolean; ascending?: boolean };

/**
 * A rebuildable projection of the append-only history. The row for each ID points
 * at its latest immutable revision. An older build can still append to history:
 * replay the tail in sequence order inside the caller's transaction.
 */
export class CurrentLedger {
  constructor(
    private readonly db: DatabaseSync,
    version: number,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ledger_current(
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
        day TEXT NOT NULL, kind TEXT NOT NULL, currency TEXT NOT NULL,
        amount TEXT NOT NULL, voided INTEGER NOT NULL,
        category TEXT, account TEXT, destination TEXT, original TEXT
      );
      CREATE INDEX IF NOT EXISTS ledger_active_date ON ledger_current(voided,day,seq);
      CREATE INDEX IF NOT EXISTS ledger_date ON ledger_current(day,seq);
      CREATE INDEX IF NOT EXISTS ledger_refunds ON ledger_current(original) WHERE original IS NOT NULL;
    `);
    const indexed = Number(db.prepare("SELECT MAX(seq) AS seq FROM ledger_current").get()?.seq ?? 0);
    if (indexed !== version) {
      if (indexed > version) db.exec("DELETE FROM ledger_current");
      this.appendSince(indexed > version ? 0 : indexed);
    }
  }

  appendSince(sequence: number) {
    this.db
      .prepare(
        `
      INSERT OR REPLACE INTO ledger_current(seq,id,day,kind,currency,amount,voided,category,account,destination,original)
      SELECT seq, id, json_extract(body,'$.date'), json_extract(body,'$.kind'), json_extract(body,'$.currency'),
             json_extract(body,'$.amount'), json_extract(body,'$.voided'), json_extract(body,'$.category'),
             json_extract(body,'$.account'), json_extract(body,'$.toAccount'), json_extract(body,'$.originalId')
      FROM history WHERE seq > ? ORDER BY seq
    `,
      )
      .run(sequence);
  }

  lookup() {
    const statement = this.db.prepare("SELECT h.body FROM ledger_current c JOIN history h ON h.seq=c.seq WHERE c.id=?");
    return (id: string): Row | undefined => {
      const found = statement.get(id);
      if (found) return JSON.parse(String(found.body));
    };
  }

  /** Validate after applying the entire batch, including re-linked refunds and voids. */
  checkRefunds() {
    let prior: string | undefined,
      total = 0n;
    const refunds = this.db.prepare(`
      SELECT r.id,r.original,r.amount,r.currency, o.kind,o.voided, o.amount AS expense, o.currency AS code
      FROM ledger_current r LEFT JOIN ledger_current o ON o.id=r.original
      WHERE r.original IS NOT NULL AND r.voided=0 ORDER BY r.original
    `);
    for (const r of refunds.iterate()) {
      if (r.kind !== "expense" || r.voided || r.currency !== r.code) throw Error("退款与原支出不匹配：" + r.id);
      if (prior !== r.original) {
        prior = String(r.original);
        total = 0n;
      }
      total += minor(String(r.amount), String(r.currency));
      if (total > minor(String(r.expense), String(r.currency))) throw Error("累计退款超过原支出：" + prior);
    }
  }

  private select(f: Filter, body: boolean) {
    if (f.from && f.until && f.from >= f.until) throw Error("结束日期应晚于开始日期");
    const args: SQLInputValue[] = [];
    const terms: string[] = [];
    function where(expression: string, ...values: SQLInputValue[]) {
      terms.push(expression);
      args.push(...values);
    }
    if (f.status !== "all") where("c.voided=?", f.status === "void" ? 1 : 0);
    if (f.from) where("c.day >= ?", f.from);
    if (f.until) where("c.day < ?", f.until);
    if (f.kind) where("c.kind=?", f.kind);
    if (f.currency) where("c.currency=?", f.currency);
    if (f.category) where("c.category=?", f.category);
    if (f.account) where("(c.account=? OR c.destination=?)", f.account, f.account);
    if (f.ids) where("c.id IN (SELECT value FROM json_each(?))", JSON.stringify(f.ids));
    if (f.tag) where("EXISTS(SELECT 1 FROM json_each(h.body,'$.tags') WHERE value=?)", f.tag);
    if (f.ref) where("EXISTS(SELECT 1 FROM json_each(h.body,'$.refs') WHERE value=?)", f.ref);
    if (f.keyword) {
      // SQLite lower() is ASCII-only. Preserve the original Unicode and literal
      // substring semantics, including punctuation that has meaning in LIKE.
      this.db.function("ledger_contains", { deterministic: true }, (body, keyword) => {
        const row: Row = JSON.parse(String(body));
        return [row.note, row.category, row.account, row.toAccount, ...(row.tags ?? [])].some((value) =>
          value?.toLowerCase().includes(String(keyword)),
        )
          ? 1
          : 0;
      });
      where("ledger_contains(h.body,?)", f.keyword.toLowerCase());
    }
    const join = body || f.keyword || f.ref || f.tag ? "JOIN history h ON h.seq=c.seq" : "";
    const sql = "FROM ledger_current c " + join + (terms.length ? " WHERE " + terms.join(" AND ") : "");
    return { sql, args };
  }

  page(input: Page) {
    const { cursor = 0, limit, ascending, history } = input;
    const { sql, args } = this.select(input, true);
    const order = ascending ? "c.day,c.seq" : "c.day DESC,c.seq DESC";
    const rows: Row[] = this.db
      .prepare("SELECT h.body " + sql + " ORDER BY " + order + " LIMIT ? OFFSET ?")
      .all(...args, limit ?? -1, cursor)
      .map((v) => JSON.parse(String(v.body)));
    const end = cursor + rows.length;
    let total = end;
    if ((!rows.length && cursor > 0) || (limit !== undefined && rows.length === limit)) {
      const count = this.select(input, false);
      total = Number(this.db.prepare("SELECT COUNT(*) AS n " + count.sql).get(...count.args)!.n);
    }
    const previous = history ? this.db.prepare("SELECT body FROM history WHERE id=? ORDER BY revision") : undefined;
    return {
      rows,
      total,
      next: end < total ? end : undefined,
      history: previous && rows.map((r) => previous.all(r.id).map((v) => JSON.parse(String(v.body)))),
    };
  }

  summarize(input: Filter, by?: Dimension, comparison = false) {
    const { sql, args } = this.select(input, by === "tag");
    // Earlier comparisons iterated newest revisions first, even for backdated
    // purchases. Preserve encounter order for currencies and dimension groups.
    const order = comparison ? "c.seq DESC" : "c.day DESC,c.seq DESC";
    const tags = by === "tag" ? ",json_extract(h.body,'$.tags') AS tagList" : "";
    const items = this.db
      .prepare(
        "SELECT c.currency,c.kind,c.amount,c.day AS date,c.account,c.category" +
          tags +
          " " +
          sql +
          " ORDER BY " +
          order,
      )
      .all(...args);
    if (by === "tag")
      for (const item of items) {
        if (item.tagList) item.tags = JSON.parse(String(item.tagList));
      }
    const rows = items as unknown as SummaryRow[];
    return { totals: summary(rows), groups: by && summary(rows, by) };
  }
}
