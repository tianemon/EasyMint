import { MiBoPlugins } from "./MiBoPlugins";
import {MIBO_COMPOSER_GLOW_EFFECTS,MIBO_DEFAULT_GLOW_GROUP,MIBO_PROJECT_GRAY_GLOW_GROUP,readMiBoComposerGlow,type MiBoComposerGlow,type MiBoComposerGlowEffect} from "@shared/mibo-composer-appearance";
import {BUILTIN_GLOW_GROUPS,useSettingsStore,type GlowColorGroup} from "../../stores/settings-store";
import {ComposerGlowColorSettings} from "./ComposerGlowColorSettings";
import {Toggle} from "../ui/Toggle";
import { MiBoHostUpdateSettings } from "./MiBoHostUpdate";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_MINTBOT_NAME, DEFAULT_MINTBOT_STYLE, DEFAULT_MINTBOT_THINKING, MINTBOT_THINKING,
  DEFAULT_MINTBOT_COMPACTION_TOKENS, MINTBOT_MIN_COMPACTION_TOKENS, MINTBOT_MAX_COMPACTION_TOKENS,
  type MintBotAvailability, type MintBotChatThinking, type MintBotModel, type MintBotProfile,
} from "@shared/mintbot";
import type { ApiProvidersData } from "@shared/platform-presets";
import { resolveThinkingLevel } from "@shared/thinking-levels";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { thinkingLevelLabel } from "../../lib/thinking-options";
import type { ConnectionTarget, MiBoSettingsSection } from "../../lib/settings-navigation";
import { MiBoChatAvatarSettings } from "./MiBoChatAvatarSettings";
import { Select } from "../Select";
import { PromptEditorDialog } from "../PromptEditorDialog";
import { toast } from "../ui/Toast";
import { MemoryTab } from "./MemoryTab";
import { MintBotControls } from "./MintBotControls";
import { MiBoDeviceSettings } from "./MintBotDevices";
import { MintBotLayoutControls } from "./MintBotLayoutControls";
import {MiBoBackgroundPersonalization} from "./MiBoBackgroundPersonalization";
import {MiBoPersonalizationSettings} from "./MiBoInteraction";
import { MintBotRoleButton } from "./MintBotRoleButton";
import { MiBoImport, portableKey } from "./MiBoImport";
import { MintBotLiveSettings } from "./MintBotLiveSettings";
import { MiBoConnectionsSettings } from "./MiBoConnectionsSettings";
import { NativeAiSettings } from "./NativeAiSettings";
import { MintBotWebSettings } from "./MintBotWebSettings";
import { ProviderList } from "./ProviderSettings";

type Section = MiBoSettingsSection;
const sections: Section[] = ["general", "personalization", "desktop", "glow", "models", "plugins", "voice", "connections", "host", "devices"];

