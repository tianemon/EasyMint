import { useEffect, useState } from "react";
import type { MintBotTaskRun, MintBotTaskSummary } from "@shared/mintbot";
import { appText, uiText } from "../lib/i18n";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { MintBotTaskConversation } from "./MintBotTaskConversation";
import { Modal } from "./ui/Modal";

export function MintBotTasks({ onClose }: { onClose: () => void }) {
  const api = window.electronAPI.mintBot;
  const [tasks, setTasks] = useState<MintBotTaskSummary[]>([]);
  const [selected, setSelected] = useState<string>();
  const [runs, setRuns] = useState<MintBotTaskRun[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [conversation,setConversation]=useState<string>();
  const current = runs[0]?.id === selected ? runs[0] : undefined;

  useEffect(() => {
    let revision = 0;
    async function refresh() {
      const request = ++revision;
      try {
        const [list, versions] = await Promise.all([api.listTasks(), selected ? api.taskRuns(selected) : []]);
        if (revision !== request) return;
        setTasks(list);
        setRuns(versions);
        setLoading(false);
      } catch (error) {
        if (revision === request) { setError(appText(String(error))); setLoading(false); }
      }
    }
    const off = api.onTasksChanged(() => void refresh());
    void refresh();
    return () => { revision++; off(); };
  }, [api, selected, refreshCount]);

  async function stopTask() {
    if (!current || working) return;
    setWorking(true);
    setError("");
    try {
      await api.stopResearch(current.id,current.runId);
    } catch (e) {
      setError(appText(String(e)));
    } finally {
      setWorking(false);
    }
  }

  return <Modal onClose={onClose} overlayClassName="bg-black/40">
    <section className="mintbot-panel" role="dialog" aria-label={uiText("ui.MintBot.tasks")}>
      <header>
        {selected && <button type="button" className="settings-action" onClick={() => {
          if(conversation)setConversation(undefined); else setSelected(undefined); setError("");
        }}>{uiText("ui.MintBot.back")}</button>}
        <h2>{current?.title ?? uiText("ui.MintBot.tasks")}</h2>
        <button type="button" className="settings-action" disabled={working} onClick={async () => {
          setWorking(true);
          try { await api.refreshTasks(); setRefreshCount(value => value + 1); }
          catch (error) { setError(appText(String(error))); }
          finally { setWorking(false); }
        }}>{uiText("ui.MintBot.refreshRecords")}</button>
        <DialogCloseButton onClick={onClose} />
      </header>
      <div className="mintbot-panel-body selectable">
        {error && <p role="alert">{error}</p>}
        {!selected && !tasks.length && !loading && <p>{uiText("ui.MintBot.noTasks")}</p>}
        {!selected && tasks.map(task => <button className="mintbot-task-row" type="button" key={task.id}
          onClick={() => { setSelected(task.id); setRuns([]); }}>
          <strong>{task.title}</strong>
          <span>{uiText("ui.MintBot." + task.kind)} · {uiText("ui.MintBot.state." + task.state)}</span>
          <small>{task.instruction}</small>
        </button>)}
        {current && <>
          {(current.kind === "session" || current.kind === "work") && <p>{current.projectName ?? current.projectId} / {current.title}</p>}
          <p>{uiText("ui.MintBot." + current.kind)} · {uiText("ui.MintBot.state." + current.state)}</p>
          {current.condition && <p>{uiText("ui.MintBot.dependencies")} · {current.condition.sources.join(" / ")} · {uiText("ui.MintBot.evidence." + (current.condition.evidenceRequired ?? "reports"))} · {uiText(current.condition.notify ? "ui.MintBot.announce" : "ui.MintBot.archiveResult")}</p>}
          {conversation && runs.some(r=>r.runId===conversation) && <MintBotTaskConversation key={conversation}
            run={runs.find(r=>r.runId===conversation)!} latest={current.runId===conversation} onContinued={setConversation}/>}
          {!conversation && runs.map((run, index) => <details key={run.runId} open={index === 0 || undefined}>
            <summary>{uiText("ui.MintBot.version", { n: run.revision })} · {uiText("ui.MintBot.state." + run.state)}</summary>
            <p className="mintbot-instruction">{run.followUp ?? run.instruction}</p>
            {run.kind!=="parent" && <button className="settings-action" onClick={()=>setConversation(run.runId)}>{uiText("ui.MintBot.enterTaskChat")}</button>}
            {run.inbox?.map(item => <p key={item.version}>{uiText("ui.MintBot.receipt." + item.status)} · {item.text}</p>)}
            {run.reports?.filter(report => report.version !== run.scopeVersion || report.text !== run.result || (report.kind !== "final" && report.kind !== "incomplete")).map((report, index) =>
              <p key={index}>{uiText("ui.MintBot.report." + report.kind)} · {report.version ? uiText("ui.MintBot.scopeVersion", { n: report.version }) : uiText("ui.MintBot.unknownBasis")} · {report.text}{report.decision && <> · {uiText("ui.MintBot.decision." + report.decision.state)}</>}</p>)}
            {run.mainReview && <p>{uiText("ui.MintBot.review." + run.mainReview.outcome)}
              {run.mainReview.text && run.mainReview.text !== run.result && run.mainReview.text !== run.error && <> · {appText(run.mainReview.text)}</>}
            </p>}
            {run.error && <p>{appText(run.error)}</p>}
            {run.result && <div className={MARKDOWN_PROSE_CLASS} dangerouslySetInnerHTML={{ __html: renderMarkdownToHtml(run.result) }} />}
          </details>)}
          {((current.kind === "session" && current.state === "queued") || (current.kind === "parent" && ["waiting","running"].includes(current.state))) && <button className="settings-action" disabled={working}
            onClick={() => void stopTask()}>{uiText("ui.MintBot.cancelQueued")}</button>}
          {((current.kind === "research" || current.kind === "work") && ["queued","recorded","running"].includes(current.state) || current.canGuide) &&
            <button className="settings-action" disabled={working} onClick={()=>void stopTask()}>{uiText("ui.MintBot.stopTask")}</button>}
        </>}
      </div>
    </section>
  </Modal>;
}
