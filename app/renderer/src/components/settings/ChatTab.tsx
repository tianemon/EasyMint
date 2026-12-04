import { useTranslation } from "react-i18next";
import { useEffect, useId, useState } from "react";
import { appText, t, uiI18n } from "../../lib/i18n";
import { getWorkspaceDir } from "../../lib/getWorkspaceDir";

interface ChatTabProps {
  projectPath?: string;
  refreshKey?: number;
  onOpenChat?: (sessionId: string) => void;
  onRestored?: () => void;
}

interface ArchivedChat {
  sessionId: string;
  title: string;
  archivedAt?: number;
}

function formatArchiveTime(ts?: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (startOfDay === startOfToday) {
    return t("sessions.today", { time: d.toLocaleTimeString(uiI18n.language, { hour: "2-digit", minute: "2-digit", hour12: false }) });
  }
  if (startOfDay === startOfToday - 86400000) return t("sessions.yesterday");
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(uiI18n.language, { month: "long", day: "numeric" });
  return d.toLocaleDateString(uiI18n.language, { year: "numeric", month: "long", day: "numeric" });
}

export function ChatTab(props: ChatTabProps): JSX.Element {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const archiveId = useId();

  return (
    <div className="space-y-4">
      <button
        type="button"
        className="settings-action"
        aria-expanded={expanded}
        aria-controls={archiveId}
        onClick={() => setExpanded((value) => !value)}
      >
        {t("sessions.archived")}
      </button>
      <section id={archiveId} aria-label={t("sessions.archived")} hidden={!expanded}>
        {expanded && <ArchivedChatList key={props.projectPath} {...props} />}
      </section>
    </div>
  );
}

function ArchivedChatList({ projectPath, refreshKey, onOpenChat, onRestored }: ChatTabProps): JSX.Element {
  const { t } = useTranslation();
  const [archived, setArchived] = useState<ArchivedChat[] | null>(null);
  const [error, setError] = useState("");
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let current = true;
    setError("");
    window.electronAPI.conv.list(projectPath || getWorkspaceDir()).then((sessions) => {
      if (current) setArchived(sessions.filter((session) => session.archivedAt));
    }).catch((reason: unknown) => {
      if (current) setError(reason instanceof Error ? appText(reason.message) : t("ui.SessionHistory.couldNotLoad"));
    });
    return () => { current = false; };
  }, [projectPath, refreshKey, t]);

  const restoreChat = async (sessionId: string) => {
    setRestoring(true);
    setError("");
    try {
      await window.electronAPI.conv.unarchiveSession(sessionId);
      setArchived((sessions) => sessions?.filter((session) => session.sessionId !== sessionId) ?? null);
      onRestored?.();
    } catch (reason) {
      setError(reason instanceof Error ? appText(reason.message) : t("sessions.restoreFailed"));
    } finally {
      setRestoring(false);
    }
  };

  return (
    <>
      {error && <p role="alert" className="mb-2 text-sm text-danger">{error}</p>}
      {archived === null && !error && <p role="status" className="text-sm text-text-secondary">{t("sessions.loadingArchives")}</p>}
      {archived?.length === 0 && <p className="text-sm text-text-secondary">{t("sessions.noArchives")}</p>}
      {archived && archived.length > 0 && (
        <ul className="divide-y divide-border">
          {archived.map((chat) => (
            <li key={chat.sessionId} className="flex items-center gap-3 py-1.5">
              <button
                type="button"
                className="min-w-0 flex-1 rounded-[var(--radius-lg)] px-2 py-1.5 text-left hover:bg-surface-hover focus-visible:bg-surface-hover"
                disabled={!onOpenChat}
                onClick={() => onOpenChat?.(chat.sessionId)}
              >
                <span className="block truncate text-sm text-text-primary">{chat.title}</span>
                <span className="block text-xs text-text-muted">{formatArchiveTime(chat.archivedAt)}</span>
              </button>
              <button
                type="button"
                className="settings-action shrink-0"
                disabled={restoring}
                onClick={() => void restoreChat(chat.sessionId)}
              >
                {t("sessions.restore")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
