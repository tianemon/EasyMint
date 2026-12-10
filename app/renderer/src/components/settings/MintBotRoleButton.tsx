import { useEffect, useRef, useState } from "react";
import type { MintBotRoleSnapshot } from "@shared/mintbot";
import { appText, uiText } from "../../lib/i18n";
import { PromptEditorDialog } from "../PromptEditorDialog";
import { ConversationRoleFields } from "./ConversationRoleFields";

function errorText(reason: unknown) {
  return appText(reason instanceof Error ? reason.message : String(reason));
}

export function MintBotRoleButton({ disabled = false }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!window.electronAPI.mintBot?.roleSettings) return null;
  return <>
    <button type="button" className="settings-action" disabled={disabled} onClick={() => setOpen(true)}>
      {uiText("mintbot.personalityAndRules")}
    </button>
    {open && <RoleEditor onClose={() => setOpen(false)} />}
  </>;
}

function RoleEditor({ onClose }: { onClose: () => void }) {
  const api = window.electronAPI.mintBot;
  const [draft, setDraft] = useState<MintBotRoleSnapshot>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const draftRef = useRef<MintBotRoleSnapshot>(undefined);
  const edited = useRef(false);
  useEffect(() => {
    let live = true, request = 0;
    const refresh = () => {
      const mine = ++request;
      void api.roleSettings().then(value => {
        if (!live || mine !== request || pending.current) return;
        if (edited.current) {
          if (value.revision !== draftRef.current?.revision) setError(uiText("mintbot.roleEditedElsewhere"));
          return;
        }
        draftRef.current = value;
        setDraft(value);
      }, reason => { if (live && mine === request) setError(errorText(reason)); });
    };
    refresh();
    const off = api.onProviderSettingsChanged?.(refresh);
    return () => { live = false; off?.(); };
  }, [api]);
  async function save(restore = false) {
    if (!draft || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      const saved = await api.saveRoleSettings(restore ? null : { personality: draft.personality, rules: draft.rules }, draft.revision);
      edited.current = false;
      draftRef.current = saved;
      setDraft(saved);
      if (!restore) onClose();
    } catch (reason) { setError(errorText(reason)); }
    finally { pending.current = false; setSaving(false); }
  }
  return <PromptEditorDialog title={uiText("mintbot.personalityAndRules")} onClose={onClose} busy={saving}>
    <form className="flex flex-col flex-1 min-h-0" onSubmit={event => { event.preventDefault(); event.stopPropagation(); void save(); }}>
      <div className="settings-body flex flex-col flex-1 min-h-0 overflow-y-auto px-6 py-4 gap-4 [&>label]:flex [&>label]:flex-col [&>label]:flex-1 [&_textarea]:grow">
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {draft ? <ConversationRoleFields value={draft} disabled={saving}
          personalityPlaceholder={uiText("mintbot.personalityPlaceholder")} rulesPlaceholder={uiText("mintbot.rulesPlaceholder")}
          onChange={patch => { edited.current = true; setDraft({ ...draft, ...patch }); }} /> : !error && <p role="status">{uiText("ui.AgentTemplateSettings.loading")}</p>}
      </div>
      <div className="flex items-center justify-end gap-3 shrink-0 px-6 py-3">
        <button type="button" disabled={saving || !draft} className="settings-action mr-auto" data-tone="quiet"
          onClick={() => void save(true)}>{uiText("collaboration.restore")}</button>
        <button type="submit" disabled={saving || !draft} className="settings-action btn-accent">{uiText("ui.AgentTemplateSettings.save")}</button>
      </div>
    </form>
  </PromptEditorDialog>;
}
