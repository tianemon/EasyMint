import { useState } from "react";
import { AlarmClock, ArrowUpRight, CalendarClock, CalendarDays, Clock3, Pause, Pencil, Play, Send, X } from "lucide-react";
import type { Job, NoteAction, Timing } from "@shared/paper/model";
import { Btn, Dialog, Pending, Picker, localDay, useJobs, usePaper } from "../../../renderer/src/components/paper/common";

const later = () => new Date(Date.now() + 3600000);
function defaults(): Timing {
  const date = later();
  return {
    repeat: "once",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    time: date.toTimeString().slice(0, 5),
    date: localDay(date),
  };
}

export function NoteActions({ id, initial, close }: { id: string; initial: string; close: () => void }) {
  const { port, words: w, onChat, view, showError } = usePaper();
  const { jobs, pending, submit, refresh } = useJobs(id);
  const [content, setContent] = useState(initial);
  const [kind, setKind] = useState<NoteAction["kind"]>("message");
  const [timing, setTiming] = useState(defaults);
  const [saving, setSaving] = useState(false);
  const [reschedule, setReschedule] = useState<Job>();
  const [submitted, setSubmitted] = useState<string>();
  const result = jobs.find((job) => job.id === submitted);
  const [problem, setProblem] = useState("");
  function timingValue(): Timing {
    const { repeat, time, timeZone, date, weekday } = timing;
    return {
      repeat,
      time,
      timeZone,
      ...(repeat === "once"
        ? { date: date ?? localDay() }
        : repeat === "weekly"
          ? { weekday: weekday ?? new Date().getDay() }
          : {}),
    };
  }
  async function changePlan(job: Job, change: "pause" | "resume" | "end" | "reschedule") {
    if (!job.plan) return;
    await port.command({
      type: "remote",
      query: {
        action: "plan",
        id: job.id,
        rev: job.plan.revision,
        change,
        ...(change === "reschedule" ? { timing: timingValue() } : {}),
      },
    });
    refresh();
  }
  async function send() {
    if (!content.trim() || saving) return;
    setProblem("");
    setSaving(true);
    try {
      if (reschedule) {
        await changePlan(reschedule, "reschedule");
        setReschedule(undefined);
      } else {
        const requestId = await submit({
          kind,
          text: content.trim(),
          ...(kind === "message" ? {} : { timing: timingValue() }),
        });
        setSubmitted(requestId);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }
  const actions = [
    ["message", Send, w.message],
    ["reminder", AlarmClock, w.reminder],
    ["agent", CalendarClock, w.agentJob],
  ] as const;
  const weekdays = Array.from(
    { length: 7 },
    (_, i) =>
      [String(i), new Date(2026, 0, 4 + i).toLocaleDateString(undefined, { weekday: "short" })] as [string, string],
  );
  return (
    <Dialog title={w.act} close={close}>
      <div className="pp-stack">
        {!submitted && (
          <>
            {!reschedule && (
              <div className="pp-row pp-wrap">
                {actions.map(([key, Icon, label]) => (
                  <Btn key={key} small icon={Icon} label={label} active={kind === key} onClick={() => setKind(key)}>
                    {label}
                  </Btn>
                ))}
              </div>
            )}
            <textarea
              value={content}
              rows={5}
              placeholder={w.writeRequest}
              aria-label={w.actionText}
              readOnly={!!reschedule}
              onChange={(event) => setContent(event.target.value)}
            />
            <small>{w.actionTip}</small>
            {kind !== "message" && (
              <>
                <div className="pp-row pp-wrap">
                  <Picker
                    value={timing.repeat}
                    label={w.repeat}
                    items={[
                      ["once", w.once],
                      ["daily", w.daily],
                      ["weekly", w.weekly],
                    ]}
                    onPick={(repeat) => setTiming({ ...timing, repeat: repeat as Timing["repeat"] })}
                  />
                  {timing.repeat === "once" && (
                    <label className="pp-picker">
                      <input
                        aria-label={w.date}
                        type="date"
                        value={timing.date ?? localDay()}
                        onChange={(e) => setTiming({ ...timing, date: e.target.value })}
                      />
                      <CalendarDays size={16} aria-hidden="true" />
                    </label>
                  )}
                  {timing.repeat === "weekly" && (
                    <Picker
                      label={w.date}
                      value={String(timing.weekday ?? new Date().getDay())}
                      items={weekdays}
                      onPick={(weekday) => setTiming({ ...timing, weekday: Number(weekday) })}
                    />
                  )}
                  <label className="pp-picker">
                    <input
                      type="time"
                      aria-label={w.time}
                      value={timing.time}
                      onChange={(e) => setTiming({ ...timing, time: e.target.value })}
                    />
                    <Clock3 size={16} aria-hidden="true" />
                  </label>
                </div>
                <small>{timing.timeZone}</small>
              </>
            )}
            <Btn
              label={reschedule ? w.reschedule : w.submit}
              primary
              disabled={!content.trim() || saving || !view.generation || !!(reschedule && !view.connected)}
              onClick={() => void send()}
            />
          </>
        )}
        {problem && <div role="alert">{problem}</div>}
        <Pending requests={pending} />
        {submitted && !result && !!view.error && <div role="alert">{view.error}</div>}
        {result?.status === "sent" && (
          <div className="pp-row">
            <span>{kind === "message" ? w.sent : w.scheduled}</span>
            <Btn label={w.openChat} icon={ArrowUpRight} onClick={()=>onChat()}>
              {w.openChat}
            </Btn>
          </div>
        )}
        {result?.status === "failed" && <div role="alert">{result.error}</div>}
        {submitted && !pending.some((req) => req.id === submitted) && result?.status !== "sent" && (
          <Btn label={w.edit} onClick={() => setSubmitted(undefined)} />
        )}
        {jobs.some((j) => j.plan) && <strong>{w.plans}</strong>}
        {jobs.map(
          (job) =>
            job.plan && (
              <div className="pp-stack pp-inset" key={job.id}>
                <div className="pp-clamp">{job.plan.text}</div>
                <div className="pp-row">
                  <small className="pp-grow">
                    {job.plan.state === "ended"
                      ? w.ended
                      : job.plan.state === "paused"
                        ? w.paused
                        : job.plan.nextAt
                          ? new Date(job.plan.nextAt).toLocaleString()
                          : w.scheduled}
                  </small>
                  {job.plan.state !== "ended" && (
                    <>
                      <Btn
                        icon={Pencil}
                        small
                        label={w.reschedule}
                        onClick={() => {
                          setReschedule(job);
                          setTiming(job.plan!.timing);
                          setContent(job.plan!.text);
                          setSubmitted(undefined);
                          setKind(job.kind === "agent" ? "agent" : "reminder");
                        }}
                      />
                      <Btn
                        icon={job.plan.state === "active" ? Pause : Play}
                        small
                        label={job.plan.state === "active" ? w.pause : w.resume}
                        onClick={() =>
                          void changePlan(job, job.plan!.state === "active" ? "pause" : "resume").catch(showError)
                        }
                      />
                      <Btn
                        icon={X}
                        label={w.end}
                        small
                        onClick={() => void changePlan(job, "end").catch(showError)}
                      />
                    </>
                  )}
                </div>
              </div>
            ),
        )}
      </div>
    </Dialog>
  );
}