function MiBoComposerGlowSettings() {
  const saved=useSettingsStore(s=>s.miboComposerGlow);
  const save=useSettingsStore(s=>s.setMiBoComposerGlow);
  const [draft,setDraft]=useState<MiBoComposerGlow>();
  const [feedback,setFeedback]=useState<{phase:"saving"|"saved"|"error";message?:string}>();
  const pending=useRef(false);
  const pref=draft??saved;
  const dirty=draft!==undefined && JSON.stringify(readMiBoComposerGlow(draft))!==JSON.stringify(saved);
  const change=(patch: Partial<MiBoComposerGlow>)=>{
    if(pending.current)return;
    setFeedback(undefined);
    setDraft(current=>({...current??saved,...patch}));
  };
  async function submit() {
    if(!dirty || pending.current)return;
    pending.current=true;
    setFeedback({phase:"saving"});
    try {
      await save(pref);
      setDraft(undefined);
      setFeedback({phase:"saved"});
    } catch (error) {
      setFeedback({phase:"error",message:appText(error instanceof Error?error.message:String(error))});
    } finally {pending.current=false;}
  }
  const title=uiText("mibo.glow.title");
  const labels={orbit:"ui.AppearanceTab.orbit",slide:"ui.AppearanceTab.topSlide",breathe:"ui.AppearanceTab.breathe"} as const;
  const groups:GlowColorGroup[]=[
    {id:MIBO_DEFAULT_GLOW_GROUP,name:uiText("ui.AgentTemplateSettings.default"),colors:[...BUILTIN_GLOW_GROUPS.dark.colors],isBuiltin:true},
    ...(pref.groups??[MIBO_PROJECT_GRAY_GLOW_GROUP]),
  ];
  const saveGroups=(next:GlowColorGroup[],activeId=pref.activeId)=>change({
    activeId,groups:next.filter(group=>!group.isBuiltin).map(({id,name,colors})=>({id,name,colors})),
  });
  return <div className="mintbot-setting-field">
    <div className="em-setting-status-row"><label>{title}</label><Toggle checked={pref.enabled} ariaLabel={title} onChange={enabled=>change({enabled})}/></div>
    <small>{uiText("mibo.glow.description")}</small>
    {pref.enabled&&<div className="space-y-2">
      <ComposerGlowColorSettings mode={pref.colorMode??"multi"} onChangeMode={colorMode=>change({colorMode})}
        leadingControl={<Select aria-label={uiText("mibo.glow.effect")} value={pref.effect} borderless
          options={MIBO_COMPOSER_GLOW_EFFECTS.map(value=>({value,label:uiText(labels[value])}))}
          onChange={effect=>change({effect:effect as MiBoComposerGlowEffect})}/>}
        color={pref.color??BUILTIN_GLOW_GROUPS.dark.colors[1]} onChangeColor={color=>change({color})}
        groups={groups} activeId={pref.activeId??MIBO_DEFAULT_GLOW_GROUP}
        groupLabel={group=>group.id===MIBO_PROJECT_GRAY_GLOW_GROUP.id?uiText("mibo.glow.presetOne"):undefined}
        onChangeGroups={next=>saveGroups(next)} onChangeActive={activeId=>change({activeId})}
        onChangeSelection={saveGroups} />
    </div>}
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className="settings-action btn-accent" disabled={!dirty || feedback?.phase==="saving"}
        onClick={()=>void submit()}>{uiText("ui.MintBot.save")}</button>
      {(dirty || feedback) && <small role={feedback?.phase==="error"?"alert":"status"}>
        {feedback?.message || uiText(feedback?.phase==="saving"?"pi.saving":feedback?.phase==="saved"
          ?"ui.EditorPanel.saved":"ui.DevicePanel.unsavedChanges")}
      </small>}
    </div>
  </div>;
}

