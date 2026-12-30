import { useEffect, useState } from "react";
import { Bell, CalendarClock, CalendarDays, Clock3, Pause, Play, Plus, RefreshCw, X } from "lucide-react";
import type { PaperRequest, ScheduleSummary, Timing } from "@shared/paper/model";
import { scheduleSummary } from "@shared/scheduled-tasks";
import { Btn, Dialog, localDay, Picker, uid, usePaper } from "./common";
import { LifeHeader } from "./Life";

type Plans = { enabled: boolean; generation: string; tasks: ScheduleSummary[] };
type Mutation = Extract<PaperRequest, {action:"schedule-reminder"|"schedule-state"}>;
const localList = async () => {
  if (!window.electronAPI?.scheduledTasks) throw Error();
  return (await window.electronAPI.scheduledTasks.list()).map(row=>scheduleSummary(row.task));
};
function nextTime(): Timing {
  const date = new Date(Date.now()+3600000);
  return {repeat:"once",date:localDay(date),time:date.toTimeString().slice(0,5),weekday:date.getDay(),
    timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone};
}

export function SchedulePage({listComputer=localList}: {listComputer?:()=>Promise<ScheduleSummary[]>}) {
  const {view,port,words:w,mobile}=usePaper();
  const l=w.life;
  const [plans,setPlans]=useState<Plans>();
  const [pc,setPc]=useState<ScheduleSummary[]>();
  const [error,fail]=useState("");
  const [reload,refresh]=useState(0);
  const [busy,pending]=useState(false);
  const [draft,setDraft]=useState<{text:string;timing:Timing;op:string;generation:string}>();
  const [ending,end]=useState<ScheduleSummary>();
  const [problem,show]=useState("");
  const [source,select]=useState<"mibo"|"pc">(mobile && !view.connected ? "pc" : "mibo");
  const locale=document.documentElement.lang || "zh-CN";
  const active=source==="mibo";
  const items=active ? plans?.tasks : pc;
  const disabled=busy || !plans?.enabled || !view.connected || !view.ready;
  useEffect(()=>{
    let live=true;
    if (source !== "pc") return;
    const load=()=>void listComputer().then(rows=>{if(live)setPc(rows)},()=>{if(live)setPc(undefined)});
    load();
    const off=mobile?undefined:window.electronAPI?.scheduledTasks?.onChanged(load);
    return ()=>{live=false;off?.()};
  },[listComputer,reload,mobile,source]);
  useEffect(()=>{
    let live=true;
    if (!view.ready || !view.connected) {setPlans(undefined);return;}
    void port.command<Plans>({type:"remote",query:{action:"schedule-list"}}).then(data=>{
      if(live) {setPlans(data);fail("")}
    },e=>{if(live){setPlans(undefined);fail(String(e))}});
    return ()=>{live=false};
  },[port,view.ready,view.connected,view.generation,view.refreshed,reload]);
  function close() { if(!busy){setDraft(undefined);end(undefined);show("")} }
  async function run(query: Mutation) {
    if (disabled) return;
    pending(true);show("");
    try {
      const result=await port.command<ScheduleSummary>({type:"remote",query});
      if(!result?.id) throw Error(w.missing);
      setDraft(undefined);end(undefined);refresh(n=>n+1);
    }catch(e){show(e instanceof Error?e.message:String(e))}
    finally{pending(false)}
  }
  function change(task: ScheduleSummary, change:"pause"|"resume"|"end") {
    if(plans) void run({action:"schedule-state",id:task.id,rev:task.revision,change,generation:plans.generation});
  }
  function submit(){
    if(!draft) return;
    const {time,date,repeat,weekday,timeZone}=draft.timing;
    if(!time || (repeat==="once" && (!date || !(Date.parse(date+"T"+time)>Date.now()))))return show(l.later);
    void run({...draft,action:"schedule-reminder",timing:{repeat,timeZone,time,...(repeat==="once"?{date}:repeat==="weekly"?{weekday}:{})}});
  }
  function edit(next:Partial<Timing>){
    if(draft)setDraft({...draft,timing:{...draft.timing,...next},op:uid()});
  }
  const weekdays = Array.from({length:7},(_,n):[string,string]=>[String(n),new Date(2024,0,7+n).toLocaleDateString(locale,{weekday:"long"})]);
  const status=active?(!view.connected?w.offline:error||(!plans?w.opening:!plans.enabled?l.scheduleDisabled:"")):pc?"":l.pcOffline;
  return <section className="pp-plans">
    <LifeHeader title={l.scheduleTitle}>
      <Btn quiet icon={RefreshCw} label={w.library.refresh} disabled={busy} onClick={()=>refresh(n=>n+1)}/>
      {active && <Btn primary icon={Plus} label={l.addReminder} disabled={disabled}
        onClick={()=>{show("");setDraft({op:uid(),text:"",timing:nextTime(),generation:plans!.generation})}}>
        <span className="pp-desktop-label">{l.addReminder}</span>
      </Btn>}
    </LifeHeader>
    <div className="life-tabs">
      <button type="button" aria-pressed={active} onClick={()=>select("mibo")}>MiBo</button>
      <button type="button" aria-pressed={!active} onClick={()=>{select("pc");show("")}}>{l.pcPlans}</button>
    </div>
    {status && <p role="status">{status}</p>}
    {!draft && !ending && problem && <p role="alert">{problem}</p>}
    {!status && !items?.length && <div className="pp-empty"><CalendarClock size={32}/>{l.noSchedule}</div>}
    <div className="pp-scroll">
      {items?.map(task=>{
        const {schedule:s}=task;
        const when=s.repeat==="once"?s.date:s.repeat==="weekly"?weekdays[s.weekday??0]?.[1]:s.repeat==="daily"?w.daily:s.intervalMinutes+" min";
        const Icon=task.kind==="reminder"?Bell:CalendarClock;
        return <article className="pp-row" key={task.id}>
          <Icon size={18}/>
          <div className="pp-grow"><strong>{task.title}</strong>
            <small>{when} {s.repeat!=="interval" && s.time} · {s.timeZone}
              {task.state!=="active" && " · "+(task.state==="paused"?w.paused:w.ended)}</small>
          </div>
          {active && task.state!=="ended" && <>
            <Btn quiet disabled={disabled} icon={task.state==="active"?Pause:Play} label={task.state==="active"?w.pause:w.resume}
              onClick={()=>change(task,task.state==="active"?"pause":"resume")}/>
            <Btn quiet disabled={disabled} icon={X} label={w.end} onClick={()=>{show("");end(task)}}/>
          </>}
        </article>;
      })}
    </div>
    {draft && <Dialog title={l.addReminder} close={close}><div className="pp-stack">
      <textarea autoFocus aria-label={l.remindText} placeholder={l.remindText} value={draft.text} disabled={busy}
        onChange={e=>setDraft({...draft,text:e.target.value,op:uid()})}/>
      <div className="pp-reminder-fields">
        <div className="pp-row"><span className="pp-grow">{w.repeat}</span><Picker label={w.repeat} value={draft.timing.repeat} items={[["once",w.once],["daily",w.daily],["weekly",w.weekly]]} onPick={v=>edit({repeat:v as Timing["repeat"]})}/></div>
        {draft.timing.repeat==="once" && <div className="pp-row"><span className="pp-grow">{w.date}</span><label className="pp-picker"><input type="date" aria-label={w.date} min={localDay()} value={draft.timing.date} onChange={e=>edit({date:e.target.value})}/><CalendarDays size={16}/></label></div>}
        {draft.timing.repeat==="weekly" && <div className="pp-row"><span className="pp-grow">{w.date}</span><Picker label={w.date} value={String(draft.timing.weekday)} items={weekdays} onPick={v=>edit({weekday:Number(v)})}/></div>}
        <div className="pp-row"><span className="pp-grow">{w.time}</span><label className="pp-picker"><input type="time" aria-label={w.time} value={draft.timing.time} onChange={e=>edit({time:e.target.value})}/><Clock3 size={16}/></label></div>
      </div>
      <small>{l.scheduleHelp} {draft.timing.timeZone}</small>
      {problem && <p role="alert">{problem}</p>}
      <Btn primary label={w.create} disabled={disabled||!draft.text.trim()} onClick={submit}/>
    </div></Dialog>}
    {ending && <Dialog title={l.confirmEnd} close={close}><div className="pp-stack">
      <p>{ending.title}</p>{problem && <p role="alert">{problem}</p>}
      <Btn label={w.end} primary disabled={disabled} onClick={()=>change(ending,"end")}/>
    </div></Dialog>}
  </section>;
}
