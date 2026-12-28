export const kinds = ["expense", "income", "refund", "transfer"] as const;
export type Entry = {
  kind: (typeof kinds)[number];
  date: string;
  amount: string;
  currency: string;
  note?: string;
  category?: string;
  tags?: string[];
  account?: string;
  toAccount?: string;
  originalId?: string;
  refs?: string[];
};
export type Row = Entry & { id: string; revision: number; voided: boolean; modified: number; source: string };
const currencyDigits = new Map<string, number>();
export function precision(currency: string) {
  let digits = currencyDigits.get(currency);
  if (digits === undefined) {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    currencyDigits.set(currency, digits);
  }
  return digits;
}
export function minor(value: string, currency: string) {
  const [whole, frac = ""] = value.split("."),
    digits = precision(currency);
  if (!/^\d+(\.\d+)?$/.test(value) || frac.length > digits)
    throw Error("金额格式或币种精度错误：" + value + " " + currency);
  const result = BigInt(whole + frac.padEnd(digits, "0"));
  if (result <= 0n) throw Error("金额必须大于零");
  return result;
}
export function format(n: bigint, currency: string) {
  const digits = precision(currency),
    s = (n < 0n ? -n : n).toString().padStart(digits + 1, "0");
  return (n < 0n ? "-" : "") + (digits ? s.slice(0, -digits) + "." + s.slice(-digits) : s);
}
export type Dimension = "category" | "month" | "date" | "account" | "kind" | "tag";
export type SummaryRow = Pick<Row, "kind" | "currency" | "amount" | "date" | "category" | "account" | "tags">;
export function summary(rows: readonly SummaryRow[], by?: Dimension) {
  const buckets = new Map<
    string,
    {
      currency: string;
      group: string;
      count: number;
      expense: bigint;
      income: bigint;
      refund: bigint;
      transfer: bigint;
    }
  >();
  for (const row of rows) {
    const currency = row.currency;
    const groups =
      by === "tag"
        ? row.tags?.length
          ? [...new Set(row.tags)]
          : [""]
        : [by === "month" ? row.date.slice(0, 7) : by ? (row[by] ?? "") : ""];
    for (const group of groups) {
      const key = JSON.stringify([currency, group]);
      const b = buckets.get(key) ?? { currency, group, count: 0, expense: 0n, income: 0n, refund: 0n, transfer: 0n };
      b.count++;
      b[row.kind] += minor(row.amount, currency);
      buckets.set(key, b);
    }
  }
  return Array.from(buckets.values(), ({ currency, group, count, expense, income, refund, transfer }) => {
    const f = (n: bigint) => format(n, currency);
    return {
      currency,
      group,
      count,
      expense: f(expense),
      income: f(income),
      refund: f(refund),
      transfer: f(transfer),
      net: f(expense - refund),
      balance: f(income - expense + refund),
    };
  });
}
