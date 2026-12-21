import { MessageBody } from "./UserMessageText";
import {plainMarkdownPreview} from "../lib/markdown-preview";
import type { WatchListRow } from "@shared/mintbot-watch";
import { MintBotFollowUps } from "./MintBotFollowUps";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { MintBotChatMessage, MintBotTopicDetails, MintBotTopicSummary, MintBotTopicView } from "@shared/mintbot";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { useComposerDraft } from "../lib/use-composer-draft";
import { ChatInputCard, ChatSendButton, ChatTextarea } from "./ChatInputCard";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { ComposerPopover } from "./ui/ComposerPopover";

type SendTopicReply = (topicId: string, text: string, clearDraft: () => boolean) => Promise<void>;

function TopicReply({topic,onSend,error}: {topic:MintBotTopicDetails;onSend:SendTopicReply;error?:string}) {
  const [text,setText,getText]=useComposerDraft("mibo-topic:"+topic.id);
  const [sending,setSending]=useState(false);
  const mounted=useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const label=uiText("ui.MintBot.topicReply",{title:plainMarkdownPreview(topic.title,true)});
  async function submit() {
    if (sending || !text.trim()) return;
    setSending(true);
    try {
      await onSend(topic.id, text.trim(), () => {
        if (!mounted.current || getText() !== text) return false;
        setText("");
        return true;
      });
    } finally {
      if (mounted.current) setSending(false);
    }
  }
  return <div className="mintbot-topic-composer">
    <div className="mintbot-quoted"><span aria-hidden="true">↪</span><span>{label}</span></div>
    {error && <p role="alert">{error}</p>}
    <ChatInputCard className="mintbot-card">
      <ChatTextarea rows={1} maxLength={24000} value={text} disabled={sending} aria-label={label}
        placeholder={uiText("ui.MintBot.topicPlaceholder")} onChange={event=>setText(event.target.value)}
        onKeyDown={event=>{
          if (event.key!=="Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode===229) return;
          event.preventDefault();void submit();
        }}/>
      <ChatSendButton disabled={sending || !text.trim()} onClick={()=>void submit()}/>
    </ChatInputCard>
  </div>;
}

export function MintBotTasks({anchor, initialTopicId,onClose,onSend,sendError,renderMessage}: {
  anchor: RefObject<HTMLButtonElement | null>;
  initialTopicId?:string;
  onClose:()=>void;
  onSend: SendTopicReply;
  sendError?: { topicId: string; message: string };
  renderMessage:(message:MintBotChatMessage)=>ReactNode;
}) {
  const locale=useUiLocale();
  const api=window.electronAPI.mintBot;
  const popup = useRef<HTMLDivElement>(null);
  const [topics,setTopics]=useState<MintBotTopicSummary[]>([]);
  const [watchRows, setWatchRows] = useState<WatchListRow[]>([]);
  const [selected,setSelected]=useState(initialTopicId);
  const [conversation,setConversation]=useState(!!initialTopicId);
  const [detail,setDetail]=useState<MintBotTopicView>();
  const [historyLimit,setHistoryLimit]=useState(80);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [retry,setRetry]=useState(0);
  const current=detail?.topic.id===selected ? detail : undefined;
  const statusText=(topic:MintBotTopicSummary)=>uiText(topic.executionStatus
    ? "ui.MintBot.executionStatus."+topic.executionStatus : "ui.MintBot.topicState."+topic.state);

  useEffect(()=>{
    let revision=0;
    async function refresh() {
      const id=++revision;
      try {
        if (selected) {
          const next=await api.topic(selected,conversation ? historyLimit : undefined);
          if (id===revision) setDetail(next);
        } else {
          const [next, watches] = await Promise.all([
            api.topics(), api.followUps?.().catch(() => []),
          ]);
          if (id===revision) { setTopics(next); setWatchRows(watches ?? []); }
        }
        if (id===revision) setError("");
      } catch (err) {
        if (id===revision) setError(appText(String(err)));
      } finally {
        if (id===revision) setLoading(false);
      }
    }
    const unsubscribe=api.onChange(()=>void refresh());
    const unsubscribeTasks=api.onTasksChanged?.(()=>void refresh());
    void refresh();
    return ()=>{revision++;unsubscribe();unsubscribeTasks?.();};
  },[api,selected,conversation,historyLimit,retry]);

  function select(id?:string,showConversation=false) {
    setSelected(id);setConversation(showConversation);setError("");setLoading(true);setHistoryLimit(80);
  }
  const date=new Intl.DateTimeFormat(locale,{dateStyle:"medium"});
  const time=new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeStyle:"short"});

  return <ComposerPopover id="mintbot-tasks" anchor={anchor} panel={popup} align="end" side="bottom"
    className="mintbot-panel mintbot-topics" aria-label={uiText("ui.MintBot.tasks")}
    onDismiss={reason => { onClose(); if (reason === "escape") anchor.current?.focus(); }}>
      <header>
        {selected && <button type="button" className="settings-action" onClick={()=>select(conversation ? selected : undefined)}>{uiText("ui.MintBot.back")}</button>}
        <h2>{current?.topic.title ?? uiText("ui.MintBot.tasks")}</h2>
        <DialogCloseButton onClick={() => { onClose(); anchor.current?.focus(); }} />
      </header>
      <div className="mintbot-panel-body selectable">
        {error && <div className="mintbot-topic-error"><p role="alert">{error}</p>
          <button type="button" className="settings-action" onClick={()=>setRetry(value=>value+1)}>{uiText("ui.MintBot.topicRetry")}</button>
        </div>}
        {!selected && !loading && !error && topics.length===0 && <p className="text-text-secondary">{uiText("ui.MintBot.noTopics")}</p>}
        {!selected && topics.map((topic,index)=>{
          const day=topic.updatedAt ? date.format(topic.updatedAt) : undefined;
          return <div key={topic.id}>
            {day && (index===0 || !topics[index-1]!.updatedAt || date.format(topics[index-1]!.updatedAt)!==day) && <h3 className="mintbot-topic-day">{day}</h3>}
            <button type="button" className="mintbot-task-row" onClick={()=>select(topic.id)}>
              <strong>{plainMarkdownPreview(topic.title,true)}</strong>
              <span>{topic.scheduleId ? topic.summary : <>{statusText(topic)}{topic.summary && <> · {topic.summary}</>}</>}</span>
            </button>
          </div>;
        })}
        {!selected && <MintBotFollowUps rows={watchRows} save={async change => {
          try {
            const row = await api.editFollowUp(change);
            setWatchRows(rows => rows.map(existing => existing.id === row.id && existing.version <= row.version ? row : existing));
            return row;
          } catch (reason) { setRetry(value => value + 1); throw reason; }
        }} />}
        {current && !conversation && <div className="mintbot-topic-detail">
          <div>
            {!current.topic.scheduleId && <span className="mintbot-topic-status">{statusText(current.topic)}</span>}
            {current.topic.summary && <MessageBody text={current.topic.summary}/>}
          </div>
          {current.topic.progress.length>0 && <section>
            <h3>{uiText("ui.MintBot.topicProgress")}</h3>
            <ol className="mintbot-topic-progress">{current.topic.progress.map(node=><li key={node.id}>
              <MessageBody text={node.text}/><time dateTime={new Date(node.timestamp).toISOString()}>{time.format(node.timestamp)}</time>
            </li>)}</ol>
          </section>}
          <button type="button" className="settings-action" onClick={()=>select(current.topic.id,true)}>{uiText("ui.MintBot.topicConversation")}</button>
        </div>}
        {current && conversation && <div className="mintbot-topic-thread" role="log" aria-label={uiText("ui.MintBot.topicConversation")}>
          {current.hasOlder && <button type="button" className="settings-action" onClick={()=>setHistoryLimit(value=>value+80)}>{uiText("ui.MintBot.older")}</button>}
          {current.messages.map(renderMessage)}
        </div>}
      </div>
      {current && conversation && <TopicReply key={current.topic.id} topic={current.topic} onSend={onSend}
        error={sendError?.topicId === current.topic.id ? sendError.message : undefined}/>}
  </ComposerPopover>;
}
