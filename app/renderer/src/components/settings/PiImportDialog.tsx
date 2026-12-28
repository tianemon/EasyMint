import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Check, ChevronDown, FolderOpen, LoaderCircle, Search, X } from "lucide-react";
import {
  piGroups,
  type PiChoices,
  type PiEntry,
  type PiGroup,
  type PiImportSummary,
  type PiProgress,
} from "@shared/pi-config-import";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { Checkbox } from "../ui/Checkbox";
import { Modal } from "../ui/Modal";
import { useSettingsStore } from "../../stores/settings-store";
import "./pi-import.css";

const label = (key: string, values?: Record<string, unknown>) => uiText("piTransfer." + key, values);
type Props = { source?: string; close: (summary?: PiImportSummary) => void };
export function PiImportDialog({ source, close }: Props) {
  useUiLocale();
  const [plan, setPlan] = useState<PiImportSummary>();
  const [choices, setChoices] = useState<PiChoices>({});
  const [page, setPage] = useState<"pick" | "review" | "done">("pick");
  const [group, setGroup] = useState<PiGroup>();
  const [progress, setProgress] = useState<PiProgress>();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [limit, setLimit] = useState(60);
  const active = useRef<string | undefined>(undefined);
  const api = window.electronAPI.settings;
  const scan = async (next: PiChoices, step: typeof page) => {
    if (active.current) return;
    const requestId = crypto.randomUUID();
    active.current = requestId;
    setError("");
    setProgress({ requestId, phase: "scan", processed: 0, total: 0 });
    const off = api.onPiImportProgress?.((v) => {
      if (active.current === v.requestId) setProgress(v);
    });
    try {
      const apply = step === "done";
      const response = await api.piImport({
        ...next,
        sourceDir: plan?.sourceDir ?? source,
        requestId,
        ...(apply ? { apply: true, revision: plan?.revision } : {}),
      });
      if (active.current !== requestId) return;
      setPlan(response);
      setChoices(next);
      setPage(step);
      setLimit(60);
      if (step !== "pick") {
        setQuery("");
        setSince("");
        setUntil("");
      }
      if (apply) {
        try {
          await useSettingsStore.getState().loadFromElectron();
        } catch {
          setError(label("refresh"));
        }
      }
    } catch (e) {
      if (active.current === requestId) {
        setError(appText((e as Error).message));
        setPage("pick");
      }
    } finally {
      if (typeof off === "function") off();
      if (active.current === requestId) {
        active.current = undefined;
        setProgress(undefined);
      }
    }
  };
  const cancel = () => {
    if (active.current) api.cancelPiImport?.(active.current);
    active.current = undefined;
  };
  useEffect(() => {
    void scan({}, "pick");
    return cancel;
  }, []);
  const leave = () => {
    if (progress?.phase === "commit") return;
    if (progress && page === "review") {
      api.cancelPiImport(active.current!);
      return;
    }
    cancel();
    close(page === "done" ? plan : undefined);
  };
  const entries = plan?.entries ?? [];
  const groups = piGroups.filter((g) => entries.some((e) => e.group === g));
  const current = group && groups.includes(group) ? group : groups[0];
  const choose = (e: PiEntry) => choices.decisions?.[e.key] ?? e.action;
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return entries.filter(
      (e) =>
        e.group === current &&
        (!term || [e.label, e.target, e.date].join(" ").toLowerCase().includes(term)) &&
        (current !== "session" ||
          ((!since || (e.date ?? "").slice(0, 10) >= since) && (!until || (e.date ?? "").slice(0, 10) <= until))),
    );
  }, [entries, current, query, since, until]);
  const filtered = !!query.trim() || (current === "session" && !!(since || until));
  const onlyMatches = () => {
    const decisions = { ...choices.decisions };
    const picked = new Set(visible.map((e) => e.key));
    for (const e of entries)
      if (e.group === current && e.status === "new" && e.options.length > 1)
        decisions[e.key] = picked.has(e.key) ? "import" : "skip";
    setChoices({ ...choices, decisions });
  };
  const selected = entries.filter((e) => e.action !== "skip");
  const affected = visible.filter((e) => e.options.length > 1 && e.status === "new");
  const checked = affected.filter((e) => choose(e) !== "skip").length;
  const toggle = (rows: PiEntry[], on: boolean) => {
    const decisions = { ...choices.decisions };
    for (const e of rows) decisions[e.key] = on ? (e.options.find((a) => a !== "skip") ?? "skip") : "skip";
    setChoices({ ...choices, decisions });
  };
  const folder = async (e?: PiEntry) => {
    const picked = await window.electronAPI.dialog.openDirectory();
    if (!picked) return;
    const next = e
      ? {
          ...choices,
          paths: { ...choices.paths, [e.key]: picked },
          decisions: { ...choices.decisions, [e.key]: "import" as const },
        }
      : { ...choices, sessionDir: picked };
    await scan(next, "pick");
  };
  const changeGroup = (g: PiGroup) => {
    setGroup(g);
    setQuery("");
    setLimit(60);
  };
  const count = (g: PiGroup) => entries.filter((e) => e.group === g && choose(e) !== "skip").length;
  const locked = page !== "pick";
  const notes = [
    ...(plan?.warnings ?? []),
    ...(plan?.skippedSettings?.length ? [label("skipped", { fields: plan.skippedSettings.join(", ") })] : []),
  ];
  if (plan?.oauth) notes.push(uiText("ui.PiImport.copiedOauthAccountsHaveSeparateTokensAnd"));
  if (plan?.mcpOAuth) notes.push(uiText("ui.PiImport.mcpLoginCredentialsAreNotCopiedAuthorize"));
  return (
    <Modal tier="modal" onClose={leave} overlayClose={false}>
      <section className="pi-transfer" role="dialog" aria-modal="true" aria-labelledby="pi-heading">
        <header>
          <div>
            <h2 id="pi-heading">{label(page)}</h2>
            <p dir="auto" title={plan?.sourceDir}>
              {plan?.sourceDir ?? source ?? label("local")}
            </p>
          </div>
          <button aria-label={label("close")} disabled={progress?.phase === "commit"} onClick={leave}>
            <X size={17} />
          </button>
        </header>
        {error && (
          <div role="alert" className="pi-note">
            <AlertTriangle size={15} />
            {error}
          </div>
        )}
        {progress ? (
          <div className="pi-wait" role="status">
            <LoaderCircle className="animate-spin" size={22} />
            {label(progress.phase)}
            {progress.total > 0 && (
              <>
                <progress value={progress.processed} max={progress.total} />
                <span>
                  {progress.processed} / {progress.total}
                </span>
              </>
            )}
          </div>
        ) : (
          <>
            {page === "pick" && (
              <div className="pi-actions">
                <span>{label("copyHint")}</span>
                <button title={choices.sessionDir} onClick={() => void folder()}>
                  <FolderOpen size={15} />
                  {label("sessionsDir")}
                </button>
              </div>
            )}
            {locked && (
              <div className="pi-note">
                {page === "done" ? <Check size={16} /> : <AlertTriangle size={16} />}
                <div>
                  {page === "done" ? label("verified", { n: plan?.verified ?? 0 }) : label("reviewHint")}
                  {page === "done" && plan?.activeModel && (
                    <div>
                      {label("active")} {plan.activeModel}
                    </div>
                  )}
                  {page === "done" && plan?.backup && (
                    <div>
                      {label("backup")} {plan.backup}
                    </div>
                  )}
                </div>
              </div>
            )}
            {!!notes.length && (
              <details className="pi-notes" open={locked || !entries.length}>
                <summary>
                  <ChevronDown size={14} />
                  {label("attention", { n: notes.length })}
                </summary>
                {notes.map((n, i) => (
                  <div key={i}>{appText(n)}</div>
                ))}
              </details>
            )}
            {!entries.length ? (
              <div className="pi-wait">{label("empty")}</div>
            ) : (
              <div className="pi-body">
                <nav aria-label={label("categories")}>
                  {groups.map((g) => (
                    <button key={g} aria-pressed={g === current} onClick={() => changeGroup(g)}>
                      {g === current && <Check size={13} />} {label(g)}
                      <small>
                        {count(g)} / {entries.filter((e) => e.group === g).length}
                      </small>
                    </button>
                  ))}
                </nav>
                <div className="pi-choices">
                  <div className="pi-filter">
                    <Search size={15} />
                    <input
                      aria-label={label("filter")}
                      placeholder={label("filter")}
                      value={query}
                      onChange={(e) => {
                        setQuery(e.target.value);
                        setLimit(60);
                      }}
                    />
                    {!locked && !!affected.length && (
                      <Checkbox
                        ariaLabel={label("all")}
                        checked={!checked ? false : checked === affected.length ? true : null}
                        onChange={(v) => toggle(affected, v)}
                      />
                    )}
                  </div>
                  {current === "session" && (
                    <div className="pi-range">
                      <input
                        type="date"
                        aria-label={label("since")}
                        value={since}
                        onChange={(e) => setSince(e.target.value)}
                      />
                      <input
                        type="date"
                        aria-label={label("until")}
                        value={until}
                        onChange={(e) => setUntil(e.target.value)}
                      />
                    </div>
                  )}
                  {!locked && filtered && !!affected.length && (
                    <button className="pi-only" onClick={onlyMatches}>
                      {label("onlyMatches")}
                    </button>
                  )}
                  <div className="pi-list" key={current}>
                    {visible.slice(0, limit).map((e) => {
                      const action = locked ? e.action : choose(e);
                      const models = choices.models?.[e.key] ?? e.models ?? [];
                      return (
                        <div key={e.key} className="pi-entry">
                          <div className="pi-row">
                            {!locked && e.status === "new" && e.options.length > 1 && (
                              <Checkbox
                                ariaLabel={e.label}
                                checked={action !== "skip"}
                                onChange={(v) => toggle([e], v)}
                              />
                            )}
                            <strong dir="auto">{e.label}</strong>
                            <small data-choice={action}>{label(locked && action !== "skip" ? action : e.status)}</small>
                          </div>
                          {e.note && (
                            <p>
                              {e.note
                                .split(" · ")
                                .map((part) => appText(part))
                                .join(" · ")}
                            </p>
                          )}
                          {e.date && <p>{e.date.slice(0, 10)}</p>}
                          {e.target && (e.group === "project" || e.group === "session" || action === "copy") && (
                            <p>{e.target}</p>
                          )}
                          {!locked && e.group === "project" && (
                            <button onClick={() => void folder(e)}>
                              <FolderOpen size={14} />
                              {label("locate")}
                            </button>
                          )}
                          {!locked && e.status !== "new" && e.options.length > 1 && (
                            <div className="pi-options">
                              {e.options.map((opt) => (
                                <button
                                  key={opt}
                                  aria-pressed={action === opt}
                                  onClick={() =>
                                    setChoices({ ...choices, decisions: { ...choices.decisions, [e.key]: opt } })
                                  }
                                >
                                  {action === opt && <Check size={13} />}
                                  {label(opt)}
                                </button>
                              ))}
                            </div>
                          )}
                          {!!e.models?.length && (
                            <details>
                              <summary>
                                <ChevronDown size={14} />
                                {label("models")} {models.length} / {e.models.length}
                              </summary>
                              {e.models.map((m) => (
                                <div className="pi-row" key={m}>
                                  <Checkbox
                                    ariaLabel={m}
                                    checked={models.includes(m)}
                                    disabled={
                                      locked || action === "skip" || (models.length === 1 && models.includes(m))
                                    }
                                    onChange={(v) =>
                                      setChoices({
                                        ...choices,
                                        models: {
                                          ...choices.models,
                                          [e.key]: v ? [...models, m] : models.filter((id) => id !== m),
                                        },
                                      })
                                    }
                                  />
                                  <span>{m}</span>
                                </div>
                              ))}
                            </details>
                          )}
                        </div>
                      );
                    })}
                    {!visible.length && <p>{label("noMatch")}</p>}
                    {limit < visible.length && <button onClick={() => setLimit((n) => n + 60)}>{label("more")}</button>}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
        <footer>
          {!progress && page === "review" && (
            <button onClick={() => setPage("pick")}>
              <ArrowLeft size={15} />
              {label("back")}
            </button>
          )}
          <span>
            {!progress &&
              !!entries.length &&
              label("selected", { n: locked ? selected.length : entries.filter((e) => choose(e) !== "skip").length })}
          </span>
          {page !== "done" && progress?.phase !== "commit" && <button onClick={leave}>{label("cancel")}</button>}
          {!progress && page === "pick" && (
            <button className="btn-accent" onClick={() => void scan(choices, entries.length ? "review" : "pick")}>
              {label(entries.length ? "review" : "refreshSource")}
            </button>
          )}
          {!progress && page === "review" && (
            <button
              className="btn-accent"
              disabled={!selected.length || !plan?.revision}
              onClick={() => void scan(choices, "done")}
            >
              {label("apply")}
            </button>
          )}
          {!progress && page === "done" && (
            <button className="btn-accent" onClick={leave}>
              {label("finish")}
            </button>
          )}
        </footer>
      </section>
    </Modal>
  );
}
