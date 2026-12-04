import { useEffect, useRef, useState } from "react";
import { DEFAULT_MINTBOT_STYLE, DEFAULT_MINTBOT_THINKING, MINTBOT_STYLES, MINTBOT_THINKING, type MintBotChatThinking, type MintBotModel, type MintBotModelRef, type MintBotProfile, type MintBotStyle } from "@shared/mintbot";
import { resolveThinkingLevel } from "@shared/thinking-levels";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { thinkingLevelLabel } from "../../lib/thinking-options";
import { MiBoAvatar } from "../MiBoAvatar";
import { Select } from "../Select";
import { PromptEditorDialog } from "../PromptEditorDialog";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { Modal } from "../ui/Modal";
import { MemoryTab } from "./MemoryTab";
import { MintBotControls } from "./MintBotControls";
import { MintBotLayoutControls } from "./MintBotLayoutControls";
import { MintBotRoleButton } from "./MintBotRoleButton";

export function MintBotSettings({ profile, chooseStyle = false, onClose }: {
  profile: MintBotProfile; chooseStyle?: boolean; onClose: () => void;
}) {
  useUiLocale();
  const api = window.electronAPI.mintBot;
  const [picker, setPicker] = useState(chooseStyle);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [name, setName] = useState<string>();
  const [choice, setChoice] = useState<MintBotModelRef | null>();
  const [thinking, setThinking] = useState<MintBotChatThinking>();
  const [models, setModels] = useState<MintBotModel[]>();
  const [catalogError, setCatalogError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false), avatar = useRef<HTMLButtonElement>(null);
  const style = profile.style ?? DEFAULT_MINTBOT_STYLE;
  const selected = choice === undefined ? profile.model : choice;
  const model = models?.find(row => row.provider === selected?.provider && row.id === selected?.id);
  const globalModel = models?.find(row => row.isDefault);
  const providers = new Map(models?.map(row => [row.provider, row.providerLabel]));
  const options = (models ?? []).filter(row => row.provider === selected?.provider).map(row => ({ value:row.id, label:row.label }));
  if (selected && !model) {
    if (!providers.has(selected.provider)) providers.set(selected.provider, selected.provider);
    options.push({value:selected.id,label:models ? uiText("mintbot.missingModel", {name:selected.id}) : selected.id});
  }
  const level = thinking ?? profile.chatThinking ?? DEFAULT_MINTBOT_THINKING;
  const levels = (selected ? model : globalModel)?.thinking;
  const effective = resolveThinkingLevel(level, levels);
  useEffect(() => {
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void api.models().then(rows => {
        if (request === revision) { setModels(rows); setCatalogError(""); }
      }, reason => { if (request === revision) setCatalogError(appText(String(reason))); });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { revision++; window.removeEventListener("focus", refresh); };
  }, [api]);

  async function save(nextStyle?: MintBotStyle) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError("");
    try {
      if (nextStyle) {
        await api.saveProfile(undefined, {style:nextStyle});
        setPicker(false);
        requestAnimationFrame(() => avatar.current?.focus());
      } else {
        if (name !== undefined || choice !== undefined || thinking !== undefined) {
          await api.saveProfile(name?.trim(), { model:choice, chatThinking:thinking });
        }
        onClose();
      }
    } catch (reason) { setError(appText(reason instanceof Error ? reason.message : String(reason))); }
    finally { pending.current = false; setBusy(false); }
  }

  return <Modal onClose={() => { if (!pending.current) onClose(); }} overlayClassName="bg-black/40">
    <form className="mintbot-settings em-flat-fields" aria-label={uiText("ui.MintBot.settings")}
      onSubmit={event => { event.preventDefault(); void save(); }}>
      <header><h2>{uiText("ui.MintBot.settings")}</h2><DialogCloseButton disabled={busy} onClick={onClose} /></header>
      <div className="mintbot-settings-body">
        <div className="mintbot-setting-field">
          <label htmlFor="mintbot-settings-name">{uiText("ui.MintBot.name")}</label>
          <div className="mintbot-profile-row">
            <button type="button" ref={avatar} className="mintbot-avatar-picker em-hover-control" disabled={busy}
              aria-label={uiText("mintbot.appearance")} aria-expanded={picker} onClick={() => setPicker(!picker)}>
              <MiBoAvatar style={style} size={40} />
            </button>
            <input id="mintbot-settings-name" className="em-input" maxLength={60} required
              disabled={busy} value={name ?? profile.name} onChange={event => setName(event.target.value)} />
          </div>
          {picker && <div role="group" aria-label={uiText("mintbot.appearance")} className="mintbot-style-grid">
            {MINTBOT_STYLES.map(id => <button type="button" key={id} disabled={busy} aria-pressed={style === id}
              onClick={() => void save(id)}><MiBoAvatar style={id} size={42} /><span>{uiText("mintbot.style." + id)}</span></button>)}
          </div>}
        </div>
        <div className="mintbot-setting-field">
          <label htmlFor="mintbot-settings-provider">{uiText("mintbot.provider")}</label>
          <Select id="mintbot-settings-provider" block borderless menuClassName="mintbot-settings-options"
            value={selected?.provider ?? ""} disabled={busy}
            options={[{value:"",label:uiText("mintbot.followGlobal")}, ...Array.from(providers, ([value,label]) => ({value,label}))]}
            onChange={provider => {
              const first = models?.find(row => row.provider === provider && row.isDefault) ?? models?.find(row => row.provider === provider);
              setChoice(first ? {provider:first.provider,id:first.id} : null);
            }} />
        </div>
        <div className="mintbot-setting-field">
          <label htmlFor="mintbot-settings-model">{uiText("ui.MintBot.model")}</label>
          <Select id="mintbot-settings-model" block borderless menuClassName="mintbot-settings-options" value={selected?.id ?? ""}
            disabled={busy || !selected || !models} options={selected ? options : [{value:"",
              label:globalModel ? uiText("ui.MintBot.inheritNamedModel",{model:globalModel.label}) : uiText("ui.MintBot.inheritModel")}]}
            onChange={id => { if (selected) setChoice({provider:selected.provider,id}); }} />
        </div>
        {catalogError && <p role="alert">{catalogError}</p>}
        <div className="mintbot-setting-field">
          <label htmlFor="mintbot-settings-thinking">{uiText("ui.MintBot.chatThinking")}</label>
          <Select id="mintbot-settings-thinking" block borderless menuClassName="mintbot-settings-options" disabled={busy}
            value={level} options={MINTBOT_THINKING.map(value => ({value,label:thinkingLevelLabel(value)}))}
            onChange={value => setThinking(value as MintBotChatThinking)} />
          {levels && effective !== level && <small>{uiText("ui.MintBot.effectiveThinking",{level:thinkingLevelLabel(effective)})}</small>}
        </div>
        <MintBotLayoutControls disabled={busy} />
        <div className="flex flex-wrap items-center gap-2">
          <MintBotRoleButton disabled={busy} />
          <button type="button" className="settings-action" disabled={busy} onClick={() => setMemoryOpen(true)}>{uiText("memory.botDocument")}</button>
        </div>
        <MintBotControls clearOnly />
        {error && <p role="alert">{error}</p>}
      </div>
      <footer><button type="submit" className="settings-action btn-accent" disabled={busy || !(name ?? profile.name).trim()}>{uiText("ui.MintBot.save")}</button></footer>
    </form>
    {memoryOpen && <PromptEditorDialog title={uiText("memory.botDocument")} onClose={() => setMemoryOpen(false)}>
      <div className="settings-body flex flex-1 min-h-0 flex-col px-6 py-4"><MemoryTab scope="bot" /></div>
    </PromptEditorDialog>}
  </Modal>;
}
