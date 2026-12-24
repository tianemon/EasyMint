import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Plus, RefreshCw, Wallet } from "lucide-react";
import { Btn, Dialog, uid, usePaper } from "../../../renderer/src/components/paper/common";
import { kinds, summary, type Entry, type Row } from "../model";
import "./ledger.css";

function localDay(d = new Date()) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function shift(month: string, n: number) {
  const d = new Date(month + "-01T12:00:00");
  d.setMonth(d.getMonth() + n);
  return localDay(d).slice(0, 7);
}
type Totals = ReturnType<typeof summary>;
type Draft = { entry: Entry; old?: Row };
export function Ledger() {
  const { port, view, words } = usePaper();
  const copy = words.ledger;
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
  const pending = useRef<{ key: string; op: string } | undefined>(undefined);
  function reset() {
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
  const rows = loaded ? data.rows : [];
  const filtered = rows.filter(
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
  );
  const [more, expand] = useState(false);
  const entry = draft?.entry;
  function patch(p: Partial<Entry>) {
    if (draft) edit({ ...draft, entry: { ...draft.entry, ...p } });
  }
  async function save(method: "add" | "update" | "void" | "restore") {
    if (!draft || saving) return;
    const { old, entry } = draft;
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
      setMonth((method === "update" || method === "add" ? entry.date : old!.date).slice(0, 7));
      refresh((n) => n + 1);
    } catch (e) {
      fail(String(e));
    } finally {
      busy(false);
    }
  }
  const status = !view.connected ? copy.offline : error;
  const totals = summary(rows);
  return (
    <div className="lg-page">
      <div className="pp-row">
        <Btn
          icon={ChevronLeft}
          label={copy.previousMonth}
          onClick={() => {
            reset();
            setMonth(shift(month, -1));
          }}
        />
        <strong>{month}</strong>
        <Btn
          icon={ChevronRight}
          label={copy.nextMonth}
          onClick={() => {
            reset();
            setMonth(shift(month, 1));
          }}
        />
        <span className="pp-grow" />
        <Btn icon={RefreshCw} label={copy.refresh} onClick={() => refresh((n) => n + 1)} />
        <Btn
          primary
          icon={Plus}
          label={copy.add}
          onClick={() => {
            pending.current = undefined;
            expand(false);
            edit({
              entry: {
                amount: "",
                kind: "expense",
                currency: "CNY",
                date: localDay().startsWith(month) ? localDay() : month + "-01",
              },
            });
          }}
        >
          {copy.add}
        </Btn>
      </div>
      {status && <p role="alert">{status}</p>}
      {!voided &&
        totals.map((b) => (
          <div className="lg-total" key={b.currency}>
            {(["net", "income", "balance"] as const).map((k) => (
              <button
                key={k}
                aria-pressed={kind === k}
                onClick={() => {
                  reset();
                  select(kind === k ? undefined : k);
                  showStats(false);
                }}
              >
                <small>
                  {k === "net" ? copy.spent : k === "income" ? labels.income : copy.balance} · {b.currency}
                </small>
                <strong>{b[k]}</strong>
              </button>
            ))}
          </div>
        ))}
      <div className="pp-row">
        {[copy.entries, copy.stats, copy.void].map((name, i) => (
          <Btn
            key={name}
            label={name}
            active={i === (voided ? 2 : stats ? 1 : 0)}
            onClick={() => {
              reset();
              setVoid(i === 2);
              showStats(i === 1);
            }}
          />
        ))}
      </div>
      {stats ? (
        <>
          <h3>{copy.byCategory}</h3>
          {summary(
            rows.filter((r) => ["expense", "refund"].includes(r.kind)),
            "category",
          )
            .sort((a, b) => Number(b.net) - Number(a.net))
            .map((b) => (
              <button
                className="lg-row"
                key={JSON.stringify([b.currency, b.group])}
                onClick={() => {
                  filter(b.group);
                  select("net");
                  showStats(false);
                }}
              >
                {b.group || copy.other}
                <strong>
                  {b.currency} {b.net}
                </strong>
              </button>
            ))}
          <h3>{copy.lastSixMonths}</h3>
          {loaded &&
            data.trend.map((b) => (
              <button
                className="lg-row"
                key={b.currency + b.group}
                onClick={() => {
                  setMonth(b.group);
                  select("net");
                  showStats(false);
                }}
              >
                {b.group}
                <strong>
                  {b.currency} {b.net}
                </strong>
              </button>
            ))}
        </>
      ) : (
        <>
          {(category !== undefined || kind) && <Btn label={copy.showAll} onClick={reset} />}
          <input placeholder={copy.search} value={search} onChange={(e) => find(e.target.value)} />
          {filtered.map((r, i) => (
            <div key={r.id}>
              {filtered[i - 1]?.date !== r.date && <small>{r.date}</small>}
              <button
                className="lg-row"
                onClick={() => {
                  const { kind, date, amount, currency, note, category, tags, account, toAccount, originalId } = r;
                  pending.current = undefined;
                  expand(true);
                  edit({
                    old: r,
                    entry: { kind, date, amount, currency, note, category, tags, account, toAccount, originalId },
                  });
                }}
              >
                <span>
                  {r.note || r.category || labels[r.kind]}
                  <small>
                    {[labels[r.kind], r.category, r.account, r.toAccount, ...(r.tags ?? [])]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
                <strong>
                  {r.currency} {r.amount}
                </strong>
              </button>
            </div>
          ))}
        </>
      )}
      {loaded && !(stats ? rows : filtered).length && (
        <div className="pp-empty">
          <Wallet />
          {copy.empty}
        </div>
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
            <div className="pp-row">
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
            {(
              ["amount", "date", "note", "category", "currency", "account", "toAccount", "tags", "originalId"] as const
            ).map((k) => {
              if ((k === "toAccount" && entry.kind !== "transfer") || (k === "originalId" && entry.kind !== "refund"))
                return null;
              if (!more && ["currency", "tags"].includes(k)) return null;
              if (!more && k === "account" && entry.kind !== "transfer") return null;
              const name = {
                amount: copy.amount,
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
                    inputMode={k === "amount" ? "decimal" : undefined}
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
            })}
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
