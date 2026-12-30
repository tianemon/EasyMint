import { useRowMenu } from "../../../renderer/src/components/paper/RowMenu";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePageMotion } from "../../../renderer/src/components/paper/motion";
import {
  Archive,
  ArrowLeftRight,
  Bus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleCheck,
  Clapperboard,
  Coffee,
  House,
  Plus,
  RefreshCw,
  RotateCcw,
  Share2,
  ShoppingBag,
  SlidersHorizontal,
  Wallet,
  X,
} from "lucide-react";
import { Btn, Dialog, uid, useBack, usePaper } from "../../../renderer/src/components/paper/common";
import { LifeHeader, LifeDock } from "../../../renderer/src/components/paper/Life";
import { kinds, summary, type Entry, type Row } from "../model";
import { categoryTint, type ReportChart, LedgerSummary, Monthly, Spending } from "./Report";
import { ledgerDraft, dayLabel, shift, localDay, money, monthLabel, monthReports, unit } from "./month";
import { monthlyImage } from "./share";
import "./ledger.css";

const icons = new Map([
  ["交通", Bus],
  ["出行", Bus],
  ["餐饮", Coffee],
  ["咖啡", Coffee],
  ["娱乐", Clapperboard],
  ["休闲", Clapperboard],
  ["住房", House],
  ["居家", House],
  ["购物", ShoppingBag],
  ["生活", ShoppingBag],
]);
function rowIcon(row: Row) {
  if (row.kind === "transfer") return ArrowLeftRight;
  if (row.kind === "refund") return RotateCcw;
  return icons.get(row.category ?? "") ?? Wallet;
}
type Totals = ReturnType<typeof summary>;
type Draft = { entry: Entry; old?: Row };
export function Ledger() {
  const rowMenu = useRowMenu();
  const { port, view, words: w, saveFile, showError, onChat } = usePaper();
  const [chart, chooseChart] = useState<ReportChart>("bars");
  const copy = w.ledger;
  const labels = {
    expense: copy.expense,
    income: copy.income,
    refund: copy.refund,
    transfer: copy.transfer,
  };
  const [month, setMonth] = useState(localDay().slice(0, 7)),
    [voided, setVoid] = useState(false);
  const [data, setData] = useState<{ month: string; voided: boolean; rows: Row[]; trend: Totals }>();
  const [reload, refresh] = useState(0),
    [error, fail] = useState(""),
    [saving, busy] = useState(false);
  const [draft, edit] = useState<Draft>(),
    [search, find] = useState(""),
    [stats, showStats] = useState(false);
  const [category, filter] = useState<string>(),
    [kind, select] = useState<"income" | "net" | "balance">();
  const [currency, setCurrency] = useState("CNY");
  const [selection, setSelection] = useState<Set<string>>();
  useBack(() => {
    if (!selection) return false;
    setSelection(undefined);
    return true;
  });
  const [hidden, setHidden] = useState(false);
  const [full, setFull] = useState(false);
  const transition = usePageMotion();
  const list = useRef<HTMLDivElement>(null);
  const returnTop = useRef<number | null>(null);
  const summaryCard = ".lg-page > .lg-scroll > .lg-total";
  function openReport() {
    setSelection(undefined);
    returnTop.current = list.current?.scrollTop ?? 0;
    transition(summaryCard, () => setFull(true), ".lg-expanded");
  }
  function closeReport() {
    transition(".lg-expanded", () => setFull(false), summaryCard, true);
  }
  useLayoutEffect(() => {
    if (full || returnTop.current === null || !list.current) return;
    list.current.scrollTop = returnTop.current;
    list.current.querySelector<HTMLButtonElement>(".lg-monthly")?.focus({ preventScroll: true });
    returnTop.current = null;
  }, [full]);
  const [onDay, setDay] = useState<string>();
  const [picker, setPicker] = useState(false);
  const [year, setYear] = useState(new Date().getFullYear());
  const [filters, setFilters] = useState(false);
  const [exporting, setExporting] = useState(false);
  const pending = useRef<{ key: string; op: string } | undefined>(undefined);
  function reset() {
    setSelection(undefined);
    // Drilling into a category, date or different month starts a new list.
    returnTop.current = null;
    setDay(undefined);
    filter(undefined);
    find("");
    select(undefined);
  }
  useEffect(() => {
    let alive = true;
    if (!view.connected) return;
    const range = { from: month + "-01", until: shift(month, 1) + "-01" };
    const load = async () => {
      const response = await port.command<{ rows: Row[] }>({
        type: "remote",
        query: {
          action: "ledger",
          method: "query",
          input: { ...range, status: voided ? "void" : "active" },
          op: uid(),
        },
      });
      const trend =
        stats && !voided
          ? await port.command<{ groups: Totals }>({
              type: "remote",
              query: {
                action: "ledger",
                method: "summary",
                input: { ...range, from: shift(month, -5) + "-01", by: "month" },
                op: uid(),
              },
            })
          : undefined;
      if (alive) {
        setData({ month, voided, rows: response.rows, trend: trend?.groups ?? [] });
        fail("");
      }
    };
    void load().catch((e) => {
      if (alive) fail(String(e));
    });
    return () => {
      alive = false;
    };
  }, [month, voided, port, view, stats, reload]);
  const loaded = data?.month === month && data.voided === voided;
  const rows = useMemo(
    () => (loaded ? [...data.rows].sort((a, b) => b.date.localeCompare(a.date)) : []),
    [loaded, data],
  );
  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (category === undefined || category === (r.category ?? "")) &&
          (!kind ||
            (kind === "income"
              ? r.kind === "income"
              : kind === "net"
                ? r.kind === "expense" || r.kind === "refund"
                : r.kind !== "transfer")) &&
          [r.category, r.note, r.account, r.toAccount, r.amount, ...(r.tags ?? [])].some((v) =>
            v?.toLowerCase().includes(search.trim().toLowerCase()),
          ),
      ),
    [rows, category, kind, search],
  );
  const [more, expand] = useState(false);
  const entry = draft?.entry;
  function patch(p: Partial<Entry>) {
    if (draft) edit({ ...draft, entry: { ...draft.entry, ...p } });
  }
  async function save(method: "add" | "update" | "void" | "restore", targetDraft = draft) {
    if (!targetDraft || saving) return;
    const { old, entry } = targetDraft;
    const target = { id: old?.id, revision: old?.revision };
    const fields = Object.fromEntries(
      Object.entries(entry).map(([k, v]) => [
        k,
        k === "tags" && Array.isArray(v)
          ? v.map((t) => t.trim()).filter(Boolean)
          : v === "" && !["amount", "date", "currency"].includes(k)
            ? old
              ? null
              : undefined
            : v,
      ]),
    );
    const input =
      method === "add"
        ? { entries: [fields] }
        : method === "update"
          ? { changes: [{ ...target, patch: fields }] }
          : { targets: [target] };
    const key = JSON.stringify([method, input]);
    if (pending.current?.key !== key) pending.current = { key, op: uid() };
    busy(true);
    fail("");
    try {
      await port.command({ type: "remote", query: { action: "ledger", method, input, op: pending.current.op } });
      pending.current = undefined;
      edit(undefined);
      reset();
      setVoid(false);
      showStats(false);
      setCurrency(entry.currency);
      setMonth((method === "update" || method === "add" ? entry.date : old!.date).slice(0, 7));
      refresh((n) => n + 1);
    } catch (e) {
      fail(String(e));
    } finally {
      busy(false);
    }
  }
  const status = !view.connected ? copy.offline : error;
  const life = w.life,
    lang = document.documentElement.lang || "zh-CN";
  const reports = useMemo(() => monthReports(rows, month), [rows, month]);
  const currencies = [...new Set([...rows, ...(stats && loaded ? data.trend : [])].map((row) => row.currency))];
  const activeCurrency = currencies.includes(currency) ? currency : (currencies[0] ?? "CNY");
  const report = reports.find((value) => value.total.currency === activeCurrency);
  const shown = useMemo(
    () => filtered.filter((row) => row.currency === activeCurrency && (!onDay || row.date === onDay)),
    [filtered, activeCurrency, onDay],
  );
  const tints = new Map(report?.categories.map((c, index) => [c.group, categoryTint(index)]));
  const picked = useMemo(() => {
    if (!selection?.size) return [];
    const visible = new Map(shown.map(row => [row.id, row]));
    return Array.from(selection).flatMap(id => visible.get(id) ?? []);
  }, [selection, shown]);
  const count = life.selectedEntries.replace("{count}", String(picked.length));
  function askSelected() {
    if (!picked.length) return;
    setSelection(undefined);
    onChat(ledgerDraft(picked, count, labels, copy.void));
  }
  const display = (value: string) => (hidden ? "••••" : money(value));
  const changeMonth = (to: string) => {
    setMonth(to);
    reset();
    setPicker(false);
    setFull(false);
  };
  const focus = (key: "income" | "net" | "balance") => {
    reset();
    select(kind === key ? undefined : key);
    showStats(false);
    setFull(false);
  };
  function chooseCategory(name: string) {
    reset();
    filter(name);
    select("net");
    showStats(false);
    setFull(false);
    setFilters(false);
  }
  const interactions = {
    hidden,
    toggle: () => setHidden((v) => !v),
    focus,
    kind,
    day: (date: string) => {
      reset();
      setDay(date);
      showStats(false);
      setFull(false);
    },
    category: chooseCategory,
  };
  async function exportSummary() {
    if (!report || hidden || exporting) return;
    setExporting(true);
    try {
      await saveFile(
        "MiBo-" + report.month + "-" + report.total.currency + ".png",
        await monthlyImage(report, chart, w),
      );
    } catch (e) {
      showError(e);
    } finally {
      setExporting(false);
    }
  }
  function start() {
    pending.current = undefined;
    expand(false);
    edit({
      entry: {
        amount: "",
        kind: "expense",
        currency: activeCurrency,
        date: localDay().startsWith(month) ? localDay() : month + "-01",
      },
    });
  }
  const hasFilters = category !== undefined || kind !== undefined || !!onDay || !!search;
  const dayTotals = useMemo(() => new Map(summary(shown, "date").map((t) => [t.group, t])), [shown]);
  return (
    <div className="lg-page">
      {rowMenu.popup}
      {full && report && !voided ? (
        <Monthly chart={chart} chooseChart={chooseChart} {...interactions} report={report} close={closeReport} share={() => void exportSummary()} />
      ) : (
        <>
          <LifeHeader
            title={life.ledger}
            next={
              <button
                type="button"
                className="lg-month"
                aria-label={life.month}
                onClick={() => {
                  setYear(Number(month.slice(0, 4)));
                  setPicker(true);
                }}
              >
                {monthLabel(month, lang)}
                <ChevronDown size={14} />
              </button>
            }
          >
            <Btn
              icon={Share2}
              label={life.reportImage}
              disabled={hidden || !report || voided || exporting}
              quiet
              onClick={() => void exportSummary()}
            />
          </LifeHeader>
          <div className="lg-scroll" ref={list} key={month + voided}>
            {status && (
              <div className="pp-row pp-message">
                <span role="alert" className="pp-grow">
                  {status}
                </span>
                <Btn icon={RefreshCw} label={copy.refresh} onClick={() => refresh((n) => n + 1)} />
              </div>
            )}
            {currencies.length > 1 && (
              <div className="life-tabs" role="group" aria-label={life.chooseCurrency}>
                {currencies.map((c) => (
                  <button
                    type="button"
                    key={c}
                    aria-pressed={c === activeCurrency}
                    onClick={() => {
                      setCurrency(c);
                      reset();
                    }}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}
            {!voided && report && <LedgerSummary report={report} {...interactions} open={openReport} />}
            <div className="lg-list-head">
              <div className="life-tabs">
                {[copy.entries, copy.stats].map((name, i) => (
                  <button
                    type="button"
                    key={name}
                    aria-pressed={!voided && stats === !!i}
                    onClick={() => {
                      reset();
                      setVoid(false);
                      showStats(!!i);
                    }}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <div className="pp-grow" />
              {voided && <small>{copy.void}</small>}
              {!stats && !selection && !!shown.length && (
                <Btn label={life.selectEntries} quiet small onClick={() => setSelection(new Set())} />
              )}
              <Btn
                label={copy.void}
                active={voided}
                quiet
                icon={Archive}
                onClick={() => {
                  reset();
                  showStats(false);
                  setVoid(!voided);
                }}
              />
              {!stats && !selection && (
                <Btn
                  label={w.filter}
                  active={hasFilters}
                  quiet
                  icon={SlidersHorizontal}
                  onClick={() => setFilters(true)}
                />
              )}
            </div>
            {stats ? (
              <div className="lg-stats">
                {report && <Spending report={report} {...interactions} />}
                <h3 className="lg-stat-title">{copy.lastSixMonths}</h3>
                {loaded &&
                  data.trend
                    .filter((b) => b.currency === activeCurrency)
                    .map((b) => (
                      <button
                        type="button"
                        className="lg-row"
                        key={b.group}
                        onClick={() => {
                          changeMonth(b.group);
                          select("net");
                          showStats(false);
                        }}
                      >
                        {monthLabel(b.group, lang, true)}
                        <strong>
                          {b.currency} {display(b.net)}
                        </strong>
                      </button>
                    ))}
              </div>
            ) : (
              <>
                {hasFilters && (
                  <div className="pp-scroller">
                    <Btn icon={X} label={copy.showAll} active small onClick={reset}>
                      {copy.showAll}
                    </Btn>
                    <small>
                      {[
                        onDay ? dayLabel(onDay, lang) : null,
                        category === undefined ? null : category || copy.other,
                        kind
                          ? kind === "income"
                            ? copy.income
                            : kind === "balance"
                              ? copy.balance
                              : copy.spent
                          : null,
                        search,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </div>
                )}
                {shown.map((r, i) => {
                  const checked = selection?.has(r.id);
                  const Icon = selection ? (checked ? CircleCheck : Circle) : rowIcon(r);
                  const sum = dayTotals.get(r.date);
                  const daily =
                    sum &&
                    (Number(sum.expense) || Number(sum.refund)
                      ? [copy.spent, sum.net]
                      : Number(sum.income)
                        ? [copy.income, sum.income]
                        : [copy.transfer, sum.transfer]);
                  return (
                    <div
                      key={r.id}
                      className="lg-entry"
                      data-start={shown[i - 1]?.date !== r.date}
                      data-end={shown[i + 1]?.date !== r.date}
                    >
                      {shown[i - 1]?.date !== r.date && (
                        <div className="lg-date">
                          <time>{dayLabel(r.date, lang)}</time>
                          {daily && !voided && (
                            <span>
                              {daily[0]} {display(daily[1]!)}
                            </span>
                          )}
                        </div>
                      )}
                      <button
                        type="button"
                        className="lg-row"
                        aria-pressed={checked}
                        {...rowMenu.bind(!selection && !saving && view.connected && !r.voided && {
                          label: copy.voidEntry, icon: Archive,
                          confirm: [r.date, r.note || r.category, display(r.amount)].filter(Boolean).join(" · "),
                          run: () => save("void", { old: r, entry: r }),
                        })}
                        onClick={() => {
                          if (selection) {
                            const next = new Set(selection);
                            if (checked) next.delete(r.id);
                            else next.add(r.id);
                            setSelection(next);
                            return;
                          }
                          const { kind, date, amount, currency, note, category, tags, account, toAccount, originalId } =
                            r;
                          pending.current = undefined;
                          expand(true);
                          edit({
                            old: r,
                            entry: {
                              kind,
                              date,
                              amount,
                              currency,
                              note,
                              category,
                              tags,
                              account,
                              toAccount,
                              originalId,
                            },
                          });
                        }}
                      >
                        <span
                          className="lg-glyph"
                          data-kind={r.kind}
                          style={selection ? undefined : { color: tints.get(r.category ?? "") }}
                        >
                          <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
                        </span>
                        <span className="lg-row-copy">
                          <b>{r.note || r.category || labels[r.kind]}</b>
                          <small>
                            {[
                              r.kind !== "expense" || !r.category ? labels[r.kind] : undefined,
                              r.category,
                              r.account,
                              r.toAccount,
                              ...(r.tags ?? []),
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        </span>
                        <strong data-type={r.kind}>
                          {hidden
                            ? "••••"
                            : (r.kind === "expense" ? "−" : r.kind === "transfer" ? "" : "+") + money(r.amount)}
                        </strong>
                      </button>
                    </div>
                  );
                })}
              </>
            )}
            {loaded && !(stats ? data.trend : shown).length && (
              <div className="pp-empty">
                <Wallet />
                {hasFilters ? life.emptyFilter : copy.empty}
              </div>
            )}
            {!loaded && !status && <div className="pp-empty">{w.opening}</div>}
          </div>
          {selection ? (
            <div className="life-dock lg-selection">
              <button type="button" className="life-mibo" onClick={askSelected} disabled={!picked.length}>
                <span aria-live="polite">{count}</span>
                <b>{life.askSelected}</b>
              </button>
              <button type="button" className="life-create" onClick={() => setSelection(undefined)}>{w.cancel}</button>
            </div>
          ) : (
            <LifeDock
              icon={Plus}
              label={copy.add}
              hint={life.askLedger}
              action={start}
              disabled={!view.connected}
              context={
                life.ledgerContext +
                " · " +
                month +
                " · " +
                activeCurrency +
                (category ? " · " + category : "") +
                (onDay ? " · " + onDay : "")
              }
            />
          )}
        </>
      )}
      {picker && (
        <Dialog title={life.month} close={() => setPicker(false)}>
          <div className="pp-stack">
            <div className="lg-list-head">
              <Btn label={life.yearBefore} icon={ChevronLeft} quiet onClick={() => setYear((y) => y - 1)} />
              <strong>{year}</strong>
              <Btn label={life.yearAfter} icon={ChevronRight} quiet onClick={() => setYear((y) => y + 1)} />
            </div>
            <div className="lg-month-grid">
              {Array.from({ length: 12 }, (_, i) => {
                const value = String(year).padStart(4, "0") + "-" + String(i + 1).padStart(2, "0");
                return (
                  <Btn
                    key={value}
                    label={new Intl.DateTimeFormat(lang, { month: "short" }).format(new Date(value + "-01T12:00:00"))}
                    active={value === month}
                    onClick={() => changeMonth(value)}
                  />
                );
              })}
            </div>
            <div className="lg-list-head">
              <Btn label={copy.previousMonth} onClick={() => changeMonth(shift(month, -1))} />
              <Btn label={life.today} primary onClick={() => changeMonth(localDay().slice(0, 7))} />
              <Btn label={copy.nextMonth} onClick={() => changeMonth(shift(month, 1))} />
            </div>
          </div>
        </Dialog>
      )}
      {filters && (
        <Dialog title={life.showFilter} close={() => setFilters(false)}>
          <div className="pp-stack">
            <input
              autoFocus
              aria-label={copy.search}
              placeholder={copy.search}
              value={search}
              onChange={(e) => find(e.target.value)}
            />
            <div className="pp-row pp-wrap">
              {[...new Set(rows.filter((r) => r.currency === activeCurrency).map((r) => r.category ?? ""))].map((c) => (
                <Btn
                  key={c}
                  label={c || copy.other}
                  active={category === c}
                  onClick={() => filter(c === category ? undefined : c)}
                />
              ))}
            </div>
            <div className="pp-row">
              <Btn label={copy.refresh} quiet icon={RefreshCw} onClick={() => refresh((n) => n + 1)} />
              <div className="pp-grow" />
              <Btn label={life.cancelFilter} onClick={reset} />
              <Btn
                label={w.done}
                primary
                onClick={() => {
                  showStats(false);
                  setFilters(false);
                }}
              />
            </div>
          </div>
        </Dialog>
      )}
      {draft && entry && (
        <Dialog
          title={draft.old ? copy.entry : copy.addEntry}
          close={() => {
            if (!saving) {
              edit(undefined);
              fail("");
              refresh((n) => n + 1);
            }
          }}
        >
          <div className="lg-form">
            <div className="pp-row lg-kinds">
              {kinds.map((k) => (
                <Btn
                  key={k}
                  small
                  label={labels[k]}
                  active={entry.kind === k}
                  disabled={saving || draft.old?.voided}
                  onClick={() =>
                    patch({
                      kind: k,
                      toAccount: k === "transfer" ? entry.toAccount : "",
                      originalId: k === "refund" ? entry.originalId : "",
                    })
                  }
                />
              ))}
            </div>
            <label className="lg-amount-entry">
              <span>{unit(entry.currency)}</span>
              <input
                aria-label={copy.amount}
                autoFocus
                inputMode="decimal"
                placeholder="0.00"
                disabled={saving || draft.old?.voided}
                value={entry.amount}
                onChange={(e) => patch({ amount: e.target.value })}
              />
            </label>
            <div className="pp-scroller lg-quick-categories">
              {[...new Set(rows.filter((r) => r.kind === entry.kind && r.category).map((r) => r.category!))].map(
                (name) => (
                  <Btn
                    key={name}
                    label={name}
                    disabled={saving || draft.old?.voided}
                    active={entry.category === name}
                    small
                    onClick={() => patch({ category: name })}
                  />
                ),
              )}
            </div>
            {(["note", "category", "date", "currency", "account", "toAccount", "tags", "originalId"] as const).map(
              (k) => {
                if ((k === "toAccount" && entry.kind !== "transfer") || (k === "originalId" && entry.kind !== "refund"))
                  return null;
                if (!more && ["currency", "tags"].includes(k)) return null;
                if (!more && k === "account" && entry.kind !== "transfer") return null;
                const name = {
                  date: copy.date,
                  note: copy.memo,
                  category: copy.category,
                  currency: copy.currency,
                  account: copy.account,
                  toAccount: copy.destination,
                  tags: copy.tags,
                  originalId: copy.originalId,
                }[k];
                return (
                  <label key={k}>
                    {name}
                    <input
                      disabled={saving || draft.old?.voided}
                      placeholder={k === "date" ? "YYYY-MM-DD" : k === "tags" ? copy.separateByComma : name}
                      value={k === "tags" ? (entry.tags?.join(",") ?? "") : (entry[k] ?? "")}
                      onChange={(e) =>
                        patch({
                          [k]:
                            k === "tags"
                              ? e.target.value.split(/[,，]/)
                              : k === "currency"
                                ? e.target.value.toUpperCase()
                                : e.target.value,
                        })
                      }
                    />
                  </label>
                );
              },
            )}
            <Btn label={copy.more} active={more} onClick={() => expand(!more)} />
            {draft.old && <small>ID · {draft.old.id}</small>}
            {status && <p role="alert">{status}</p>}
            <div className="pp-row">
              {draft.old && (
                <Btn
                  label={draft.old.voided ? copy.restore : copy.voidEntry}
                  disabled={!view.connected || saving}
                  onClick={() => void save(draft.old?.voided ? "restore" : "void")}
                />
              )}
              {!draft.old?.voided && (
                <Btn
                  primary
                  label={copy.save}
                  disabled={!view.connected || saving}
                  onClick={() => void save(draft.old ? "update" : "add")}
                />
              )}
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
