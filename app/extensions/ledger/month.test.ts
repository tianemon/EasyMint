import { expect, it } from "vitest";
import { money, monthReports, shift } from "./renderer/month";
import type { Row } from "./model";
const entry = (day: string, kind: Row["kind"], amount: string, category: string, currency = "CNY"): Row => ({
  id: day + category,
  revision: 1,
  voided: false,
  source: "sample",
  modified: 1,
  date: "2024-02-" + day,
  kind,
  amount,
  currency,
  category,
});
it("uses the selected calendar month, splitting currencies and excluding voids and transfers from spending", () => {
  const rows = [
    entry("26", "expense", "15.10", "早餐"),
    entry("27", "expense", "5.20", "早餐"),
    entry("27", "refund", "3.30", "早餐"),
    entry("28", "refund", "4.00", "交通"),
    entry("26", "expense", "20.91", "出行", "USD"),
    entry("12", "income", "100.00", "工资"),
    entry("27", "transfer", "25.50", "转给自己"),
    { ...entry("29", "expense", "200.00", "消费"), voided: true },
    { ...entry("27", "expense", "123456", "外月"), date: "2024-01-27" },
  ];
  const [cny, usd] = monthReports(rows, "2024-02", "2024-03-02");
  expect(cny!.total).toMatchObject({
    currency: "CNY",
    expense: "20.30",
    net: "13.00",
    balance: "87.00",
    transfer: "25.50",
  });
  expect(cny!.days).toHaveLength(7);
  expect(cny!.days[0]?.date).toBe("2024-02-23");
  expect(cny!.days.at(-1)).toEqual({ date: "2024-02-29", value: "0.00" });
  expect(cny!.spent).toBe("20.30");
  expect(cny!.categories.map((c) => [c.group, c.net, c.share])).toEqual([
    ["早餐", "17.00", 1],
    ["交通", "-4.00", 0],
  ]);
  expect(usd!.total).toMatchObject({ currency: "USD", expense: "20.91" });
  expect(monthReports(rows, "2024-02", "2024-02-01")[0]!.days).toEqual([{ date: "2024-02-01", value: "0.00" }]);
  expect(shift("2024-01", -1)).toBe("2023-12");
});
it("formats display values without rounding the stored amount", () => {
  expect(money("3540.00")).toBe("3,540");
  expect(money("-120015.20")).toBe("-120,015.20");
  expect(money("1234567890123456789.120")).toBe("1,234,567,890,123,456,789.120");
});
