import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_MINTBOT_STYLE, DEFAULT_MINTBOT_THINKING, MINTBOT_STYLES, MINTBOT_THINKING, type MintBotChatThinking, type MintBotModel, type MintBotProfile, type MintBotStyle } from "@shared/mintbot";
import type { ApiProvidersData } from "@shared/platform-presets";
import { resolveThinkingLevel } from "@shared/thinking-levels";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { thinkingLevelLabel } from "../../lib/thinking-options";
import { setCharacterStyle } from "../../stores/mintbot-launcher-layout";
import { MiBoAvatar } from "../MiBoAvatar";
import { Select } from "../Select";
import { PromptEditorDialog } from "../PromptEditorDialog";
import { toast } from "../ui/Toast";
import { MemoryTab } from "./MemoryTab";
import { MintBotControls } from "./MintBotControls";
import { MiBoDeviceSettings } from "./MintBotDevices";
import { MintBotLayoutControls } from "./MintBotLayoutControls";
import { MintBotRoleButton } from "./MintBotRoleButton";
import { ProviderList } from "./ProviderSettings";

type Section = "general" | "models" | "devices";
const sections: Section[] = ["general", "models", "devices"];

function GeneralSettings({ profile, chooseStyle, reachable, editable }: {
  profile: MintBotProfile; chooseStyle: boolean; reachable: boolean; editable: boolean;
}) {
  const api = window.electronAPI.mintBot;
  const [picker, setPicker] = useState(chooseStyle);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [name, setName] = useState<string>();
  const [saving, setSaving] = useState(false);
  const style = profile.style ?? DEFAULT_MINTBOT_STYLE;

  async function saveName() {
    if (!editable || saving || !name?.trim()) return;
    setSaving(true);
    try {
      await api.saveProfile(name.trim());
      setName(undefined);
    } catch (error) {
      toast(appText(String(error)));
    } finally {
      setSaving(false);
    }
  }

  function chooseAppearance(nextStyle: MintBotStyle) {
    try {
      setCharacterStyle(nextStyle);
      setPicker(false);
    } catch {
      toast(uiText("mintbot.layoutSaveFailed"));
    }
  }

  return <>
    {!editable && <p role="status">{uiText(reachable ? "mintbot.settingsNeedsManager" : "mintbot.linkOffline")}</p>}
    <form className="mintbot-setting-field" onSubmit={event => { event.preventDefault(); void saveName(); }}>
      <label htmlFor="mintbot-settings-name">{uiText("ui.MintBot.name")}</label>
      <div className="mintbot-profile-row">
        <button type="button" className="mintbot-avatar-picker em-hover-control" disabled={saving}
          aria-label={uiText("mintbot.appearance")} aria-expanded={picker} onClick={() => setPicker(!picker)}>
          <MiBoAvatar style={style} size={56} />
          <span className="mintbot-avatar-edit" aria-hidden="true">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round">
              <path d="m15 5 4 4M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z" />
            </svg>
          </span>
        </button>
        <input id="mintbot-settings-name" className="em-input" maxLength={60}
          readOnly={!editable} disabled={saving} value={editable ? name ?? profile.name : profile.name} onChange={event => setName(event.target.value)} />
        {editable && <button type="submit" className="settings-action btn-accent" disabled={saving || !name?.trim() || name.trim() === profile.name}>
          {uiText("ui.MintBot.save")}
        </button>}
      </div>
      {picker && <div role="group" aria-label={uiText("mintbot.appearance")} className="mintbot-style-grid">
        {MINTBOT_STYLES.map(id => <button type="button" key={id} disabled={saving} aria-pressed={style === id}
          onClick={() => chooseAppearance(id)}><MiBoAvatar style={id} size={42} /><span>{uiText("mintbot.style." + id)}</span></button>)}
      </div>}
    </form>
    <MintBotLayoutControls disabled={saving} />
    {reachable && <div className="flex flex-wrap items-center gap-2">
      {editable && <MintBotRoleButton disabled={saving} />}
      <button type="button" className="settings-action" onClick={() => setMemoryOpen(true)}>{uiText("memory.botDocument")}</button>
    </div>}
    {editable && <MintBotControls clearOnly />}
    {reachable && memoryOpen && <PromptEditorDialog title={uiText("memory.botDocument")} onClose={() => setMemoryOpen(false)}>
      <div className="settings-body flex flex-1 min-h-0 flex-col px-6 py-4"><MemoryTab scope="bot" /></div>
    </PromptEditorDialog>}
  </>;
}

