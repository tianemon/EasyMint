import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { LedgerStore, type Action } from "./store";
import { ledgerTools } from "./tools";
import { ledgerDraft } from "./renderer/month";
let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "mibo-ledger-test-"));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));
function run(action: Action, input: unknown = {}, op: string = randomUUID()) {
  return new LedgerStore(base).run(action, input, op, "test");
}
const expense = { amount: "128", kind: "expense", category: "交通", tags: ["杭州"], date: "2026-03-14" };
it("replays receipts across restarts, corrects the original and nets a later refund", () => {
  const entries = [expense, { ...expense, category: "餐饮", amount: "86" }, { ...expense, amount: "32" }];
  const first = run("add", { entries }, "one");
  expect(first.totals[0].net).toBe("246.00");
  expect(run("add", { entries }, "one")).toMatchObject({ replayed: true, rows: first.rows });
  expect(() => run("add", { entries: [expense] }, "one")).toThrow(/编号/);
  const [ticket, lunch] = first.rows;
  const change = { id: lunch.id, revision: 1, patch: { amount: "68" } };
  run("update", { changes: [change] });
  expect(() => run("update", { changes: [change] })).toThrow(/冲突/);
  run("add", { entries: [{ kind: "refund", originalId: ticket.id, date: "2026-04-01", amount: "20" }] });
  const result = run("summary", { tag: "杭州", by: "category", compare: { from: "2026-03-01", until: "2026-04-01" } });
  expect(result.totals[0].net).toBe("208.00");
  expect(result.comparison.totals[0].net).toBe("228.00");
  expect(result.groups.find((g: { group: string }) => g.group === "交通").net).toBe("140.00");
  expect(run("query", { ids: [lunch.id], history: true }).history[0]).toHaveLength(2);
  expect(() => run("void", { targets: [{ id: ticket.id, revision: 1 }] })).toThrow(/退款/);
});
it("rejects partial batches, handles equal purchases, transfer, void and CSV safely", () => {
  expect(() => run("add", { entries: [expense, { ...expense, amount: "0.011" }] })).toThrow(/精度/);
  expect(run("query").total).toBe(0);
  const coffee = { ...expense, amount: "0.10", note: "=1+1" };
  const result = run("add", {
    entries: [
      coffee,
      coffee,
      { ...expense, currency: "JPY" },
      { ...expense, kind: "transfer", account: "A", toAccount: "B" },
    ],
  });
  expect(result.totals).toMatchObject([
    { net: "0.20", transfer: "128.00" },
    { currency: "JPY", net: "128" },
  ]);
  const id = result.rows[0].id;
  run("void", { targets: [{ id, revision: 1 }] });
  expect(run("query").total).toBe(3);
  run("restore", { targets: [{ id, revision: 2 }] });
  expect(run("query", { limit: 1 }).next).toBe(1);
  expect(readFileSync(run("export").path, "utf8")).toContain("'=1+1");
});
it("passes only the selected ledger references to chat and respects subsequent edits", async () => {
  const { rows } = run("add", { entries: Array(3).fill({ ...expense, note: "私人备注", account: "个人账户" }) });
  const [first, second, another] = rows;
  const labels = { expense: "支出", income: "收入", transfer: "转账", refund: "退款" };
  const text = ledgerDraft([second, first], "已选 2 笔账单", labels, "已作废");
  expect(text).not.toContain(another.id);
  expect(text).not.toMatch(/私人备注|个人账户|128.00/);
  const ids = text.match(/[a-f0-9-]{36}/g);
  expect(ids).toEqual([second.id, first.id]);
  const tools = ledgerTools(new LedgerStore(base), "run", () => {}, () => {});
  const call = async (action: string, input: object) => {
    const tool = tools.find(t => t.name === "ledger_" + action)!;
    const result = await tool.execute(randomUUID(), input, undefined, undefined, {} as never);
    const part = result.content[0];
    if (part?.type !== "text") throw Error("Missing ledger result");
    return JSON.parse(part.text);
  };
  expect((await call("query", { ids })).total).toBe(2);
  expect((await call("summary", { ids })).totals[0].net).toBe("256.00");
  const target = { id: first.id, revision: first.revision };
  const { rows: changed } = await call("void", { targets: [target] });
  expect(ledgerDraft(changed, "已选 1 笔账单", labels, "已作废")).toContain("已作废");
  expect((await call("query", { ids: [first.id], status: "void" })).rows[0].revision).toBe(2);
  await expect(call("restore", { targets: [target] })).rejects.toThrow(/版本冲突/);
  expect((await call("query", { ids: [another.id] })).rows[0]).toEqual(another);
});