function ConversationCompactionSetting({ value = DEFAULT_MINTBOT_COMPACTION_TOKENS }: { value?: number }) {
  const locale = useUiLocale();
  const [saved, setSaved] = useState(value);
  const [draft, setDraft] = useState(String(value));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const tokens = Number(draft);
  const valid = Number.isInteger(tokens) && tokens >= MINTBOT_MIN_COMPACTION_TOKENS && tokens <= MINTBOT_MAX_COMPACTION_TOKENS;

  async function submit() {
    if (saving || !valid || tokens === saved) return;
    setSaving(true);
    setError("");
    try {
      const result = await window.electronAPI.mintBot.saveProfile(undefined, { contextCompactionThresholdTokens: tokens });
      // Older hosts can ignore unknown preferences and still return a successful profile.
      if (result.contextCompactionThresholdTokens !== tokens) {
        setError(uiText("mintbot.compactionUnconfirmed"));
        return;
      }
      setSaved(tokens);
    } catch (reason) {
      setError(appText(reason instanceof Error ? reason.message : String(reason)));
    } finally { setSaving(false); }
  }

  return <form aria-labelledby="mintbot-compaction-label" className="mintbot-setting-field" onSubmit={event => {
    event.preventDefault(); event.stopPropagation(); void submit();
  }}>
    <div className="flex flex-wrap items-center gap-2">
      <label className="text-text-primary" id="mintbot-compaction-label" htmlFor="mintbot-compaction-threshold">{uiText("mintbot.compactionThreshold")}</label>
      <input id="mintbot-compaction-threshold" type="number" className="em-input max-w-28 px-2 py-1 tabular-nums"
        min={MINTBOT_MIN_COMPACTION_TOKENS} max={MINTBOT_MAX_COMPACTION_TOKENS} step={1} required
        aria-describedby="mintbot-compaction-range mintbot-compaction-help" aria-invalid={!valid} disabled={saving}
        value={draft} onChange={event => { setDraft(event.target.value); setError(""); }} />
      <small id="mintbot-compaction-range" className={valid ? "text-text-secondary" : "text-danger"}>
        {uiText("mintbot.compactionRange", {
          min: MINTBOT_MIN_COMPACTION_TOKENS.toLocaleString(locale), max: MINTBOT_MAX_COMPACTION_TOKENS.toLocaleString(locale),
          defaultTokens: DEFAULT_MINTBOT_COMPACTION_TOKENS.toLocaleString(locale),
        })}
      </small>
      {tokens !== saved && <button type="submit" className="settings-action settings-action--compact btn-accent" disabled={saving || !valid}>
        {uiText(saving ? "pi.saving" : "mintbot.saveCompactionThreshold")}
      </button>}
    </div>
    <small id="mintbot-compaction-help" className="text-text-secondary">{uiText("mintbot.compactionHelp")}</small>
    {error && <p role="alert" className="text-danger break-words">{error}</p>}
  </form>;
}

function GeneralSettings({ profile, chooseStyle, reachable, editable, canEditRole, instanceId }: {
  instanceId?:string;
  profile: MintBotProfile; chooseStyle: boolean; reachable: boolean; editable: boolean; canEditRole: boolean;
}) {
  const api = window.electronAPI.mintBot;
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [name, setName] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [savedName,setSavedName] = useState(profile.name);
  const observedName=useRef(profile.name);observedName.current=profile.name;
  const [nameError,setNameError] = useState("");
  useEffect(()=>{setSavedName(profile.name);},[profile.name]);
  const nameDirty=editable && name !== undefined && name.trim() !== savedName;

  async function saveName() {
    if (!nameDirty || saving || !name?.trim()) return;
    const baseline=observedName.current;
    setSaving(true);setNameError("");
    try {
      const result=await api.saveProfile(name.trim());
      if(observedName.current===baseline || observedName.current===result.name)setSavedName(result.name);
      setName(undefined);
    } catch (error) {
      setNameError(appText(error instanceof Error ? error.message : String(error)));
    } finally {
      setSaving(false);
    }
  }

  return <>
    {!editable && <p role="status">{uiText(reachable ? "mintbot.settingsNeedsManager" : "mintbot.linkOffline")}</p>}
    <div className="mintbot-profile-row">
      <MiBoChatAvatarSettings initiallyOpen={chooseStyle} style={profile.style}/>
      <form className="mintbot-setting-field flex-1" onSubmit={event => { event.preventDefault(); void saveName(); }}>
        <label htmlFor="mintbot-settings-name">{uiText("ui.MintBot.name")}</label>
        <div className="flex items-end gap-3">
          <input id="mintbot-settings-name" className="em-input flex-1" maxLength={60}
            aria-describedby={nameDirty || nameError ? "mintbot-name-status" : undefined}
            readOnly={!editable} disabled={saving} value={editable ? name ?? savedName : profile.name}
            onChange={event => {setName(event.target.value);setNameError("");}} />
          {editable && <button type="submit" className="settings-action btn-accent" disabled={saving || !name?.trim() || !nameDirty}>
            {uiText("ui.MintBot.save")}
          </button>}
        </div>
        {editable && (nameDirty || nameError) && <small id="mintbot-name-status" role={nameError ? "alert" : "status"}>
          {nameError || uiText(saving ? "pi.saving" : "ui.DevicePanel.unsavedChanges")}
        </small>}
      </form>
    </div>
    {editable&&instanceId&&api.backgroundPersonalization&&<MiBoBackgroundPersonalization key={instanceId} instanceId={instanceId} section="memory"/>}
    {reachable && <>
      {canEditRole && !editable && <div className="flex justify-end"><MintBotRoleButton key={instanceId} instanceId={instanceId} disabled={saving} /></div>}
      <div className="flex items-center justify-between gap-3 text-left text-sm text-text-secondary">
        <span>{uiText("memory.botDocument")}</span>
        <button type="button" className="settings-action" aria-label={uiText("memory.botDocument")} onClick={() => setMemoryOpen(true)}>{uiText("assets.open")}</button>
      </div>
    </>}
    {editable && <ConversationCompactionSetting key={profile.contextCompactionThresholdTokens} value={profile.contextCompactionThresholdTokens} />}
    {editable && <MintBotControls clearOnly />}
    {reachable && memoryOpen && <PromptEditorDialog title={uiText("memory.botDocument")} onClose={() => setMemoryOpen(false)}>
      <div className="settings-body flex flex-1 min-h-0 flex-col gap-4 overflow-y-auto px-6 py-4">
        {editable&&instanceId&&api.backgroundPersonalization&&<MiBoBackgroundPersonalization instanceId={instanceId}/>}
        <MemoryTab scope="bot" />
      </div>
    </PromptEditorDialog>}
  </>;
}