function ModelSettings({ profile }: { profile: MintBotProfile }) {
  const api = window.electronAPI.mintBot;
  const [providers, setProviders] = useState<ApiProvidersData>();
  const [models, setModels] = useState<MintBotModel[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const refreshRevision = useRef(0);

  const reload = useCallback(async () => {
    const revision = ++refreshRevision.current;
    try {
      const [nextProviders, nextModels] = await Promise.all([api.providers(), api.models()]);
      if (revision !== refreshRevision.current) return;
      setProviders(nextProviders);
      setModels(nextModels);
      setError("");
    } catch (reason) {
      if (revision === refreshRevision.current) setError(appText(String(reason)));
    }
  }, [api]);

  useEffect(() => {
    const off = api.onProviderSettingsChanged?.(() => void reload());
    void reload();
    return () => { refreshRevision.current++; off?.(); };
  }, [api, reload]);

  async function persist(data: ApiProvidersData) {
    try {
      await api.saveProviders(data);
      await reload();
      return true;
    } catch (reason) {
      toast(appText(String(reason)));
      return false;
    }
  }

  async function savePreferences(preferences: Parameters<typeof api.saveProfile>[1]) {
    setSaving(true);
    try {
      await api.saveProfile(undefined, preferences);
    } catch (reason) {
      toast(appText(String(reason)));
    } finally {
      setSaving(false);
    }
  }

  const active = profile.model
    ? models.find(row => row.provider === profile.model?.provider && row.id === profile.model?.id)
    : models.find(row => row.isDefault);
  const provider = active?.provider ?? providers?.current;
  const options = models.filter(model => model.provider === provider).map(model => ({ value: model.id, label: model.label }));
  const level = profile.chatThinking ?? DEFAULT_MINTBOT_THINKING;
  const effective = resolveThinkingLevel(level, active?.thinking);

  return <>
    {error && <p role="alert">{error}</p>}
    <ProviderList apiProviders={providers} readSaved={api.providers} persist={persist} reload={reload} loadCatalog={api.providerCatalog} />
    <div className="mintbot-setting-field">
      <label htmlFor="mintbot-settings-model">{uiText("ui.MintBot.model")}</label>
      <Select id="mintbot-settings-model" block borderless menuClassName="mintbot-settings-options"
        value={active?.id ?? ""} disabled={saving || !provider || !options.length} options={options}
        placeholder={uiText("mintbot.modelNotConfigured")}
        onChange={id => { if (provider) void savePreferences({ model: { id, provider } }); }} />
    </div>
    <div className="mintbot-setting-field">
      <label htmlFor="mintbot-settings-thinking">{uiText("ui.MintBot.chatThinking")}</label>
      <Select id="mintbot-settings-thinking" block borderless menuClassName="mintbot-settings-options" disabled={saving}
        value={level} options={MINTBOT_THINKING.map(value => ({ value, label: thinkingLevelLabel(value) }))}
        onChange={value => void savePreferences({ chatThinking: value as MintBotChatThinking })} />
      {active?.thinking && effective !== level && <small>{uiText("ui.MintBot.effectiveThinking", { level: thinkingLevelLabel(effective) })}</small>}
    </div>
  </>;
}

export function MintBotSettings({ profile, chooseStyle = false, reachable, canManage = true }: {
  profile: MintBotProfile; chooseStyle?: boolean; reachable: boolean; canManage?: boolean;
}) {
  useUiLocale();
  const [section, setSection] = useState<Section>("general");
  return <section className="mintbot-settings em-flat-fields" aria-label={uiText("ui.MintBot.settings")}>
    <nav className="mintbot-settings-nav" aria-label={uiText("ui.MintBot.settings")}>
      {sections.map(item => <button type="button" key={item} className="em-hover-control"
        aria-current={section === item ? "page" : undefined} onClick={() => setSection(item)}>
        {uiText("mintbot.settingsSection." + item)}
      </button>)}
    </nav>
    <div className="mintbot-settings-body">
      <h2>{uiText("mintbot.settingsSection." + section)}</h2>
      {section === "general" && <GeneralSettings profile={profile} chooseStyle={chooseStyle} reachable={reachable} editable={reachable && canManage} />}
      {section === "models" && (reachable && canManage ? <ModelSettings profile={profile} />
        : <p role="status">{uiText(reachable ? "mintbot.settingsNeedsManager" : "mintbot.linkOffline")}</p>)}
      {section === "devices" && <MiBoDeviceSettings reachable={reachable} />}
    </div>
  </section>;
}
