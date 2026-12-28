import { offlineHtml } from "./render";
import { z } from "zod";
import { summary, type Row } from "./model";

const columns = [
  "date",
  "kind",
  "currency",
  "amount",
  "category",
  "note",
  "account",
  "toAccount",
  "tags",
  "id",
  "revision",
  "voided",
  "originalId",
  "refs",
] as const;
const names = {
  net: "净支出",
  income: "收入",
  balance: "结余",
  expense: "支出",
  refund: "退款",
  transfer: "转账",
  count: "笔数",
};
const dimensions = { category: "分类", month: "月份", date: "日期", account: "账户", kind: "类型", tag: "标签" };
export const reportOptions = {
  format: z.enum(["csv", "json", "text", "html", "png", "pdf"]).optional(),
  columns: z.array(z.enum(columns)).min(1).optional(),
  metrics: z
    .array(z.enum(["net", "income", "balance", "expense", "refund", "transfer", "count"]))
    .min(1)
    .optional(),
  groups: z.array(z.enum(["category", "date", "month", "tag", "account", "kind"])).optional(),
  version: z.int().nonnegative().optional(),
};
export const templateSchema = z
  .strictObject(reportOptions)
  .omit({ version: true })
  .required({ format: true })
  .refine(
    (options) => (options.format === "csv" ? !options.groups && !options.metrics : !options.columns),
    "CSV 支持 columns，汇总报表支持 groups 及 metrics。",
  );
type Options = z.infer<z.ZodObject<typeof reportOptions>>;
function cell(v: unknown) {
  const s = Array.isArray(v) ? JSON.stringify(v) : String(v ?? "");
  return '"' + (/^\s*[=+@-]/.test(s) ? "'" : "") + s.replaceAll('"', '""') + '"';
}
export function report(
  rows: Row[],
  version: number,
  criteria: { from?: string; until?: string; status?: string },
  options: Options,
) {
  if (options.version !== undefined && options.version !== version)
    throw Error("账本已更新，当前版本 " + version + "，未生成文件。");
  const format = options.format ?? "csv";
  if (format === "csv") {
    if (options.groups || options.metrics) throw Error("CSV 导出流水明细，汇总请选 text 或 json。");
    const keys = [...new Set(options.columns ?? columns)];
    const body = "\ufeff" + [keys.join(","), ...rows.map((r) => keys.map((k) => cell(r[k])).join(","))].join("\r\n");
    return { body, ext: "csv" };
  }
  if (options.columns) throw Error("columns 仅适用于 CSV 明细。");
  const metrics = [...new Set(options.metrics ?? (["net", "income", "balance"] as const))];
  const groups = [...new Set(options.groups ?? (["category"] as const))];
  function project(totals: ReturnType<typeof summary>) {
    return totals.map((r) => ({
      currency: r.currency,
      group: r.group,
      values: Object.fromEntries(metrics.map((k) => [k, r[k]])),
    }));
  }
  const totals = project(summary(rows));
  // Do not disclose labels of unrelated income or transfer rows in expense-only sections.
  const relevant = rows.filter((row) =>
    metrics.some(
      (key) =>
        key === "count" ||
        key === row.kind ||
        (key === "balance" && row.kind !== "transfer") ||
        (key === "net" && (row.kind === "expense" || row.kind === "refund")),
    ),
  );
  const sections = groups.map((by) => ({ by, rows: project(summary(relevant, by)) }));
  if (format === "json")
    return {
      ext: "json",
      body: JSON.stringify(
        { schema: "ledger.report.v1", version, criteria, count: rows.length, metrics, totals, sections },
        null,
        2,
      ),
    };
  const { from, until, status, ...filters } = criteria;
  const lines = [
    "收支汇总 · " + rows.length + " 笔",
    (from ?? "起始") + " 至 " + (until ? until + "（不含）" : "最近"),
    "账本版本 " + version,
  ];
  if (status && status !== "active") lines.push(status === "void" ? "仅作废记录" : "含作废记录");
  if (Object.keys(filters).length) lines.push("筛选条件 " + JSON.stringify(filters));
  function line(r: (typeof totals)[number]) {
    return r.currency + " " + metrics.map((k) => names[k] + " " + r.values[k]).join(" · ");
  }
  if (!rows.length) lines.push("没有符合条件的流水。");
  lines.push(...totals.map(line));
  for (const section of sections) {
    if (!section.rows.length) continue;
    lines.push("", dimensions[section.by] + (section.by === "tag" ? "（多标签可重叠）" : ""));
    for (const r of section.rows) lines.push((r.group.replace(/[\r\n]+/g, " ") || "未填写") + " · " + line(r));
  }
  const body = lines.join("\n");
  if (format === "html") return { body: offlineHtml(body), ext: "html" };
  return { body, ext: format === "text" ? "txt" : format };
}
