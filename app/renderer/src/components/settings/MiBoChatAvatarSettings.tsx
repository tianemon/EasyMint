import {useEffect,useRef,useState} from "react";
import {Upload} from "lucide-react";
import {petAvatars} from "@shared/mibo-pet";
import type {MintBotStyle} from "@shared/mintbot";
import type {MiBoChatAvatarEdit} from "@shared/mibo-chat-avatar";
import {appText,uiText} from "../../lib/i18n";
import {avatarImage} from "../../lib/avatar-image";
import {useDesktopCompanion} from "../../lib/use-desktop-companion";
import {resolveChatPortrait,useMiBoChatAvatar} from "../../lib/use-mibo-chat-avatar";
import {MiBoChatPortrait} from "../MiBoAvatar";
import {PromptEditorDialog} from "../PromptEditorDialog";
import {Toggle} from "../ui/Toggle";

export function MiBoChatAvatarSettings({initiallyOpen,style}:{initiallyOpen:boolean;style:MintBotStyle}){
  const {prefs,ready,edit}=useMiBoChatAvatar();
  const desktop=useDesktopCompanion();
  const [open,setOpen]=useState(initiallyOpen);
  const [pending,setPending]=useState(false),busy=useRef(false);
  const [error,setError]=useState("");
  const input=useRef<HTMLInputElement>(null);
  const portrait=resolveChatPortrait(prefs,desktop,style);
  const following=portrait.kind==="appearance";
  useEffect(()=>{if(initiallyOpen)setOpen(true);},[initiallyOpen]);
  useEffect(()=>{if(following)setOpen(false);},[following]);
  async function save(next:MiBoChatAvatarEdit|File){
    if(busy.current||!ready||following)return;
    busy.current=true;setPending(true);setError("");
    try{
      const change:MiBoChatAvatarEdit="kind" in next?next:{kind:"upload",image:await avatarImage(next)};
      await edit(change);setOpen(false);
    }catch(e){setError(appText(e instanceof Error?e.message:String(e)));}
    finally{busy.current=false;setPending(false);}
  }
  return <div className="flex shrink-0 flex-col items-center gap-2">
    <MiBoChatPortrait portrait={portrait} size={56}/>
    <button type="button" className="settings-action" disabled={!ready||following} onClick={()=>{setError("");setOpen(true);}}>
      {uiText("collaboration.changeAvatar")}
    </button>
    {open&&ready&&!following&&<PromptEditorDialog compact title={uiText("collaboration.changeAvatar")} busy={pending} onClose={()=>setOpen(false)}>
      <div className="settings-body grid content-start gap-3 overflow-y-auto px-5 py-3">
        {(["preset","svg"] as const).map(kind=>{
          const vector=kind==="svg",group=uiText(vector?"mibo.avatar.vector":"mibo.avatar.illustrated");
          return <section key={kind} aria-label={group} className="grid content-start gap-2">
            <h3 className="text-xs font-medium text-text-secondary">{group}</h3>
            <div className="mintbot-appearance-grid">
              {petAvatars.map(id=>{
                const chosen=prefs.selected===id&&(prefs.variant==="svg")===vector;
                const name=uiText("mintbot.style."+id);
                return <button key={id} type="button" className="settings-action" disabled={pending} aria-pressed={chosen}
                  aria-label={name+" · "+group} data-tone={chosen?"accent":"quiet"}
                  onClick={()=>void save(vector?{kind:"select",selected:id,variant:"svg"}:{kind:"select",selected:id})}>
                  <MiBoChatPortrait portrait={{kind,id}} size={36}/>{name}
                </button>;
              })}
            </div>
          </section>;
        })}
        {prefs.custom&&<div><button type="button" className="settings-action flex items-center gap-2" disabled={pending} aria-pressed={prefs.selected==="custom"}
          data-tone={prefs.selected==="custom"?"accent":"quiet"} onClick={()=>void save({kind:"select",selected:"custom"})}>
          <MiBoChatPortrait portrait={{kind:"upload",image:prefs.custom}} size={28}/>{uiText("mibo.avatar.custom")}
        </button></div>}
        <div><button type="button" className="settings-action" disabled={pending} onClick={()=>input.current?.click()}>
          <Upload size={16} aria-hidden="true"/>{uiText("mibo.avatar.upload")}
        </button></div>
        <input ref={input} type="file" className="hidden" accept="image/png,image/jpeg,image/webp" disabled={pending} aria-label={uiText("mibo.avatar.upload")}
          onChange={event=>{const file=event.target.files?.[0];event.target.value="";if(file)void save(file);}}/>
        {error&&<p className="text-sm text-danger" role="alert">{error}</p>}
      </div>
    </PromptEditorDialog>}
  </div>;
}

export function MiBoAvatarFollowSwitch({disabled}:{disabled:boolean}){
  const {prefs,ready,edit}=useMiBoChatAvatar();
  const [pending,setPending]=useState(false),[failed,setFailed]=useState(false);
  async function saveFollow(change: Extract<MiBoChatAvatarEdit,{kind:"follow"|"follow-variant"}>){
    setPending(true);setFailed(false);
    try{await edit(change);}
    catch{setFailed(true);}finally{setPending(false);}
  }
  const label=uiText("mibo.avatar.follow");
  return <div>
    <div className="flex items-center justify-between gap-3 text-left text-sm text-text-secondary">
      <span>{label}</span><Toggle ariaLabel={label} checked={prefs.followAppearance} disabled={disabled||!ready||pending} onChange={enabled=>void saveFollow({kind:"follow",enabled})}/>
    </div>
    {prefs.followAppearance&&<div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={label}>
      {(["color","svg"] as const).map(variant=>{
        const active=(prefs.followVariant??"color")===variant;
        return <button type="button" key={variant} className="settings-action" aria-pressed={active}
          data-tone={active?"accent":"quiet"} disabled={disabled||!ready||pending}
          onClick={()=>{if(!active)void saveFollow({kind:"follow-variant",variant});}}>
          {uiText(variant==="color"?"mibo.avatar.illustrated":"mibo.avatar.vector")}
        </button>;
      })}
    </div>}
    {failed&&<p role="alert" className="text-xs text-danger">{uiText("mintbot.layoutSaveFailed")}</p>}
  </div>;
}
