import { ChevronDown, ChevronRight, Play } from "lucide-react";
import { SettingsSummary } from "./SettingsSummary";
import {useEffect,useRef,useState} from "react";
import type {MintBotApi,MintBotStyle} from "@shared/mintbot";
import type {PetPerformance} from "@shared/mibo-pet";
import {packBytes,packView,petPack,validatePacks,type PackRequest,type PackView,type PetPack} from "@shared/mibo-pet-packs";
import {uiText} from "../../lib/i18n";
import {MiBoPreview} from "../MiBoAvatar";

interface Props {instanceId:string;style:MintBotStyle;request:NonNullable<MintBotApi["petPacks"]>}
const label=(pack:Pick<PetPack,"id"|"release">)=>pack.id+" · v"+pack.release;
export function PetPackSettings(props:Props){
  const [expanded,setExpanded]=useState(false);
  return <div className="space-y-2 pt-2 text-xs">
    <button type="button" className="settings-action" aria-expanded={expanded}
      onClick={()=>setExpanded(!expanded)}><span className="inline-flex items-center gap-1">
        {uiText("mintbot.packs.title")}{expanded ? <ChevronDown size={16} aria-hidden /> : <ChevronRight size={16} aria-hidden />}
      </span></button>
    {expanded&&<PackManager {...props}/>}
  </div>;
}

