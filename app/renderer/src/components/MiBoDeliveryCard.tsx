import { usePackageSlot, PluginIcon } from "./mibo-plugins/Host";
import { Download, EllipsisVertical, FileText, Redo2, X } from "lucide-react";
import type {ThrowCard,ThrowStatus} from "@shared/mibo-file-throw";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { createPortal } from "react-dom";
import { renderMarkdownToHtml } from "../lib/markdown";
import { ContextMenu, type ContextMenuData } from "./ContextMenu";
import "./mibo-delivery-card.css";
import { assetFormat, browserAssetMime, type AssetPreview } from "@shared/chat-assets";
import "./chat-assets/chat-assets.css";
import { DocumentView } from "./chat-assets/AssetReader";
import { ZoomReadingSurface } from "./chat-assets/ZoomReadingSurface";
import { ImageViewer } from "./ImageViewer";
const PdfReader=lazy(()=>import("./chat-assets/PdfReader"));

export function MiBoDeliveryCard({file,live,relay}:{relay?:Omit<ThrowCard,"fileId">;file:{id:string;path:string;size?:number};live:boolean;onError?:(error:unknown)=>void}) {
  useUiLocale();
  const [relayStatus,setRelayStatus]=useState<ThrowStatus|"pending">();
  const relayLock=useRef(false);
  const relayTimer=useRef<number|undefined>(undefined);
  const cardIcon=useRef<HTMLSpanElement>(null);
  const trigger=window.electronAPI?.mintBot?.desktopCompanion?.throwCard;
  async function toss(){
    if(!live||!relay||!trigger||!cardIcon.current||relayLock.current)return;
    const rect=cardIcon.current.getBoundingClientRect();
    const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
    relayLock.current=true;window.clearTimeout(relayTimer.current);
    setRelayStatus("pending");
    try{
      const status=await trigger({...relay,fileId:file.id},{x,y},window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      if(active.current)setRelayStatus(status);
    }catch{if(active.current)setRelayStatus("unavailable");}
    finally{
      relayLock.current=false;
      if(active.current)relayTimer.current=window.setTimeout(()=>setRelayStatus(undefined),5200);
    }
  }
  const [menu,setMenu]=useState<ContextMenuData | null>(null);
  const menuTrigger=useRef<HTMLButtonElement>(null);
  const menuOrigin=useRef<HTMLElement | null>(null);
  const [preview,setPreview]=useState<AssetPreview>();
  const [visible,setVisible]=useState(false);
  const [loading,setLoading]=useState(false);
  const [failure,setFailure]=useState("");
  const [saving,setSaving]=useState(false);
  const [saveError,setSaveError]=useState("");
  const busy=loading||saving;
  const request=useRef(0);
  const savePending=useRef(false);
  const dialog=useRef<HTMLElement>(null);
  const bodyTrigger=useRef<HTMLButtonElement>(null);
  const returnFocus=useRef<HTMLElement | null>(null);
  const active=useRef(true);
  const current=useRef<AssetPreview | undefined>(undefined);
  const name=file.path.split(/[/\\]/u).at(-1)||file.path;
  const actions=usePackageSlot("mibo.file.actions",{file:{id:file.id,name}});
  const format=assetFormat(name);
  const saveOnly=!format;
  const rasterImage = format?.[0] === "image" && format[1] !== "image/svg+xml";
  const generated=/^mibo-image-[a-f0-9-]{36}\.(png|jpg|webp|gif)$/i.test(name);
  const [inline,setInline]=useState<string>();
  const [unavailable,setUnavailable]=useState(false);
  const inlineNode=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!generated||!live||!inlineNode.current)return;
    let disposed=false, acquired:string|undefined;
    const api=window.electronAPI.mintBot;
    const releaseInline=()=>{if(acquired)void api.releaseDeliveryPreview(acquired).catch(()=>{});};
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(e=>e.isIntersecting))return;
      observer.disconnect();
      void api.previewDelivery(file.id).then(item=>{
        acquired=item.url;
        if(disposed){releaseInline();return;}
        if(item.kind==="image")setInline(item.url);
        else setUnavailable(true);
      }).catch(()=>{if(!disposed)setUnavailable(true);});
    },{rootMargin:"240px"});
    observer.observe(inlineNode.current);
    return ()=>{disposed=true;observer.disconnect();releaseInline();setInline(undefined);};
  },[generated,live,file.id]);
  function closeMenu(){setMenu(null); menuOrigin.current?.focus();}
  async function browse() {
    setLoading(true);
    try { await window.electronAPI.mintBot.browseDelivery(file.id); }
    catch (e) { if (active.current) {setVisible(true);setFailure(appText(e instanceof Error ? e.message : String(e)));} }
    finally {if (active.current) setLoading(false);}
  }
  function showMenu(x:number,y:number,origin:HTMLElement,anchor?:HTMLElement){
    if(!live||loading)return;
    menuOrigin.current=origin;
    setMenu({x,y,anchor,items:[...(!saveOnly?[{label:uiText("mintbot.delivery.preview"),onClick:()=>void open(origin)}]:[]),{label:uiText("mintbot.delivery.save"),onClick:()=>void save()},...(browserAssetMime(name) ? [{label:uiText("assets.internalBrowser"),onClick:()=>void browse()}]:[]),
      ...actions.map(a=>({id:a.key,label:a.title,icon:<PluginIcon name={a.icon} size={16}/>,onClick:a.click}))]});
  }
  const release = useCallback(() => {
    const old=current.current;current.current=undefined;
    if(old)void window.electronAPI.mintBot.releaseDeliveryPreview(old.url).catch(()=>{});
  }, []);
  const close = useCallback(() => {
    request.current++;release();setPreview(undefined);setVisible(false);setLoading(false);setFailure("");setSaveError("");
  }, [release]);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;window.clearTimeout(relayTimer.current);request.current++;release();};},[release]);
  useEffect(()=>{
    if(!visible)return;
    const panel=dialog.current;
    panel?.querySelector<HTMLButtonElement>('[data-preview-close]')?.focus();
    const key=(e:KeyboardEvent)=>{
      if(e.key==="Escape"){e.preventDefault();e.stopPropagation();close();return;}
      if(e.key!=="Tab")return;
      const controls=Array.from(panel?.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),[tabindex="0"],iframe')??[]);
      const first=controls[0],last=controls.at(-1);
      if(!first){e.preventDefault();panel?.focus();return;}
      if(e.shiftKey&&(document.activeElement===first||!panel?.contains(document.activeElement))){e.preventDefault();last?.focus();}
      else if(!e.shiftKey&&(document.activeElement===last||!panel?.contains(document.activeElement))){e.preventDefault();first.focus();}
    };
    const focus=(e:FocusEvent)=>{if(e.target instanceof Node&&!panel?.contains(e.target))panel?.querySelector<HTMLButtonElement>('[data-preview-close]')?.focus();};
    document.addEventListener("keydown",key,true);document.addEventListener("focusin",focus);
    return ()=>{document.removeEventListener("keydown",key,true);document.removeEventListener("focusin",focus);returnFocus.current?.focus();};
  },[visible,close]);
  async function open(origin?:HTMLElement){
    if(!visible)returnFocus.current=origin??bodyTrigger.current;
    const revision=++request.current;
    release();setPreview(undefined);setFailure("");setSaveError("");setVisible(true);
    if(saveOnly)return;
    setLoading(true);
    try{
      const item=await window.electronAPI.mintBot.previewDelivery(file.id);
      if(!active.current||revision!==request.current){await window.electronAPI.mintBot.releaseDeliveryPreview(item.url);return;}
      current.current=item;
      if (rasterImage && item.kind !== "image") {
        setFailure(uiText("ui.ChatBlocks.imagePreviewUnavailable"));
        release();
        return;
      }
      setPreview(item);
    }catch(e){if(active.current&&revision===request.current)setFailure(appText(String(e instanceof Error?e.message:e)));}
    finally{if(active.current&&revision===request.current)setLoading(false);}
  }
  async function save(){
    if(savePending.current)return;
    savePending.current=true;
    const revision=request.current;
    setSaveError("");setSaving(true);
    try{await window.electronAPI.mintBot.openDelivery(file.id);}
    catch(e){if(active.current&&revision===request.current)setSaveError(appText(String(e instanceof Error?e.message:e)));}
    finally{savePending.current=false;if(active.current)setSaving(false);}
  }
  const compact=!!format&&(format[1].startsWith("text/")||format[0]==="document"&&format[1]!=="application/pdf"&&!name.toLowerCase().endsWith(".docx"));
  const saveButton=<button type="button" className="mibo-delivery-preview-save" disabled={busy||!live} onClick={()=>void save()}>
    <Download size={14} strokeWidth={1.8} aria-hidden="true" />
    {uiText("mintbot.delivery.save")}
  </button>;
  const imageSource = !failure && preview?.kind === "image" ? preview.url : "";
  const imageView = useMemo(() => ({ src: imageSource, name }), [imageSource, name]);
  return <>
    {generated && live && !unavailable ?
      <button type="button" ref={inlineNode} aria-label={name} className="block max-w-full rounded-[var(--radius-lg)] overflow-hidden cursor-zoom-in"
        onClick={e=>void open(e.currentTarget)} onContextMenu={e=>{e.preventDefault();showMenu(e.clientX,e.clientY,e.currentTarget);}}>
        {inline ? <img className="block max-w-full max-h-[420px] object-contain" src={inline} alt={name} onError={()=>setUnavailable(true)}/> :
          <div className="w-[280px] max-w-full aspect-video bg-surface-alt" />}
      </button> :
    <div className="mibo-delivery-card" aria-busy={busy} onContextMenu={e=>{
      e.preventDefault();showMenu(e.clientX,e.clientY,menuTrigger.current!);
    }} onKeyDown={e=>{
      if(e.key==="ContextMenu"||(e.shiftKey&&e.key==="F10")){
        e.preventDefault();const origin=e.target as HTMLElement;const rect=origin.getBoundingClientRect();
        showMenu(rect.right,rect.bottom,origin,origin);
      }
    }}>
      <button type="button" ref={bodyTrigger} className="mibo-delivery-card-body" disabled={!live||loading} data-em-tooltip={name} aria-label={uiText(saveOnly?"mintbot.delivery.options":"mintbot.delivery.previewFile",{name})} onClick={e=>void ((format?.[0]==="page" || format?.[1]==="image/svg+xml") ? browse() : open(e.currentTarget))}>
        <span ref={cardIcon} className="mibo-delivery-card-icon" aria-hidden="true"><FileText size={22} strokeWidth={1.5} aria-hidden="true" /></span>
        <span className="mibo-delivery-card-info"><span className="mibo-delivery-card-name">{name}</span><span className="mibo-delivery-card-meta">{deliveryDescription(name,file.size)}{busy?" · "+uiText("mintbot.delivery.processing"):""}</span></span>
      </button>
      {live&&relay&&trigger&&<button type="button" className="mibo-throw-button" disabled={relayStatus==="pending"}
        data-em-tooltip={uiText("mintbot.throw.hint")} onClick={()=>void toss()}>
        <Redo2 size={14} strokeWidth={1.8} aria-hidden="true" />
        {uiText("mintbot.throw.go")}
      </button>}
      <button type="button" ref={menuTrigger} className="mibo-delivery-card-menu" disabled={!live||loading} aria-label={uiText("mintbot.delivery.options",{name})} aria-haspopup="menu" aria-expanded={!!menu} onClick={e=>{
        if(menu){closeMenu();return;} const rect=e.currentTarget.getBoundingClientRect();showMenu(rect.right,rect.bottom,e.currentTarget,e.currentTarget);
      }}><EllipsisVertical size={18} aria-hidden="true" /></button>
    </div>}
    {live&&relay&&relayStatus&&<div role="status" className={relayStatus==="pending"?"sr-only":"mibo-throw-status"}>{uiText("mintbot.throw."+relayStatus)}</div>}
    {saveError&&!visible&&<div className="mibo-delivery-save-error"><p role="alert">{saveError}</p><button className="settings-action" disabled={saving||!live} onClick={()=>void save()}>{uiText("environment.retry")}</button></div>}
    {menu&&createPortal(<ContextMenu keyboard borderless menu={menu} onClose={closeMenu}/>,document.body)}
    {visible && rasterImage && createPortal(
      <div ref={node => { dialog.current = node; }}>
        <ImageViewer
          view={imageView}
          onClose={close}
          onImageError={() => setFailure(uiText("ui.ChatBlocks.imagePreviewUnavailable"))}
          placeholder={failure
            ? <div className="text-center space-y-2 text-sm">
                <p role="alert">{failure}</p>
                <button type="button" className="settings-action" disabled={!live || loading} onClick={()=>void open()}>{uiText("environment.retry")}</button>
              </div>
            : <p role="status" className="text-sm text-text-secondary">{uiText("assets.loading")}</p>}
          actions={<>
            {saveError && <div className="rounded-[var(--radius-lg)] bg-surface-elevated/90 px-3 py-2 text-xs">
              <p role="alert" className="text-danger">{saveError}</p>
            </div>}
            <button type="button" aria-label={uiText("mintbot.delivery.save")} data-em-tooltip={uiText("mintbot.delivery.save")}
              className="shrink-0 w-9 h-9 rounded-full bg-surface-elevated/90 text-text-secondary hover:text-text-primary hover:bg-surface-hover shadow-lg transition-colors flex items-center justify-center"
              disabled={busy || !live} onClick={()=>void save()}>
              <Download size={15} aria-hidden="true" />
            </button>
          </>}
        />
      </div>, document.body)}
    {visible&&!rasterImage&&createPortal(<div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 p-6" onMouseDown={e=>{if(e.target===e.currentTarget)close();}}>
      <section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={name} className={`mibo-delivery-preview flex min-w-0 flex-col overflow-hidden rounded-[var(--radius-lg)] bg-surface text-text-primary shadow-xl ${saveOnly?"mibo-delivery-preview-save-only":compact?"mibo-delivery-preview-text":"h-[85vh] w-[min(900px,95vw)]"}`}>
        <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
          <span className="min-w-0 flex-1 truncate" data-em-tooltip={name}>{name}</span>
          {!saveOnly&&saveButton}
          <button data-preview-close className="mibo-delivery-card-menu" aria-label={uiText("mintbot.delivery.close")} onClick={close}><X size={16} strokeWidth={1.8} aria-hidden="true" /></button>
        </header>
        {saveError&&<div className="mibo-delivery-save-error" data-save-error><p role="alert">{saveError}</p><button className="settings-action" disabled={saving||!live} onClick={()=>void save()}>{uiText("environment.retry")}</button></div>}
        {saveOnly?<div className="mibo-delivery-save-only-body">
          <p>{uiText("mintbot.delivery.unsupported")}</p>
          <div className="mibo-delivery-save-only-footer"><span>{deliveryDescription(name,file.size)}</span>{saveButton}</div>
        </div>:<div className="em-asset-reader flex min-h-0 flex-1 flex-col overflow-auto p-4">
          {loading?<p role="status" className="mibo-delivery-text">{uiText("assets.loading")}</p>
          :failure?<div className="mibo-delivery-text"><p role="alert">{failure}</p><button className="settings-action" disabled={!live} onClick={()=>void open()}>{uiText("environment.retry")}</button></div>
          :!preview?null:preview.extractedText!==undefined?<pre className="whitespace-pre-wrap">{preview.extractedText}</pre>
          :preview.kind==="image"?<ZoomReadingSurface><img className="em-asset-image" src={preview.url} alt={name}/></ZoomReadingSurface>
          :preview.kind==="video"?<video src={preview.url} controls/>
          :preview.kind==="audio"?<audio src={preview.url} controls/>
          :preview.mime==="application/pdf"?<Suspense fallback={<p>{uiText("assets.loading")}</p>}><PdfReader url={preview.url} name={name}/></Suspense>
          :preview.kind==="page"?<iframe className="em-doc-frame" sandbox="" src={preview.url} title={name}/>
          :preview.mime.startsWith("text/")?<MiBoTextPreview preview={preview} onRetry={()=>void open()}/>:<DocumentView preview={preview}/>}
        </div>}
      </section>
    </div>,document.body)}
  </>;
}