function ModelSettings({ profile, instanceId }: { profile: MintBotProfile; instanceId?: string }) {
  const api = window.electronAPI.mintBot;
  const [providers, setProviders] = useState<ApiProvidersData>();
  const [models, setModels] = useState<MintBotModel[]>([]);
  const [error, setError] = useState("");
  type Field="model"|"chatThinking";
  const [feedback,setFeedback]=useState<{field:Field;phase:"saving"|"saved"|"error";message?:string}>();
  const [currentModel,setCurrentModel]=useState(profile.model);
  const [currentLevel,setCurrentLevel]=useState(profile.chatThinking);
  const incomingModelId=profile.model?.id, incomingProvider=profile.model?.provider;
  useEffect(()=>{setCurrentModel(incomingModelId && incomingProvider ? {id:incomingModelId,provider:incomingProvider}:undefined);},[incomingModelId,incomingProvider]);
  useEffect(()=>{setCurrentLevel(profile.chatThinking);},[profile.chatThinking]);
  const profileRef=useRef(profile);profileRef.current=profile;
  const saveRevision=useRef(0), pending=useRef(false);
  const saving=feedback?.phase==="saving";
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
    return () => { refreshRevision.current++; saveRevision.current++; pending.current=false; off?.(); };
  }, [api, reload]);

  async function persist(data: ApiProvidersData) {
    try {
      await api.saveProviders(data, instanceId);
      await reload();
      return true;
    } catch (reason) {
      toast(appText(String(reason)));
      return false;
    }
  }

  async function savePreferences(field: Field, preferences: NonNullable<Parameters<typeof api.saveProfile>[1]>) {
    if(pending.current)return;
    pending.current=true;
    const revision=++saveRevision.current, baseline=profileRef.current;
    setFeedback({field,phase:"saving"});
    try {
      const result=await api.saveProfile(undefined,preferences);
      if(revision !== saveRevision.current)return;
      // Only apply this field's receipt. Never replace newer settings received from another window.
      const latest=profileRef.current;
      const unchanged=field==="model"
        ? latest.model?.provider===baseline.model?.provider && latest.model?.id===baseline.model?.id
        : latest.chatThinking===baseline.chatThinking;
      const matches=field==="model"
        ? latest.model?.provider===result.model?.provider && latest.model?.id===result.model?.id
        : latest.chatThinking===result.chatThinking;
      if(unchanged || matches) {
        if(field==="model")setCurrentModel(result.model);else setCurrentLevel(result.chatThinking);
        setFeedback({field,phase:"saved"});
      } else setFeedback(undefined);
    } catch (reason) {
      if(revision===saveRevision.current)setFeedback({field,phase:"error",message:appText(reason instanceof Error?reason.message:String(reason))});
    } finally {
      if(revision===saveRevision.current)pending.current=false;
    }
  }

  function fieldStatus(field:Field){
    const result=feedback?.field===field?feedback:undefined;
    return <small className={result ? undefined : "sr-only"} id={"mintbot-pref-status-"+field} role={result?.phase==="error"?"alert":"status"}>
      {result?.message || uiText(result?.phase==="saving"?"pi.saving":result?.phase==="saved"?"ui.EditorPanel.saved":"settings.workspace.autosave")}
    </small>;
  }

  const active = currentModel
    ? models.find(row => row.provider === currentModel.provider && row.id === currentModel.id)
    : models.find(row => row.isDefault);
  const provider = active?.provider ?? providers?.current;
  const options = models.filter(model => model.provider === provider).map(model => ({ value: model.id, label: model.label }));
  const level = currentLevel ?? DEFAULT_MINTBOT_THINKING;
  const effective = resolveThinkingLevel(level, active?.thinking);

  return <section className="mibo-tool-group">
    <div className="mibo-tool-heading">
      <h3>{uiText("mintbot.chatProviders")}</h3>
    {instanceId && providers && api.importProvider && <MiBoImport target={instanceId} disabled={saving}
      options={async()=>{
        const source=(await window.electronAPI.settings.get()).apiProviders;
        return Object.values(source?.configs ?? {}).filter(row=> !Object.hasOwn(providers.configs,row.id)
          && row.authType!=="oauth" && portableKey(row.apiKey)).map(row=>({value:row.id,label:row.name+" · "+row.model}));
      }}
      apply={async id=>{await api.importProvider(instanceId,id);await reload();}}/>}
    </div>
    {error && <p role="alert">{error}</p>}
    <ProviderList compactHeader apiProviders={providers} readSaved={api.providers} persist={persist} reload={reload} loadCatalog={api.providerCatalog} />
    <div className="mibo-model-fields">
    <div className="mintbot-setting-field">
      <div className="em-setting-status-row"><label htmlFor="mintbot-settings-model">{uiText("ui.MintBot.model")}</label>{fieldStatus("model")}</div>
      <Select id="mintbot-settings-model" aria-describedby="mintbot-pref-status-model" block borderless menuClassName="mintbot-settings-options"
        value={active?.id ?? ""} disabled={saving || !provider || !options.length} options={options}
        placeholder={uiText("mintbot.modelNotConfigured")}
        onChange={id => { if (provider) void savePreferences("model",{ model: { id, provider } }); }} />
    </div>
    <div className="mintbot-setting-field">
      <div className="em-setting-status-row"><label htmlFor="mintbot-settings-thinking">{uiText("ui.MintBot.chatThinking")}</label>{fieldStatus("chatThinking")}</div>
      <Select id="mintbot-settings-thinking" aria-describedby="mintbot-pref-status-chatThinking" block borderless menuClassName="mintbot-settings-options" disabled={saving}
        value={level} options={MINTBOT_THINKING.map(value => ({ value, label: thinkingLevelLabel(value) }))}
        onChange={value => void savePreferences("chatThinking",{ chatThinking: value as MintBotChatThinking })} />
      {active?.thinking && effective !== level && <small>{uiText("ui.MintBot.effectiveThinking", { level: thinkingLevelLabel(effective) })}</small>}
    </div>
    </div>
  </section>;
}