it("checks private access and live state at invocation", async () => {
  let enabled = true;
  const changed = vi.fn();
  const tools = ledgerTools(
    new LedgerStore(base),
    "run",
    () => {
      if (!enabled) throw Error("disabled");
    },
    changed,
  );
  expect(tools).toHaveLength(8);
  await tools[0].execute("one", { entries: [expense] }, undefined, undefined, {} as never);
  expect(changed).toHaveBeenCalledOnce();
  enabled = false;
  for (const tool of tools) await expect(tool.execute("two", {}, undefined, undefined, {} as never)).rejects.toThrow("disabled");
});

it("exports a consistent snapshot with selected fields, currencies and no hidden detail", () => {
  const { version } = run("add", {
    entries: [
      { ...expense, note: "不公开的备注" },
      { ...expense, currency: "JPY", amount: "45" },
    ],
  });
  const read = (input: unknown) => readFileSync(run("export", input).path, "utf8");
  const txt = read({ version, format: "text", metrics: ["net"], groups: [] });
  expect(txt).toContain("CNY 净支出 128.00");
  expect(txt).toContain("JPY 净支出 45");
  expect(txt).not.toMatch(/备注|交通|收入/);
  const data = JSON.parse(
    read({ format: "json", version, groups: ["category", "month"], metrics: ["count", "expense"] }),
  );
  expect(data.version).toBe(version);
  expect(data.sections.map((g: { by: string }) => g.by)).toEqual(["category", "month"]);
  expect(data.totals.find((r: { currency: string }) => r.currency === "CNY").values).toEqual({
    count: 1,
    expense: "128.00",
  });
  expect(read({ columns: ["amount", "currency"] })).not.toContain("备注");
  expect(read({ format: "text", from: "2027-01-01" })).toContain("没有符合条件");
  run("add", { entries: [expense] });
  expect(() => read({ version })).toThrow(/已更新/);
});
it("persists reusable report preferences without retaining dates, with replay and stale-edit protection", () => {
  const spec = {
    action: "save",
    name: "日常",
    revision: 0,
    settings: { format: "text", metrics: ["expense"], groups: ["month"] },
  };
  const first = run("template", spec, "create");
  expect(first.revision).toBe(1);
  expect(run("template", spec, "create").replayed).toBe(true);
  expect(run("template", { action: "list" }).templates).toMatchObject([
    { name: "日常", revision: 1, settings: spec.settings },
  ]);
  expect(() => run("template", spec)).toThrow(/冲突/);
  expect(() => run("template", { ...spec, settings: { format: "csv", groups: ["month"] } })).toThrow();
  run("add", { entries: [expense] });
  const read = (input: object) => readFileSync(run("export", { template: "日常", ...input }).path, "utf8");
  expect(read({ from: "2026-03-01" })).toContain("2026-03 · CNY 支出 128.00");
  expect(read({ metrics: ["income"] })).toContain("收入 0.00");
  expect(read({})).not.toContain("收入");
  expect(read({ from: "2026-04-01" })).toContain("没有符合条件");
  run("add", { entries: [{ kind: "income", amount: "999", category: "个人薪资", date: expense.date }] });
  expect(read({ groups: ["category"] })).not.toMatch(/个人薪资|999/);
  run("template", { action: "delete", name: "日常", revision: 1 });
  expect(() => read({})).toThrow(/找不到/);
  expect(run("template", spec).revision).toBe(3);
  expect(() => run("template", { action: "delete", name: "日常", revision: 1 })).toThrow(/冲突/);
});
it("exports self-contained markup, escaping untrusted category labels", () => {
  run("add", { entries: [{ ...expense, category: '<img src=x onerror="x">' }] });
  const html = readFileSync(run("export", { format: "html" }).path, "utf8");
  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img");
  expect(html).toContain("128.00");
});
it("produces PNG and multi-page PDF on hosts with CJK fonts or fails explicitly", async () => {
  const { GlobalFonts, loadImage } = await import("@napi-rs/canvas");
  run("add", { entries: Array.from({ length: 65 }, (_, i) => ({ ...expense, category: "项目" + i })) });
  if (
    !GlobalFonts.families.some((f) =>
      /Noto Sans (CJK )?SC|Source Han Sans|Microsoft YaHei|WenQuanYi|Songti SC|PingFang SC|Arial Unicode MS|Droid Sans Fallback/i.test(
        f.family,
      ),
    )
  ) {
    await expect(run("export", { format: "png" })).rejects.toThrow("字体");
    return;
  }
  const png = readFileSync((await run("export", { format: "png" })).path);
  expect((await loadImage(png)).height).toBeGreaterThan(2000);
  const pdf = readFileSync((await run("export", { format: "pdf" })).path);
  expect(pdf.toString("ascii", 0, 8)).toBe("%PDF-1.4");
  expect(pdf.toString("latin1")).toMatch(/\/Count 3 /);
});
