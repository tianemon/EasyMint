import type { AccountUsageLabel, AccountUsageResult } from "../../shared/provider-usage";


const labels = new Set<AccountUsageLabel>([
  "balance", "cash", "voucher", "credit", "owed", "recharge", "baseBalance", "fiveHour",
  "weekly", "monthly", "monthlyTools", "quota", "keyRemaining", "usage", "dailyUsage",
  "weeklyUsage", "monthlyUsage", "premium", "chat", "completions",
]);

/** This is a display-only projection: never forward credentials, raw provider data,
 * account IDs, scope strings, or the desktop-only Codex details. */
export function mobileUsageResult(result: AccountUsageResult, providerId: string) {
  if (!result.ok) return { ok:false as const, reason:result.reason };
  if (result.providerId !== providerId) return { ok:false as const, reason:"changed" as const };
  const rows = result.rows.slice(0, 24).flatMap(row => {
    if (!labels.has(row.label)) return [];
    const value = row.value?.trim();
    if (row.unit !== "unlimited" && (!value || value.length > 32 || !/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu.test(value) || !Number.isFinite(Number(value)))) return [];
    return [{
      label:row.label, unit:row.unit,
      ...(row.unit !== "unlimited" && value ? {value} : {}),
      ...(row.currency && /^[A-Z]{3}$/u.test(row.currency) ? {currency:row.currency} : {}),
      ...(row.resetAt && Number.isFinite(Date.parse(row.resetAt)) ? {resetAt:new Date(row.resetAt).toISOString()} : {}),
      ...(Number.isFinite(row.windowSeconds) && row.windowSeconds! > 0 ? {windowSeconds:row.windowSeconds} : {}),
    }];
  });
  return rows.length ? { ok:true as const, rows, updatedAt:result.updatedAt } : { ok:false as const, reason:"invalid" as const };
}
