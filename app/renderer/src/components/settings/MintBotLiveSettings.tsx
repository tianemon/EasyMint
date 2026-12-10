import { useEffect, useState } from "react";
import { miBoLiveModels, type MiBoLiveSettings, type MiBoLiveSettingsChange, type MintBotVoiceAlpha } from "@shared/mibo-voice";
import { liveVoiceCatalog, type LiveVoiceEntry } from "@shared/mibo-live-voice-catalog";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { Select } from "../Select";

type Provider=MiBoLiveSettings["provider"];
const models=[
  {value:"openai",label:"OpenAI · "+miBoLiveModels.openai},
  {value:"qwen",label:"Qwen · "+miBoLiveModels.qwen},
];
function voiceOptions(provider:Provider,locale:string) {
  const languages=new Intl.DisplayNames([locale],{type:"language"});
  const regions=new Intl.DisplayNames([locale],{type:"region"});
  function label(v:LiveVoiceEntry) {
    const name=provider==="qwen"&&!locale.startsWith("zh") ? v.name+" ("+v.id+")" : v.name;
    if(!v.language&&!v.region&&!v.presentation)return name+" · "+uiText("miboLive.voice.undocumented");
    const region=!v.region?uiText("miboLive.voice.regionUnknown"):
      v.region==="northAmerica"||v.region==="usSouth"?uiText("miboLive.voice."+v.region):regions.of(v.region);
    return [name,v.language&&languages.of(v.language),region,v.presentation&&uiText("miboLive.voice."+v.presentation)].filter(Boolean).join(" · ");
  }
  const list=liveVoiceCatalog[provider].map(v=>({value:v.id,label:label(v)}));
  return provider==="openai"?[...["default","gentle","cool"].map(value=>({value,label:uiText("miboLive.voice."+value)})),...list]:list;
}

export function MintBotLiveSettings({api}:{api:Pick<MintBotVoiceAlpha,"settings"|"saveSettings">}){
  const locale=useUiLocale();
  const [current,setCurrent]=useState<MiBoLiveSettings>();
  const [key,setKey]=useState("");
  const [workspace,setWorkspace]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [saved,setSaved]=useState("");
  useEffect(()=>{
    let active=true;
    void api.settings().then(value=>{
      if(active){setCurrent(value);setWorkspace(value.profiles?.qwen.workspaceId??"");}
    }).catch(reason=>{if(active)setError(appText(String(reason)));});
    return ()=>{active=false;};
  },[api]);
  const provider=current?.provider??"openai";
  const disabled=busy||current?.scope!=="local"||!current.instanceId;
  const maySave=!disabled&&!!key.trim()&&(provider!=="qwen"||!!workspace.trim());
  async function change(change:MiBoLiveSettingsChange){
    if(disabled)return;
    setBusy(true);setError("");setSaved("");
    try{
      const next=await api.saveSettings(change);
      setCurrent(next);
      if(change.action!=="voice"){setKey("");setWorkspace(next.profiles?.qwen.workspaceId??"");}
      setSaved(uiText({select:"miboLive.modelSaved",voice:"miboLive.voiceSaved",save:"miboLive.saved",clear:"miboLive.cleared"}[change.action]));
    }catch(reason){setError(appText(String(reason)));}
    finally{setBusy(false);}
  }
  const instanceId=current?.instanceId;
  return <form className="mintbot-setting-field" onSubmit={event=>{
    event.preventDefault();
    if(maySave&&instanceId)void change({provider,instanceId,action:"save",apiKey:key.trim(),...(provider==="qwen"?{workspaceId:workspace.trim()}:{})});
  }}>
    <h3>{uiText("miboLive.settingsSection")}</h3>
    <p role="status">{uiText("miboLive.settingsLocal")}</p>
    <label htmlFor="mibo-live-api">{uiText("miboLive.backend")}</label>
    <Select id="mibo-live-api" block borderless menuClassName="mintbot-settings-options" disabled={disabled} value={provider} options={models}
      onChange={value=>{if(instanceId&&(value==="openai"||value==="qwen")&&value!==provider)void change({provider:value,instanceId,action:"select"});}}/>
    {provider==="qwen"&&<>
      <label htmlFor="mibo-live-workspace">{uiText("miboLive.workspace")}</label>
      <input id="mibo-live-workspace" className="em-input" disabled={disabled} maxLength={128} autoCapitalize="none" spellCheck={false}
        value={workspace} onChange={event=>{setWorkspace(event.target.value);setSaved("");}}/>
    </>}
    <label htmlFor="mibo-live-key">{uiText(provider==="qwen"?"miboLive.qwenApiKey":"miboLive.apiKey")}</label>
    <div className="mintbot-profile-row">
      <input id="mibo-live-key" className="em-input" type="password" autoComplete="new-password" autoCapitalize="none" spellCheck={false}
        disabled={disabled} maxLength={512} value={key} placeholder={current?.configured?"••••••••":undefined}
        onChange={event=>{setKey(event.target.value);setSaved("");}}/>
      <button type="submit" className="settings-action btn-accent" disabled={!maySave}>{uiText("ui.MintBot.save")}</button>
      {current?.configured&&<button type="button" className="settings-action" disabled={disabled} onClick={()=>instanceId&&void change({provider,instanceId,action:"clear"})}>{uiText("voiceInput.removeKey")}</button>}
    </div>
    <label htmlFor="mibo-live-voice">{uiText("miboLive.voice")}</label>
    <Select id="mibo-live-voice" block borderless menuClassName="mintbot-settings-options" disabled={disabled}
      value={current?.voice??(provider==="qwen"?"yunshu":"default")} options={voiceOptions(provider,locale)}
      onChange={voice=>{if(instanceId&&voice!==current?.voice)void change({provider,instanceId,action:"voice",voice});}} />
    {saved&&<small role="status">{saved}</small>}
    {error&&<small role="alert">{error}</small>}
  </form>;
}
