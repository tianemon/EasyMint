import { useCallback, useEffect, useId, useRef, useState } from "react";
import { TEMPLATE_CALLERS, TEMPLATE_PROFILES, type ManagedTemplate, type TemplateCaller, type TemplateInput, type TemplateProfile } from "@shared/agent-templates";
import { appMessage, appText, uiText, useUiLocale } from "../lib/i18n";
import { confirmDialog } from "./ui/ConfirmDialog";
import { MainChatSettings, type RoleFooterSlots } from "./settings/ConversationSettings";
import { toast } from "./ui/Toast";
import { PromptEditorDialog } from "./PromptEditorDialog";
import { Select } from "./Select";
import { Toggle } from "./ui/Toggle";

const profileName = (profile: TemplateProfile) => uiText("agentCatalog.profile." + profile);
const callerName = (caller: TemplateCaller) => uiText("agentCatalog.caller." + caller);
const report = (error: unknown) => toast(uiText("collaboration.failed", { detail: appMessage(error instanceof Error ? error.message : String(error)) }));

export function AgentTemplateSettings({ onSavingChange, roleFooter }: {
  onSavingChange?: (saving: boolean) => void; roleFooter?: RoleFooterSlots;
} = {}): JSX.Element {
  useUiLocale();
  const api = window.electronAPI.agentTemplates;
  const [roles, setRoles] = useState<ManagedTemplate[]>([]);
  const [editing, setEditing] = useState<ManagedTemplate | "new" | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => {
    void api.list().then(rows => setRoles(rows.filter(row => row.id !== "mint" && row.editableFields))).catch(report).finally(() => setLoading(false));
  }, [api]);
  useEffect(() => {
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  const busy = (value: boolean) => { setSaving(value); onSavingChange?.(value); };
  const close = () => { setEditing(null); load(); };
  async function remove(role: ManagedTemplate) {
    if (!await confirmDialog({ title: uiText("ui.AgentTemplateSettings.deleteThisTemplate"),
      message: uiText("ui.AgentTemplateSettings.thisCannotBeUndone"), confirmText: uiText("ui.AgentTemplateSettings.delete"), danger: true })) return;
    try { await api.delete(role.id, role.revision); load(); } catch (error) { report(error); }
  }

  return <div className="space-y-3">
    {editing && <PromptEditorDialog busy={saving} onClose={close} title={editing === "new"
      ? uiText("ui.AgentTemplateSettings.newTemplate2") : uiText("ui.AgentTemplateSettings.editTemplate") + " · " + editing.name}>
      <RoleForm initial={editing === "new" ? undefined : editing} onClose={close} onBusy={busy} />
    </PromptEditorDialog>}
    <MainChatSettings onSavingChange={onSavingChange} roleFooter={roleFooter} />
    <div className="flex justify-end pt-2"><button className="settings-action" data-tone="accent"
      onClick={() => setEditing("new")}>{uiText("ui.AgentTemplateSettings.newTemplate")}</button></div>
    {loading && <p className="text-xs text-text-muted">{uiText("ui.AgentTemplateSettings.loading")}</p>}
    {roles.map(role => <div key={role.id} className="group flex items-center gap-3 px-3 py-2.5 rounded-[var(--radius-lg)] bg-surface-alt em-hover-row">
      <div className="flex-1 min-w-0">
        <span className="font-medium text-sm">{role.name}</span>
        <div className="text-xs text-text-secondary">{role.origin === "builtin" ? appText(role.description) : role.description}</div>
        <div className="mt-1 text-xs text-text-muted">{[uiText("agentCatalog.origin." + role.origin), profileName(role.profile),
          role.enabled ? role.callers.map(callerName).join(" / ") || uiText("agentCatalog.noCaller") : uiText("agentCatalog.disabled")].join(" · ")}</div>
      </div>
      <button className="settings-action" onClick={() => setEditing(role)}>{uiText("menu.edit")}</button>
      {role.canRemove && <button className="settings-action" data-tone="danger" onClick={() => void remove(role)}>{uiText("ui.AgentTemplateSettings.delete")}</button>}
    </div>)}
  </div>;
}

function RoleForm({ initial, onClose, onBusy }: { initial?: ManagedTemplate; onClose: () => void; onBusy: (value: boolean) => void }) {
  const api = window.electronAPI.agentTemplates;
  const formId = useId();
  const [role, setRole] = useState(initial);
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [prompt, setPrompt] = useState(initial?.prompt ?? "");
  const [profile, setProfile] = useState<TemplateProfile>(initial?.profile ?? "project-work");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [callers, setCallers] = useState<TemplateCaller[]>(initial?.callers ?? ["em"]);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const editable = (field: keyof TemplateInput) => !role || role.editableFields.includes(field);
  async function save(restore = false) {
    if (pending.current) return;
    pending.current = true; setSaving(true); onBusy(true);
    try {
      if (restore && role) {
        const restored = await api.restore(role.id, role.revision);
        setPrompt(restored.prompt); setRole(restored);
      } else {
        const data = { name: name.trim(), description: description.trim(), prompt: prompt.trim(), profile, enabled, callers };
        if (role) {
          const patch = Object.fromEntries(Object.entries(data).filter(([key, value]) => editable(key as keyof TemplateInput) && JSON.stringify(value) !== JSON.stringify(role[key as keyof TemplateInput])));
          await api.update(role.id, patch, role.revision);
        } else await api.create(data);
        onClose();
      }
    } catch (error) { report(error); }
    finally { pending.current = false; setSaving(false); onBusy(false); }
  }
  const label = "block mb-1 text-xs text-text-secondary";
  const field = "em-input w-full h-9 px-3 text-sm";
  return <form className="flex flex-col flex-1 min-h-0" noValidate onSubmit={e => { e.preventDefault(); e.stopPropagation(); void save(); }}>
    <div className="settings-body flex flex-col flex-1 min-h-0 overflow-y-auto px-6 py-4 gap-3">
      <label><span className={label}>{uiText("ui.AgentTemplateSettings.name")}</span>
        <input className={field} disabled={saving} readOnly={!editable("name")} placeholder={uiText("ui.AgentTemplateSettings.eGTester")} value={name} onChange={e => setName(e.target.value)} /></label>
      <label><span className={label}>{uiText("collaboration.description")}</span>
        <input className={field} disabled={saving} readOnly={!editable("description")} placeholder={uiText("collaboration.descriptionPlaceholder")} value={editable("description") ? description : appText(description)} onChange={e => setDescription(e.target.value)} /></label>
      <div><label className={label} htmlFor={formId}>{uiText("agentCatalog.profile")}</label>
        <Select id={formId} block borderless disabled={saving || !editable("profile")} value={profile}
          options={TEMPLATE_PROFILES.map(value => ({ value, label: profileName(value) }))} onChange={id => setProfile(id as TemplateProfile)} /></div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm"><span className="text-text-secondary">{uiText("agentCatalog.callers")}</span>
        {(role?.availableCallers ?? TEMPLATE_CALLERS).map(c => <div key={c} className="flex items-center">{callerName(c)}
          <Toggle checked={callers.includes(c)} ariaLabel={callerName(c)} disabled={saving} onChange={selected => setCallers(previous =>
            selected ? [...previous, c] : previous.filter(candidate => candidate !== c))} /></div>)}</div>
      <div className="flex items-center text-sm">{uiText("agentCatalog.enabled")}<Toggle checked={enabled} disabled={saving}
        ariaLabel={uiText("agentCatalog.enabled")} onChange={setEnabled} /></div>
      <label className="flex flex-col flex-1 min-h-36"><span className={label}>{uiText("collaboration.rules")}</span>
        <textarea className="em-input em-content-input px-3 py-2 flex-1 min-h-0" disabled={saving} placeholder={uiText("collaboration.rulesPlaceholder")} value={prompt} onChange={e => setPrompt(e.target.value)} /></label>
    </div>
    <div className="flex justify-end items-center gap-3 px-4 py-2">
      {role?.canRestorePrompt && <button type="button" className="settings-action mr-auto" data-tone="quiet" disabled={saving}
        onClick={() => void save(true)}>{uiText("collaboration.restore")}</button>}
      <button type="button" className="settings-action" data-tone="quiet" disabled={saving} onClick={onClose}>{uiText("common.cancel")}</button>
      <button type="submit" className="settings-action btn-accent" disabled={saving || !name.trim() || !prompt.trim()}>{uiText("ui.AgentTemplateSettings.save")}</button>
    </div>
  </form>;
}
