import { SettingsSummary } from "./SettingsSummary";
import { useEffect, useRef, useState } from "react";
import { miboGroupTools, type MiBoGroupTool } from "@shared/mibo-connections";
import {
  groupReferenceLimits as limits, referenceExtensions, validGroupReference,
  type GroupResourceAction, type GroupResources, type GroupResourceTarget,
} from "@shared/mibo-group-resources";
import { uiText } from "../../lib/i18n";
import { formatDate } from "../../lib/locale-format";
import { Toggle } from "../ui/Toggle";

const label = (key: string) => uiText("mintbot.connections." + key);
const action = "settings-action settings-action--compact";

export function GroupToolPicker({ value, defaults, locked, change }: {
  value?: MiBoGroupTool[]; defaults?: MiBoGroupTool[]; locked: boolean;
  change: (tools?: MiBoGroupTool[]) => void;
}) {
  const selected = value ?? defaults;
  if (!selected) return null; // A host without the tool list predates this feature.
  return <details className="space-y-2">
    <SettingsSummary className="font-medium" hint={<span className="ml-1 text-xs text-text-secondary">
      {!value && label("groupInherit") + " · "}{selected.length} / {miboGroupTools.length}
    </span>}>{label("groupTools")}</SettingsSummary>
    {miboGroupTools.map(tool => <div key={tool} className="flex items-center justify-between gap-2">
      <div>
        <span>{label("tool_" + tool)}</span>
        <p className="text-xs text-text-secondary">{label("toolHint_" + tool)}</p>
      </div>
      <Toggle ariaLabel={label("tool_" + tool)} checked={selected.includes(tool)} disabled={locked}
        onChange={enabled => change(miboGroupTools.filter(id => id === tool ? enabled : selected.includes(id)))} />
    </div>)}
    {defaults && value && <button type="button" className={action} disabled={locked}
      onClick={() => change(undefined)}>{label("resetTools")}</button>}
  </details>;
}

type Removal = Extract<GroupResourceAction, { itemId: string }>;

export function GroupResourcesPanel({ target, locked, active }: {
  target: GroupResourceTarget; locked: boolean; active: MiBoGroupTool[];
}) {
  const [data, setData] = useState<GroupResources>();
  const [error, setError] = useState("");
  const [removal, setRemoval] = useState<Removal>();
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const writing = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function request(operation: GroupResourceAction | File) {
    if (locked || writing.current) return;
    writing.current = true;
    setBusy(true); setError(""); setRemoval(undefined);
    try {
      let command: GroupResourceAction;
      if ("action" in operation) command = operation;
      else {
        const { name, size } = operation;
        if (size > limits.bytes || !size) { setError("invalidReference"); return; }
        if (data?.references.some(item => item.name === name)) { setError("duplicateReference"); return; }
        let text: string;
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(await operation.arrayBuffer()); }
        catch { setError("invalidReference"); return; }
        if (!validGroupReference(name, text)) { setError("invalidReference"); return; }
        if (!mounted.current) return;
        command = { action: "upload", name, text };
      }
      const next = await window.electronAPI.mintBot.hostGroupResources({ ...target, ...command });
      if (!mounted.current) return;
      if (next.instanceId !== target.instanceId || next.revision !== target.revision || next.id !== target.id
        || next.groupId !== target.groupId || !Array.isArray(next.references) || !Array.isArray(next.feedback)
        || (command.action === "upload" && !next.references.some(item => item.name === command.name))
        || (command.action === "delete-reference" && next.references.some(item => item.id === command.itemId))
        || (command.action === "delete-feedback" && next.feedback.some(item => item.id === command.itemId))) {
        throw new Error("unconfirmed group resource operation");
      }
      setData(next);
    } catch {
      setData(undefined); setError("groupResourceError");
    } finally {
      writing.current = false; setBusy(false);
    }
  }

  const disabled = locked || busy;
  function remove(kind: Removal["action"], itemId: string) {
    return removal?.itemId === itemId && removal.action === kind ? <>
      <button type="button" className={action} disabled={disabled} onClick={() => setRemoval(undefined)}>{uiText("common.cancel")}</button>
      <button type="button" className={action} data-tone="danger" disabled={disabled}
        onClick={() => void request(removal)}>{label("confirmRemoval")}</button>
    </> : <button type="button" className={action} data-tone="quiet" disabled={disabled}
      onClick={() => setRemoval({ action: kind, itemId, confirmed: true })}>{label("removeResource")}</button>;
  }

  return <details className="min-w-0 space-y-3" onToggle={e => {
    if (e.currentTarget.open) void request({ action: "list" });
    else setRemoval(undefined);
  }}>
    <SettingsSummary className="font-medium">{label("groupResources")}</SettingsSummary>
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="min-w-0 flex-1 break-all text-text-secondary">
        {uiText("mintbot.connections.groupResourceScope", { group: target.groupId })}
      </span>
      <button type="button" className={action} disabled={disabled}
        onClick={() => void request({ action: "list" })}>{uiText("mintbot.refreshDevices")}</button>
    </div>
    {busy && <p className="text-xs" role="status">{uiText("messages.loadingSystemConfiguration")}</p>}
    {error && <p className="text-xs text-danger" role="alert">{label(error)}</p>}
    {data && <>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{label("tool_references")} · {data.references.length} / {limits.files}</span>
          {!active.includes("references") && <small>{label("toolInactive")}</small>}
          <input hidden type="file" accept={referenceExtensions.join(",")} ref={fileInput}
            onChange={e => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void request(file);
            }} />
          <button type="button" className={action + " ml-auto"} disabled={disabled || data.references.length >= limits.files}
            onClick={() => fileInput.current?.click()}>{label("uploadReference")}</button>
        </div>
        <p className="text-xs text-text-secondary">{label("referenceFormat")}</p>
        {data.references.map(item => <div key={item.id} className="flex flex-wrap items-center gap-2 text-xs">
          <bdi className="min-w-0 flex-1 break-all">{item.name}</bdi>
          <span className="text-text-muted">{Math.ceil(item.bytes / 1024)} KB</span>
          {remove("delete-reference", item.id)}
        </div>)}
      </div>
      <div className="space-y-2 border-t border-border pt-3">
        <span className="font-medium">{label("tool_feedback")} · {data.feedback.length} / 100</span>
        {!active.includes("feedback") && <small className="ml-2">{label("toolInactive")}</small>}
        <p className="text-xs text-text-secondary">{label("feedbackScope")}</p>
        <div className="max-h-72 space-y-2 overflow-y-auto">
          {data.feedback.map(item => <div key={item.id} className="rounded-lg bg-surface-alt p-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-auto text-text-secondary">{formatDate(item.createdAt, {
                year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
              })} · {item.sender}</span>
              {remove("delete-feedback", item.id)}
            </div>
            <p dir="auto" className="select-text whitespace-pre-wrap break-words">{item.text}</p>
          </div>)}
        </div>
      </div>
    </>}
  </details>;
}
