import { useId, useRef } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Eye, EyeOff, Share2 } from "lucide-react";
import { Btn, useBack, usePaper } from "../../../renderer/src/components/paper/common";
import { dayLabel, localDay, money, monthLabel, unit, type MonthReport } from "./month";

export type ReportChart = "bars" | "lineChart" | "ring";
const colors = ["#668ad2", "#de894f", "#539d89", "#9974ba", "#ce9d39", "#bf6575"];
export const categoryTint = (index: number) => colors[index % colors.length]!;
type Focus = "income" | "net" | "balance";
type Props = {
  report: MonthReport;
  hidden: boolean;
  toggle: () => void;
  day: (value: string) => void;
  category: (name: string) => void;
  focus: (key: Focus) => void;
  kind?: Focus;
};
function Wave({ values }: { values: number[] }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const max = Math.max(...values, 0.01);
  const points = values.map((v, i) => ({ x: ((i + 0.5) * 320) / values.length, y: 71 - (60 * v) / max }));
  const d = points
    .map(({ x, y }, i) => {
      const prev = points[i - 1];
      if (!prev) return "M" + x + " " + y;
      const mid = (x + prev.x) / 2;
      return "C" + mid + " " + prev.y + " " + mid + " " + y + " " + x + " " + y;
    })
    .join(" ");
  return (
    <svg className="lg-wave" viewBox="0 0 320 82" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id + "line"}>
          <stop stopColor="#12b5a6" />
          <stop offset=".52" stopColor="#3384eb" />
          <stop offset="1" stopColor="#8657e7" />
        </linearGradient>
        <linearGradient id={id + "fill"} x2="0" y2="1">
          <stop stopColor="#6986f4" stopOpacity=".27" />
          <stop offset="1" stopColor="#96ceff" stopOpacity=".02" />
        </linearGradient>
      </defs>
      <path d={d + "V82H" + points[0]!.x + "Z"} fill={"url(#" + id + "fill)"} />
      <path d={d} stroke={"url(#" + id + "line)"} fill="none" strokeWidth="2.8" vectorEffect="non-scaling-stroke" />
      {points.map(({ x, y }, i) => (
        <circle
          key={x}
          cx={x}
          cy={y}
          r={i === points.length - 1 ? 5 : 3.2}
          fill={i === points.length - 1 ? "#8657e7" : i === 0 ? "#12b5a6" : "#3384eb"}
          stroke="#fff"
          strokeWidth="1.4"
        />
      ))}
    </svg>
  );
}

function Ring({ report, hidden }: Pick<Props, "report" | "hidden">) {
  let start = 0;
  return (
    <div className="lg-pie" aria-hidden="true">
      <svg viewBox="0 0 120 120">
        <circle cx="60" cy="60" r="49" stroke="var(--pp-soft)" strokeWidth="13" fill="none" />
        {!hidden &&
          report.categories.map(({ group, share }, index) => {
            const length = 100 * share,
              gap = Math.min(0.88, length * 0.2),
              offset = -start;
            start += length;
            return length > 0 ? (
              <circle
                key={group}
                transform="rotate(-90 60 60)"
                cx="60"
                cy="60"
                r="49"
                fill="none"
                pathLength="100"
                strokeWidth="13"
                stroke={categoryTint(index)}
                strokeDasharray={length - gap + " " + (100 - length + gap)}
                strokeDashoffset={offset}
              />
            ) : null;
          })}
      </svg>
    </div>
  );
}

function Days({ report, hidden, day, curve = false }: Pick<Props, "report" | "hidden" | "day"> & { curve?: boolean }) {
  const { words: w } = usePaper();
  const { days } = report;
  const values = days.map((d) => (hidden ? 0 : Number(d.value))),
    max = Math.max(0.01, ...values);
  const lang = document.documentElement.lang || "zh-CN";
  return (
    <div className="lg-days">
      {curve && <Wave values={values} />}
      {days.map(({ date, value }, i) => (
        <button
          type="button"
          key={date}
          onClick={() => day(date)}
          aria-label={
            dayLabel(date, lang) + " · " + (hidden ? w.life.chosenDay : unit(report.total.currency) + money(value))
          }
        >
          {!curve && <i style={{ height: Math.max(3, (values[i]! / max) * 76) + "px" }} />}
          <span>
            {Number(date.slice(8))}
            {w.life.dayAbbr}
          </span>
        </button>
      ))}
    </div>
  );
}

function Categories({
  report,
  hidden,
  category,
  compact = false,
}: Pick<Props, "report" | "hidden" | "category"> & { compact?: boolean }) {
  const { words: w } = usePaper();
  return (
    <div className={compact ? "lg-legend" : "lg-cats"}>
      {report.categories.map(({ group, share, net }, i) => (
        <button type="button" className="lg-category" key={group} onClick={() => category(group)}>
          <i style={{ backgroundColor: categoryTint(i) }} />
          <span>{group || w.ledger.other}</span>
          {!compact && (
            <>
              {!hidden && <small>{(share * 100).toFixed(1)}%</small>}
              <strong>{hidden ? "••••" : report.total.currency + " " + money(net)}</strong>
              <ChevronRight size={13} />
            </>
          )}
        </button>
      ))}
      {!report.categories.length && <small>{w.life.noSpend}</small>}
    </div>
  );
}

