import { Check, ListTodo, SquarePen, X } from "lucide-react";
import { tasks } from "@shared/paper/model";
import type { PaperClient } from "@shared/paper/client";
import type {MintBotApi} from "@shared/mintbot";
import { appText } from "../lib/i18n";
import { uiText, useUiLocale } from "../lib/i18n";
/**
 * 待办按钮 — 输入卡片「待办」（用户想法/计划清单 .easymint/todos.json 的面板入口）。
 * 自包含：按钮 + 弹出面板（列表/勾选完成/删除/展开详情/添加）。
 */
import { memo, useCallback, useEffect, useMemo, useId, useRef, useState } from "react";
import { ComposerPopover } from "./ui/ComposerPopover";
import { useMiBoHostUpdate } from "./settings/MiBoHostUpdate";

interface UserTodo {
  id: number|string;
  revision?:number;
  title: string;
  note?: string;
  source?: {page:string; item:string; title:string; open:()=>void};
  status: "open" | "done";
  createdAt: number;
  doneAt: number | null;
}

type Store = {
  list():Promise<{todos:UserTodo[];migrated?:boolean;migratedCount?:number}>;
  subscribe(fn:()=>void):()=>void;
  add(title:string):Promise<unknown>; update(item:UserTodo,title:string):Promise<unknown>;
  toggle(item:UserTodo):Promise<unknown>; remove(item:UserTodo):Promise<unknown>;
};
function checked<T extends {ok:boolean;error?:string}>(r:T):T{
  if(!r.ok)throw new Error(r.error||uiText("ui.TodoButton.saveFailed"));return r;
}
export const TodoButton = memo(function TodoButton({ projectPath, active = true }: { projectPath: string; active?: boolean }): JSX.Element {
  const store=useMemo<Store>(()=>{
    const api=window.electronAPI.todos;
    return {
      list:async()=>checked(await api.list(projectPath)).data!,
      subscribe:fn=>api.onChanged(event=>{if(event.projectPath===projectPath)fn();}),
      add:async text=>checked(await api.add(projectPath,text)),
      update:async(item,text)=>checked(await api.update(projectPath,Number(item.id),text)),
      toggle:async item=>checked(await api.toggle(projectPath,Number(item.id))),
      remove:async item=>checked(await api.remove(projectPath,Number(item.id))),
    };
  },[projectPath]);
  return <TodoPanel key={projectPath} store={store} active={active}/>;
});

