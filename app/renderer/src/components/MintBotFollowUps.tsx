import { Select } from "./Select";
import { useState, type FormEvent } from "react";
import type { WatchChange, WatchListRow, WatchNotification } from "@shared/mintbot-watch";
import { appText, uiText } from "../lib/i18n";

const copy = (name: string, values?: Record<string, string | number>) => uiText("ui.MintBot.watch." + name, values);
const notifications: WatchNotification[] = ["changes", "all", "none"];

export function MintBotFollowUps({ rows, save }: { rows: WatchListRow[]; save(change: WatchChange): Promise<WatchListRow> }) {
  if (!rows.length) return null;
  return <section className="mt-3 space-y-2">
    <h3 className="mintbot-topic-day">{copy("title")}</h3>
    {rows.map(row => <FollowUpSettings key={row.id} row={row} save={save} />)}
  </section>;
}

function FollowUpSettings({ row, save }: { row: WatchListRow; save(change: WatchChange): Promise<WatchListRow> }) {
  const [draft, setDraft] = useState<{ version: number; interval: string; notification: WatchNotification }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pendingAction, setPendingAction] = useState<string>();
  const draftValues = draft ?? { version: row.version, interval: String(row.settings.intervalMinutes), notification: row.settings.notification };
  const intervalLabel = copy("interval");
  const notificationLabel = copy("notification");
  const minimum = row.automatic ? 360 : 1;
  async function act(change: WatchChange, pending: string) {
    if (busy) return;
    setBusy(true); setPendingAction(pending); setError("");
    try { await save(change); setDraft(undefined); }
    catch (reason) { setError(appText(String(reason))); }
    finally { setBusy(false); setPendingAction(undefined); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft || draft.version !== row.version) return;
    const intervalMinutes = Number(draft.interval);
    const changes = {
      ...(intervalMinutes !== row.settings.intervalMinutes && { intervalMinutes }),
      ...(draft.notification !== row.settings.notification && { notification: draft.notification }),
    };
    if (Object.keys(changes).length) void act({ id: row.id, version: row.version, action: "edit", changes }, "edit");
  }
  return <details className="rounded-[var(--radius-lg)] bg-surface-alt px-3 py-2">
    <summary className="cursor-pointer list-inside break-words text-sm">{row.title}
      {row.closed ? " · " + copy("ended") : row.suggestions.length ? " · " + copy("suggestions", { count: row.suggestions.length }) : ""}
    </summary>
    <div className="mt-2 space-y-2">
      {row.consecutiveFailures >= 3
        ? <p role="status" className="text-xs text-text-secondary">{copy("unavailable", { count: row.consecutiveFailures })}</p>
        : row.checked && <p className="text-xs text-text-secondary">{copy("check." + row.checked.kind)}</p>}
      {!!error && <p role="alert" className="text-xs">{error}</p>}
      {!row.closed && <>
        <form className="space-y-2" onSubmit={submit}>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-xs">{intervalLabel}
              <input className="em-input w-20" type="number" min={minimum} max={10_080} step={1} required value={draftValues.interval}
                disabled={busy} onChange={event => setDraft({ ...draftValues, interval: event.target.value })} />
              {row.locks.includes("intervalMinutes") && <small>{copy("userSet")}</small>}
            </label>
            <div className="flex items-center gap-1 text-xs">{notificationLabel}
              <Select aria-label={notificationLabel} className="min-w-24" value={draftValues.notification} disabled={busy}
                onChange={value => setDraft({ ...draftValues, notification: value as WatchNotification })}
                options={notifications.map(value => ({ value, label: copy("notify." + value) }))} />
              {row.locks.includes("notification") && <small>{copy("userSet")}</small>}
            </div>
          </div>
          {draft && draft.version !== row.version
            ? <button type="button" className="settings-action" onClick={() => setDraft(undefined)}>{copy("refresh")}</button>
            : <button type="submit" className="settings-action" disabled={busy || !draft}>{copy(pendingAction === "edit" ? "saving" : "save")}</button>}
        </form>
        {row.suggestions.map(suggestion => <div className="space-y-1 border-t border-border pt-2 text-xs" key={suggestion.id}>
          <p>{suggestion.field === "intervalMinutes" ? copy("intervalSuggestion", { count: suggestion.value })
            : notificationLabel + "：" + copy("notify." + suggestion.value)}</p>
          <p className="break-words text-text-secondary">{suggestion.reason}</p>
          <div className="flex gap-2">
            <button type="button" className="settings-action" disabled={busy} onClick={() => void act({
              id: row.id, version: row.version, action: "approve", suggestionId: suggestion.id,
            }, suggestion.id)}>{copy(pendingAction === suggestion.id ? "saving" : "approve")}</button>
            <button type="button" className="settings-action" disabled={busy} onClick={() => void act({
              id: row.id, version: row.version, action: "dismiss", suggestionId: suggestion.id,
            }, suggestion.id)}>{copy("dismiss")}</button>
          </div>
        </div>)}
      </>}
    </div>
  </details>;
}