export function deliveryDescription(name:string,size?:number){
  const extension=name.includes(".")?name.split(".").at(-1)?.toUpperCase():undefined;
  const type=extension&&extension.length<=10?uiText("mintbot.delivery.fileType",{extension}):uiText("mintbot.delivery.file");
  if(size===undefined)return type+" · "+uiText("mintbot.delivery.unknownSize");
  const bytes=size<1024?size+" B":size<1024*1024?Math.ceil(size/1024)+" KB":(size/1024/1024).toFixed(1)+" MB";
  return type+" · "+bytes;
}

// Receipt identity is authoritative; equal names alone do not establish equal files.
export function uniqueDeliveries<T extends {id:string}>(files:readonly T[]):T[]{
  const seen=new Set<string>();
  return files.filter(file=>{if(seen.has(file.id))return false;seen.add(file.id);return true;});
}

export function MiBoTextPreview({preview,onRetry}:{preview:AssetPreview;onRetry?:()=>void}){
  useUiLocale();
  const [result,setResult]=useState<{text?:string;error?:string}>({});
  useEffect(()=>{
    const abort=new AbortController();setResult({});
    void fetch(preview.url,{signal:abort.signal}).then(async response=>{
      if(!response.ok)throw new Error(uiText("mintbot.delivery.unavailable"));
      const text=await response.text();if(!abort.signal.aborted)setResult({text});
    }).catch(error=>{if(!abort.signal.aborted)setResult({error:String(error instanceof Error?error.message:error)});});
    return ()=>abort.abort();
  },[preview.url]);
  if(result.error)return <div className="mibo-delivery-text"><p role="alert">{result.error}</p>{onRetry&&<button className="settings-action" onClick={onRetry}>{uiText("environment.retry")}</button>}</div>;
  if(result.text===undefined)return <p role="status" className="mibo-delivery-text">{uiText("assets.loading")}</p>;
  return preview.mime==="text/markdown"?<div className="mibo-delivery-text msg-conclusion" dangerouslySetInnerHTML={{__html:renderMarkdownToHtml(result.text)}}/>:<pre className="mibo-delivery-text whitespace-pre-wrap">{result.text}</pre>;
}
