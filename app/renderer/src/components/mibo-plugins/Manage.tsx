import { useRef, useState } from "react";
import { Download, FileClock, Undo2, Upload, Trash2 } from "lucide-react";
import type { PackagePreview } from "@shared/mibo-package";
import type { PluginGroup } from "@shared/mibo-plugins";
import { uiText } from "../../lib/i18n";
import { PluginIcon, packageError, usePackageHost, usePackageSlot } from "./Host";
import { Select } from "../Select";

const label = (k: string) => uiText("mibo.plugins." + k);
function useManage(changed: () => void) {
  const { rpc, canManage } = usePackageHost();
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [busy, wait] = useState(false);
  async function perform<T>(request: Record<string, unknown>, done?: (result: T) => void) {
    if (lock.current || !rpc || !canManage) return;
    lock.current = true;
    wait(true);
    setError("");
    try {
      const value = await rpc<T>({ action: "admin", request });
      if (done) done(value);
      else changed();
    } catch (e) {
      setError(packageError(e));
    } finally {
      wait(false);
      lock.current = false;
    }
  }
  return { available: rpc && canManage, busy, error, perform, setError };
}
export function PackageImport({ groups, changed }: { groups: PluginGroup[]; changed: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const { available, error, busy, perform, setError } = useManage(changed);
  const [entry, set] = useState<PackagePreview & { revision: number; disabled: boolean }>();
  const actions = usePackageSlot("mibo.settings");
  if (!available) return null;
  async function select(file: File) {
    set(undefined);
    try {
      const bundle = await file.text();
      await perform<PackagePreview>({ action: "import", bundle }, (preview) => {
        const old = groups.find((g) => g.id === preview.id);
        if (old?.source === "builtin") throw new Error(label("readonly"));
        set({ ...preview, revision: old?.pack?.revision ?? 0, disabled: old?.enabled === false });
      });
    } catch (e) {
      setError(packageError(e));
    }
  }
  return (
    <div>
      <input
        hidden
        ref={picker}
        type="file"
        accept=".json,application/json"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void select(file);
        }}
      />
      <div className="mp-row mp-pack-controls">
        <button type="button" className="mp-check" disabled={busy} onClick={() => picker.current?.click()}>
          <Upload size={16} />
          {label("import")}
        </button>
        {actions.map((a) => (
          <button type="button" key={a.key} className="mp-check" onClick={a.click}>
            <PluginIcon name={a.icon} size={16} />
            {a.title}
          </button>
        ))}
      </div>
      {entry && (
        <div className="mp-block">
          <div className="mp-row">
            <strong>
              {entry.title} · {entry.version}
            </strong>
            <small>{uiText("mibo.plugins.summary", { tools: entry.tools.length, views: entry.views.length })}</small>
          </div>
          <p>{entry.id}</p>
          {entry.executesOnHost && <p className="mp-warning">{label("confirmHost")}</p>}
          {entry.disabled && <p>{label("disabledInstall")}</p>}
          <div className="mp-row mp-pack-controls">
            <button
              className="settings-action"
              disabled={busy}
              onClick={() =>
                void perform({ action: "install", digest: entry.digest, revision: entry.revision }, () => {
                  set(undefined);
                  changed();
                })
              }
            >
              {label(entry.revision ? "replace" : "confirm")}
            </button>
            <button className="mp-check" disabled={busy} onClick={() => set(undefined)}>
              {label("cancel")}
            </button>
          </div>
        </div>
      )}
      {busy && <p role="status">{label("pending")}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

type Events = { items: { seq: number; kind: string; at: number; detail: string }[] };
export function ManagePackage({
  group: g,
  advanced,
  changed,
}: {
  group: PluginGroup;
  advanced: boolean;
  changed: () => void;
}) {
  const { available, busy, error, perform } = useManage(changed);
  const [confirm, setConfirm] = useState(false);
  const [target, choose] = useState("");
  const [logs, setLogs] = useState<Events>();
  const info = g.pack;
  if (!available || !info || g.source !== "package") return null;
  function download(bundle: unknown) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.download = g.id + "-" + info!.version + ".mibo.json";
    a.href = url;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const id = g.id,
    revision = info.revision;
  const versions = info.versions.filter((v) => v.digest !== info.versions[0]?.digest);
  return (
    <div>
      <div className="mp-row mp-pack-controls">
        <button className="mp-check" disabled={busy} onClick={() => void perform({ action: "export", id }, download)}>
          <Download size={15} />
          {label("export")}
        </button>
        {advanced && (
          <button
            className="mp-check"
            disabled={busy}
            aria-expanded={!!logs}
            onClick={() => (logs ? setLogs(undefined) : void perform<Events>({ action: "logs", id }, setLogs))}
          >
            <FileClock size={15} />
            {label("logs")}
          </button>
        )}
        <button
          className="mp-check mp-danger"
          disabled={busy}
          aria-expanded={confirm}
          onClick={() => setConfirm(!confirm)}
        >
          <Trash2 size={15} />
          {label("remove")}
        </button>
      </div>
      {confirm && (
        <div className="mp-row">
          <small>{label("removeCheck")}</small>
          <button
            className="settings-action mp-danger"
            disabled={busy}
            onClick={() => void perform({ action: "remove", id, revision })}
          >
            {label("remove")}
          </button>
          <button className="mp-check" onClick={() => setConfirm(false)}>
            {label("cancel")}
          </button>
        </div>
      )}
      {versions.length > 0 && (
        <div className="mp-row">
          <small>{label("versionHistory")}</small>
          <Select
            borderless
            aria-label={label("versionHistory")}
            value={target}
            disabled={busy}
            onChange={choose}
            options={[
              { value: "", label: label("chooseVersion") },
              ...versions.map((v) => ({ value: String(v.revision), label: v.version + " · " + v.revision })),
            ]}
          />
          {target && (
            <button
              className="mp-check"
              disabled={busy}
              onClick={() => void perform({ action: "rollback", id, revision, version: Number(target) })}
            >
              <Undo2 size={15} />
              {label("restore")}
            </button>
          )}
        </div>
      )}
      {advanced && (
        <p>
          {id}
          {info.running ? " · " + label("service") : ""}
        </p>
      )}
      {advanced && logs && (
        <div className="mp-details">
          <pre>
            {logs.items.map((v) => [new Date(v.at).toLocaleString(), v.kind, v.detail].join("  ")).join("\n") ||
              label("emptyLogs")}
          </pre>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
