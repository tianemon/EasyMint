import { MiBoImport, voiceKeyMatches } from "./MiBoImport";
import { KeyStorageHelp, SecretInput } from "./SecretInput";
import { Play, Square } from "lucide-react";
import { useEffect, useState, useRef } from "react";
import { miBoCustomVoiceIdPattern, miBoLiveModels, miBoOpenAiLiveModels, type MiBoLiveSettings, type MiBoLiveSettingsChange, type MintBotVoiceAlpha } from "@shared/mibo-voice";
import { liveVoiceCatalog, type LiveVoiceEntry } from "@shared/mibo-live-voice-catalog";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { Select } from "../Select";
import { SettingsSummary } from "./SettingsSummary";

type Provider=MiBoLiveSettings["provider"];
function voiceOptions(provider:Provider,locale:string) {
  const languages=new Intl.DisplayNames([locale],{type:"language"});
  const regions=new Intl.DisplayNames([locale],{type:"region"});
  function label(v:LiveVoiceEntry) {
    const name=provider==="qwen"&&!locale.startsWith("zh") ? v.name+" ("+v.id+")" : v.name;
    const region=!v.region?undefined:
      v.region==="northAmerica"||v.region==="usSouth"?uiText("miboLive.voice."+v.region):regions.of(v.region);
    return [name,v.language&&languages.of(v.language),region,v.presentation&&uiText("miboLive.voice."+v.presentation)].filter(Boolean).join(" · ");
  }
  const entries=liveVoiceCatalog[provider];
  const toOption=(entry:LiveVoiceEntry)=>({value:entry.id,label:label(entry)});
  if(provider!=="openai")return entries.map(toOption);
  const hasDetails=(v:LiveVoiceEntry)=>!!(v.language&&v.region&&v.presentation);
  const other=entries.filter(v=>v.language!=="zh");
  return [
    ...entries.filter(v=>v.language==="zh").map(toOption),
    ...other.filter(hasDetails).map(toOption),
    ...other.filter(v=>!hasDetails(v)).map(toOption),
    {value:"default",label:uiText("miboLive.voice.default")},
  ];
}

const samples = import.meta.glob<string>("./voice-samples/*.wav", { eager:true, query:"?url", import:"default" });

function VoicePreview({src,name,player}:{src:string;name:string;player:{current:HTMLAudioElement|null}}) {
  const [playing,setPlaying]=useState(false);
  const [failed,setFailed]=useState(false);
  const own=useRef<HTMLAudioElement|null>(null);
  useEffect(()=>()=>{own.current?.pause();},[]);
  function toggle(){
    const previous=player.current;
    previous?.pause();
    if (previous && previous===own.current && playing) return;
    const audio=new Audio(src);
    player.current=own.current=audio;
    setFailed(false);
    setPlaying(true);
    const finish=()=>{
      if (player.current===audio) player.current=null;
      if (own.current===audio) {own.current=null;setPlaying(false);}
    };
    audio.onpause=audio.onended=finish;
    void audio.play().catch(()=>{if(own.current===audio){finish();setFailed(true);}});
  }
  const label=uiText(playing?"miboLive.voice.stop":"miboLive.voice.preview",{name});
  return <button type="button" aria-label={label} title={failed?uiText("miboLive.voice.playFailed"):label}
    className="flex h-8 w-8 mr-1 shrink-0 items-center justify-center rounded-full hover:bg-surface-hover focus-visible:bg-accent-bg text-text-secondary"
    onClick={toggle}>
    {playing?<Square size={14} className="text-accent" fill="currentColor"/>:<Play size={15} className={failed?"text-danger":""}/>}
  </button>;
}

