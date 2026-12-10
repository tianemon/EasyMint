import { useEffect, useRef, useState } from "react";
import type { BackgroundPlanReview } from "@shared/background-plan-review";
import { appText, uiText, useUiLocale } from "../lib/i18n";

export function BackgroundPlanReviews({ reviews, decide }: {
  reviews: readonly BackgroundPlanReview[];
  decide: (id: string, approved: boolean) => Promise<void>;
}) {
  const locale = useUiLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const pending = useRef(false);
  const review = reviews[0];

  useEffect(() => {
    if (!confirmed) return;
    const timer = window.setTimeout(() => setConfirmed(false), 3_000);
    return () => window.clearTimeout(timer);
  }, [confirmed]);

  async function submit(approved: boolean) {
    if (!review || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setConfirmed(false);
    try { await decide(review.id, approved); setConfirmed(approved); }
    catch (reason) { setError(appText(String(reason))); }
    finally { pending.current = false; setBusy(false); }
  }

  if (!review && !error && !confirmed) return null;
  const schedule = review?.schedule;
  const weekday = schedule?.repeat === "weekly" && schedule.weekday !== undefined
    ? new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2024, 0, 7 + schedule.weekday))
    : undefined;
  return <div className="mb-2 space-y-1">
    {review && <section aria-label={uiText("backgroundPlans.pending")} className="rounded-[var(--radius-lg)] bg-surface-alt px-3 py-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-text-secondary">{uiText("backgroundPlans.pending")} · {uiText("backgroundPlans." + review.kind)}</span>
        {reviews.length > 1 && <span className="text-xs text-text-muted">{uiText("backgroundPlans.remaining", { count: reviews.length - 1 })}</span>}
      </div>
      <p className="mt-1 break-words font-medium">{review.title}</p>
      {schedule && <p className="text-xs text-text-secondary">{[uiText("scheduledTasks.repeatRule." + schedule.repeat), schedule.repeat === "once" ? schedule.date : weekday,
        schedule.repeat === "interval" ? uiText("scheduledTasks.intervalSummary", { count: schedule.intervalMinutes ?? 0 }) : schedule.time, schedule.timeZone].filter(Boolean).join(" · ")}</p>}
      {review.kind === "scheduledAgent" && <p className="text-xs text-text-secondary">
        {uiText(review.newSession ? "backgroundPlans.newSession" : "backgroundPlans.originalSession")}
        {review.notification && <> · {uiText("scheduledTasks.notify." + review.notification)}</>}
      </p>}
      {review.target && <p className="break-all text-xs text-text-secondary">{review.target}</p>}
      <div className="mb-2 mt-1 max-h-36 space-y-1 overflow-y-auto whitespace-pre-wrap break-words text-text-secondary">
        <p>{review.description}</p>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" className="settings-action" disabled={busy} onClick={() => void submit(false)}>{uiText("common.cancel")}</button>
        <button type="button" className="settings-action btn-accent" disabled={busy} onClick={() => void submit(true)}>{uiText("common.confirm")}</button>
      </div>
    </section>}
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    {confirmed && !review && <p role="status" className="text-xs text-text-muted">{uiText("backgroundPlans.confirmed")}</p>}
  </div>;
}

export function DevelopmentPlanReviews({ sessionId }: { sessionId: string }) {
  const api = window.electronAPI.scheduledTasks;
  const [snapshot, setSnapshot] = useState<{ sessionId: string; reviews: BackgroundPlanReview[] }>();
  useEffect(() => {
    if (!api?.reviews || sessionId.startsWith("__new_")) return;
    let revision = 0;
    const refresh = () => {
      const requested = ++revision;
      void api.reviews(sessionId).then(reviews => {
        if (requested === revision) setSnapshot({ sessionId, reviews });
      }, () => { if (requested === revision) setSnapshot(undefined); });
    };
    const stop = api.onReviewsChanged(changed => { if (changed === sessionId) refresh(); });
    refresh();
    return () => { revision++; stop(); };
  }, [api, sessionId]);
  if (!api) return null;
  return <BackgroundPlanReviews key={sessionId} reviews={snapshot?.sessionId === sessionId ? snapshot.reviews : []}
    decide={(id, approved) => api.decideReview(sessionId, id, approved)} />;
}