export function LedgerSummary({ open, chart = "bars", ...props }: Props & { open?: () => void; chart?: ReportChart }) {
  const { report, hidden, toggle, kind, focus } = props;
  const { words: w } = usePaper();
  const { total } = report;
  const lang = document.documentElement.lang || "zh-CN";
  const time =
    report.month === localDay().slice(0, 7) ? w.life.thisMonth : monthLabel(report.month, lang) + w.life.monthlySpent;
  const label = (v: string) => (hidden ? "••••" : money(v));
  return (
    <div
      className="lg-total"
      onClick={open && ((event) => {
        if (!(event.target as Element).closest("button")) open();
      })}
    >
      <div className="lg-hero-head">
        <div>
          {time}
          <Btn small quiet icon={hidden ? EyeOff : Eye} label={hidden ? w.life.reveal : w.life.hide} onClick={toggle} />
        </div>
        {open && (
          <button className="lg-monthly" aria-label={w.life.openReport} type="button" onClick={open}>
            {w.life.monthReport}
            <ArrowUpRight size={15} />
          </button>
        )}
      </div>
      <div className="lg-hero-body">
        <div className="lg-amounts">
          <button className="lg-primary" type="button" aria-pressed={kind === "net"} onClick={() => focus("net")}>
            <span>{unit(total.currency)}</span>
            <strong>{label(total.net)}</strong>
          </button>
          <div className="lg-secondary">
            {(["income", "balance"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => focus(k)}>
                <span>{k === "income" ? w.life.thisIncome : w.ledger.balance}</span>
                <strong>{label(total[k])}</strong>
              </button>
            ))}
          </div>
        </div>
        {chart === "ring" && <Ring report={report} hidden={hidden} />}
      </div>
      {open && report.categories.some(c => c.share > 0) ? (
        !hidden && <>
          <div className="lg-ratio" aria-hidden="true">
            {report.categories.map((c, i) => c.share > 0 &&
              <i key={c.group} style={{ flex: c.share, backgroundColor: categoryTint(i) }} />)}
          </div>
          <Categories {...props} compact />
        </>
      ) : chart === "ring" ? (
        <Categories {...props} compact />
      ) : (
        <>
          {chart === "lineChart" && (
            <small className="lg-week-title">
              {weekLabel(w.life, report)}　{unit(total.currency)}
              {label(report.spent)}
            </small>
          )}
          <Days {...props} curve={chart === "lineChart"} />
        </>
      )}
    </div>
  );
}

function weekLabel(labels: { days: string; recentDays: string }, report: MonthReport) {
  return report.days.length === 7 ? labels.recentDays : labels.days.replace("{{n}}", String(report.days.length));
}

export function Spending({ report, ...props }: Props) {
  const { words: w } = usePaper();
  return (
    <>
      <h3 className="lg-stat-title">
        {w.life.categorySpent}
        <small>{w.life.ratio}</small>
      </h3>
      <Categories report={report} {...props} />
    </>
  );
}

export function Monthly({ close, share, chart, chooseChart, ...props }: Props & { close: () => void; share: () => void; chart: ReportChart; chooseChart: (value: ReportChart) => void }) {
  const { words: w } = usePaper();
  const { report, hidden } = props;
  const drag = useRef<{ pointer: number; start: number } | null>(null);
  const panel = useRef<HTMLElement>(null);
  const lang = document.documentElement.lang || "zh-CN";
  function release(pointer: number, y?: number) {
    const node = panel.current, origin = drag.current;
    if (!node || !origin || origin.pointer !== pointer) return;
    drag.current = null;
    if (y !== undefined && y - origin.start > 54) {
      // Capture the displaced report for the return animation.
      close();
      return;
    }
    delete node.dataset.dragging;
    node.style.removeProperty("transform");
  }
  useBack(() => {
    close();
    return true;
  });
  return (
    <section className="lg-expanded" ref={panel}>
      <div
        className="lg-report-head"
        onPointerDown={(e) => {
          const node = panel.current;
          if (!node || !e.isPrimary || e.button !== 0 || (e.target as Element).closest("button")) return;
          const transform = getComputedStyle(node).transform;
          const current = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
          drag.current = { pointer: e.pointerId, start: e.clientY - current / 0.75 };
          node.dataset.dragging = "true";
          node.style.transform = "translateY(" + current + "px)";
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (drag.current?.pointer === e.pointerId && panel.current)
            panel.current.style.transform = "translateY(" + Math.max(0, e.clientY - drag.current.start) * 0.75 + "px)";
        }}
        onPointerCancel={(e) => release(e.pointerId)}
        onLostPointerCapture={(e) => release(e.pointerId)}
        onPointerUp={(e) => release(e.pointerId, e.clientY)}
      >
        <Btn quiet label={w.life.swipeClose} icon={ChevronLeft} onClick={close} />
        <strong>{monthLabel(report.month, lang, true) + w.life.monthly}</strong>
        <Btn quiet label={w.life.reportImage} icon={Share2} onClick={share} disabled={hidden} />
      </div>
      <div className="life-tabs lg-chart-options" role="group" aria-label={w.life.chart}>
        {(["bars", "lineChart", "ring"] as const).map(key => (
          <button key={key} type="button" aria-pressed={key === chart} onClick={() => chooseChart(key)}>
            {w.life[key]}
          </button>
        ))}
      </div>
      <div className="lg-scroll">
        <LedgerSummary {...props} chart={chart} />
        {(chart === "ring") && (
          <>
            <h3 className="lg-stat-title">
              {weekLabel(w.life, report)}
              <small>{hidden ? "••••" : unit(report.total.currency) + money(report.spent)}</small>
            </h3>
            <Days {...props} />
          </>
        )}
        <Spending {...props} />
        <p className="lg-report-range">
          {report.month}　{report.total.count} {w.life.entries}
        </p>
      </div>
    </section>
  );
}