export function MintBotLiveSettings({api}:{api:Pick<MintBotVoiceAlpha,"settings"|"saveSettings"|"revealKey">}){
  const locale=useUiLocale();
  const player=useRef<HTMLAudioElement|null>(null);
  const models=[
    {value:"qwen",label:uiText("miboLive.qwenModel")},
    ...miBoOpenAiLiveModels.map(value=>({value,label:"OpenAI · "+value.replace("gpt-live","GPT-Live")})),
  ];
  const [current,setCurrent]=useState<MiBoLiveSettings>();
  const [key,setKey]=useState("");
  const [imported,setImported]=useState(false);
  const [workspace,setWorkspace]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [saved,setSaved]=useState("");
  const [customName,setCustomName]=useState("");
  const [customId,setCustomId]=useState("");
  const [customError,setCustomError]=useState("");
  useEffect(()=>{
    let active=true;
    void api.settings().then(value=>{
      if(active){setCurrent(value);setWorkspace(value.profiles?.qwen.workspaceId??"");}
    }).catch(reason=>{if(active)setError(appText(String(reason)));});
    return ()=>{active=false;};
  },[api]);
  const provider=current?.provider??"openai";
  const model=provider==="qwen"?"qwen":current?.model??miBoLiveModels.openai;
  const disabled=busy||current?.scope!=="local"||!current.instanceId;
  const maySave=!disabled&&!!key.trim()&&(provider!=="qwen"||!!workspace.trim());
  async function change(change:MiBoLiveSettingsChange){
    if(disabled)return;
    setBusy(true);setError("");setSaved("");
    try{
      const next=await api.saveSettings(change);
      setCurrent(next);
      if(change.action==="select"||change.action==="save"||change.action==="clear"){
        setImported(false);setKey("");setWorkspace(next.profiles?.qwen.workspaceId??"");
      }
      if(change.action==="add-custom-voice"){setCustomName("");setCustomId("");}
      setSaved(uiText({select:"miboLive.modelSaved",voice:"miboLive.voiceSaved",save:"miboLive.saved",clear:"miboLive.cleared",
        "add-custom-voice":"miboLive.customAdded","remove-custom-voice":"miboLive.customRemoved"}[change.action]));
    }catch(reason){setError(appText(String(reason)));}
    finally{setBusy(false);}
  }
  const instanceId=current?.instanceId;
  const customVoices=provider==="openai"?current?.customVoices??[]:[];
  function stageCustomId(raw:string){
    const id=raw.trim();
    if(!miBoCustomVoiceIdPattern.test(id)){setCustomError(uiText("miboLive.customInvalidId"));return;}
    setCustomId(id);setCustomError("");
  }
  async function pasteCustomId(){
    try{stageCustomId(await navigator.clipboard.readText());}
    catch{setCustomError(uiText("miboLive.customPasteError"));}
  }
  function addCustom(){
    if(instanceId&&!disabled&&customName.trim()&&customId)void change({provider:"openai",instanceId,
      action:"add-custom-voice",id:customId,name:customName.trim()});
  }
  return <form className="mintbot-setting-field" onSubmit={event=>{
    event.preventDefault();
    if(maySave&&instanceId)void change({provider,instanceId,action:"save",apiKey:key.trim(),...(imported?{addOnly:true as const}:{}),...(provider==="qwen"?{workspaceId:workspace.trim()}:{})});
  }}>
    <h3>{uiText("miboLive.settingsSection")}</h3>
    <p role="status">{uiText("miboLive.settingsLocal")}</p>
    <label htmlFor="mibo-live-api">{uiText("miboLive.backend")}</label>
    <Select id="mibo-live-api" block borderless menuClassName="mintbot-settings-options" disabled={disabled} value={model} options={models}
      onChange={value=>{
        if(!instanceId||value===model)return;
        if(value==="qwen")void change({provider:"qwen",instanceId,action:"select"});
        else if(value==="gpt-live-1.1"||value==="gpt-live-1.2")void change({provider:"openai",model:value,instanceId,action:"select"});
      }}/>
    {provider==="qwen"&&<>
      <label htmlFor="mibo-live-workspace">{uiText("miboLive.workspace")}</label>
      <input id="mibo-live-workspace" className="em-input px-3" disabled={disabled} maxLength={128} autoCapitalize="none" spellCheck={false}
        value={workspace} onChange={event=>{setWorkspace(event.target.value);setSaved("");}}/>
    </>}
    <div className="mibo-tool-heading">
      <div className="flex flex-wrap items-center gap-1"><label htmlFor="mibo-live-key">{uiText(provider==="qwen"?"miboLive.qwenApiKey":"miboLive.apiKey")}</label>
        <KeyStorageHelp name={uiText(provider==="qwen"?"miboLive.qwenApiKey":"miboLive.apiKey")} /></div>
      {!(current?.profiles?.[provider].configured ?? current?.configured) && <MiBoImport key={instanceId+":"+provider} disabled={disabled || !!key}
      options={async()=>Object.values((await window.electronAPI.settings.get()).apiProviders?.configs??{})
        .filter(row=>voiceKeyMatches(row,provider)).map(row=>({value:row.id,label:row.name}))}
      apply={async id=>{
        const row=(await window.electronAPI.settings.get()).apiProviders?.configs[id];
        if(!row || !voiceKeyMatches(row,provider))throw new Error(uiText("mintbot.importChanged"));
        setKey(row.apiKey);setImported(true);setSaved("");
      }}/> }
    </div>
    <div className="mintbot-profile-row flex-wrap">
      <SecretInput key={instanceId+":"+provider} id="mibo-live-key" className="em-input w-full" containerClass="flex-[1_0_8rem] max-w-full"
        savedLength={current?.profiles?.[provider].keyLength ?? current?.keyLength}
        configured={current?.profiles?.[provider].configured ?? current?.configured}
        revealSaved={instanceId && api.revealKey ? () => api.revealKey!(instanceId,provider) : undefined}
        disabled={disabled} maxLength={512} value={key}
        onChange={event=>{setImported(false);setKey(event.target.value);setSaved("");}}/>
      <button type="submit" className="settings-action btn-accent" disabled={!maySave}>{uiText("ui.MintBot.save")}</button>
      {current?.configured&&<button type="button" className="settings-action" data-action="clear-key" disabled={disabled} onClick={()=>instanceId&&void change({provider,instanceId,action:"clear"})}>{uiText("voiceInput.removeKey")}</button>}
    </div>
    <label htmlFor="mibo-live-voice">{uiText("miboLive.voice")}</label>
    <Select id="mibo-live-voice" block borderless menuClassName="mintbot-settings-options" disabled={disabled}
      value={current?.voice??(provider==="qwen"?"yunshu":"default")} options={[...voiceOptions(provider,locale).map(option=>{
        const id=option.value==="default"?"marin":option.value;
        const src=samples[`./voice-samples/${provider}-${id}.wav`];
        return {...option,menuAction:src?<VoicePreview key={src} src={src} player={player} name={option.label.split(" · ")[0]!}/>:undefined};
      }),...customVoices.map(({id,name})=>({value:id,label:name}))]}
      onChange={voice=>{if(instanceId&&voice!==current?.voice)void change({provider,instanceId,action:"voice",voice});}} />
    {provider==="openai"&&<details key={instanceId} className="grid gap-2">
      <SettingsSummary className="text-sm">{uiText("miboLive.customVoices")}</SettingsSummary>
      <div className="mt-2 grid gap-2">
        <div className="mintbot-profile-row flex-wrap">
          <input aria-label={uiText("miboLive.customName")} placeholder={uiText("miboLive.customName")}
            className="em-input flex-1 min-w-0" value={customName} maxLength={64} disabled={disabled}
            onChange={event=>{setCustomName(event.target.value);setCustomError("");}}
            onPaste={event=>{const text=event.clipboardData.getData("text");if(miBoCustomVoiceIdPattern.test(text.trim())){
              event.preventDefault();stageCustomId(text);
            }}}
            onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();addCustom();}}}/>
          <button type="button" className="settings-action" disabled={disabled} onClick={()=>void pasteCustomId()}>
            {uiText(customId?"miboLive.customIdPasted":"miboLive.customPasteId")}
          </button>
          <button type="button" className="settings-action" disabled={disabled||!customId||!customName.trim()} onClick={addCustom}>
            {uiText("ui.StepComponents.add")}
          </button>
        </div>
        {customError&&<small role="alert">{customError}</small>}
        {customVoices.map(voice=><div className="mintbot-profile-row justify-between" key={voice.id}>
          <span className="min-w-0 truncate">{voice.name}</span>
          <button type="button" className="settings-action" disabled={disabled||!instanceId}
            aria-label={uiText("miboLive.customRemoveLabel",{name:voice.name})}
            onClick={()=>instanceId&&void change({provider:"openai",instanceId,action:"remove-custom-voice",id:voice.id})}>
            {uiText("miboLive.customRemove")}
          </button>
        </div>)}
      </div>
    </details>}
    {saved&&<small role="status">{saved}</small>}
    {error&&<small role="alert">{error}</small>}
  </form>;
}
