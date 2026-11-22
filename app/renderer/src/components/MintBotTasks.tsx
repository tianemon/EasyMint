import { useEffect, useState } from "react";
import type { MintBotTaskRun, MintBotTaskSummary } from "@shared/mintbot";
import { appText, uiText } from "../lib/i18n";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";
import { DialogCloseButton } from "./ui/DialogCloseButton";
import { Modal } from "./ui/Modal";

export function MintBotTasks({ onClose }: { onClose: () => void }) {
  const api = window.electronAPI.mintBot;
  const [tasks, setTasks] = useState<MintBotTaskSummary[]>([]);
  const [selected, setSelected] = useState<string>();
  const [runs, setRuns] = useState<MintBotTaskRun[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [edit, setEdit] = useState<{ runId: string; text: string; followUp?: boolean }>();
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
  }, [api, selected]);

  async function change(stop: boolean) {
    if (!current || working) return;
    setWorking(true);
    setError("");
    try {
      if (stop) await api.stopResearch(current.id, current.runId);
      else if (edit) await api.reviseResearch(current.id, edit.runId, edit.text.trim(), edit.followUp);
      setEdit(undefined);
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
          setSelected(undefined); setEdit(undefined); setError("");
        }}>{uiText("ui.MintBot.back")}</button>}
        <h2>{current?.title ?? uiText("ui.MintBot.tasks")}</h2>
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
          {current.kind === "session" && <p>{current.projectName ?? current.projectId} / {current.title}</p>}
          <p>{uiText("ui.MintBot." + current.kind)} · {uiText("ui.MintBot.state." + current.state)}</p>
          {runs.map((run, index) => <details key={run.runId} open={index === 0 || undefined}>
            <summary>{uiText("ui.MintBot.version", { n: run.revision })} · {uiText("ui.MintBot.state." + run.state)}</summary>
            <p className="mintbot-instruction">{run.followUp ?? run.instruction}</p>
            {run.error && <p>{appText(run.error)}</p>}
            {run.result && <div className={MARKDOWN_PROSE_CLASS} dangerouslySetInnerHTML={{ __html: renderMarkdownToHtml(run.result) }} />}
          </details>)}
          {current.kind === "session" && current.state === "queued" && <button className="settings-action" disabled={working}
            onClick={() => void change(true)}>{uiText("ui.MintBot.cancelQueued")}</button>}
          {current.kind === "research" && <div className="mintbot-task-actions">
            {["queued", "recorded", "running"].includes(current.state) && <button className="settings-action" disabled={working}
              onClick={() => void change(true)}>{uiText("ui.MintBot.stopTask")}</button>}
            {!edit && current.state === "result" && <button className="settings-action" disabled={working}
              onClick={() => setEdit({ runId: current.runId, text: "", followUp: true })}>{uiText("ui.MintBot.followUp")}</button>}
            {!edit && <button className="settings-action" disabled={working} onClick={() => setEdit({
              runId: current.runId, text: current.instruction,
            })}>{uiText("ui.MintBot.revise")}</button>}
            {edit && <form onSubmit={e => { e.preventDefault(); void change(false); }}>
              <textarea autoFocus className="input" rows={4} maxLength={12000} value={edit.text}
                aria-label={uiText("ui.MintBot.newInstruction")} onChange={e => setEdit({ ...edit, text: e.target.value })} />
              <button className="settings-action btn-accent" disabled={working || !edit.text.trim()}>{uiText(edit.followUp ? "ui.MintBot.send" : "ui.MintBot.runVersion")}</button>
            </form>}
          </div>}
        </>}
      </div>
    </section>
  </Modal>;
}
