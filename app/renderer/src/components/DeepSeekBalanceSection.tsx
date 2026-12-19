import type { AccountUsageRow } from "@shared/provider-usage";
import { useEffect, useState } from "react";
import { uiText, useUiLocale } from "../lib/i18n";

/** Account data stays with the mounted provider popup, independently of conversation stats. */
export function DeepSeekBalanceSection({providerId, initial}: {providerId: string; initial?: AccountUsageRow[]}): JSX.Element {
  useUiLocale();
  const [balances, setBalances] = useState(initial);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false, pending = false;
    const apply = (data: import("@shared/provider-usage").AccountUsageResult) => {
      const rows = data.ok && data.providerId === providerId ? data.rows : undefined;
      if (data.ok ? data.providerId !== providerId : data.clearSnapshot || data.reason === "auth" || data.reason === "changed") setBalances(undefined);
      if (rows?.length) { setBalances(rows); setError(false); }
      else setError(true);
    };
    const load = async (force = false) => {
      if (pending) return;
      pending = true;
      setLoading(true);
      try {
        const data = await window.electronAPI.provider.usage(providerId, force);
        if (cancelled) return;
        apply(data);
      } catch (cause) {
        console.error("[DeepSeekBalance] 查询余额失败:", cause);
        if (!cancelled) setError(true);
      } finally {
        pending = false;
        if (!cancelled) setLoading(false);
      }
    };
    void load(true);
    const off = window.electronAPI.provider.onUsageChanged?.((id, result) => {
      if (id === providerId && !pending) apply(result);
    });
    return () => { cancelled = true; off?.(); };
  }, [retry, providerId]);
  const rows = balances?.filter(row => row.unit === "money") ?? [{currency: "", value: "—"}];
  return <div aria-busy={loading} className="space-y-3" data-account-balance="true">
    {rows.map((row, index) => <div key={index} className="flex items-baseline justify-between gap-3 text-sm text-text-primary">
      <span>{uiText("ui.ProviderAccount.balance")}</span>
      <span className="tabular-nums">{row.currency ? `${row.currency} ${row.value ?? "—"}` : "—"}</span>
    </div>)}
    {error && <div role="status" className="flex items-center gap-2 text-[length:var(--text-2xs)] text-text-secondary">
      <span className="min-w-0 flex-1">{uiText("ui.ProviderAccount.balanceUnavailable")}</span>
      <button type="button" disabled={loading} className="shrink-0 text-text-primary em-hover-control rounded px-2 py-1" onClick={() => setRetry(value => value + 1)}>{uiText("ui.PlanUsage.retry")}</button>
    </div>}
  </div>;
}
