import {useEffect,useState} from "react";
import {imageMemoryKeyInput} from "@shared/native-ai";
import {memoryPassages} from "@shared/memory-passages";
import {Checkbox} from "../ui/Checkbox";
import {uiText} from "../../lib/i18n";

type Note={key:string;text:string};

export function ImageMemoryPicker({scope,keys,onChange,disabled}:{
  scope:string;keys:string[];onChange:(keys:string[])=>void;disabled:boolean;
}){
  const [open,setOpen]=useState(false);
  const [notes,setNotes]=useState<Note[]>([]);
  const [loaded,setLoaded]=useState(false);
  const [search,setSearch]=useState("");
  const [unavailable,setUnavailable]=useState(false);
  useEffect(()=>{
    if(!open)return;
    let current=true;
    async function load(){
      const api=window.electronAPI.memory;
      if(!(await api.state()).settings.enabled)throw new Error("memory disabled");
      const data=await api.readDocument("global");
      const choices=[...new Set(memoryPassages(data.content).map(row=>row.text).filter(text=>text.length<=240))];
      const list:Note[]=[];
      for(let i=0;i<choices.length&&current;i+=64){
        list.push(...await Promise.all(choices.slice(i,i+64).map(async text=>{
          const bytes=new TextEncoder().encode(imageMemoryKeyInput(scope,text));
          const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
          return {key:Array.from(digest,n=>n.toString(16).padStart(2,"0")).join(""),text};
        })));
      }
      if(current){setNotes(list);setLoaded(true);}
    }
    void load().catch(()=>{if(current)setUnavailable(true);});
    return ()=>{current=false;};
  },[open,scope]);
  const filtered=notes.filter(note=>note.text.toLowerCase().includes(search.trim().toLowerCase()));
  const selected=keys.filter(key=>notes.some(note=>note.key===key));
  return <div className="space-y-2 text-xs text-text-secondary">
    <button type="button" className="settings-action settings-action--compact" aria-expanded={open} disabled={disabled}
      onClick={()=>{setOpen(!open);setLoaded(false);setNotes([]);setSearch("");setUnavailable(false);}}>
      {uiText("pi.imageMemory")} · {keys.length}
    </button>
    {open&&<>
      <p className="leading-relaxed">{uiText("pi.imageMemoryHint")}</p>
      {unavailable?<p>{uiText("pi.imageMemoryUnavailable")}</p>:!loaded?<p>{uiText("ui.AgentTemplateSettings.loading")}</p>:<>
        <input className="em-input px-3 py-2" aria-label={uiText("pi.imageMemorySearch")} placeholder={uiText("pi.imageMemorySearch")}
          value={search} onChange={event=>setSearch(event.target.value)}/>
        <div className="max-h-44 overflow-y-auto space-y-1">
          {!filtered.length&&<p>{uiText("pi.imageMemoryEmpty")}</p>}
          {filtered.slice(0,80).map(note=>{
            const active=keys.includes(note.key);
            return <label className="flex gap-2 items-start px-1 py-1.5 text-sm text-text-primary" key={note.key}>
              <Checkbox ariaLabel={note.text} className="mt-1" checked={active} disabled={disabled||!active&&selected.length>=12}
                onChange={()=>onChange(active?selected.filter(k=>k!==note.key):[...selected,note.key])}/>
              <span className="min-w-0 break-words whitespace-pre-wrap">{note.text}</span>
            </label>;
          })}
          {filtered.length>80&&<p>{uiText("pi.imageMemoryMore")}</p>}
        </div>
        {selected.length<keys.length&&<p>{uiText("pi.imageMemoryStale")}</p>}
      </>}
      {keys.length>0&&<button type="button" className="settings-action settings-action--compact" disabled={disabled}
        onClick={()=>onChange([])}>{uiText("pi.imageMemoryClear")}</button>}
    </>}
  </div>;
}
