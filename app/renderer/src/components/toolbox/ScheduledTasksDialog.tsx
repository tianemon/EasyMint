import { Modal } from "../ui/Modal";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { ScheduleDateField, TimeZoneField } from "../settings/ScheduleFields";
import { SettingsSummary } from "../settings/SettingsSummary";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ScheduleTime, ScheduledSessionTarget, ScheduledTaskChange, ScheduledTaskEntry, ScheduledTaskInput, ScheduledTaskOptions } from "@shared/scheduled-tasks";
import { THINKING_LABEL_KEYS, THINKING_ORDER, resolveThinkingLevel, type ThinkingLevelValue } from "@shared/thinking-levels";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { Select } from "../Select";
import { Toggle } from "../ui/Toggle";

const copy = (key: string, values?: Record<string, string>) => uiText(`scheduledTasks.${key}`, values);
const systemZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const localDate = (time: number) => new Date(time).toLocaleDateString("sv-SE");
const modelKey = (model: { provider: string; id: string }) => JSON.stringify([model.provider, model.id]);
const emptyOptions: ScheduledTaskOptions = { projects: [], models: [] };
const actionClass = "settings-action rounded-[var(--radius-lg)] px-3 py-1.5 text-xs disabled:opacity-50";
const fieldClass = "em-input w-full px-3 py-2";
const zones = [...new Set([systemZone(), "Asia/Shanghai", "UTC", ...Intl.supportedValuesOf("timeZone")])];

function blank(projectId?: string): ScheduledTaskInput {
  const soon = new Date(Date.now() + 5 * 60_000);
  return {
    title: "", instructions: "", kind: "reminder", projectId, notification: "important",
    schedule: { repeat: "once", time: soon.toTimeString().slice(0, 5), date: localDate(soon.getTime()), timeZone: systemZone(), weekday: soon.getDay() },
  };
}

function dateTime(at: number, timeZone: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone }).format(at);
}

