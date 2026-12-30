import { VoiceInputSettingsSection } from "./VoiceInputSettings";
import { ChevronDown } from "lucide-react";
import { thinkingLevelOptions } from "../../lib/thinking-options";
import { Select } from "../Select";
import { confirmFullAccess } from "../permission-confirmation";
import { useEnvironment } from "../env/useEnvironment";
import { Toggle } from "../ui/Toggle";
import { useSettingsStore } from "../../stores/settings-store";
import { useTranslation } from "react-i18next";
import { useEffect, useId, useState } from "react";
import { appText, t, uiI18n, uiText, useUiLocale } from "../../lib/i18n";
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

// ── Chat Thinking Level Section ───────────────────────────────────────────────

/** 全局聊天思考等级:仅作为新聊天会话的初始默认,不控制 agent/task 委派 */
function ChatThinkingLevelSection(): JSX.Element {
  useUiLocale();
  const chatThinkingLevel = useSettingsStore((s) => s.chatThinkingLevel);
  const setChatThinkingLevel = useSettingsStore((s) => s.setChatThinkingLevel);

  return (
    <section>
      <h4 className="text-sm text-text-primary mb-2">{uiText("ui.ProvidersTab.defaultThinkingLevelChat")}</h4>
      <div>
        <Select
          aria-label={uiText("ui.ProvidersTab.defaultThinkingLevelChat")}
          block
          borderless
          value={chatThinkingLevel}
          onChange={setChatThinkingLevel}
          options={thinkingLevelOptions()}
        />
        <p className="text-[length:var(--text-2xs)] text-text-secondary mt-1.5">{uiText("ui.ProvidersTab.initialThinkingLevelForNewChatsAnd")}</p>
      </div>
    </section>
  );
}

/** 全局默认权限模式:仅作为新聊天会话的初始默认;输入条开关切换时同步更新此默认 */
function ChatPermissionModeSection(): JSX.Element {
  useUiLocale();
  const chatPermissionMode = useSettingsStore((s) => s.chatPermissionMode);
  const setChatPermissionMode = useSettingsStore((s) => s.setChatPermissionMode);
  const isWindows = window.electronAPI?.platform === "win32";
  const { report, checking, probeFailed } = useEnvironment({ enabled: isWindows });
  const sandbox = report?.items.find(item => item.id === "winSandbox");
  const sandboxAvailable = sandbox?.status === "ok";
  const standardLabel = isWindows && !sandboxAvailable
    ? uiText(checking ? "permission.windowsStandardChecking"
      : !report && !probeFailed ? "permission.windowsStandardUnchecked" : "permission.windowsStandardUnavailable")
    : uiText("ui.ProvidersTab.standardOsSandboxWorkspaceWritesAllowed");
  const handleChange = async (value: string): Promise<void> => {
    const mode = value as "readonly" | "standard" | "full";
    if (mode === "full" && chatPermissionMode !== "full" && !(await confirmFullAccess())) return;
    setChatPermissionMode(mode);
  };

  return (
    <section>
      <h4 className="text-sm text-text-primary mb-2">{uiText("ui.ProvidersTab.defaultPermissionModeChat")}</h4>
      <div>
        <Select
          aria-label={uiText("ui.ProvidersTab.defaultPermissionModeChat")}
          block
          borderless
          value={chatPermissionMode}
          onChange={(v) => { void handleChange(v); }}
          options={[
            { value: "readonly", label: uiText("ui.ProvidersTab.readOnlyOrdinaryProjectContentExcludingCredentials") },
            { value: "standard", label: standardLabel },
            { value: "full", label: uiText("ui.ProvidersTab.fullAccessUnrestrictedOrdinaryFiles") },
          ]}
        />
        <p className="text-[length:var(--text-2xs)] text-text-secondary mt-1.5">{isWindows && !sandboxAvailable && chatPermissionMode === "standard"
          ? sandbox?.detail ?? uiText("permission.windowsStandardNeedsMxc")
          : uiText("ui.ProvidersTab.readOnlyAllowsOrdinaryProjectReadsExcluding")}</p>
      </div>
    </section>
  );
}

export function ChatTab(props: ChatTabProps): JSX.Element {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const archiveId = useId();
  const showIdentity = useSettingsStore(state => state.showProjectChatIdentity);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const identityLabel = t("settings.showProjectChatIdentity");

  async function changeIdentity(checked: boolean) {
    setSaving(true);
    setSaveError("");
    try {
      await window.electronAPI.settings.set("showProjectChatIdentity", checked);
      useSettingsStore.setState({ showProjectChatIdentity: checked });
    } catch (error) {
      setSaveError(appText(error instanceof Error ? error.message : String(error)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="em-flat-settings space-y-4">
      <section>
        <h3 className="text-sm font-medium text-text-secondary mb-2">{t("settings.chatDefaults")}</h3>
        <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3 space-y-4">
          <ChatThinkingLevelSection />
          <ChatPermissionModeSection />
        </div>
      </section>
      <VoiceInputSettingsSection />
      <section>
        <h3 className="text-sm font-medium text-text-secondary mb-2">{t("settings.chatDisplayAndManagement")}</h3>
        <div className="bg-surface-alt rounded-[var(--radius-lg)] px-4 py-3 space-y-3 text-sm text-text-primary">
          <div className="flex items-center justify-between gap-3">
            <span>{identityLabel}</span>
            <Toggle ariaLabel={identityLabel} checked={showIdentity} disabled={saving} onChange={changeIdentity} />
          </div>
          {saveError && <p role="alert" className="text-danger">{saveError}</p>}
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 py-1 text-start hover:text-text-secondary"
            aria-expanded={expanded}
            aria-controls={archiveId}
            onClick={() => setExpanded((value) => !value)}
          >
            {t("sessions.archived")}
            <ChevronDown size={16} aria-hidden="true" className={expanded ? "rotate-180" : ""} />
          </button>
          <section id={archiveId} aria-label={t("sessions.archived")} hidden={!expanded}>
            {expanded && <ArchivedChatList key={props.projectPath} {...props} />}
          </section>
        </div>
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
        <ul className="space-y-1">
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
