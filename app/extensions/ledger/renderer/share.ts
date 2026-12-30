import type { Words } from "../../../renderer/src/components/paper/common";
import { categoryTint, type ReportChart } from "./Report";
import { money, monthLabel, unit, type MonthReport } from "./month";

/** Render the currently selected currency. Do not include transaction notes or account names. */
export async function monthlyImage(report: MonthReport, chart: ReportChart, words: Words): Promise<Blob> {
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  const { total, days, categories, month } = report;
  const background = "#fafafa", ink = "#1b1c20", soft = "#656870";
  const accent = chart === "lineChart" ? "#4566c8" : ink;
  canvas.width = 1080;
  canvas.height = 1010 + Math.max(1, categories.length) * 94;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error(words.missing);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  function text(
    value: string,
    x: number,
    y: number,
    size: number,
    color = ink,
    width = 920,
    align: CanvasTextAlign = "left",
    weight = 500,
  ) {
    ctx!.fillStyle = color;
    ctx!.textAlign = align;
    ctx!.font = weight + " " + size + "px system-ui, sans-serif";
    ctx!.fillText(value, x, y, width);
  }
  text("MiBo", 76, 100, 40, accent, 230, "left", 780);
  text(
    monthLabel(month, document.documentElement.lang || "zh-CN", true) + words.life.monthly,
    1003,
    100,
    36,
    soft,
    650,
    "right",
  );
  text(words.ledger.spent + " · " + total.currency, 76, 225, 36, soft);
  text(unit(total.currency) + money(total.net), 76, 355, 115, ink, chart === "ring" ? 656 : 930, "left", 700);
  text(words.ledger.income + "  " + money(total.income), 76, 438, 37, ink, 429);
  text(words.ledger.balance + "  " + money(total.balance), 1004, 438, 37, ink, 429, "right");
  const max = Math.max(0.01, ...days.map((d) => Number(d.value)));
  if (chart === "ring" && categories.some(c => c.share > 0)) {
    let angle = -Math.PI / 2;
    categories.forEach(({ share }, i) => {
      if (share <= 0) return;
      const end = angle + share * 2 * Math.PI;
      ctx.strokeStyle = categoryTint(i);
      ctx.lineWidth = 26;
      ctx.beginPath();
      ctx.arc(880, 264, 106, angle, end - Math.min(.025, (end - angle) / 3));
      ctx.stroke();
      angle = end;
    });
  }
  if (chart === "lineChart") {
    ctx.strokeStyle = accent;
    ctx.lineWidth = 6;
    ctx.lineJoin = "round";
    ctx.beginPath();
    days.forEach(({value}, i) => ctx.lineTo(76 + 928 * (i + .5) / days.length, 684 - Math.max(5, 153 * Number(value) / max)));
    ctx.stroke();
  }
  days.forEach(({ date, value }, i) => {
    const span = 928 / days.length;
    const h = Math.max(5, (153 * Number(value)) / max);
    const x = 76 + span * (i + 0.5);
    ctx.fillStyle = i === days.length - 1 ? accent : categoryTint(0);
    ctx.beginPath();
    if (chart === "lineChart") {
      ctx.fillStyle = accent;
      ctx.arc(x, 684 - h, 10, 0, Math.PI * 2);
    } else ctx.roundRect(x - 27, 684 - h, 54, h, Math.min(h / 2, 27));
    ctx.fill();
    text(String(+date.slice(8)) + words.life.dayAbbr, x, 737, 28, soft, span - 7, "center");
  });
  text(words.life.categorySpent, 76, 855, 39, ink, 530, "left", 650);
  categories.forEach((c, i) => {
    const y = 942 + 94 * i;
    ctx.fillStyle = categoryTint(i);
    ctx.beginPath();
    ctx.arc(86, y - 12, 11, 0, Math.PI * 2);
    ctx.fill();
    text(c.group || words.ledger.other, 123, y, 36, ink, 431);
    text((c.share * 100).toFixed(1) + "%", 725, y, 31, soft, 154, "right");
    text(money(c.net), 1006, y, 36, ink, 260, "right", 620);
  });
  if (!categories.length) text(words.life.noSpend, 76, 942, 32, soft);
  text(month + "   ·   " + total.count + " " + words.life.entries, 76, canvas.height - 58, 26, soft);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error(words.missing))), "image/png"),
  );
}
