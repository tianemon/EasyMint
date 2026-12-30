import {useEffect,useId,useState,type ReactNode} from "react";
import type {MiBoLinkStatus,MiBoSavedHost} from "@shared/mibo-runtime";
import type {EasyMintSshState} from "@shared/easymint-ssh";
import {appText,uiText} from "../../lib/i18n";
import {miBoRecoveryText} from "../../lib/mibo-connection-status";
import {openEasyMintSshSettings} from "../../lib/settings-navigation";
import {Select} from "../Select";
import {sshConfig} from "./EasyMintSshSettings";

const label=(name:string)=>uiText("mintbot.host."+name);
const ADD_HOST="add-mibo-host";
type Deployment="local"|"remote";
type AddMethod="choose"|"pair"|"ssh";
type HostPickerProps={connection:MiBoLinkStatus;hosts:MiBoSavedHost[];busy:boolean;selecting?:boolean;
  onSelect(instanceId:string|null):void;renderPairing(onDone:()=>void):ReactNode;onGuidedChat?():void;
  controls?:ReactNode;connectionActions?:ReactNode;localOptions?:ReactNode;initialHostAdd?:"ssh";onHostAddOpened?():void;onConfigureSsh?():void};

// Early desktop status payloads may have an address before they expose a mode.
function deploymentOf(connection:MiBoLinkStatus):Deployment|undefined{
  return connection.mode??(connection.address?"remote":undefined);
}

function linkState(connection:MiBoLinkStatus){
  const recovery=miBoRecoveryText(connection.recovery);
  const online=!connection.paused&&!recovery&&(connection.state==="connected"||connection.state==="needs-model");
  const text=connection.paused?uiText("mintbot.connectionPaused"):recovery??uiText(online?"mintbot.deviceOnline":
    connection.state==="offline"?"mintbot.linkOffline":"mintbot.deviceOffline");
  return {online,text};
}
function OnlineDot(){
  return <><span className="mintbot-device-online-dot" aria-hidden="true"/><span className="sr-only">{uiText("mintbot.deviceOnline")}</span></>;
}

function AddOverSsh({busy,onGuidedChat,onConfigureSsh}:Pick<HostPickerProps,"busy"|"onGuidedChat"|"onConfigureSsh">){
  const id=useId();
  const [ssh,setSsh]=useState<EasyMintSshState>();
  const [selected,setSelected]=useState("");
  const [working,setWorking]=useState(false),[error,setError]=useState("");
  const [readFailed,setReadFailed]=useState(false),[retry,setRetry]=useState(0);
  useEffect(()=>{
    let active=true;
    void sshConfig({action:"list"}).then(result=>{
      if(!("profiles" in result))throw new Error(label("sshUnavailable"));
      if(active)setSsh(result);
    }).catch(()=>{if(active)setReadFailed(true);});
    return ()=>{active=false;};
  },[retry]);

  const blocked=busy||working;
  const profiles=ssh?.enabled?ssh.profiles:[];
  const selectedProfile=profiles.find(profile=>profile.id===selected);
  async function deploy(){
    if(blocked||!selectedProfile)return;
    setWorking(true);setError("");
    try{await window.electronAPI.mintBot.openSetupChat(uiText("mintbot.host.deployPrompt",{id:selectedProfile.id}));onGuidedChat?.();}
    catch(reason){setError(appText(String(reason)));}finally{setWorking(false);}
  }
  if(!ssh)return readFailed?<div className="mintbot-device-actions">
    <small role="alert">{label("sshUnavailable")}</small>
    <button type="button" className="settings-action" onClick={()=>{setReadFailed(false);setRetry(n=>n+1);}}>{uiText("environment.retry")}</button>
  </div>:<small role="status">{label("sshLoading")}</small>;
  if(!profiles.length)return <div className="mintbot-device-actions">
    <small>{label(ssh.enabled?"noSsh":"sshDisabled")}</small>
    <button type="button" className="settings-action" disabled={blocked}
      onClick={onConfigureSsh??(()=>openEasyMintSshSettings(true))}>{label("addSsh")}</button>
  </div>;
  return <div className="mintbot-setting-field">
    <label htmlFor={id}>{label("chooseSsh")}</label>
    <Select id={id} borderless block aria-label={label("chooseSsh")} value={selectedProfile?.id??""} placeholder={label("chooseSsh")} disabled={blocked}
      options={profiles.map(server=>({value:server.id,label:server.label}))} onChange={setSelected}/>
    <div className="mintbot-device-actions">
      <button type="button" className="settings-action btn-accent" disabled={blocked||!selectedProfile} onClick={()=>void deploy()}>{label("deploy")}</button>
    </div>
    {error&&<small role="alert" className="break-words">{error}</small>}
  </div>;
}