export function MintBotSettings({ profile, chooseStyle = false, reachable, canManage = true, canEditRole = false, openVoice = false, openHost = false, instanceId }: {
  profile: MintBotProfile; chooseStyle?: boolean; reachable: boolean; canManage?: boolean; canEditRole?: boolean; openVoice?: boolean; openHost?: boolean; instanceId?: string;
}) {
  useUiLocale();
  const [section, setSection] = useState<Section>(openHost?"host":openVoice?"voice":"general");
  return <section className="mintbot-settings em-flat-fields" aria-label={uiText("ui.MintBot.settings")}>
    <nav className="mintbot-settings-nav" aria-label={uiText("ui.MintBot.settings")}>
      {sections.map(item => <button type="button" key={item} className="em-hover-control"
        aria-current={section === item ? "page" : undefined} onClick={() => setSection(item)}>
        {uiText(item==="host"?"settings.workspace.host":"mintbot.settingsSection." + item)}
      </button>)}
    </nav>
    <div className="mintbot-settings-body">
      <h2>{uiText(section==="host"?"settings.workspace.host":"mintbot.settingsSection." + section)}</h2>
      {section === "general" && <MiBoHostUpdateSettings />}
      <SectionContent section={section} profile={profile} chooseStyle={chooseStyle} reachable={reachable} canManage={canManage} canEditRole={canEditRole} instanceId={instanceId} legacy />
    </div>
  </section>;
}


