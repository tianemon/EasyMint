import { useVirtualizer } from "@tanstack/react-virtual";
import { Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  searchText,
  sessionSearchPattern,
  type SessionSearchHit,
  type SessionSearchResult,
} from "@shared/session-search";
import { formatDate } from "../lib/locale-format";
import { Modal } from "./ui/Modal";
import "./session-search.css";

export type OpenSession = (sessionId: string, match?: Pick<SessionSearchHit, "title" | "entryId">) => void;

interface Props {
  projectId: string;
  sessions: readonly { sessionId: string; title: string; updatedAt: number; archivedAt?: number }[];
  onSelect?: OpenSession;
  onClose: () => void;
}

function dateLabel(timestamp: number) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  const now = new Date();
  if (now.toDateString() === date.toDateString()) return formatDate(date, { hour: "2-digit", minute: "2-digit" });
  return formatDate(date, {
    month: "short",
    day: "numeric",
    ...(now.getFullYear() !== date.getFullYear() ? { year: "numeric" } : {}),
  });
}

function highlight(value: string, pattern: RegExp | undefined, context: number) {
  if (!pattern) return value;
  const parts = value.split(pattern);
  // Leave the first match on screen even when a long title or preview is ellipsized.
  if (parts.length > 1) {
    const before = Array.from(parts[0]!);
    if (before.length > context) parts[0] = "…" + before.slice(-context).join("");
  }
  return parts.map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

export function SessionSearchDialog({ projectId, sessions, onSelect, onClose }: Props) {
  const { t } = useTranslation();
  const listId = useId();
  const [input, setInput] = useState("");
  const [composing, setComposing] = useState(false);
  const [response, setResponse] = useState<SessionSearchResult>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState(-1);
  const scroll = useRef<HTMLDivElement>(null);
  const query = searchText(input);
  const recent = useMemo<SessionSearchHit[]>(
    () =>
      sessions
        .filter((s) => !s.archivedAt)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((s) => ({ sessionId: s.sessionId, title: s.title, timestamp: s.updatedAt, kind: "title" })),
    [sessions],
  );
  const hits = query ? (response?.hits ?? []) : recent;
  const pattern = useMemo(
    () => (query ? new RegExp("(" + sessionSearchPattern(query).source + ")", "iu") : undefined),
    [query],
  );
  const loading = !!query && !response && !error;
  const list = useVirtualizer({
    count: hits.length,
    getScrollElement: () => scroll.current,
    estimateSize: (i) => (hits[i]?.excerpt ? 56 : 36),
    getItemKey: (i) => hits[i]!.sessionId + "/" + (hits[i]!.entryId ?? "title"),
    overscan: 5,
  });

  useEffect(
    () => () => {
      // Cancel pending I/O. The main process expires this window's cache after a short idle period.
      void window.electronAPI.conv.search(projectId, "").catch(() => {});
    },
    [projectId],
  );

  useEffect(() => {
    setError(false);
    setResponse(undefined);
    setSelected(-1);
    if (scroll.current) scroll.current.scrollTop = 0;
    if (!query || composing) return;
    let current = true;
    const timer = setTimeout(() => {
      window.electronAPI.conv
        .search(projectId, query)
        .then((result) => {
          if (!current) return;
          setResponse(result);
          setSelected(result.hits.length ? 0 : -1);
        })
        .catch(() => {
          if (current) setError(true);
        });
    }, 160);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [projectId, query, retry, composing]);

  // Reuse the list's measured viewport, including when the window is resized.
  const width = list.scrollRect?.width ?? 0;
  const context = width >= 700 ? 36 : width >= 500 ? 21 : 10;
  const open = (hit: SessionSearchHit) => {
    onClose();
    onSelect?.(hit.sessionId, hit);
  };
  return (
    <Modal onClose={onClose} overlayClassName="session-search-shade">
      <section
        className="session-search em-glass shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label={t("nav.sessionSearch")}
      >
        <div className="session-search-head">
          <label className="session-search-input">
            <Search size={18} aria-hidden="true" />
            <input
              role="searchbox"
              aria-label={t("nav.sessionSearch")}
              placeholder={t("sessionSearch.placeholder")}
              value={input}
              onChange={(e) => setInput(e.currentTarget.value)}
              spellCheck={false}
              aria-controls={listId}
              aria-activedescendant={hits[selected] ? listId + "-" + selected : undefined}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onKeyDown={(e) => {
                if (composing || e.nativeEvent.isComposing || !hits.length) return;
                if (e.key === "Enter" && hits[selected]) {
                  e.preventDefault();
                  open(hits[selected]!);
                } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const next =
                    e.key === "ArrowDown"
                      ? (selected + 1) % hits.length
                      : selected <= 0
                        ? hits.length - 1
                        : selected - 1;
                  setSelected(next);
                  list.scrollToIndex(next, { align: "auto" });
                }
              }}
            />
          </label>
          <button type="button" className="sb-menu-btn" onClick={onClose} aria-label={t("common.close")}>
            <X size={17} aria-hidden="true" />
          </button>
        </div>
        <div className="session-search-status" role="status">
          {!query
            ? t("sessionSearch.recent")
            : loading
              ? t("sessionSearch.loading")
              : response
                ? t("sessionSearch.matches", { total: hits.length })
                : null}
          {!!response?.unavailable && <span>{t("sessionSearch.partial", { total: response.unavailable })}</span>}
        </div>
        <div
          id={listId}
          ref={scroll}
          className="session-search-results"
          role="listbox"
          aria-label={t("nav.sessionSearch")}
          aria-busy={loading}
        >
          <div style={{ height: list.getTotalSize(), position: "relative" }}>
            {list.getVirtualItems().map((row) => {
              const hit = hits[row.index]!;
              return (
                <div
                  id={listId + "-" + row.index}
                  key={row.key}
                  role="option"
                  aria-selected={row.index === selected}
                  aria-posinset={row.index + 1}
                  aria-setsize={hits.length}
                  className="session-search-row"
                  style={{ height: row.size, transform: "translateY(" + row.start + "px)" }}
                  onMouseMove={() => setSelected(row.index)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => open(hit)}
                >
                  <div className="session-search-copy">
                    <div className="session-search-title">{highlight(searchText(hit.title), pattern, context)}</div>
                    {hit.excerpt && (
                      <div className="session-search-snippet">
                        <span>{hit.kind === "user" ? t("sessionSearch.user") : t("sessionSearch.answer")}</span>
                        {highlight(hit.excerpt, pattern, context)}
                      </div>
                    )}
                  </div>
                  <time className="session-search-meta">{dateLabel(hit.timestamp)}</time>
                </div>
              );
            })}
          </div>
        </div>
        {!hits.length && !loading && (
          <div className="session-search-empty">
            {error ? (
              <>
                {t("sessionSearch.error")}
                <button type="button" onClick={() => setRetry((n) => n + 1)}>
                  {t("ui.ChatPanel.retry")}
                </button>
              </>
            ) : query ? (
              t("sessionSearch.empty")
            ) : (
              t("ui.SessionHistory.noConversations")
            )}
          </div>
        )}
      </section>
    </Modal>
  );
}
