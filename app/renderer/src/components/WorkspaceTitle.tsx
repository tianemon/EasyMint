import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useTabStore } from "../stores/tab-store";

export function WorkspaceTitle(): JSX.Element | null {
  const { t } = useTranslation();
  const current = useTabStore(s => s.tabs.find(item => item.id === s.activeTabId));
  const close = useTabStore(s => s.closeTab);
  if (!current) return null;
  const title = current.titleKey ? t(current.titleKey) : current.title;
  return (
    <header className="chat-session-header">
      {current.dirty && <span className="mr-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />}
      <h1 className="chat-session-title" title={title}><span>{title}</span></h1>
      {current.type === "file" && (
        <button type="button" className="no-drag ms-2 rounded p-1 text-text-muted hover:bg-surface-hover"
          aria-label={t("common.close")} onClick={() => close(current.id)}>
          <X size={14} aria-hidden />
        </button>
      )}
    </header>
  );
}
