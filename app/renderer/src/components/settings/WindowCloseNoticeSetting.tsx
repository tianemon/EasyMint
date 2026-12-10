import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

export function WindowCloseNoticeSetting(): JSX.Element {
  const { t } = useTranslation();
  const group = useId();
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"load" | "save" | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let acceptSnapshot = true;
    const api = window.electronAPI?.settings;
    if (!api?.get) { setError("load"); return; }
    const off = api.onCloseToTrayNoticeChanged?.(value => {
      // A native close dialog (or another EM window) can update an already-open settings page.
      acceptSnapshot = false;
      setDismissed(value);
      setError(null);
    });
    void api.get().then(settings => {
      if (acceptSnapshot) { setDismissed(settings.closeToTrayNoticeDismissed === true); setError(null); }
    }).catch(() => { if (acceptSnapshot) setError("load"); });
    return () => { acceptSnapshot = false; off?.(); };
  }, [retry]);

  async function change(value: boolean) {
    setSaving(true);
    setError(null);
    try {
      // The confirmed value arrives via the same event as a native “don't remind me”.
      await window.electronAPI.settings.set("closeToTrayNoticeDismissed", value);
    } catch { setError("save"); }
    finally { setSaving(false); }
  }

  return (
    <section className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 id={group} className="text-sm font-medium text-text-secondary">{t("settings.windowCloseNotice")}</h3>
        <div role="radiogroup" aria-labelledby={group} aria-busy={saving} className="flex items-center gap-4">
          {([false, true] as const).map(value => (
            <label key={String(value)} className="flex w-fit cursor-pointer items-center gap-2 text-xs font-medium text-text-primary">
              <input type="radio" name={group} value={value ? "off" : "on"} checked={dismissed === value}
                disabled={dismissed === null || saving} className="accent-[var(--color-accent)]"
                onChange={() => void change(value)} />
              {t(value ? "settings.windowCloseNotice.off" : "settings.windowCloseNotice.on")}
            </label>
          ))}
        </div>
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-text-secondary">
        {t(error === "load" ? "settings.windowCloseNotice.unavailable" : "ui.PluginsTab.couldNotSave")}
        {error === "load" && <button type="button" className="settings-action ms-2" onClick={() => setRetry(n => n + 1)}>{t("environment.retry")}</button>}
      </p>}
    </section>
  );
}