function SectionContent({section,pluginLink,profile,chooseStyle=false,reachable,canManage,canEditRole,instanceId,connection,onGuidedChat,initialHostAdd,onHostAddOpened,legacy=false}: {
  section: MiBoSettingsSection; pluginLink?:MintBotAvailability["link"]; profile: MintBotProfile; chooseStyle?: boolean; reachable: boolean; canManage: boolean; canEditRole: boolean; instanceId?: string; connection?: ConnectionTarget; onGuidedChat?: () => void; initialHostAdd?: "ssh"; onHostAddOpened?: () => void; legacy?: boolean;
}) {
  const voiceApi=window.electronAPI.mintBot.voiceAlpha;
  return <>
    {section === "host" && <>
      <MintBotControls />
      <MiBoDeviceSettings reachable={reachable} section="host" onGuidedChat={onGuidedChat} initialHostAdd={initialHostAdd} onHostAddOpened={onHostAddOpened} />
      <MiBoHostUpdateSettings />
    </>}
      {section === "general" && <>
        <GeneralSettings instanceId={instanceId} profile={profile} chooseStyle={chooseStyle} reachable={reachable} editable={reachable && canManage} canEditRole={reachable && canEditRole} />
      </>}
      {section === "personalization" && (reachable && canManage
        ? <MiBoPersonalizationSettings key={instanceId} instanceId={instanceId} canEditRole={canEditRole} style={profile.style}/>
        : <p role="status">{uiText(reachable?"mintbot.settingsNeedsManager":"mintbot.linkOffline")}</p>)}
      {section === "desktop" && <MintBotLayoutControls style={reachable?profile.style:undefined} managerId={reachable&&canManage?instanceId:undefined}/>}
      {section === "glow" && <MiBoComposerGlowSettings />}
      {section === "models" && (reachable && canManage ? <>
          <ModelSettings profile={profile} instanceId={instanceId} />
          {instanceId && typeof window.electronAPI.mintBot.imageSettings==="function" && <NativeAiSettings key={instanceId} miBoInstance={instanceId} />}
          <MintBotWebSettings />
        </>
        : <p role="status">{uiText(reachable ? "mintbot.settingsNeedsManager" : "mintbot.linkOffline")}</p>)}
      {section === "voice" && (voiceApi ? <MintBotLiveSettings api={voiceApi} /> : <p role="status">{uiText("miboLive.settingsLocal")}</p>)}
      {section==="plugins"&&(reachable&&canManage&&instanceId?<MiBoPlugins key={JSON.stringify([instanceId,pluginLink?.deviceId])} link={pluginLink} instanceId={instanceId}/>:<p role="status">{uiText(reachable?"mintbot.settingsNeedsManager":"mintbot.linkOffline")}</p>)}
      {section === "connections" && (reachable && canManage
        ? <MiBoConnectionsSettings onGuidedChat={onGuidedChat} target={connection} instanceId={instanceId} />
        : <p role="status">{uiText(reachable ? "mintbot.settingsNeedsManager" : "mintbot.linkOffline")}</p>)}
      {section === "devices" && <MiBoDeviceSettings reachable={reachable} section={legacy ? "all" : "devices"} />}
  </>;
}

