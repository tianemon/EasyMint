import { format, summary, type Row } from "../model";

export function localDay(d = new Date()) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
export function shift(month: string, n: number) {
  const d = new Date(month + "-01T12:00:00");
  d.setMonth(d.getMonth() + n);
  return localDay(d).slice(0, 7);
}

export function money(value: string) {
  const [whole, fraction] = value.split(".");
  return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction && /[1-9]/.test(fraction) ? "." + fraction : "");
}
export function unit(currency: string) {
  return currency === "CNY" ? "¥" : currency + " ";
}
export function dayLabel(iso: string, lang: string) {
  return new Intl.DateTimeFormat(lang, { month: "short", day: "numeric" }).format(new Date(iso + "T12:00:00"));
}
export function monthLabel(month: string, lang: string, withYear = false) {
  const d = new Date(month + "-01T12:00:00");
  return new Intl.DateTimeFormat(lang, {
    month: "short",
    ...(withYear || d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
  }).format(d);
}

export function monthReports(rows: Row[], month: string, today = localDay()) {
  const active = rows.filter((row) => !row.voided && row.date.startsWith(month + "-"));
  const totals = summary(active);
  const [year, index] = month.split("-").map(Number);
  const end = month === today.slice(0, 7) ? Number(today.slice(8)) : new Date(year!, index!, 0).getDate();
  const length = Math.min(end, 7);
  const dates = Array.from({ length }, (_, i) => month + "-" + String(end - length + 1 + i).padStart(2, "0"));
  return totals.map((total) => {
    const { currency } = total;
    const items = active.filter((row) => row.currency === currency);
    const groups = summary(
      items.filter((r) => r.kind === "expense" || r.kind === "refund"),
      "category",
    ).sort((a, b) => Number(b.net) - Number(a.net));
    // Refund-only categories stay visible without creating negative pie slices.
    const denominator = groups.reduce((sum, r) => sum + Math.max(0, Number(r.net)), 0);
    const categories = groups.map((row) => ({
      ...row,
      share: denominator > 0 ? Math.max(0, Number(row.net)) / denominator : 0,
    }));
    const byDay = new Map(summary(items, "date").map((t) => [t.group, t]));
    const days = dates.map((date) => ({ date, value: byDay.get(date)?.expense ?? format(0n, currency) }));
    const spent = summary(items.filter((r) => dates.includes(r.date)))[0]?.expense ?? format(0n, currency);
    return { total, categories, days, spent, byDay, month };
  });
}
export type MonthReport = ReturnType<typeof monthReports>[number];

/** Chat receives stable references only. Notes, accounts and amounts stay in the ledger. */
export function ledgerDraft(rows: readonly Row[], title: string, labels: Record<Row["kind"], string>, voidLabel: string) {
  return [title, ...rows.map((r, i) =>
    `${i + 1}. ${r.date} · ${labels[r.kind]}${r.voided ? " · " + voidLabel : ""} · ${r.id} (v${r.revision})`
  ), ""].join("\n");
}
