import {useEffect,useState,type FormEvent} from "react";
import type {EasyMintSshAction,EasyMintSshProfile,EasyMintSshState} from "@shared/easymint-ssh";
import {appText,uiText} from "../../lib/i18n";
import {Toggle} from "../ui/Toggle";

const label=(name:string)=>uiText("settings.ssh."+name);
export async function sshConfig(request:EasyMintSshAction){
  const result=await window.electronAPI.mintBot.deviceSettings({action:"ssh-config",request});
  if(!("ssh" in result))throw new Error(label("unavailable"));
  return result.ssh;
}

type Draft={id?:string;label:string;host:string;user:string;port:string};
function draft(profile?:EasyMintSshProfile):Draft{
  return {id:profile?.id,label:profile?.label??"",host:profile?.host??"",user:profile?.user??"",
    port:profile?.port?.toString()??""};
}

export function SshConnectionEditor({profile,busy,onSave,onCancel}:{profile?:EasyMintSshProfile;busy:boolean;
  onSave(input:Extract<EasyMintSshAction,{action:"save"}>):void;onCancel():void}){
  const [value,setValue]=useState(()=>draft(profile));
  const field=(key:"label"|"host"|"user"|"port",optional=false)=><label className="mintbot-setting-field">
    <span>{label(key)}</span><input className="em-input" value={value[key]} disabled={busy} required={!optional}
      type={key==="port"?"number":"text"} min={key==="port"?1:undefined} max={key==="port"?65535:undefined}
      spellCheck={false} onChange={event=>setValue({...value,[key]:event.target.value})}/></label>;
  function submit(event:FormEvent){
    event.preventDefault();if(busy)return;
    const {id,label:description,host,user,port}=value;
    onSave({action:"save",id,server:{label:description.trim(),host:host.trim(),user:user.trim()||undefined,port:port?Number(port):undefined}});
  }
  return <form className="mintbot-device-editor" onSubmit={submit}>
    {field("label")}{field("host")}{field("user",true)}{field("port",true)}
    <div className="mintbot-device-actions"><button className="settings-action btn-accent" type="submit" disabled={busy}>{label("save")}</button>
      <button className="settings-action" type="button" onClick={onCancel} disabled={busy}>{label("cancel")}</button></div>
  </form>;
}

export function EasyMintSshSettings(){
  const [state,setState]=useState<EasyMintSshState>();
  const [editor,setEditor]=useState<EasyMintSshProfile|null>();
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[feedback,setFeedback]=useState("");
  async function load(){
    const result=await sshConfig({action:"list"});
    if("profiles" in result)setState(result);
  }
  useEffect(()=>{void load().catch(reason=>setError(appText(String(reason))));},[]);
  async function update(request:EasyMintSshAction){
    if(busy)return;
    setBusy(true);setError("");setFeedback("");
    try{
      const result=await sshConfig(request);
      if(request.action==="read"&&"server" in result)setEditor(result.server);
      if(request.action==="save"){setEditor(undefined);await load();}
      if(request.action==="enable")setEditor(undefined);
      if("profiles" in result)setState(result);
      if("tested" in result)setFeedback(label("connected"));
    }catch(reason){setError(appText(String(reason)));}
    finally{setBusy(false);}
  }
  return <section className="mintbot-setting-field em-ssh-settings">
    <div className="em-setting-status-row"><label>{label("enable")}</label>
      <Toggle checked={state?.enabled??false} ariaLabel={label("enable")} disabled={busy||!state} onChange={enabled=>void update({action:"enable",enabled})}/></div>
    {state?.enabled&&<>
      <ul className="mintbot-device-list">{state.profiles.map(server=><li key={server.id}>
        <span>{server.label}</span><small>{server.user?`${server.user}@`:""}{server.host}{server.port?`:${server.port}`:""}</small>
        <div className="mintbot-device-actions">
          <button className="settings-action" type="button" disabled={busy} onClick={()=>void update({action:"test",id:server.id})}>{label("test")}</button>
          <button className="settings-action" type="button" disabled={busy} onClick={()=>void update({action:"read",id:server.id})}>{label("edit")}</button>
          <button className="settings-action" type="button" disabled={busy} onClick={()=>void update({action:"remove",id:server.id})}>{label("remove")}</button>
        </div>
      </li>)}</ul>
      {editor===undefined?<button className="settings-action" type="button" disabled={busy} onClick={()=>setEditor(null)}>{label("add")}</button>
        :<SshConnectionEditor key={editor?.id??"new"} profile={editor??undefined} busy={busy} onSave={input=>void update(input)} onCancel={()=>setEditor(undefined)}/>}
    </>}
    {error&&<small role="alert" className="break-words">{error}</small>}
    {feedback&&<small role="status">{feedback}</small>}
    <div className="em-ssh-help em-settings-note-card rounded-[var(--radius-lg)] bg-surface-alt px-4 py-3 text-xs leading-relaxed text-text-secondary">
      <ol className="list-decimal space-y-1.5 ps-4">
        {["manage","inspect","deploy","disable"].map(key=><li key={key}>{label("help."+key)}</li>)}
      </ol>
    </div>
  </section>;
}
