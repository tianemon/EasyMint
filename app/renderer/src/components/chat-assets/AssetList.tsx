import { useEffect, useState } from "react";
import type { AssetKind, AssetVersion } from "@shared/chat-assets";
import { uiText as t, useUiLocale } from "../../lib/i18n";
import { useAssets } from "./asset-context";

const primaryKinds = ["document", "image", "video", "page"] as const satisfies readonly AssetKind[];
const filters = ["all", ...primaryKinds, "other"] as const;
type AssetFilter = (typeof filters)[number];

function matchesFilter(kind: AssetKind, filter: AssetFilter) {
  if (filter === "other") return !primaryKinds.some((primary) => primary === kind);
  return filter === "all" || filter === kind;
}

export function AssetList({ scope, onBrowse }: { scope: "session" | "project"; onBrowse?: () => void }) {
  useUiLocale();
  const ctx = useAssets();
  const root = ctx?.root,
    sid = scope === "session" ? ctx?.session : undefined;
  const [filter, setFilter] = useState<AssetFilter>("all");
  const [items, setItems] = useState<AssetVersion[] | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  useEffect(() => {
    if (!root || !window.electronAPI.assets || (scope === "session" && !sid)) {
      setItems([]);
      return;
    }
    let request = 0;
    const load = async () => {
      const seq = ++request;
      try {
        const [rows, sessions] = await Promise.all([
          window.electronAPI.assets.list(root, sid),
          window.electronAPI.conv.list(root),
        ]);
        if (seq === request) {
          setItems(rows);
          setTitles(Object.fromEntries(sessions.map((s) => [s.sessionId, s.title])));
          setError("");
        }
      } catch (e) {
        if (seq === request) setError(String(e));
      }
    };
    setItems(null);
    setError("");
    void load();
    const off = window.electronAPI.assets.onChange((p) => {
      if (p === root) void load();
    });
    return () => {
      request++;
      off();
    };
  }, [root, sid, scope]);
  const rows = items?.filter((v) => matchesFilter(v.kind, filter));
  return (
    <div className="em-asset-list">
      <div className="em-asset-filter" role="group" aria-label={t("assets.type")}>
        {filters.map((value) => (
          <button
            type="button"
            key={value}
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {t("assets." + value)}
          </button>
        ))}
      </div>
      <div className="em-asset-list-content">
        {error ? (
          <p role="alert">{error}</p>
        ) : !rows ? (
          <p>{t("assets.loading")}</p>
        ) : rows.length === 0 ? (
          <p>{t("assets.empty")}</p>
        ) : (
          <ul>
            {rows.map((v) => {
              const item = {
                target: { assetId: v.assetId, version: v.version },
                name: v.filename,
                stamp: v,
              };
              return (
                <li key={v.assetId}>
                  <button
                    type="button"
                    onClick={() => {
                      ctx?.show(item);
                      onBrowse?.();
                    }}
                    onContextMenu={(e) => ctx?.menu(e, item, { onBrowse })}
                  >
                    <strong>{v.title}</strong>
                    <small>
                      {[
                        t("assets." + v.kind),
                        v.referenceOnly
                          ? null
                          : v.currentFile
                            ? t("assets.currentFile")
                            : "V" + v.version,
                        titles[v.sessionId] || v.sessionId,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
