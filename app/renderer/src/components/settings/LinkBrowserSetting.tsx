import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

type LinkBrowser = "internal" | "system";

export function LinkBrowserSetting(): JSX.Element {
  const { t } = useTranslation();
  const group = useId();
  const [browser, setBrowser] = useState<LinkBrowser | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"load" | "save" | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let acceptSnapshot = true;
    const api = window.electronAPI?.settings;
    if (!api?.get) { setError("load"); return; }
    void api.get().then(settings => {
      if (acceptSnapshot) { setBrowser(settings.linkBrowser === "system" ? "system" : "internal"); setError(null); }
    }).catch(() => { if (acceptSnapshot) setError("load"); });
    return () => { acceptSnapshot = false; };
  }, [retry]);

  async function change(value: LinkBrowser) {
    setSaving(true);
    setError(null);
    try {
      await window.electronAPI.settings.set("linkBrowser", value);
      setBrowser(value);
    } catch { setError("save"); }
    finally { setSaving(false); }
  }

  return (
    <section className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 id={group} className="text-sm font-medium text-text-secondary">{t("settings.linkBrowser")}</h3>
        <div role="radiogroup" aria-labelledby={group} aria-busy={saving} className="flex flex-wrap items-center gap-4">
          {(["internal", "system"] as const).map(value => (
            <label key={value} className="flex w-fit cursor-pointer items-center gap-2 text-xs font-medium text-text-primary">
              <input type="radio" name={group} value={value} checked={browser === value}
                disabled={browser === null || saving} className="accent-[var(--color-accent)]"
                onChange={() => void change(value)} />
              {t(value === "system" ? "settings.linkBrowser.system" : "settings.linkBrowser.internal")}
            </label>
          ))}
        </div>
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-text-secondary">
        {t(error === "load" ? "settings.linkBrowser.loadFailed" : "settings.linkBrowser.saveFailed")}
        {error === "load" && <button type="button" className="settings-action ms-2" onClick={() => setRetry(n => n + 1)}>{t("environment.retry")}</button>}
      </p>}
    </section>
  );
}
