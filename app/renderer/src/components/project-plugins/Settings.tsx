import { useRef, useState } from "react";
import {
  Blocks,
  ChevronRight,
  Download,
  RefreshCw,
  Search,
  Square,
  SquareCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { modes, type ProjectEntry, type ProjectMode } from "@shared/project-plugins";
import { Toggle } from "../ui/Toggle";
import { Select } from "../Select";
import { confirmDialog } from "../ui/ConfirmDialog";
import { useUiLocale } from "../../lib/i18n";
import { commands, label, modeLabel, openCommand, request, useDirectory } from "./use-project-plugins";
import "./project.css";

export function LoadingMode({
  value,
  change,
  disabled,
  title,
}: {
  value: ProjectMode;
  change: (mode: ProjectMode) => void;
  disabled: boolean;
  title: string;
}) {
  return (
    <Select
      borderless
      value={value}
      disabled={disabled}
      aria-label={title}
      options={modes.map((value) => ({ value, label: modeLabel(value) }))}
      onChange={(m) => change(m as ProjectMode)}
    />
  );
}
export function ProjectPluginSettings({ project, sessionId }: { project: string; sessionId?: string }) {
  useUiLocale();
  const { data, error, refresh } = useDirectory(project, false, sessionId);
  const [query, search] = useState(""),
    [builtins, show] = useState(false),
    [advanced, toggle] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const [message, fail] = useState(""),
    [busy, wait] = useState(false);
  const [output, report] = useState("");
  if (!project || !window.electronAPI?.projectPlugins) return <p className="ep-empty">{label("unavailable")}</p>;
  const matches = (...values: string[]) => values.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const entries =
    data?.entries.filter((row) =>
      matches(row.title, row.id, ...row.tools.flatMap((t) => [t.name, t.description])),
    ) ?? [];
  const live =
    data?.tools.filter(
      (t) =>
        !data.entries.some((e) => e.id === t.source) &&
        (builtins || t.source !== "EasyMint") &&
        matches(t.name, t.description, t.source),
    ) ?? [];
  const admin = <T,>(params: Record<string, unknown>) => request<T>(project, { action: "admin", request: params });
  async function run(fn: () => Promise<unknown>) {
    if (busy) return;
    wait(true);
    fail("");
    report("");
    try {
      await fn();
      refresh();
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  function edit(row: ProjectEntry, action: string, fields: Record<string, unknown> = {}) {
    void run(async () => {
      if (
        action === "remove" &&
        !(await confirmDialog({ title: row.title, message: label("remove"), danger: true }))
      )
        return;
      await admin({ action, id: row.id, revision: row.revision, ...fields });
    });
  }
  function read(file: File) {
    void run(async () => {
      const bundle = JSON.parse(await file.text());
      if (!(await confirmDialog({ title: file.name, message: label("trust"), confirmText: label("inspect") })))
        return;
      const built = await admin<{
        title: string;
        id: string;
        version: string;
        digest: string;
        tools: string[];
        executesOnHost: boolean;
      }>({ action: "import", bundle });
      if (
        !(await confirmDialog({
          title: built.title + " · " + built.version,
          message: [built.id, ...built.tools, built.executesOnHost ? label("trust") : label("pageOnly")].join(
            "\n",
          ),
          confirmText: label("install"),
        }))
      )
        return;
      await admin({
        action: "install",
        digest: built.digest,
        revision: data?.entries.find((e) => e.id === built.id)?.revision ?? 0,
      });
    });
  }
  function download(entry: ProjectEntry) {
    void run(async () => {
      const bundle = await admin({ action: "export", id: entry.id });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" }));
      link.download = entry.id + ".em.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
  }
  const options = advanced ? "true" : "false";
  return (
    <div className="ep ep-settings">
      <div className="ep-line">
        <label className="ep-filter">
          <Search size={15} />
          <input value={query} onChange={(e) => search(e.target.value)} placeholder={label("search")} />
        </label>
        <button onClick={() => refresh()} aria-label={label("refresh")}>
          <RefreshCw size={15} />
        </button>
        <input
          ref={upload}
          type="file"
          hidden
          accept=".json"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) read(file);
          }}
        />
        <button className="ep-action" onClick={() => upload.current?.click()} disabled={busy}>
          <Upload size={14} />
          {label("import")}
        </button>
      </div>
      <div className="ep-line">
        <button aria-pressed={builtins} onClick={() => show(!builtins)}>
          {builtins ? <SquareCheck size={15} /> : <Square size={15} />}
          {label("builtin")}
        </button>
        <button aria-expanded={advanced} onClick={() => toggle(!advanced)}>
          <ChevronRight size={14} data-expanded={options} />
          {label("advanced")}
        </button>
      </div>
      {(error || message) && (
        <div role="alert" className="ep-error">
          {message || error}
        </div>
      )}
      {output && <pre>{output}</pre>}
      {!entries.length && !live.length && !error && (
        <div className="ep-empty">{!data ? label("loading") : query ? label("none") : label("empty")}</div>
      )}
      {entries.map((row) => (
        <article key={row.installId} className="ep-box">
          <div className="ep-line">
            <strong>
              <Blocks size={16} />
              {row.title}
            </strong>
            <small>{row.version}</small>
            <Toggle
              ariaLabel={row.title}
              checked={row.enabled}
              disabled={busy}
              onChange={(enabled) => edit(row, "configure", { enabled })}
            />
          </div>
          {(builtins || !row.builtin) &&
            row.tools.map((t) => (
              <div className="ep-line ep-tool" key={t.name}>
                <span title={t.description}>
                  {t.title}
                  {advanced && (
                    <small>
                      {t.name} · {modeLabel(t.effective)}
                    </small>
                  )}
                </span>
                {advanced && !row.builtin && (
                  <LoadingMode
                    title={t.name}
                    value={t.mode}
                    disabled={busy}
                    change={(mode) => edit(row, "configure", { mode, name: t.name })}
                  />
                )}
                {!row.builtin && (
                  <Toggle
                    ariaLabel={t.name}
                    disabled={busy || !row.enabled}
                    checked={row.enabled && t.enabled}
                    onChange={(enabled) => edit(row, "configure", { name: t.name, enabled })}
                  />
                )}
              </div>
            ))}
          <div className="ep-line ep-wrap">
            {["em.project", "em.settings"]
              .flatMap((slot) => commands(data, slot as "em.project" | "em.settings"))
              .filter((c) => c.entry.id === row.id)
              .map((c) => (
                <button key={c.placement.slot + ":" + c.placement.command} onClick={() => openCommand(project, c)}>
                  {c.placement.title}
                  <ChevronRight size={14} />
                </button>
              ))}
            {!row.builtin && (
              <>
                <button onClick={() => download(row)}>
                  <Download size={14} />
                  {label("export")}
                </button>
                <button disabled={busy} onClick={() => edit(row, "remove")} aria-label={label("delete")}>
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </div>
          {advanced && (
            <>
              {!row.builtin && (
                <div className="ep-line">
                  {label("mode")}
                  <LoadingMode
                    title={row.title}
                    value={row.mode}
                    disabled={busy}
                    change={(mode) => edit(row, "configure", { mode })}
                  />
                </div>
              )}
              <small>{[row.id, ...row.components, ...row.skills].join(" · ")}</small>
              <div className="ep-line ep-wrap">
                <button
                  onClick={() =>
                    void run(async () =>
                      report(JSON.stringify(await admin({ action: "logs", id: row.id }), null, 2)),
                    )
                  }
                >
                  {label("logs")}
                </button>
                {!row.builtin &&
                  row.versions
                    .filter((v) => v.revision !== row.revision)
                    .map((v) => (
                      <button
                        key={v.revision}
                        disabled={busy}
                        onClick={() => edit(row, "rollback", { version: v.revision })}
                      >
                        {label("restore")} {v.version} · {v.revision}
                      </button>
                    ))}
              </div>
            </>
          )}
        </article>
      ))}
      {live.length > 0 && (
        <article className="ep-box">
          <strong>{label("runtime")}</strong>
          {live.map((t) => (
            <div className="ep-line ep-tool" key={t.name}>
              <span title={t.description}>
                {t.name}
                {advanced && <small>{t.description}</small>}
              </span>
              <small>
                {t.source} · {t.active ? label("active") : modeLabel(t.mode)}
              </small>
            </div>
          ))}
        </article>
      )}
    </div>
  );
}