export function ScheduledTasksDialog({projectPath,onClose}:{projectPath:string;onClose:()=>void}): JSX.Element {
  useUiLocale();
  const api = window.electronAPI.scheduledTasks;
  const [list, setList] = useState<ScheduledTaskEntry[] | null>(null);
  const [options, setOptions] = useState(emptyOptions);
  const [draft, setDraft] = useState<{ input: ScheduledTaskInput; target?: ScheduledSessionTarget; previous?: { id: string; revision: number } }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const requests = useRef(0);
  const reload = useCallback(async () => {
    if (!api) return;
    const current = ++requests.current;
    try {
      const rows = await api.list();
      if (current === requests.current) setList(rows);
    } catch (error) {
      if (current === requests.current) setError(appText(error instanceof Error ? error.message : String(error)));
    }
  }, [api]);
  useEffect(() => {
    if (!api) return;
    let live = true;
    void reload();
    void api.options().then(result => { if (live) setOptions(result); }).catch(() => {});
    const off = api.onChanged(() => void reload());
    return () => { live = false; requests.current++; off(); };
  }, [api, reload]);

  const update = async (change: ScheduledTaskChange) => {
    if (!api || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.update(change);
      setDraft(undefined);
      await reload();
    } catch (error) { setError(appText(error instanceof Error ? error.message : String(error))); }
    finally { setBusy(false); }
  };
  const edit = ({ task }: ScheduledTaskEntry) => {
    const { id, revision, sessionTarget, nextAt: _nextAt, state: _state, ...input } = task;
    setError("");
    setDraft({ input, target: sessionTarget, previous: { id, revision } });
  };

  const close = () => { if (!busy) onClose(); };
  return <Modal overlayClassName="bg-black/40" onClose={close} overlayClose={draft ? false : "press-release"}>
    <section role="dialog" aria-modal="true" aria-labelledby="scheduled-tasks-heading"
      className="modal-card em-flat-fields flex flex-col text-sm rounded-[var(--radius-lg)] bg-[var(--modal-fill)]"
      style={{width:640,maxWidth:"calc(100% - 32px)",maxHeight:"calc(100% - 64px)"}}>
      <header className="flex items-center gap-3 px-5 pt-4 pb-2">
        <h2 className="flex-1 font-semibold text-text-primary" id="scheduled-tasks-heading">{copy(draft ? draft.previous ? "editPlan" : "newPlan" : "title")}</h2>
        {api && !draft && <button type="button" className="rounded-[var(--radius-lg)] btn-accent px-4 py-1.5 text-xs" disabled={busy} onClick={() => {
          setError("");
          setDraft({ input: blank(options.projects.find(project => project.path === projectPath)?.id) });
        }}>{copy("newPlan")}</button>}
        <DialogCloseButton disabled={busy} onClick={close} />
      </header>
      <div className="min-h-0 overflow-y-auto space-y-4 px-5 pb-5" key={draft ? "edit" : "list"}>
        <p className="text-xs text-text-secondary">{copy(api ? "localHelp" : "unavailable")}</p>
    {!api ? null : draft ? <ScheduleForm input={draft.input} target={draft.target} options={options} busy={busy} editing={!!draft.previous}
      change={input => setDraft({ ...draft, input })} cancel={() => { setError(""); setDraft(undefined); }}
      submit={input => void update(draft.previous ? { action: "edit", ...draft.previous, input } : { action: "create", input })} />
      : list?.length ? <div className="space-y-2">{list.map(entry => {
        const { task, runs } = entry;
        const running = runs.some(run => run.state === "running");
        const queued = runs.some(run => run.state === "queued");
        const inProgress = running || queued;
        const currentRun = runs.find(run => run.state === "running" || run.state === "queued");
        const target = task.newSession ? undefined : task.sessionTarget;
        const project = task.projectId && options.projects.find(project => project.id === task.projectId);
        const runState = running ? "running" : queued ? "queued" : undefined;
        return <article key={task.id} className="rounded-[var(--radius-lg)] em-inset p-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="break-words font-medium text-text-primary">{task.title}</h3>
              <p className="mt-1 text-xs text-text-secondary">{[
                copy(`planState.${task.state}`), runState && copy(`planState.${runState}`), copy(`kind.${task.kind}`), project && project.name,
                target && copy(`target.${target.kind}`),
                task.nextAt !== null && task.state === "active" && copy("nextRun", { time: `${dateTime(task.nextAt, task.schedule.timeZone)} (${task.schedule.timeZone})` }),
              ].filter(Boolean).join(" · ")}</p>
            </div>
            <div className="flex max-w-[55%] flex-wrap justify-end gap-1">
              {task.kind === "agent" && <button type="button" className={actionClass} disabled={busy || inProgress}
                onClick={() => void update({ action: "run", id: task.id, revision: task.revision })}>{copy(runs.length ? "runAgain" : "runNow")}</button>}
              <button type="button" className={actionClass} disabled={busy} onClick={() => edit(entry)}>{uiText("menu.edit")}</button>
              {task.state !== "ended" && <>
                <button type="button" className={actionClass} disabled={busy} onClick={() => void update({
                  action: task.state === "active" ? "pause" : "resume", id: task.id, revision: task.revision,
                })}>{copy(task.state === "active" ? "pause" : "resume")}</button>
                <button type="button" className={actionClass} disabled={busy}
                  onClick={() => void update({ action: "end", id: task.id, revision: task.revision })}>{copy("end")}</button>
              </>}
              {currentRun && <button type="button" className={actionClass} disabled={busy}
                onClick={() => void update({ action: "stop_run", runId: currentRun.id })}>{copy("stopRun")}</button>}
            </div>
          </div>
          {runs.length > 0 && <details className="mt-2 text-xs text-text-secondary">
            <SettingsSummary className="select-none">{copy("history")}</SettingsSummary>
            <ul className="mt-2 space-y-2">{runs.map(run => <li key={run.id} className="rounded-[var(--radius-md)] bg-[var(--surface-panel)] p-2">
              <p>{dateTime(run.scheduledAt, task.schedule.timeZone)} · {copy(task.kind === "reminder" && run.state === "completed" ? "reminderTriggered" : `runState.${run.state}`)}</p>
              {run.result && <p className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words text-text-primary">{run.result}</p>}
            </li>)}</ul>
          </details>}
        </article>;
      })}</div> : <p className="rounded-[var(--radius-lg)] em-inset px-4 py-6 text-center text-xs text-text-secondary">
        {copy(list ? "empty" : "loading")}
      </p>}
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </div>
    </section>
  </Modal>;
}

function Field({ text, htmlFor, children }: { text: string; htmlFor: string; children: ReactNode }) {
  return <div className="min-w-0 space-y-1"><label htmlFor={htmlFor} className="block text-xs text-text-secondary">{text}</label>{children}</div>;
}

function ScheduleForm({ input, target, options, busy, editing, change, cancel, submit }: {
  input: ScheduledTaskInput;
  target?: ScheduledSessionTarget;
  options: ScheduledTaskOptions;
  busy: boolean;
  editing: boolean;
  change: (input: ScheduledTaskInput) => void;
  cancel: () => void;
  submit: (input: ScheduledTaskInput) => void;
}) {
  const { schedule } = input;
  const setTime = (patch: Partial<ScheduleTime>) => change({ ...input, schedule: { ...schedule, ...patch } });
  const model = options.models.find(item => input.model && modelKey(input.model) === modelKey(item));
  const models = [{ value: "", label: copy("inherit") }, ...options.models.map(item => ({ value: modelKey(item), label: `${item.name} · ${item.providerName}` }))];
  if (input.model && !model) models.push({ value: modelKey(input.model), label: input.model.id });
  const levels = model?.thinking.length ? model.thinking : THINKING_ORDER;
  const thinking = input.thinking ? resolveThinkingLevel(input.thinking, [...levels]) : "";
  const select = { block: true, borderless: true, disabled: busy };
  const bound = target && !input.newSession;
  return <form onSubmit={event => {
    event.preventDefault();
    const timing = { ...schedule, timeZone: schedule.timeZone.trim(),
      date: schedule.repeat === "once" ? schedule.date : undefined,
      weekday: schedule.repeat === "weekly" ? schedule.weekday ?? 1 : undefined,
      intervalMinutes: schedule.repeat === "interval" ? schedule.intervalMinutes : undefined };
    submit(input.kind === "agent" ? { ...input, schedule: timing }
      : { kind: "reminder", title: input.title, instructions: input.instructions, schedule: timing });
  }} className="settings-schedule space-y-4">
    <div className="grid grid-cols-2 gap-3">
      <Field text={copy("name")} htmlFor="schedule-name"><input id="schedule-name" className={fieldClass} required
        value={input.title} onChange={event => change({ ...input, title: event.target.value })} disabled={busy} /></Field>
      <Field text={copy("type")} htmlFor="schedule-kind"><Select {...select} id="schedule-kind" value={input.kind}
        options={[{ value: "reminder", label: copy("kind.reminder") }, { value: "agent", label: copy("kind.agent") }]}
        onChange={kind => change({ ...input, kind: kind as ScheduledTaskInput["kind"] })} /></Field>
    </div>
    <Field text={copy(input.kind === "agent" ? "instructions" : "reminderText")} htmlFor="schedule-description">
      <textarea id="schedule-description" className={`${fieldClass} block min-h-20 resize-y`} required
        value={input.instructions} onChange={event => change({ ...input, instructions: event.target.value })} disabled={busy} />
    </Field>
    <div className="grid grid-cols-2 gap-3">
      <Field text={copy("repeat")} htmlFor="schedule-repeat"><Select {...select} id="schedule-repeat" value={schedule.repeat}
        options={["once", "daily", "weekly", "interval"].map(value => ({ value, label: copy(`repeatRule.${value}`) }))}
        onChange={repeat => setTime({ repeat: repeat as ScheduleTime["repeat"], date: schedule.date ?? localDate(Date.now()), intervalMinutes: schedule.intervalMinutes ?? 5 })} /></Field>
      {schedule.repeat === "once" && <Field text={copy("date")} htmlFor="schedule-date"><ScheduleDateField id="schedule-date" className={fieldClass} label={copy("date")} previous={copy("calendarPrevious")}
        next={copy("calendarNext")} invalid={copy("calendarInvalid")} value={schedule.date ?? ""} onChange={date => setTime({ date })} disabled={busy} /></Field>}
      {schedule.repeat === "weekly" && <Field text={copy("weekday")} htmlFor="schedule-weekday"><Select {...select} id="schedule-weekday"
        options={Array.from({ length: 7 }, (_, index) => ({ value: String(index), label: new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2024, 0, 7 + index)) }))}
        value={String(schedule.weekday ?? 1)} onChange={weekday => setTime({ weekday: Number(weekday) })} /></Field>}
      {schedule.repeat === "interval" ? <Field text={copy("intervalMinutes")} htmlFor="schedule-interval"><input id="schedule-interval" className={fieldClass} type="number" min={1} max={10_080} step={1} required
        value={schedule.intervalMinutes ?? ""} onChange={event => setTime({ intervalMinutes: event.target.value ? event.target.valueAsNumber : undefined })} disabled={busy} /></Field>
        : <Field text={copy("time")} htmlFor="schedule-time"><input id="schedule-time" className={fieldClass} type="text" inputMode="numeric" pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]"
          maxLength={5} placeholder="HH:mm" required
        value={schedule.time} onChange={event => setTime({ time: event.target.value })} disabled={busy} /></Field>}
      <Field text={copy("timeZone")} htmlFor="schedule-zone"><TimeZoneField id="schedule-zone" className={fieldClass} zones={zones}
        value={schedule.timeZone} onChange={timeZone => setTime({ timeZone })} disabled={busy} />
      </Field>
      {input.kind === "agent" && !bound && <Field text={copy("project")} htmlFor="schedule-project"><Select {...select} id="schedule-project"
        value={input.projectId ?? ""} onChange={projectId => change({ ...input, projectId: projectId || undefined })}
        options={[{ value: "", label: copy("isolatedWorkspace") }, ...options.projects.map(({ id, name }) => ({ value: id, label: name }))]} /></Field>}
    </div>
    {input.kind === "agent" && <details className="space-y-3 rounded-[var(--radius-lg)] em-inset px-4 py-3">
      <SettingsSummary className="select-none text-xs text-text-secondary">{copy("advanced")}</SettingsSummary>
      <div className="grid grid-cols-2 gap-3">
        <Field text={copy("notification")} htmlFor="schedule-notify"><Select {...select} id="schedule-notify" value={input.notification ?? "important"}
          onChange={notification => change({ ...input, notification: notification as ScheduledTaskInput["notification"] })}
          options={["important", "all", "none"].map(value => ({ value, label: copy(`notify.${value}`) }))} /></Field>
        <div className="flex items-center justify-between gap-3 self-end pb-2 text-xs text-text-secondary">
          <span>{copy("newSession")}</span><Toggle ariaLabel={copy("newSession")} checked={!!input.newSession} onChange={newSession => change({ ...input, newSession })} disabled={busy} />
        </div>
        {bound ? <p className="col-span-2 text-xs text-text-secondary">{copy("boundSettings", { name: copy(`target.${target.kind}`) })}</p> : <>
        <Field text={copy("model")} htmlFor="schedule-model"><Select {...select} id="schedule-model" options={models} value={input.model ? modelKey(input.model) : ""}
          onChange={value => {
            const model = options.models.find(model => modelKey(model) === value);
            change({ ...input, model: model ? { provider: model.provider, id: model.id } : undefined });
          }} /></Field>
        <Field text={copy("thinking")} htmlFor="schedule-thinking"><Select {...select} id="schedule-thinking" value={thinking}
          options={[{ value: "", label: copy("inherit") }, ...levels.map(value => ({ value, label: uiText(THINKING_LABEL_KEYS[value]) }))]}
          onChange={value => change({ ...input, thinking: value ? value as ThinkingLevelValue : undefined })} /></Field>
        </>}
      </div>
    </details>}
    <div className="flex justify-end gap-2">
      <button type="button" className={actionClass} onClick={cancel} disabled={busy}>{uiText("common.cancel")}</button>
      <button type="submit" disabled={busy || !input.title.trim() || !input.instructions.trim()} className="btn-accent rounded-[var(--radius-lg)] px-4 py-1.5 text-xs disabled:opacity-50">{copy(editing ? "save" : "create")}</button>
    </div>
  </form>;
}
