import { useEffect, useRef, useState } from "react";
import type { MintBotRoleSnapshot } from "@shared/mintbot";
import { appText, uiText } from "../../lib/i18n";
import { PromptEditorDialog } from "../PromptEditorDialog";
import { SettingsSummary } from "./SettingsSummary";
function errorText(reason: unknown) {
  return appText(reason instanceof Error ? reason.message : String(reason));
}

export function MintBotRoleButton({ disabled = false,instanceId }: { instanceId?:string;disabled?:boolean }) {
  const [open, setOpen] = useState(false);
  if (!window.electronAPI.mintBot?.roleSettings) return null;
  return <>
    <button type="button" className="settings-action" disabled={disabled} onClick={() => setOpen(true)}>
      {uiText("mintbot.personalityAndRules")}
    </button>
    {open && <RoleEditor instanceId={instanceId} onClose={() => setOpen(false)} />}
  </>;
}

export function MintBotWorkRules({ disabled = false, instanceId }: { instanceId?:string;disabled?:boolean }) {
  const [opened, setOpened] = useState(false);
  if (!window.electronAPI.mintBot?.roleSettings) return null;
  return <details className="grid min-w-0 gap-2" onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
    <SettingsSummary className="text-sm text-text-secondary">{uiText("mintbot.personalityAndRules")}</SettingsSummary>
    {opened && <RoleEditor instanceId={instanceId} disabled={disabled} />}
  </details>;
}

function RoleEditor({ onClose,instanceId,disabled=false }: { instanceId?:string;onClose?: () => void;disabled?:boolean }) {
  const api = window.electronAPI.mintBot;
  const [draft, setDraft] = useState<MintBotRoleSnapshot>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [reload, setReload] = useState(0);
  const [conflict, setConflict] = useState(false);
  const inline = !onClose;
  const pending = useRef(false);
  const draftRef = useRef<MintBotRoleSnapshot>(undefined);
  const edited = useRef(false);
  useEffect(() => {
    let live = true, request = 0;
    const refresh = () => {
      const mine = ++request;
      void api.roleSettings(instanceId).then(value => {
        if (!live || mine !== request || pending.current) return;
        if (edited.current) {
          if (value.revision !== draftRef.current?.revision) { setConflict(true); setError(uiText("mintbot.roleEditedElsewhere")); }
          return;
        }
        draftRef.current = value;
        setDraft(value);
      }, reason => { if (live && mine === request) setError(errorText(reason)); });
    };
    refresh();
    const off = api.onProviderSettingsChanged?.(refresh);
    return () => { live = false; off?.(); };
  }, [api,instanceId,reload]);
  async function save(restore = false) {
    if (!draft || pending.current || disabled || conflict) return;
    pending.current = true;
    setSaving(true);
    setError("");
    setJustSaved(false);
    try {
      const saved = await api.saveRoleSettings(restore ? null : { rules: draft.rules }, draft.revision,...(instanceId?[instanceId]:[]));
      edited.current = false;
      draftRef.current = saved;
      setDraft(saved);
      setJustSaved(true);
      if (!restore) onClose?.();
    } catch (reason) { setError(errorText(reason)); }
    finally { pending.current = false; setSaving(false); }
  }
  const form = <form className={inline ? "grid gap-2 pt-2" : "flex flex-col flex-1 min-h-0"} onSubmit={event => { event.preventDefault(); event.stopPropagation(); void save(); }}>
    <div className={inline ? "grid gap-2" : "settings-body em-flat-settings flex flex-col flex-1 min-h-0 overflow-y-auto px-6 py-4 gap-4 [&>label]:flex [&>label]:flex-col [&>label]:flex-1 [&_textarea]:grow"}>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {conflict && <button type="button" disabled={saving||disabled} className="settings-action justify-self-start"
        onClick={() => { edited.current=false; setDraft(undefined); setConflict(false); setError(""); setReload(n=>n+1); }}>
        {uiText("mintbot.tone.discardReload")}
      </button>}
      {draft ? <textarea className={inline ? "em-input w-full min-w-0 px-3 py-2 text-sm" : "em-input flex-1 px-3 py-2"}
        rows={inline ? 5 : undefined} disabled={saving||disabled} value={draft.rules}
        aria-label={uiText("mintbot.personalityAndRules")} placeholder={uiText("mintbot.rulesPlaceholder")}
        onChange={event=>{edited.current=true;setJustSaved(false);setDraft({...draft,rules:event.target.value});}}/> : !error && <p role="status">{uiText("ui.AgentTemplateSettings.loading")}</p>}
    </div>
    <div className={inline ? "flex flex-wrap items-center justify-end gap-2" : "flex items-center justify-end gap-3 shrink-0 px-6 py-3"}>
      {justSaved && <small role="status" className="text-text-secondary">{uiText("ui.EditorPanel.saved")}</small>}
      <button type="button" disabled={saving||disabled||conflict||!draft} className="settings-action mr-auto" data-tone="quiet"
        onClick={() => void save(true)}>{uiText("collaboration.restore")}</button>
      {inline && !conflict && <button type="button" className="settings-action" data-tone="quiet"
        disabled={saving || disabled || !draft} onClick={event => {
          edited.current = false;
          setDraft(draftRef.current);
          setJustSaved(false);
          setError("");
          const details = event.currentTarget.closest("details");
          if (details) {
            details.open = false;
            details.querySelector("summary")?.focus();
          }
        }}>{uiText("common.cancel")}</button>}
      <button type="submit" disabled={saving||disabled||conflict||!draft||(inline&&!edited.current)} className="settings-action btn-accent">
        {uiText(inline?"mintbot.saveWorkRules":"ui.AgentTemplateSettings.save")}
      </button>
    </div>
  </form>;
  return onClose ? <PromptEditorDialog title={uiText("mintbot.personalityAndRules")} onClose={onClose} busy={saving}>{form}</PromptEditorDialog> : form;
}
