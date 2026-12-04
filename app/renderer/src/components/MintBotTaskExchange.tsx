import type { MintBotTaskRun, MintBotTaskSender } from "@shared/mintbot";
import { uiText } from "../lib/i18n";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";

type Report = NonNullable<MintBotTaskRun["reports"]>[number];
const dateFormat = new Intl.DateTimeFormat(undefined,{dateStyle:"short",timeStyle:"short"});

function Sender({from,to}: {from?:MintBotTaskSender; to?:MintBotTaskSender}) {
  if (!from) return null;
  const name = uiText("ui.MintBot.sender." + from);
  return <strong>{to ? uiText("ui.MintBot.messageRoute",{from:name,to:uiText("ui.MintBot.sender." + to)}) : name}</strong>;
}

function RecordedTime({at}: {at?:number}) {
  return at === undefined ? null : <time dateTime={new Date(at).toISOString()}>{dateFormat.format(at)}</time>;
}

export function MintBotTaskAssignment({run}: {run:MintBotTaskRun}) {
  return <>
    {run.assignment && <div className="mintbot-task-exchange-meta">
      <Sender from={run.assignment.sender} to="worker"/>
      <RecordedTime at={run.assignment.recordedAt}/>
    </div>}
    <p className="mintbot-instruction">{run.followUp ?? run.instruction}</p>
  </>;
}

export function MintBotTaskExchange({run,includeReport,answerTo,onAnswer}: {
  run:MintBotTaskRun;
  includeReport?:(report:Report)=>boolean;
  answerTo?:string;
  onAnswer?:(id:string)=>void;
}) {
  const worker = run.kind === "research" || run.kind === "work" ? "worker" : undefined;
  const records = [
    ...(run.inbox ?? []).map(item => ({kind:"intake" as const,item,key:"input/" + item.version})),
    ...(run.reports ?? []).map((item,index) => ({kind:"report" as const,item,key:"report/" + (item.id ?? index) + "/" + item.version}))
      .filter(row=>!includeReport || includeReport(row.item)),
  ].sort((a,b)=>(a.item.order ?? 0)-(b.item.order ?? 0));
  if (!records.length) return null;
  return <ol className="mintbot-task-exchange" aria-label={uiText("ui.MintBot.exchange")}>
    {records.map(record=>{
      if (record.kind === "intake") {
        const {item} = record;
        return <li key={record.key}>
          <div className="mintbot-task-exchange-meta">
            <Sender from={item.sender} to={worker}/>
            <span>{uiText(item.kind === "scope" ? "ui.MintBot.scopeVersion" : "ui.MintBot.intakeVersion",{n:item.version})}</span>
            <span>{uiText("ui.MintBot.receipt." + item.status)}</span>
            <RecordedTime at={item.includedAt ?? item.recordedAt}/>
          </div>
          <p className="mintbot-task-exchange-text">{item.text}</p>
        </li>;
      }
      const {item} = record;
      const decision = item.decision;
      return <li key={record.key}>
        <div className="mintbot-task-exchange-meta">
          <Sender from={item.sender} to={item.sender === "worker" ? "mibo" : undefined}/>
          <span>{uiText("ui.MintBot.report." + item.kind)}</span>
          <span>{item.version ? uiText("ui.MintBot.intakeVersion",{n:item.version}) : uiText("ui.MintBot.unknownBasis")}</span>
          {item.version > 0 && item.version < (run.requiredScopeVersion ?? 1) && <span>{uiText("ui.MintBot.previousScope")}</span>}
          {decision && <span>{uiText("ui.MintBot.decision." + decision.state)}</span>}
          <RecordedTime at={item.recordedAt}/>
        </div>
        {item.kind === "final" || item.kind === "incomplete"
          ? <div className={MARKDOWN_PROSE_CLASS} dangerouslySetInnerHTML={{__html:renderMarkdownToHtml(item.text)}}/>
          : <p className="mintbot-task-exchange-text">{item.text}</p>}
        {onAnswer && decision && (decision.state === "open" || decision.state === "answered") &&
          <button type="button" className="settings-action" aria-pressed={answerTo===decision.id} onClick={()=>onAnswer(decision.id)}>
            {uiText(answerTo===decision.id ? "ui.MintBot.clearQuote" : "ui.MintBot.answerQuestion")}
          </button>}
      </li>;
    })}
  </ol>;
}