function RemoteDeployment({connection,hosts,busy,onSelect,renderPairing,onGuidedChat,initialHostAdd,onConfigureSsh}:HostPickerProps){
  const id=useId(), addId=useId();
  const [adding,setAdding]=useState<AddMethod|undefined>(initialHostAdd);
  const connectedToRemote=deploymentOf(connection)==="remote";
  const active=connectedToRemote?connection.instanceId:undefined;
  const addresses=hosts.some(row=>row.instanceId===active)||!active||!connection.address
    ? hosts : [{instanceId:active,address:connection.address},...hosts];
  const state=linkState(connection);
  const finish=()=>setAdding(undefined);
  return <>
    <div className="mintbot-setting-field">
      <label htmlFor={id}>{label("address")}</label>
      <Select id={id} borderless block value={active??""} aria-label={label("address")} placeholder={connectedToRemote?connection.address??label("chooseHost"):label("chooseHost")} disabled={busy}
        triggerLeading={connectedToRemote&&state.online&&connection.address?<OnlineDot/>:undefined}
        options={[...addresses.map(host=>({value:host.instanceId,label:host.address})),{value:ADD_HOST,label:label("addHost")}]}
        onChange={value=>{
          if(value===ADD_HOST){setAdding("choose");return;}
          finish();
          if(value!==active)onSelect(value);
        }}/>
      {connectedToRemote&&(!state.online||!connection.address)&&<small role="status">{state.text}</small>}
    </div>
    {adding&&<section aria-labelledby={addId} className="mintbot-device-editor pt-3">
      <div className="mintbot-device-actions mintbot-device-header">
        <h3 id={addId}>{label("addHost")}</h3>
        <button type="button" className="settings-action" onClick={adding==="choose"?finish:()=>setAdding("choose")}>
          {uiText(adding==="choose"?"common.cancel":"common.back")}
        </button>
      </div>
      {adding==="choose"&&<div className="mintbot-device-actions">
        <button type="button" className="settings-action" disabled={busy} onClick={()=>setAdding("pair")}>{uiText("mintbot.connectExisting")}</button>
        <button type="button" className="settings-action" disabled={busy} onClick={()=>setAdding("ssh")}>{label("viaSsh")}</button>
      </div>}
      {adding==="pair"&&renderPairing(finish)}
      {adding==="ssh"&&<AddOverSsh busy={busy} onConfigureSsh={onConfigureSsh} onGuidedChat={()=>{finish();onGuidedChat?.();}}/>}
    </section>}
  </>;
}

export function MiBoHostPicker(props:HostPickerProps){
  const {connection,busy,selecting,onSelect,localOptions,initialHostAdd,onHostAddOpened}=props;
  const group=useId(),current=deploymentOf(connection);
  const [choice,setChoice]=useState<{from:Deployment|undefined;mode:Deployment}|undefined>(()=>
    initialHostAdd?{from:current,mode:"remote"}:undefined);
  const mode=choice&&choice.from===current?choice.mode:current??"local";
  useEffect(()=>{if(initialHostAdd)onHostAddOpened?.();},[initialHostAdd,onHostAddOpened]);

  const activeLocal=current==="local";
  const state=linkState(connection);
  return <>
    <div className="mh-group">
      <div className="mh-heading">{uiText("mintbot.host.connectionGroup")}</div>
      <div className={mode==="local" && activeLocal ? "mh-card mh-current" : "mh-card"}>
        {props.controls}
        <section className="mintbot-device-editor">
          <div className="mh-row">
            <h3 id={group}>{label("deployment")}</h3>
            <div role="radiogroup" aria-labelledby={group} className="mh-choice">
              {(["local","remote"] as const).map(value=><label key={value} className="flex w-fit cursor-pointer items-center gap-2 text-xs font-medium text-text-primary">
                <input type="radio" name={group} value={value} checked={mode===value} disabled={busy}
                  className="sr-only" onChange={()=>setChoice({from:current,mode:value})}/>
                <span>{label(value)}</span>
              </label>)}
            </div>
          </div>
          {mode==="local"?<>
            <div className="mintbot-device-actions mintbot-device-header">
              <div className="mintbot-device-address">
                {activeLocal&&state.online&&<OnlineDot/>}
                <span>{activeLocal&&connection.address?connection.address:label("thisComputer")}</span>
                {(!activeLocal||!state.online)&&<small role="status">{activeLocal?state.text:label("localNotConnected")}</small>}
              </div>
              {!activeLocal&&<button type="button" className="settings-action" disabled={busy} onClick={()=>onSelect(null)}>
                {label("startLocal")}
              </button>}
            </div>
          </>:<RemoteDeployment {...props}/>}
          {selecting&&<small role="status">{label("checkingHost")}</small>}
        </section>
        {props.connectionActions}
      </div>
    </div>
    {mode==="local" && activeLocal && localOptions}
  </>;
}
