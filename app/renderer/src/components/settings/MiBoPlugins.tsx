import { useCallback, useEffect, useRef, useState } from "react";
import { Square, SquareCheck, ChevronDown, ChevronRight, RefreshCw, Search } from "lucide-react";
import type { PluginSettings, PluginGroup, PluginTool, ModeChoice, PluginEdit } from "@shared/mibo-plugins";
import { useUiLocale, uiText } from "../../lib/i18n";
import { Select } from "../Select";
import { Toggle } from "../ui/Toggle";
import type { MiBoLinkStatus } from "@shared/mibo-runtime";
import { PackageHost } from "../mibo-plugins/Host";
import { ManagePackage, PackageImport } from "../mibo-plugins/Manage";
import "./mibo-plugins.css";

const label = (id: string) => uiText("mibo.plugins." + id);
const modes = ["direct", "model-only", "deferred", "codemode"];
type Change = (e: PluginEdit) => void;
function Mode({
  value,
  title,
  inherit,
  disabled,
  change,
}: {
  value: ModeChoice;
  title: string;
  inherit?: string;
  disabled: boolean;
  change: (m: ModeChoice) => void;
}) {
  return (
    <Select
      borderless
      aria-label={title}
      disabled={disabled}
      value={value}
      options={[
        ...(inherit ? [{ value: "inherit", label: label("inherit") + " · " + label(inherit) }] : []),
        ...modes.map((k) => ({ value: k, label: label(k) })),
      ]}
      onChange={(v) => change(v as ModeChoice)}
    />
  );
}
function Row({
  group,
  item,
  advanced,
  parent,
  busy,
  edit,
}: {
  group: PluginGroup;
  item: PluginTool;
  advanced: boolean;
  parent: string;
  busy: boolean;
  edit: Change;
}) {
  const [open, setOpen] = useState(false),
    [confirm, setConfirm] = useState(false);
  const [revision, setRevision] = useState("");
  const base = { scope: "tool" as const, plugin: group.id, name: item.name };
  const builtin = group.source === "builtin",
    active = group.enabled && item.enabled;
  const title = item.title || item.name;
  return (
    <div className="mp-item">
      <div className="mp-row">
        {advanced || (group.source === "local" && item.revision) ? (
          <button
            className="mp-name"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
              setConfirm(false);
            }}
          >
            {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            <span>
              {title}
              {advanced && item.name !== title && <small>{item.name}</small>}
            </span>
          </button>
        ) : (
          <span className="mp-name">{title}</span>
        )}
        {builtin ? (
          advanced && <small>{label(item.effective)}</small>
        ) : (
          <>
            {advanced && (
              <Mode
                disabled={busy || !active}
                value={item.mode}
                title={title + " · " + label("mode")}
                inherit={parent}
                change={(mode) => edit({ ...base, mode })}
              />
            )}
            <Toggle
              ariaLabel={title}
              checked={item.enabled}
              disabled={busy || !group.enabled}
              onChange={(enabled) => edit({ ...base, enabled })}
            />
          </>
        )}
      </div>
      <p>{item.description}</p>
      {active && item.effective === "hidden" && <small role="status">{label("blocked")}</small>}
      {open && (advanced || (group.source === "local" && item.revision)) && (
        <div className="mp-details">
          {advanced && (
            <>
              <small>{label("params")}</small>
              <pre>{JSON.stringify(item.parameters, null, 2)}</pre>
            </>
          )}
          {group.source === "local" && item.revision && (
            <div className="mp-row">
              <small>
                {label("version")} {item.revision}
              </small>
              {!!item.versions?.some((v) => v !== item.revision) && (
                <>
                  <Select
                    borderless
                    aria-label={label("version")}
                    value={revision}
                    options={[
                      { value: "", label: label("restore") },
                      ...item.versions
                        .filter((v) => v !== item.revision)
                        .map((v) => ({ value: String(v), label: label("version") + " " + v })),
                    ]}
                    onChange={setRevision}
                  />
                  {revision && (
                    <button
                      className="settings-action"
                      disabled={busy}
                      onClick={() => {
                        edit({
                          scope: "rollback",
                          name: item.name,
                          revision: item.revision!,
                          version: Number(revision),
                        });
                        setRevision("");
                      }}
                    >
                      {label("restore")}
                    </button>
                  )}
                </>
              )}
              {confirm && (
                <>
                  <span>{label("sure")}</span>
                  <button className="settings-action" onClick={() => setConfirm(false)}>
                    {label("cancel")}
                  </button>
                </>
              )}
              <button
                className="settings-action mp-danger"
                disabled={busy}
                onClick={() =>
                  confirm ? edit({ scope: "remove", name: item.name, revision: item.revision! }) : setConfirm(true)
                }
              >
                {label("delete")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
export function MiBoPlugins({ instanceId, link }: { instanceId: string; link?: MiBoLinkStatus }) {
  useUiLocale();
  const [data, setData] = useState<PluginSettings>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [show, setShow] = useState(false),
    [filter, setFilter] = useState("");
  const seq = useRef(0),
    saving = useRef(false);
  const api = window.electronAPI.mintBot;
  const perform = useCallback(
    async (change?: PluginEdit, state?: PluginSettings) => {
      if (saving.current) return;
      const id = ++seq.current;
      if (change) {
        saving.current = true;
        setBusy(true);
      }
      setError("");
      setSaved(false);
      try {
        const response = await api.plugins?.({
          instanceId,
          ...(state
            ? {
                generation: state.generation,
                revision: state.revision,
                ...(state.packageRevision === undefined ? {} : { packageRevision: state.packageRevision }),
                change,
              }
            : {}),
        });
        if (!response) throw Error(label("unavailable"));
        if (id === seq.current) {
          setData(response);
          setSaved(!!change);
        }
      } catch (e) {
        if (id === seq.current) setError(e instanceof Error ? e.message : label("unavailable"));
      } finally {
        saving.current = false;
        if (id === seq.current) setBusy(false);
      }
    },
    [api, instanceId],
  );
  useEffect(() => {
    void perform();
    const off = api.onProviderSettingsChanged?.(() => void perform());
    return () => {
      ++seq.current;
      off?.();
    };
  }, [perform, api]);
  const edit: Change = (change) => void perform(change, data);
  const query = filter.trim().toLowerCase();
  const groups = (data?.groups ?? [])
    .filter((g) => show || g.source !== "builtin")
    .map((g) => ({
      ...g,
      tools: g.tools.filter((t) =>
        [g.title, t.name, t.description, t.title].some((v) => v.toLowerCase().includes(query)),
      ),
    }))
    .filter(
      (g) => g.tools.length || !query || (!!g.pack && [g.id, g.title].some((v) => v.toLowerCase().includes(query))),
    );
  const panel = (
    <section className="mp-panel" aria-busy={busy}>
      <div className="mp-row">
        <button type="button" className="mp-check" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
          {advanced ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          {label("settings")}
        </button>
        <button
          className="settings-action"
          disabled={busy}
          aria-label={label("retry")}
          title={label("retry")}
          onClick={() => void perform()}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">{label("pending")}</p>}
      {data && (
        <>
          {data.packageRevision !== undefined && <PackageImport groups={data.groups} changed={() => void perform()} />}
          {advanced && (
            <div className="mp-block">
              <div className="mp-row">
                {label("default")}
                <Mode
                  title={label("default")}
                  disabled={busy}
                  value={data.defaultMode}
                  change={(m) => {
                    if (m !== "inherit") edit({ scope: "settings", defaultMode: m });
                  }}
                />
              </div>
              {(["search", "code"] as const).map((k) => (
                <div key={k} className="mp-row">
                  {label(k)}
                  <Toggle
                    ariaLabel={label(k)}
                    checked={data[k]}
                    disabled={busy}
                    onChange={(value) => edit({ scope: "settings", [k]: value })}
                  />
                </div>
              ))}
              <p>
                {label("hint")} {data.code && label("scripts")}
              </p>
            </div>
          )}
          <small role="status">{busy ? label("saving") : saved ? label("sync") : ""}</small>
          <div className="mp-row">
            <label className="mp-filter">
              <Search size={15} />
              <input
                value={filter}
                aria-label={label("filter")}
                placeholder={label("filter")}
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
            <label className="mp-check">
              <input className="sr-only" type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
              {show ? <SquareCheck size={17} aria-hidden /> : <Square size={17} aria-hidden />}
              {label("builtins")}
            </label>
          </div>
          {!groups.length && <p>{label("none")}</p>}
          {groups.map((g) => {
            const title = g.pack
              ? g.title
              : g.source === "builtin"
                ? label("readonly")
                : g.source === "local"
                  ? label("mine")
                  : g.title;
            return (
              <section key={g.id} className="mp-block">
                <div className="mp-row">
                  <strong>
                    {title} · {g.pack ? g.pack.version : g.tools.length}
                  </strong>
                  {g.source !== "builtin" && (
                    <Toggle
                      ariaLabel={title}
                      disabled={busy}
                      checked={g.enabled}
                      onChange={(enabled) => edit({ scope: "plugin", plugin: g.id, enabled })}
                    />
                  )}
                </div>
                {g.pack && (
                  <small>
                    {uiText("mibo.plugins.summary", { tools: g.tools.length, views: g.pack.views })}{" "}
                    {g.source === "builtin" && label("readonly")}
                  </small>
                )}
                {g.pack && (
                  <ManagePackage key={g.pack.revision} group={g} advanced={advanced} changed={() => void perform()} />
                )}
                {advanced && (!g.pack || g.tools.length > 0) && g.source !== "builtin" && (
                  <div className="mp-row">
                    <small>{label("groupMode")}</small>
                    <Mode
                      disabled={busy || !g.enabled}
                      value={g.mode}
                      title={title + " · " + label("groupMode")}
                      inherit={data.defaultMode}
                      change={(mode) => edit({ scope: "plugin", plugin: g.id, mode })}
                    />
                  </div>
                )}
                {!g.tools.length && !g.pack && <p>{label("empty")}</p>}
                {g.tools.map((item) => (
                  <Row
                    key={item.name}
                    item={item}
                    group={g}
                    advanced={advanced}
                    parent={g.mode === "inherit" ? data.defaultMode : g.mode}
                    edit={edit}
                    busy={busy}
                  />
                ))}
              </section>
            );
          })}
        </>
      )}
    </section>
  );
  return link ? (
    <PackageHost link={link} live={!!data} directory={data?.directory} visible>
      {panel}
    </PackageHost>
  ) : (
    panel
  );
}