export function MiBoTodoButton({api,active,scope,availability,onOpenHostSettings,papers,onOpenNote}:{papers?:PaperClient;onOpenNote?:(id:string,item:string)=>void;api:MintBotApi;active:boolean;scope?:string;availability:"offline"|"loading"|"unsupported"|"client"|"ready";onOpenHostSettings?:()=>void}){
  const offer=useMiBoHostUpdate(active&&availability==="unsupported");
  const canUpdate=availability==="unsupported"&&!!scope&&offer?.instanceId===scope&&!!offer.available&&offer.actionable;
  const offline=availability==="offline" && !!papers;
  const store=useMemo<Store>(()=>({
    list:async()=>{
      const rows=offline?[]:await api.listTodos();
      const todos:UserTodo[]=rows.map(row=>({id:row.id,title:row.text,status:row.completed?"done":"open",createdAt:row.createdAt,doneAt:null,revision:row.revision}));
      for(const page of papers?.view().items??[]){
        if(page.doc.kind!=="note" || page.doc.trashed)continue;
        for(const item of tasks(page.doc.body))todos.push({
          id:page.id+"/"+item.id,title:item.text,status:item.checked?"done":"open",createdAt:page.modified,doneAt:null,
          source:{page:page.id,item:item.id,title:page.doc.title||uiText("mibo.paper.notes"),open:()=>onOpenNote?.(page.id,item.id)},
        });
      }
      return {todos};
    },
    subscribe:fn=>{
      const off=api.onChange(fn),offPapers=papers?.subscribe(fn);
      return ()=>{off();offPapers?.();};
    },
    add:text=>api.mutateTodo({action:"create",text},scope),
    update:(row,text)=>api.mutateTodo({action:"update",id:String(row.id),revision:row.revision!,text},scope),
    toggle:row=>row.source && papers ? papers.toggle(row.source.page,row.source.item,row.status!=="done")
      :api.mutateTodo({action:"update",id:String(row.id),revision:row.revision!,completed:row.status!=="done"},scope),
    remove:row=>api.mutateTodo({action:"remove",id:String(row.id),revision:row.revision!},scope)
  }),[api,scope,papers,onOpenNote,offline]);
  return <TodoPanel key={scope} store={store} active={active} placement="toolbar"
    title={uiText("mibo.todos.title")}
    readOnlyList={offline} unavailableReason={availability==="ready"||offline?undefined:uiText(`mibo.todos.${availability}`)}
    unavailableAction={canUpdate?onOpenHostSettings:undefined}/>;
}
const TodoPanel = memo(function TodoPanel({store,active,title=uiText("ui.ChatBlocks.userToDos"),placement="composer",unavailableReason,unavailableAction,readOnlyList}:{readOnlyList?:boolean;store:Store;active:boolean;title?:string;placement?:"composer"|"toolbar";unavailableReason?:string;unavailableAction?:()=>void}):JSX.Element {
  useUiLocale();
  const canUse=active&&!unavailableReason;
  const [expanded,setOpen]=useState(false),open=active&&expanded;
  useEffect(()=>{if(!active)setOpen(false);},[active]);
  const [todos,setTodos]=useState<UserTodo[]|null>(null),[migratedNote,setMigratedNote]=useState<string|null>(null);
  const [expandedId,setExpandedId]=useState<UserTodo["id"]|null>(null),[draft,setDraft]=useState("");
  const [editing,setEditing]=useState<{item:UserTodo;title:string}|null>(null);
  const [saving,setSaving]=useState(false),editPending=useRef(false),[err,setErr]=useState<string|null>(null);
  const [readErr,setReadErr]=useState<string|null>(null);
  const trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null),panelId=useId();
  const live=useRef(false),seq=useRef(0),mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const load=useCallback(async()=>{
    const n=++seq.current;
    try{const data=await store.list();if(!live.current||n!==seq.current)return;
      setReadErr(null);setTodos(data.todos);if(data.migrated&&data.migratedCount!==undefined)setMigratedNote(uiText("ui.TodoButton.importedToDosFromTheLegacyDocument",{v0:data.migratedCount}));
    }catch(error){if(live.current&&n===seq.current){setTodos(null);setReadErr(error instanceof Error?error.message:String(error));}}
  },[store]);
  useEffect(()=>{
    if(!canUse)return;live.current=true;void load();const off=store.subscribe(()=>void load());
    return ()=>{live.current=false;++seq.current;off();};
  },[canUse,load,store]);
  useEffect(()=>{if(open){if(canUse)void load();if(trigger.current?.matches(":focus-visible"))panel.current?.querySelector<HTMLElement>("button,input")?.focus();}},[open,canUse,load]);
  async function change(write:()=>Promise<unknown>,after?:()=>void){
    if(!canUse||!live.current||editPending.current)return;
    editPending.current=true;setSaving(true);
    try{await write();if(mounted.current){after?.();setErr(null);}}
    catch(error){if(mounted.current)setErr(error instanceof Error?error.message:String(error));}
    finally{if(live.current)await load();editPending.current=false;if(mounted.current)setSaving(false);}
  }
  function add(){const text=draft.trim();if(text)void change(()=>store.add(text),()=>setDraft(""));}
  function saveEdit(){if(editing?.title.trim())void change(()=>store.update(editing.item,editing.title.trim()),()=>setEditing(null));}
  const openCount = canUse ? (todos?.filter((t) => t.status === "open").length ?? 0) : 0;

  return (
    <div className="relative shrink-0">
      <button
        ref={trigger}
        type="button"
        className={placement==="toolbar"?"sb-menu-btn relative":"inp-icon-btn relative"}
        disabled={!active}
        aria-label={title}
        data-em-tooltip={title}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {/* 用户待办图标(lucide list-todo):方框勾选清单 */}
        <ListTodo size={18} strokeWidth={1.8} aria-hidden="true" />
        {openCount > 0 && (
          <span className="absolute top-0 -right-[3px] min-w-[11px] h-[11px] px-0.5 rounded-full bg-accent text-text-inverse text-[8px] font-semibold leading-[11px] text-center pointer-events-none">
            {openCount}
          </span>
        )}
      </button>

      {open && (
        <ComposerPopover anchor={trigger} panel={panel} id={panelId} aria-label={title}
          side={placement==="toolbar"?"bottom":"auto"} align={placement==="toolbar"?"end":"start"}
          onDismiss={reason => { setOpen(false); if (reason === "escape") trigger.current?.focus(); }}
          className="em-flat-fields flex w-[360px] flex-col">
          {/* 头部 */}
          <div className="flex shrink-0 items-center justify-between px-3 pt-2.5 pb-2">
            <span className="text-xs font-medium text-text-primary">{title}</span>
            <span className="text-[length:var(--text-3xs)] text-text-muted">{unavailableReason ? null : todos === null ? "…" : uiText("ui.TodoButton.remainingItems", { v0: todos.filter((t) => t.status === "open").length, v1: todos.length })}</span>
          </div>

          {unavailableReason ? (
            <div className="flex items-start justify-between gap-2 px-3 pb-3 text-xs">
              <span className="text-text-muted" role="status">{unavailableReason}</span>
              {unavailableAction&&<button type="button" className="shrink-0 text-accent" onClick={()=>{setOpen(false);unavailableAction();}}>{uiText("mibo.todos.viewHostUpdate")}</button>}
            </div>
          ) : <>
          {migratedNote && (
            <div className="px-3 py-1.5 text-[length:var(--text-3xs)] text-info bg-info-soft border-b border-border">{migratedNote}</div>
          )}
          {readErr&&<div role="alert" className="px-3 py-1.5 text-xs text-danger">{appText(readErr)} <button type="button" className="text-accent" onClick={()=>void load()}>{uiText("ui.ChatPanel.retry")}</button></div>}
          {err && <div role="alert" className="px-3 py-1.5 text-[length:var(--text-3xs)] text-danger">{appText(err)}</div>}

          <div className="max-h-64 min-h-0 overflow-y-auto px-1.5">
            {todos !== null && todos.length === 0 && (
              <div className="px-3 py-3 text-xs text-text-muted text-center">{uiText("ui.TodoButton.noToDosAddAnIdeaOr")}</div>
            )}
            {(todos ?? []).map((t) => (
              <div key={t.id} className="group">
                <div className="flex items-start gap-2 rounded-[var(--radius-md)] px-1.5 py-1.5 hover:bg-surface-hover focus-within:bg-surface-hover transition-colors">
                  <button
                    type="button"
                    role="checkbox" aria-checked={t.status === "done"} aria-label={t.title}
                    className={`mt-0.5 size-4 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                      t.status === "done"
                        ? "bg-accent-subtle text-accent"
                        : "bg-[var(--field-idle)] text-transparent hover:bg-accent-subtle hover:text-accent"
                    }`}
                    
                    disabled={saving}
                    onClick={() => change(()=>store.toggle(t))}
                  >
                    <Check size={9} strokeWidth={3.5} aria-hidden="true" />
                  </button>
                  {editing?.item.id === t.id ? (
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <input autoFocus aria-label={uiText("menu.edit")}
                        className="em-input w-full px-2 py-1 text-xs" value={editing.title} disabled={saving}
                        onChange={event => setEditing({ ...editing, title: event.target.value })}
                        onKeyDown={event => {
                          if (event.nativeEvent.isComposing) return;
                          if (event.key === "Enter") { event.preventDefault(); void saveEdit(); }
                          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (!saving) setEditing(null); }
                        }} />
                      <div className="flex gap-2 text-xs">
                        <button type="button" className="text-accent disabled:opacity-40" disabled={saving || !editing.title.trim()} onClick={() => void saveEdit()}>{uiText("ui.TodoButton.save")}</button>
                        <button type="button" className="text-text-secondary" disabled={saving} onClick={() => setEditing(null)}>{uiText("common.cancel")}</button>
                      </div>
                    </div>
                  ) : (
                    <button type="button"
                      className={`flex-1 min-w-0 text-left text-xs leading-relaxed break-words ${t.status === "done" ? "text-text-muted line-through" : "text-text-primary"}`}
                      onClick={() => {if(t.source){setOpen(false);t.source.open();}else setExpandedId(value => value === t.id ? null : t.id);}}>
                      {t.title}
                      {t.source && <span className="block text-text-muted text-xs">{t.source.title}</span>}
                    </button>
                  )}
                  {!t.source && <><button type="button" aria-label={uiText("menu.edit")} data-em-tooltip={uiText("menu.edit")}
                    disabled={saving} className="text-text-muted hover:text-text-primary shrink-0 mt-0.5 disabled:opacity-40"
                    onClick={() => { setEditing({ item:t, title:t.title }); setErr(null); }}>
                    {/* User supplied Lucide square-pen, scaled to match the row controls. */}
                    <SquarePen size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={uiText("ui.AgentTemplateSettings.delete")}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-text-muted hover:text-danger transition-opacity shrink-0 mt-0.5"
                   
                    disabled={saving}
                    onClick={() => { void change(()=>store.remove(t),()=>{if(editing?.item.id===t.id)setEditing(null);}); }}
                  >
                    <X size={11} aria-hidden="true" />
                  </button></>}
                </div>
                {expandedId === t.id && t.note && (
                  <div className="px-3 pb-2 pl-[26px] text-[length:var(--text-3xs)] text-text-secondary whitespace-pre-wrap max-h-40 overflow-y-auto">{t.note}</div>
                )}
              </div>
            ))}
          </div>

          {/* 添加 */}
          {!readOnlyList && <div className="flex shrink-0 items-center gap-1.5 px-3 py-2.5">
            <input
              disabled={saving||todos===null} value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (!e.nativeEvent.isComposing && e.key === "Enter") add(); }}
              placeholder={uiText("ui.TodoButton.addAToDoEnterToConfirm")}
              className="em-input flex-1 min-w-0 h-8 px-2.5 text-xs"
            />
            <button type="button" onClick={add} disabled={saving||todos===null||!draft.trim()} className="btn-accent h-8 px-3 rounded-[var(--radius-lg)] text-xs disabled:opacity-40 disabled:cursor-not-allowed shrink-0">{uiText("ui.TodoButton.add")}</button>
          </div>}
          </>}
        </ComposerPopover>
      )}
    </div>
  );
});
