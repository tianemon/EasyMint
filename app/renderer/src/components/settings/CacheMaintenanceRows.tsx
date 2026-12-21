import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BrowserCacheSummary } from "@shared/cache-maintenance";

const bytesLabel = (bytes: number) => bytes < 1024 ? `${bytes} B`
  : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB`
  : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;

type AttachmentStats = {reclaimableSize?: number; complete?: boolean};

export function AttachmentCacheRow(): JSX.Element | null {
  const { t } = useTranslation();
  const api = typeof window !== "undefined" ? window.electronAPI?.upload : undefined;
  const [stats, setStats] = useState<AttachmentStats>();
  const [clearFailed, setClearFailed] = useState(false);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    if (!api?.stats) return;
    let active = true;
    void api.stats().then(value => { if (active) setStats(value); })
      .catch(() => { /* No verified reclaimable files to show. */ });
    return () => { active = false; };
  }, [api]);

  const reclaimable = stats?.complete === false ? 0 : stats?.reclaimableSize ?? 0;
  if ((!reclaimable || !api?.cleanAll) && !clearFailed && !clearing) return null;

  async function clear() {
    if (!api?.cleanAll || clearing || reclaimable <= 0) return;
    setClearing(true);
    setClearFailed(false);
    try {
      const removed = await api.cleanAll();
      const latest = await api.stats();
      setStats(latest);
      if (removed === 0 && latest.complete !== false && latest.reclaimableSize > 0) setClearFailed(true);
    } catch {
      setClearFailed(true);
    } finally {
      setClearing(false);
    }
  }

  return (
    <div className="px-4 py-3 flex items-center justify-between gap-2 em-hover-row transition-shadow">
      <div className="min-w-0">
        <h4 className="text-xs font-medium text-text-secondary">{t("settings.attachmentStorage")}</h4>
        <p className="text-[length:var(--text-11)] text-text-muted" aria-live="polite">
          {t("settings.attachmentStorageReclaimable", { size: bytesLabel(reclaimable) })}
        </p>
        {clearFailed && <p role="status" className="text-[length:var(--text-11)] text-text-muted">{t("settings.cacheClearFailed")}</p>}
      </div>
      {reclaimable > 0 && <button type="button" className="settings-action shrink-0" disabled={clearing}
        onClick={() => { void clear(); }}>{t(clearing ? "settings.clearing" : "settings.clearCache")}</button>}
    </div>
  );
}

export function BrowserCacheRow(): JSX.Element | null {
  const { t } = useTranslation();
  const api = typeof window !== "undefined" ? window.electronAPI?.app : undefined;
  const [summary, setSummary] = useState<BrowserCacheSummary>();
  const [readFailed, setReadFailed] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    if (!api?.browserCacheSummary) return;
    let active = true;
    void api.browserCacheSummary().then(value => { if (active && value) setSummary(value); })
      .catch(() => { if (active) setReadFailed(true); });
    return () => { active = false; };
  }, [api]);

  if (!summary?.bytes && !readFailed && !clearFailed && !clearing) return null;
  async function clear() {
    if (!api?.clearBrowserCache || clearing || !summary?.bytes) return;
    setClearing(true);
    setClearFailed(false);
    try { setSummary(await api.clearBrowserCache()); }
    catch { setClearFailed(true); }
    finally { setClearing(false); }
  }

  return (
    <div className="px-4 py-3 flex items-center justify-between gap-2 em-hover-row transition-shadow">
      <div className="min-w-0">
        <h4 className="text-xs font-medium text-text-secondary">{t("settings.browserStorage")}</h4>
        <p className="text-[length:var(--text-11)] text-text-muted" aria-live="polite">
          {summary ? t("settings.browserStorageSize", {
            used: bytesLabel(summary.bytes),
          }) : t("settings.cacheReadFailed")}
        </p>
        {clearFailed && <p role="status" className="text-[length:var(--text-11)] text-text-muted">{t("settings.cacheClearFailed")}</p>}
      </div>
      {!!summary?.bytes && <button type="button" className="settings-action shrink-0" disabled={clearing}
        onClick={() => { void clear(); }}>{t(clearing ? "settings.clearing" : "settings.clearCache")}</button>}
    </div>
  );
}
