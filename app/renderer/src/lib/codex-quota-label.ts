import type { CodexQuotaWindowLabel } from "@shared/codex-quota";
import { uiText } from "./i18n";

/** Render the reported duration when the window is not a known 5-hour or 7-day limit. */
export function codexQuotaLabel(label: CodexQuotaWindowLabel, seconds?: number): string {
  if (label === "fiveHour") return uiText("ui.AccountUsage.fiveHour");
  if (label === "weekly") return uiText("ui.AccountUsage.weekly");
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return uiText("ui.AccountUsage.quota");
  if (seconds % 86_400 === 0) return uiText("ui.CodexQuota.durationDays", {value:seconds / 86_400});
  if (seconds % 3_600 === 0) return uiText("ui.CodexQuota.durationHours", {value:seconds / 3_600});
  if (seconds % 60 === 0) return uiText("ui.CodexQuota.durationMinutes", {value:seconds / 60});
  return uiText("ui.CodexQuota.durationSeconds", {value:seconds});
}
