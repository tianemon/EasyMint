import {plainMarkdownPreview} from "../lib/markdown-preview";
import {useCallback,useEffect,useId,useRef,useState} from "react";
import type {MintBotApi,MintBotMessage,MintBotTaskSummary} from "@shared/mintbot";
import {appText,uiText} from "../lib/i18n";
import {ToolIcon} from "./ChatBlocks";
import {SubagentChatLog} from "./SubagentTranscript";
import {DialogCloseButton} from "./ui/DialogCloseButton";
import {ComposerPopover} from "./ui/ComposerPopover";

const taskKey=(t:MintBotTaskSummary)=>JSON.stringify([t.id,t.runId]);
const runningAgent=(t:MintBotTaskSummary)=>!t.paused&&t.state==="running"&&(t.kind==="work"||t.kind==="research");
function agentColor(t:MintBotTaskSummary){
  let hash=2166136261;
  for(const char of t.agentId||t.id)hash=Math.imul(hash^char.charCodeAt(0),16777619);
  return `hsl(${(hash>>>0)%360} 58% 52%)`;
}
const issue=(e:unknown)=>appText(e instanceof Error?e.message:String(e));

/** Task receipts and the per-run transcript come from the currently connected MiBo, never the local project agent store. */
export function MiBoAgentButton({api,connected,open,toggle,close}:{
  api:MintBotApi;connected:boolean;open:boolean;toggle:()=>void;close:()=>void;
}){
  const [rows,setRows]=useState<MintBotTaskSummary[]>(),[error,setError]=useState("");
  const [selected,setSelected]=useState<string>();
  const [retry,setRetry]=useState(0);
  const anchor=useRef<HTMLButtonElement>(null), panel=useRef<HTMLDivElement>(null), panelId=useId();
  const dismiss=useCallback((reason:"escape"|"outside")=>{close();if(reason==="escape")anchor.current?.focus();},[close]);
  const retryRead=()=>setRetry(i=>i+1);
  useEffect(()=>{
    if(!connected)return;
    let live=true,revision=0;
    async function load(){
      const version=++revision;
      try{
        if(!api.listTasks)throw new Error(uiText("mibo.agents.unavailable"));
        const list=await api.listTasks();
        if(!Array.isArray(list))throw new Error(uiText("mibo.agents.unavailable"));
        if(!live||version!==revision)return;
        const active=list.filter(runningAgent);
        setRows(active);
        setSelected(key=>key&&active.some(row=>taskKey(row)===key)?key:undefined);
        setError("");
      }catch(err){if(live&&version===revision){setError(issue(err));setRows(undefined);}}
    }
    const off=api.onTasksChanged?.(()=>void load());void load();
    return ()=>{live=false;off?.();};
  },[api,connected,retry]);
  const count=rows?.length;
  const chosen=rows?.find(row=>taskKey(row)===selected);
  return <>
    <button type="button" ref={anchor} className="sb-menu-btn mibo-agent-trigger" data-em-tooltip={uiText("mibo.agents.title")} aria-label={uiText("mibo.agents.title")}
      aria-haspopup="dialog" aria-expanded={open&&connected} aria-controls={open&&connected?panelId:undefined} disabled={!connected} onClick={toggle}>
      <ToolIcon name="subAgent"/>{connected&&!!count&&<span className="mibo-agent-count">{count}</span>}
    </button>
    {open&&connected&&<ComposerPopover anchor={anchor} panel={panel} id={panelId} side="bottom" align="end"
      className="mintbot-panel mibo-agent-panel" aria-label={uiText("mibo.agents.title")} onDismiss={dismiss}>
        <header><h2>{uiText("mibo.agents.title")}</h2>{chosen&&<div className="mibo-agent-meta">
          <span data-em-tooltip={chosen.executedModel?chosen.executedModel.provider+"/"+chosen.executedModel.id:undefined}>{uiText("mibo.agents.model")}：{chosen.executedModel?.name||chosen.executedModel?.id||uiText("mibo.agents.unrecorded")}</span>
          <span>{uiText("ui.ChatInput.thinkingLevel")}：{chosen.executedThinking??uiText("mibo.agents.unrecorded")}</span>
        </div>}<DialogCloseButton onClick={()=>dismiss("escape")}/></header>
        {error?<div className="mibo-agent-placeholder" role="alert">{error}<button onClick={retryRead}>{uiText("ui.ChatPanel.retry")}</button></div>
          :!rows?<div className="mibo-agent-placeholder">{uiText("ui.EditorPanel.loading")}</div>
          :!rows.length?<div className="mibo-agent-placeholder">{uiText("mibo.agents.empty")}</div>
          :<div className="mibo-agent-body">
            <nav aria-label={uiText("mibo.agents.title")}>{rows.map(row=><button key={taskKey(row)} type="button" aria-pressed={taskKey(row)===selected}
              onClick={()=>setSelected(taskKey(row))}>
              <i aria-hidden="true" style={{background:agentColor(row)}}/>
              <span><strong>{row.title||row.instruction||uiText("ui.SubagentDrawer.untitled")}</strong>
                <small>{uiText("ui.MintBot.state."+row.state)}</small></span>
            </button>)}</nav>
            {chosen?<AgentLog key={taskKey(chosen)} task={chosen} api={api}/>:<div className="mibo-agent-placeholder">{uiText("mibo.agents.select")}</div>}
          </div>}
    </ComposerPopover>}
  </>;
}

function AgentLog({task,api}:{task:MintBotTaskSummary;api:MintBotApi}){
  const [messages,setMessages]=useState<MintBotMessage[]>(),[error,setError]=useState(""),[retry,setRetry]=useState(0);
  const tail=useRef(true),scroller=useRef<HTMLDivElement>(null);
  const {id,runId,revision}=task;
  useEffect(()=>{
    let live=true,pending=false;
    async function read(){
      if(pending)return;pending=true;
      try{
        if(!api.taskConversation)throw new Error(uiText("mibo.agents.unavailable"));
        const log=await api.taskConversation(id,runId);
        if(!Array.isArray(log))throw new Error(uiText("mibo.agents.unavailable"));
        if(live){setMessages(log);setError("");}
      }catch(e){if(live){setMessages(undefined);setError(issue(e));}}
      finally{pending=false;}
    }
    void read();const timer=setInterval(()=>void read(),3000);
    return ()=>{live=false;clearInterval(timer);};
  },[api,id,runId,revision,retry]);
  useEffect(()=>{const el=scroller.current;if(el&&tail.current)el.scrollTop=el.scrollHeight;},[messages]);
  const onScroll=useCallback(()=>{const el=scroller.current;if(el)tail.current=el.scrollHeight-el.scrollTop-el.clientHeight<48;},[]);
  return <article className="mibo-agent-detail">
    <h3>{plainMarkdownPreview(task.title||task.instruction,true)||uiText("ui.SubagentDrawer.untitled")}</h3>{task.title&&task.instruction&&task.instruction!==task.title&&<p>{plainMarkdownPreview(task.instruction)}</p>}
    <div ref={scroller} className="subagent-output" onScroll={onScroll}>
      {error?<div role="alert">{error} <button onClick={()=>setRetry(v=>v+1)}>{uiText("ui.ChatPanel.retry")}</button></div>:
        !messages?uiText("ui.EditorPanel.loading"):messages.length?<SubagentChatLog messages={messages}/>:uiText("ui.SubagentProcessView.noMessages")}
    </div>
  </article>;
}