function PackManager({instanceId,style,request}:Props){
  const input=useRef<HTMLInputElement>(null);
  const [view,setView]=useState<PackView>();
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState("");
  const [incoming,setIncoming]=useState<PetPack>();
  const [pending,setPending]=useState<Extract<PackRequest,{kind:"remove"|"undo"}>>();
  const [preview,setPreview]=useState<{id:string;plan:PetPerformance}>();
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    let live=true;
    setBusy(true);setError("");setPending(undefined);setPreview(undefined);
    void request({kind:"list"},instanceId).then(data=>{
      if(live)setView(packView.parse(data));
    }).catch(()=>{if(live){setView(undefined);setError(uiText("mintbot.packs.unavailable"));}})
      .finally(()=>{if(live)setBusy(false);});
    return ()=>{live=false;};
  },[instanceId,request,reload]);

  async function inspect(file:File){
    setBusy(true);setError("");setPending(undefined);setPreview(undefined);setIncoming(undefined);
    try{
      if(file.size>packBytes)throw Error();
      const bytes=await file.slice(0,packBytes+1).arrayBuffer();
      if(bytes.byteLength>packBytes)throw Error();
      const pack=petPack.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
      setIncoming(pack);
      setPreview({id:pack.clips[0]!.id,plan:{steps:pack.clips[0]!.steps}});
    }catch{setError(uiText("mintbot.packs.invalid"));}
    finally{setBusy(false);}
  }
  async function save(change:PackRequest){
    if(busy)return;
    setBusy(true);setError("");setPending(undefined);
    try{
      setView(packView.parse(await request(change,instanceId)));
      setIncoming(undefined);setPreview(undefined);
    }catch{setError(uiText("mintbot.packs.failed"));}
    finally{setBusy(false);}
  }
  function clips(pack:PetPack){
    return <div className="flex flex-wrap items-center gap-1">
      {pack.clips.map(clip=><button key={clip.id} type="button" disabled={busy}
        className="settings-action inline-flex items-center gap-1 max-w-full break-all" onClick={()=>setPreview({id:clip.id,plan:{steps:clip.steps}})}>
        <Play size={13} aria-hidden/>{clip.id}
      </button>)}
    </div>;
  }
  const previous=view?.active.find(pack=>pack.id===incoming?.id);
  const conflict=view&&incoming&&validatePacks([...view.active.filter(pack=>pack!==previous),incoming],view.legacy);
  const problem=conflict==="limit"?uiText("mintbot.packs.limit"):conflict==="duplicate"?uiText("mintbot.packs.duplicate"):
    previous&&incoming&&previous.release>=incoming.release?uiText("mintbot.packs.old"):"";
  return <div className="space-y-2" aria-busy={busy}>
    <p className="text-text-secondary leading-relaxed">{uiText("mintbot.packs.help")}</p>
    <details>
      <SettingsSummary>{uiText("mintbot.packs.author")}</SettingsSummary>
      <p className="my-2 leading-relaxed">{uiText("mintbot.packs.format")}</p>
      <pre className="select-text whitespace-pre-wrap break-all rounded-lg bg-surface p-2">{JSON.stringify({
        version:1,id:"hello",release:1,clips:[{id:"hello_left",steps:[{action:"wave",side:"left",parallel:[{action:"smile"}]}]}],
      },null,2)}</pre>
    </details>
    <div className="flex flex-wrap items-center gap-2">
      <input hidden type="file" accept=".json,application/json" ref={input} onChange={event=>{
        const file=event.target.files?.[0];event.target.value="";
        if(file)void inspect(file);
      }}/>
      <button type="button" className="settings-action" disabled={busy} onClick={()=>input.current?.click()}>
        {uiText("mintbot.packs.import")}</button>
      <button type="button" className="settings-action" disabled={busy} onClick={()=>setReload(reload+1)}>
        {uiText("mintbot.packs.refresh")}</button>
      {view?.previous&&<button type="button" className="settings-action" disabled={busy||!!incoming}
        onClick={()=>setPending({kind:"undo",revision:view.revision})}>{uiText("mintbot.packs.undo")}</button>}
    </div>
    {error&&<p role="alert" className="text-danger">{error}</p>}
    {preview&&<div className="flex flex-wrap items-center justify-center gap-2 rounded-xl bg-surface">
      <MiBoPreview style={style} className="mintbot-style-preview" plan={preview.plan}/>
      <span className="break-all">{uiText("mintbot.packs.preview")} · {preview.id}</span>
    </div>}
    {incoming&&<div className="space-y-2 rounded-xl bg-surface p-3">
      <strong className="break-all">{previous?label(previous)+" → ":""}{label(incoming)}</strong>
      {clips(incoming)}
      {problem&&<p role="alert" className="text-danger">{problem}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="settings-action btn-accent" disabled={!view||busy||!!problem}
          onClick={()=>view&&void save({kind:"install",pack:incoming,revision:view.revision})}>
          {uiText(previous?"mintbot.packs.update":"mintbot.packs.install")}</button>
        <button type="button" className="settings-action" disabled={busy}
          onClick={()=>{setIncoming(undefined);setPreview(undefined);}}>{uiText("common.cancel")}</button>
      </div>
    </div>}
    {view&&!incoming&&<>
      {view.active.length===0&&!view.legacy.length&&<p>{uiText("mintbot.packs.empty")}</p>}
      {view.legacy.length>0&&<p className="break-all">{uiText("mintbot.packs.legacy")} · {view.legacy.join(", ")}</p>}
      {view.active.map(pack=><div key={pack.id} className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="break-all">{label(pack)}</strong>
          <button type="button" className="settings-action" disabled={busy}
            onClick={()=>setPending({kind:"remove",id:pack.id,revision:view.revision})}>{uiText("mintbot.packs.remove")}</button>
        </div>
        {clips(pack)}
      </div>)}
      {pending&&<div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface p-2">
        <span className="break-all">{pending.kind==="remove"?uiText("mintbot.packs.remove")+" · "+pending.id:
          uiText("mintbot.packs.restore")+" · "+(view.previous?.map(label).join(", ")||uiText("mintbot.packs.empty"))}</span>
        <button type="button" className="settings-action" disabled={busy} onClick={()=>void save(pending)}>{uiText("common.confirm")}</button>
        <button type="button" className="settings-action" disabled={busy} onClick={()=>setPending(undefined)}>{uiText("common.cancel")}</button>
      </div>}
    </>}
  </div>;
}