const fallbackProfile = {name: DEFAULT_MINTBOT_NAME, style: DEFAULT_MINTBOT_STYLE};
export function MiBoSettingsPageContent({section,chooseStyle,connection,onGuidedChat,initialHostAdd,onHostAddOpened}: {initialHostAdd?:"ssh";onHostAddOpened?:()=>void;onGuidedChat?:()=>void;section:MiBoSettingsSection;chooseStyle:boolean;connection?:ConnectionTarget}) {
  const api = window.electronAPI.mintBot;
  const [state,setState]=useState<{availability:MintBotAvailability;profile:MintBotProfile}>();
  const [error,setError]=useState("");
  const localOnly=section === "voice" || section === "glow";
  const needsProfile=section === "models" || section === "general" || section === "personalization" || section === "desktop";
  useEffect(()=>{
    // Local presentation and voice settings are available when the host is offline.
    if(localOnly || !api?.availability) return;
    let live=true, revision=0;
    const refresh=async()=>{
      const id=++revision;
      try {
        const availability=await api.availability();
        const link=availability.link;
        const online=availability.enabled && (!link || link.state==="connected" || link.state==="needs-model");
        let profile=fallbackProfile as MintBotProfile;
        if(needsProfile && online)profile=await api.profile();
        else if(needsProfile && link?.instanceId && api.cachedHistory)profile=(await api.cachedHistory(link.instanceId,1))?.profile ?? profile;
        if(live && id===revision){setState({availability,profile});setError("");}
      } catch(reason){if(live && id===revision){setState(undefined);setError(appText(String(reason)));}}
    };
    setState(undefined);setError("");
    void refresh();
    const off=api.onChange?.(refresh);
    const offDevices=api.onDevicesChanged?.(refresh);
    return ()=>{live=false;off?.();offDevices?.();};
  },[api,localOnly,needsProfile,section]);
  if(section==="glow") return <div className="em-flat-fields em-settings-mibo-content"><MiBoComposerGlowSettings /></div>;
  if (!api) return <p role="status">{uiText("mintbot.linkOffline")}</p>;
  if(section!=="voice" && !state) return <p role={error?"alert":"status"}>{error || uiText("messages.loadingSystemConfiguration")}</p>;
  const link=state?.availability.link;
  const reachable=!!state?.availability.enabled && (!link || link.state==="connected" || link.state==="needs-model");
  const profile=state?.profile ?? fallbackProfile;
  const canManage=(section==="connections"||section==="plugins") && link ? link.access?.manage===true : link?.access?.manage!==false;
  return <div className="em-flat-fields em-settings-mibo-content">
    {section==="connections" && canManage && link?.state==="needs-model" &&
      <p role="status" className="px-3 text-xs text-text-secondary">{uiText("mintbot.linkNeedsModel")}</p>}
    <SectionContent pluginLink={link} initialHostAdd={initialHostAdd} onHostAddOpened={onHostAddOpened} onGuidedChat={link?.state==="connected"?onGuidedChat:undefined} connection={connection} key={link?.instanceId ?? "local"} section={section} profile={profile}
      reachable={reachable} canManage={canManage} canEditRole={link ? link.access?.editRole===true : true} instanceId={link?.instanceId} chooseStyle={chooseStyle}/>
  </div>;
}
