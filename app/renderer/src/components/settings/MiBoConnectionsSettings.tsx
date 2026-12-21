import { SettingsSummary } from "./SettingsSummary";
import { SecretInput } from "./SecretInput";
import { ChevronDown, ChevronRight, Plus, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import {
  miboConnectionLimits as limits, validMiBoSenderId,
  type MiBoChannelView, type MiBoGroupForwarding, type MiBoGroupChatSettings, type MiBoGroupDefaults, type MiBoHostConnections, type MiBoSaveHostConnection, type MiBoWeixinLoginPin,
} from "@shared/mibo-connections";
import { uiI18n, uiText, useUiLocale } from "../../lib/i18n";
import { formatDate } from "../../lib/locale-format";
import { guidedChatSent, type ConnectionTarget } from "../../lib/settings-navigation";
import { GroupResourcesPanel, GroupToolPicker } from "./MiBoGroupTools";
import { ConnectionScreenshot } from "./ConnectionScreenshot";
import { petPersonas } from "@shared/mibo-pet";
import { Select } from "../Select";
import { Modal } from "../ui/Modal";
import { Toggle } from "../ui/Toggle";

const label = (key: string) => uiText("mintbot.connections." + key);
const action = "settings-action settings-action--compact";
const statusColors = { connected: "text-success", connecting: "text-warning", error: "text-danger", disabled: "text-text-muted" };
const waiting = (row: MiBoChannelView) => !!row.login && row.login.state !== "error";

type Draft = Pick<MiBoSaveHostConnection, "revision" | "enabled" | "values" | "autoWake" | "groupForwarding"> & { senders: string; clearSecrets: string[]; groups?: MiBoGroupChatSettings[] };
type Write = (operation: () => Promise<MiBoHostConnections>) => Promise<boolean>;
type ConnectionAction = "stop" | "retry" | "unlink";

async function applyConnectionAction(row: MiBoChannelView, instanceId: string, write: Write, action: ConnectionAction) {
  const unlink = action === "unlink", enabled = action === "retry";
  let revision: number | undefined;
  const ok = await write(async () => {
    const next = await window.electronAPI.mintBot.saveHostConnection({
      id: row.id, instanceId, revision: row.revision, enabled,
      values: unlink ? Object.fromEntries(row.fields.filter(field => !field.secret).map(field => [field.key, ""])) : {},
      allowedSenders: unlink ? [] : row.allowedSenders,
      ...(unlink && { ownerSenderId: "", clearSecrets: row.configuredSecrets }),
    });
    const updated = next.channels.find(item => item.id === row.id);
    if (!updated || updated.revision <= row.revision || updated.enabled !== enabled ||
        (!enabled && updated.status !== "disabled") ||
        (unlink && (updated.ownerSenderId || updated.allowedSenders.length || updated.configuredSecrets.length ||
          Object.values(updated.values).some(Boolean)))) throw new Error("connection change unconfirmed");
    revision = updated.revision;
    return next;
  });
  return ok ? revision : undefined;
}

function startDraft(row: MiBoChannelView): Draft {
  const values: Record<string, string> = {};
  for (const field of row.fields) if (!field.secret) values[field.key] = row.values[field.key] ?? "";
  return { revision: row.revision, enabled: row.enabled, autoWake: row.autoWake, values, senders: row.allowedSenders.join("\n"), clearSecrets: [] };
}

type Defaults = NonNullable<MiBoHostConnections["groupDefaults"]>;
type GroupFieldsValue = Pick<MiBoGroupDefaults, "duties" | "style" | "tools">;
type GroupEdit = GroupFieldsValue & Pick<MiBoGroupChatSettings, "receiveMode" | "replyMode">;
function samePolicy(a: GroupFieldsValue, b: GroupFieldsValue) {
  return JSON.stringify(a.tools) === JSON.stringify(b.tools) && a.duties === b.duties && a.style === b.style;
}

const hasOwnerBinding = (row: MiBoChannelView) => row.id === "qq" || row.autoWake !== undefined;

function prepare(row: MiBoChannelView, draft: Draft) {
  let allowedSenders = [...new Set(draft.senders.split(/\r?\n/).map(id => id.trim()).filter(Boolean))];
  const values: Record<string, string> = {};
  let missing = false, newApp = false, reusingSecret = false;
  for (const field of row.fields) {
    const value = draft.values[field.key]?.trim() ?? "";
    if (!field.secret || value) values[field.key] = value;
    if (!field.secret && value !== (row.values[field.key] ?? "")) newApp = true;
    const retained = field.secret && row.configuredSecrets.includes(field.key) && !draft.clearSecrets.includes(field.key);
    if (retained && !value) reusingSecret = true;
    if (field.required && !retained && !value) missing = true;
  }
  const changingBot = newApp || draft.clearSecrets.length > 0 || (row.id === "weixin" && !!values.botToken);
  if (changingBot && (hasOwnerBinding(row) || row.fields.some(field => field.required && draft.clearSecrets.includes(field.key)))) allowedSenders = [];
  const wasConfigured = row.configuredSecrets.length > 0 || Object.values(row.values).some(Boolean);
  const groups = draft.groups?.map(group => ({ ...group, duties: group.duties.trim() }))
    .filter(group => group.tools !== undefined || group.duties || group.style || group.receiveMode === "all" || group.replyMode === "model");
  const groupForwarding = draft.groupForwarding && {
    enabled: draft.groupForwarding.enabled, rules: draft.groupForwarding.rules.map(rule => rule.trim()).filter(Boolean),
  };
  const issue = draft.revision !== row.revision ? label("conflict")
    : groupForwarding && (!row.groupChat || !row.groupForwarding || changingBot) ? label("groupConflict")
    : groups && (!row.groupChat || changingBot) ? label("groupConflict")
    : groups && groups.length > limits.groups ? label("groupLimit")
    : allowedSenders.length > limits.senders || !allowedSenders.every(validMiBoSenderId)
      ? uiText("mintbot.connections.senderError", { count: limits.senders, max: limits.sender })
      : wasConfigured && changingBot && row.allowedSenders.length && allowedSenders.length ? label("resetSenders")
      : newApp && reusingSecret ? label("updateKey")
      : draft.enabled && missing ? label("required") : "";
  return { allowedSenders, values, issue, changingBot, groups, groupForwarding };
}

function GroupDuties({ value, defaults, locked, qq, onChange }: {
  value: Partial<GroupFieldsValue>; defaults?: Defaults; locked: boolean; qq?: boolean;
  onChange: (patch: Partial<GroupFieldsValue>) => void;
}) {
  const id = useId() + "-duties";
  return <div className="mintbot-setting-field">
    <label htmlFor={id}>{label("groupDuties")}</label>
    <textarea id={id} className="em-input min-w-0 resize-y px-3 py-2" rows={3} disabled={locked}
      value={value.duties ?? ""} maxLength={limits.duties} placeholder={defaults?.duties || label(qq ? "groupDutiesHint" : "groupDutiesGeneralHint")}
      onChange={e => onChange({ duties: e.target.value })} />
  </div>;
}

function ConnectionDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const heading = useId();
  return <Modal tier="modal" onClose={close} overlayClassName="bg-black/40" overlayClose="press-release">
    <section className="mintbot-settings-dialog mintbot-panel min-h-0 overflow-hidden text-sm" role="dialog" aria-modal="true" aria-labelledby={heading}>
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 id={heading} className="min-w-0 text-base font-semibold">{title}</h2>
        <button type="button" className={action} data-tone="quiet" aria-label={uiText("common.close")} onClick={close}>
          <X aria-hidden size={16} />
        </button>
      </header>
      <div className="grid min-h-0 gap-3 overflow-y-auto p-4">{children}</div>
    </section>
  </Modal>;
}

function GroupFields({ value, defaults, legacy, locked, onChange }: {
  value: Partial<GroupFieldsValue>; defaults?: Defaults; legacy?: boolean; locked: boolean;
  onChange: (patch: Partial<GroupFieldsValue>) => void;
}) {
  const id = useId();
  const inherit = (fallback: string) => defaults ? label("groupInherit") + " · " + fallback : label("groupDefault");
  return <>
    <div className="mintbot-setting-field">
      <label htmlFor={id + "-style"}>{label("groupStyle")}</label>
      <Select id={id + "-style"} block value={value.style ?? ""} disabled={locked}
        options={[{ value: "", label: inherit(defaults?.style ? uiText("mintbot.pet." + defaults.style) : label("groupDefault")) },
          ...petPersonas.map(value => ({ value, label: uiText("mintbot.pet." + value) }))]}
        onChange={style => onChange({ style: petPersonas.find(value => value === style) })} />
    </div>
    {!legacy && <GroupToolPicker value={value.tools} defaults={defaults?.tools} locked={locked} change={tools => onChange({ tools })} />}
  </>;
}

function GroupDefaults({ host, defaults, write, busy, unavailable }: {
  host: MiBoHostConnections; defaults: Defaults; write: Write; busy: boolean; unavailable: boolean;
}) {
  const [draft, edit] = useState<Defaults>();
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState<"error" | "saved">();
  if (unavailable) return null;
  const current = draft ?? defaults;
  const stale = current.revision !== defaults.revision;
  const issue = stale ? label("conflict") : "";
  async function save() {
    if (!draft || busy || issue) return;
    const { revision, ...settings } = draft;
    const groupDefaults = { ...settings, duties: settings.duties.trim() };
    const ok = await write(async () => {
      const next = await window.electronAPI.mintBot.saveHostConnection({
        id: "group-defaults", instanceId: host.instanceId, revision, groupDefaults,
      });
      if (!next.groupDefaults || next.groupDefaults.revision <= revision || !samePolicy(next.groupDefaults, groupDefaults))
        throw new Error("group defaults unconfirmed");
      return next;
    });
    if (ok) edit(undefined);
    setFeedback(ok ? "saved" : "error");
  }
  const editPolicy = (patch: Partial<GroupFieldsValue>) => { edit({ ...current, ...patch }); setFeedback(undefined); };
  return <div data-connection-draft={draft ? "" : undefined}>
    <button type="button" className={action} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(true)}>
      {label("groupGeneral")}
      {draft && <span className="text-xs text-text-muted">{uiText("ui.DevicePanel.unsavedChanges")}</span>}
    </button>
    {open && <ConnectionDialog title={label("groupGeneral")} close={() => setOpen(false)}>
      <p className="text-xs text-text-secondary">{label("groupGeneralHint")}</p>
      <GroupDuties value={current} locked={busy || stale} onChange={editPolicy} />
      <GroupFields value={current} locked={busy || stale} onChange={editPolicy} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {(issue || feedback === "error") && <small role="alert">{issue || label("saveError")}</small>}
        {feedback === "saved" && <small className="text-success" role="status">{uiText("ui.EditorPanel.saved")}</small>}
        {draft && <button type="button" disabled={busy} className={action} onClick={() => { edit(undefined); setFeedback(undefined); }}>
          {label("discard")}</button>}
        <button type="button" className={action + " btn-accent"} disabled={busy || !draft || !!issue} onClick={() => void save()}>
          {uiText("ui.MintBot.save")}</button>
      </div>
    </ConnectionDialog>}
  </div>;
}

function GroupClear({ target, locked, write }: {
  target: { instanceId: string; id: string; groupId: string; revision: number }; locked: boolean; write: Write;
}) {
  const [state, setState] = useState<"confirm" | "failed" | "cleared">();
  async function clear() {
    if (locked || state !== "confirm") return;
    setState(undefined);
    const ok = await write(async () => {
      const next = await window.electronAPI.mintBot.clearHostConnectionHistory({ ...target, confirmed: true });
      if (next.resetGroup?.id !== target.id || next.resetGroup.groupId !== target.groupId) throw new Error("group reset unconfirmed");
      return next;
    });
    setState(ok ? "cleared" : "failed");
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    {state === "confirm" ? <>
      <p className="w-full break-all" role="alert">{uiText("mintbot.connections.groupClearPrompt", { group: target.groupId })}</p>
      <button type="button" className={action} disabled={locked} onClick={() => setState(undefined)}>{uiText("common.cancel")}</button>
      <button type="button" className={action} data-tone="danger" disabled={locked} onClick={() => void clear()}>{label("groupClearConfirm")}</button>
    </> : <>
      <button type="button" className={action} data-tone="danger" disabled={locked} onClick={() => setState("confirm")}>{label("groupClear")}</button>
      {state === "failed" && <span role="alert">{label("clearFailed")}</span>}
      {state === "cleared" && <span role="status" className="text-success">{label("groupCleared")}</span>}
    </>}
  </div>;
}

function GroupForwarding({ value, locked, onChange }: {
  value: MiBoGroupForwarding; locked: boolean; onChange: (next: MiBoGroupForwarding) => void;
}) {
  const id = useId();
  const [collapsed, setCollapsed] = useState(false);
  const { enabled, rules } = value;
  const title = label("groupForwarding");
  const expanded = enabled && !collapsed;
  const list = useRef<HTMLOListElement>(null);
  const focusNew = useRef(false);
  useEffect(() => {
    if (focusNew.current) list.current?.querySelector<HTMLTextAreaElement>("li:last-child textarea")?.focus();
    focusNew.current = false;
  }, [rules.length]);
  return <div className="grid min-w-0 gap-2 border-t border-border pt-3">
    <div className="flex items-center justify-between gap-2">
      {enabled ? <button type="button" aria-expanded={expanded} aria-controls={id}
        className="flex items-center gap-1 text-left font-medium" onClick={() => setCollapsed(!collapsed)}>
        {title}
        {expanded ? <ChevronDown aria-hidden size={16} className="text-text-muted" />
          : <ChevronRight aria-hidden size={16} className="text-text-muted" />}
      </button> : <span className="font-medium">{title}</span>}
      <Toggle ariaLabel={title} checked={enabled} disabled={locked} onChange={next => {
        setCollapsed(false);
        onChange({ enabled: next, rules: next && !rules.length ? [""] : rules });
      }} />
    </div>
    <div id={id} hidden={!expanded} className="min-w-0 space-y-2">
      {expanded && <>
        <p className="text-xs text-text-secondary">{label("forwardingHint")}</p>
        <ol ref={list} className="grid min-w-0 gap-2">
          {rules.map((rule, index) => <li key={index} className="flex min-w-0 items-start gap-1">
            <textarea className="em-input min-w-0 flex-1 resize-y px-3 py-2" rows={2} disabled={locked}
              aria-label={uiText("mintbot.connections.forwardingRule", { number: index + 1 })}
              placeholder={label("forwardingExample")} maxLength={limits.forwardingRule} value={rule}
              onChange={e => onChange({ enabled, rules: rules.map((item, i) => i === index ? e.target.value : item) })} />
            <button type="button" className={action} disabled={locked} data-tone="quiet"
              aria-label={uiText("mintbot.connections.removeForwardingRule", { number: index + 1 })}
              onClick={() => onChange({ enabled, rules: rules.filter((_, i) => i !== index) })}>
              <X aria-hidden size={15} />
            </button>
          </li>)}
        </ol>
        <button type="button" className={action} disabled={locked || rules.length >= limits.forwardingRules}
          onClick={() => { focusNew.current = true; onChange({ enabled, rules: [...rules, ""] }); }}>
          <Plus aria-hidden size={15} />{label("addForwardingRule")}
        </button>
      </>}
    </div>
  </div>;
}

const platformNotes = new Map([
  ["qq", "groupQQ"], ["feishu", "groupLark"], ["lark", "groupLark"], ["dingtalk", "groupDingTalk"], ["wecom", "groupWeCom"],
]);
function knownGroupName(names: Record<string,string> | undefined, id: string) {
  return names && Object.hasOwn(names, id) ? names[id] || undefined : undefined;
}

function GroupSettings({ chat, groups, locked, onChange, defaults, row, instanceId, write, selection, select }: {
  chat: NonNullable<MiBoChannelView["groupChat"]>; groups: MiBoGroupChatSettings[];
  defaults?: Defaults; row: MiBoChannelView; instanceId: string; write: Write;
  selection?: string; select: (id: string) => void;
  locked: boolean; onChange: (groups: MiBoGroupChatSettings[]) => void;
}) {
  const id = useId();
  const platformNote = platformNotes.get(row.id);
  const options = [...new Set([...chat.knownGroupIds, ...chat.groups.map(g => g.groupId), ...groups.map(g => g.groupId)])];
  const groupId = selection && options.includes(selection) ? selection : chat.lastGroupId ?? options[0];
  const group = groups.find(g => g.groupId === groupId);
  // Pin the initially displayed group even when discovery finishes after opening.
  useEffect(() => {
    if (groupId && groupId !== selection) select(groupId);
  }, [groupId, selection, select]);
  function edit(patch: Partial<GroupEdit>) {
    if (!groupId || locked) return;
    select(groupId);
    const next = { ...(group ?? { groupId, duties: "" }), ...patch };
    onChange(group ? groups.map(g => g.groupId === groupId ? next : g) : [...groups, next]);
  }
  const [advanced, setAdvanced] = useState(false);
  const receivesAll = group?.receiveMode === "all";
  return <div className="grid min-w-0 gap-3 border-t border-border pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{label("groupTitle")}</h3>
      {groupId && <button type="button" className={action} aria-haspopup="dialog" aria-expanded={advanced} onClick={() => setAdvanced(true)}>
        {label("groupAdvanced")}
      </button>}
    </div>
    {!groupId ? <>
      <p className="text-xs text-text-muted">{label(row.groupMentionsOpen ? "qqGroupDiscover" : "groupDiscover")}</p>
      {platformNote && <p className="text-xs text-text-muted">{label(platformNote)}</p>}
    </> : <>
      <div className="mintbot-setting-field">
        <label htmlFor={id + "-group"}>{label("groupSelector")}</label>
        <Select id={id + "-group"} block borderless menuClassName="mintbot-settings-options" value={groupId} disabled={locked} onChange={select}
          options={options.map(value => {
            const name = knownGroupName(chat.groupNames, value);
            const duplicate = name && options.some(other => other !== value && knownGroupName(chat.groupNames, other) === name);
            return {
              value, label: duplicate ? name + " · " + value.slice(-8) : name ?? value,
              prefix: value === chat.lastGroupId ? label("groupRecent") : name ? undefined : label("groupNameFallback"),
            };
          })} />
      </div>
      <GroupDuties value={group ?? {}} defaults={defaults} qq={row.id === "qq"} locked={locked} onChange={edit} />
      {chat.capabilities?.receiveAll && <div className="grid gap-2">
        <div className="flex items-center justify-between gap-3">
          <div className="mintbot-setting-field">
            <span>{label("groupReceiveAll")}</span>
            <small>{label(row.id === "qq" ? "groupReceiveAllHintQQ" :
              row.id === "feishu" || row.id === "lark" ? "groupReceiveAllHintLark" : "groupReceiveAllHint")}</small>
          </div>
          <Toggle ariaLabel={label("groupReceiveAll")} checked={receivesAll} disabled={locked}
            onChange={enabled => edit(enabled ? { receiveMode: "all" } : { receiveMode: "mentions", replyMode: "mentions" })} />
        </div>
        {receivesAll && (chat.capabilities.modelReply ? <div className="flex items-center justify-between gap-3">
          <div className="mintbot-setting-field">
            <span>{label("groupModelReply")}</span>
            <small>{label("groupModelReplyHint")}</small>
          </div>
          <Toggle ariaLabel={label("groupModelReply")} checked={group?.replyMode === "model"} disabled={locked}
            onChange={enabled => edit({ replyMode: enabled ? "model" : "mentions" })} />
        </div> : <p className="text-xs text-text-secondary">{label("groupContextOnly")}</p>)}
      </div>}
      {advanced && <ConnectionDialog key={groupId} title={label("groupAdvanced")} close={() => setAdvanced(false)}>
        <p className="text-xs text-text-secondary">{label("groupHint")}</p>
        <p className="text-xs text-text-secondary">{label("groupAutoCompact")}</p>
        {platformNote && <p className="text-xs text-text-muted">{label(platformNote)}</p>}
        {defaults && <p className="text-xs text-text-secondary">{label("groupOverrideHint")}</p>}
        <details className="space-y-2">
          <SettingsSummary className="text-xs text-text-secondary">{label("groupIdDetails")}</SettingsSummary>
          <code className="select-text break-all">{groupId}</code>
        </details>
        <GroupFields value={group ?? {}} defaults={defaults} legacy={!defaults} locked={locked} onChange={edit} />
        {defaults?.tools && <GroupResourcesPanel key={row.revision + "-resources"}
          active={chat.groups.find(entry => entry.groupId === groupId)?.tools ?? defaults.tools}
          locked={locked} target={{ id: row.id, groupId, instanceId, revision: row.revision }} />}
        <div className="grid gap-2 border-t border-border pt-3">
          {defaults && <GroupClear key={row.revision} locked={locked} write={write}
            target={{ id: row.id, groupId, instanceId, revision: row.revision }} />}
          {group && <div><button type="button" className={action} disabled={locked} data-tone="quiet"
            onClick={() => onChange(groups.filter(g => g.groupId !== groupId))}>{label("groupReset")}</button></div>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <small className="text-text-secondary">{label("groupAdvancedDraft")}</small>
          <button type="button" className={action} onClick={() => setAdvanced(false)}>{uiText("common.done")}</button>
        </div>
      </ConnectionDialog>}
    </>}
  </div>;
}

function LocalQr({ content }: { content: string }) {
  const [image, setImage] = useState<string>();
  useEffect(() => {
    let active = true;
    // qrContent is opaque text, never a resource URL for the browser to load.
    void QRCode.toDataURL(content, { width: 208, margin: 4, errorCorrectionLevel: "M" })
      .then(data => { if (active) setImage(data); }, () => { if (active) setImage(""); });
    return () => { active = false; };
  }, [content]);
  if (image === "") return <span role="alert">{label("qrError")}</span>;
  return image ? <img width={208} height={208} className="max-w-full rounded-lg" src={image} alt={label("pending")} /> : null;
}

function WeixinPin({ target, write, busy }: {
  target: Omit<MiBoWeixinLoginPin, "pin">; write: Write; busy: boolean;
}) {
  const [pin, setPin] = useState("");
  const [failed, setFailed] = useState(false);
  const valid = /^\d{1,12}$/u.test(pin);
  async function submit() {
    if (!valid || busy) return;
    setPin(""); setFailed(false);
    const ok = await write(() => window.electronAPI.mintBot.submitWeixinLoginPin({ ...target, pin }));
    if (!ok) setFailed(true);
  }
  return <>
    <div className="flex items-center gap-2">
      <input type="password" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={12}
        className="em-input min-w-0 px-3 py-2" disabled={busy} aria-label={label("pin_required")}
        value={pin} onChange={e => setPin(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void submit(); } }} />
      <button type="button" className={action} disabled={busy || !valid} onClick={() => void submit()}>
        {uiText("common.confirm")}
      </button>
    </div>
    {failed && <span role="alert">{label("pinError")}</span>}
  </>;
}

function WeixinLogin({ row, instanceId, busy, dirty, write }: {
  row: MiBoChannelView; instanceId: string; busy: boolean; dirty: boolean; write: Write;
}) {
  const api = window.electronAPI.mintBot;
  const [failed, setFailed] = useState(false);
  const [requested, setRequested] = useState<number>();
  const [operation, setOperation] = useState<"begin" | "cancel">();
  const operationActive = useRef(false);
  const locale = useUiLocale();
  const linked = row.configuredSecrets.includes("botToken");
  const login = row.login;
  const replacing = row.enabled && row.status === "error";
  async function change(cancel: boolean) {
    if (busy || dirty || operationActive.current || (!cancel && row.enabled && !replacing)) return;
    setFailed(false);
    if (cancel && !login?.loginId) { setFailed(true); return; }
    operationActive.current = true;
    setOperation(cancel ? "cancel" : "begin");
    try {
      const revision = !cancel && replacing ? await applyConnectionAction(row, instanceId, write, "stop") : row.revision;
      if (revision === undefined) { setFailed(true); return; }
      const target = { instanceId, revision };
      const ok = await write(cancel && login
        ? () => api.cancelWeixinLogin({ ...target, loginId: login.loginId })
        : () => api.beginWeixinLogin(target));
      if (ok) setRequested(cancel ? undefined : revision);
      else setFailed(true);
    } finally { operationActive.current = false; setOperation(undefined); }
  }
  return <div className="grid justify-items-start gap-2 text-xs text-text-secondary">
    {login && login.state !== "error" ? <>
      {login.state === "pending" && login.qrContent && <LocalQr key={login.qrContent} content={login.qrContent} />}
      <span role="status">{label(login.state === "pending" && !login.qrContent ? "waitResponse" : login.state)}</span>
      {login.state === "pin_required" && (login.loginId && login.challengeId
        ? <WeixinPin key={[row.revision, login.loginId, login.challengeId].join(":")} write={write} busy={busy}
          target={{ instanceId, revision: row.revision, loginId: login.loginId, challengeId: login.challengeId }} />
        : <span role="alert">{label("pinError")}</span>)}
      <button type="button" className={action} disabled={busy || !!operation || !login.loginId} onClick={() => void change(true)}>{label("cancelScan")}</button>
    </> : <>
      {dirty ? <span>{label("beforeScanDraft")}</span> : row.enabled && !replacing
        ? <span>{label("beforeScan")}</span> : linked && <span>{label("replaceHint")}</span>}
      <button type="button" className={action} disabled={busy || !!operation || (row.enabled && !replacing) || dirty}
        onClick={() => void change(false)}>{label(linked ? "replace" : "scan")}</button>
      {!login && requested !== undefined && row.revision === requested + 1 && linked && !dirty &&
        <span role="status" className="text-success">{label(row.enabled && row.ownerSenderId
          ? "scanOwnerLinked" : row.pairingSenderId ? "scanIdentified" : "scanSuccess")}</span>}
    </>}
    {operation && <span role="status">{label(operation === "begin" ? "waitResponse" : "cancellingScan")}</span>}
    {(failed || login?.state === "error") && <span role="alert">
      {locale === "zh-CN" && login?.error ? login.error : label("scanError")}
    </span>}
  </div>;
}

// A pairing identity comes from the host, never from app IDs, bot IDs or a group event.
function ownerCandidate(row: MiBoChannelView) {
  if (row.id === "qq" || row.ownerSenderId || row.autoWake === undefined || row.login) return;
  if (row.pairingSenderId && validMiBoSenderId(row.pairingSenderId)) return row.pairingSenderId;
  if (row.enabled && row.status === "connected" && row.lastSenderDirect === true &&
      row.lastSenderId && validMiBoSenderId(row.lastSenderId)) return row.lastSenderId;
}

// The host issues and consumes this code; the renderer only displays its remaining lifetime.
function QQPairingCode({ code, expiresAt }: NonNullable<MiBoChannelView["qqPairing"]>) {
  const [now, setNow] = useState(Date.now);
  const codeInput = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const remaining = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  useEffect(() => {
    if (!remaining) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, expiresAt - (remaining - 1) * 1000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [remaining, expiresAt]);
  async function copy() {
    if (Date.now() >= expiresAt) { setNow(Date.now()); return; }
    try { await navigator.clipboard.writeText(code); setCopied(true); }
    catch { codeInput.current?.focus(); codeInput.current?.select(); }
  }
  if (!remaining) return <small role="status" className="text-xs text-text-secondary">{label("qqPairExpired")}</small>;
  return <div className="grid gap-1">
    <label className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
      <span>{label("qqPairCode")}</span>
      <input ref={codeInput} readOnly value={code} onFocus={e => e.currentTarget.select()}
        className="em-input w-24 px-2 py-1 text-center font-mono text-base tracking-wider text-text-primary" />
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={action} onClick={() => void copy()}>{uiText(copied ? "common.copied" : "common.copy")}</button>
      <small className="tabular-nums text-text-secondary">{uiText("mintbot.connections.qqPairRemaining", { seconds: remaining })}</small>
    </div>
    <small className="text-text-secondary">{label("qqOwnerPending")}</small>
  </div>;
}

function useOwnerPrompt(row: MiBoChannelView, ready: boolean) {
  const candidate = ownerCandidate(row);
  const previous = useRef(candidate);
  const offered = useRef(false);
  const [offer, setOffer] = useState<{ sender: string; revision: number }>();
  useEffect(() => {
    const fresh = candidate && candidate !== previous.current;
    previous.current = candidate;
    if (!ready || !candidate || (offer && (candidate !== offer.sender || row.revision !== offer.revision))) {
      setOffer(undefined);
    } else if (fresh && !offered.current && !document.hidden) {
      // Never change the identity underneath a visible confirmation.
      offered.current = true;
      setOffer({ sender: candidate, revision: row.revision });
    }
  }, [candidate, ready, row.revision, offer]);
  return {
    sender: ready && offer?.revision === row.revision && candidate === offer.sender ? candidate : undefined,
    dismiss: () => setOffer(undefined),
  };
}

type Guide = (channel?: string) => void;
function channelName(row: MiBoChannelView) {
  return uiI18n.exists("mintbot.connections." + row.id) ? label(row.id) : row.name;
}
function channelStatus(row: MiBoChannelView) {
  return label(row.login && waiting(row) ? row.login.state : row.status);
}
function ChannelSettings({ row, instanceId, busy, write, unavailable, target, defaults, guide, active, panelId, reportDraft }: {
  active: boolean; panelId: string; reportDraft: (id: string, dirty: boolean) => void;
  guide?: Guide;
  defaults?: Defaults;
  target?: ConnectionTarget;
  row: MiBoChannelView; instanceId: string; busy: boolean; write: Write; unavailable: boolean;
}) {
  const locale = useUiLocale();
  const id = useId();
  const senderList = useRef<HTMLDetailsElement>(null);
  const credentialFields = useRef<HTMLDivElement>(null);
  const handledTarget = useRef<ConnectionTarget | undefined>(undefined);
  const [clearRevision, setClearRevision] = useState<number>();
  const [groupSelection, setGroupSelection] = useState<string>();
  const [clearFailed, setClearFailed] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [feedback, setFeedback] = useState<"saving" | "error" | "saved" | "unbound" | "credentialCleared" | "stopped" | "retryStarted">();
  const connectionWriting = useRef(false);
  const [confirmUnlink, setConfirmUnlink] = useState<number>();
  const [connectionFeedback, setConnectionFeedback] = useState<{ action: ConnectionAction; phase: "pending" | "failed" | "done"; revision: number }>();
  const dirty = !!draft;
  useEffect(() => {
    reportDraft(row.id, dirty);
    return () => reportDraft(row.id, false);
  }, [row.id, dirty, reportDraft]);
  useEffect(() => {
    if (!active || unavailable) { setClearRevision(undefined); setConfirmUnlink(undefined); return; }
    if (target === handledTarget.current) return;
    handledTarget.current = target;
    // Snapshot the revision for this navigation, never re-arm a stale confirmation on refresh.
    setClearRevision(target?.clear ? row.revision : undefined);
    setClearFailed(false);
  }, [active, row.revision, target, unavailable]);
  const stale = !!draft && draft.revision !== row.revision;
  const staged = draft && !stale ? draft : startDraft(row);
  // Removing a required credential has a valid save path: stop the connection in the same write.
  const stoppingForCredential = staged.clearSecrets.some(key => row.fields.some(field => field.key === key && field.required));
  const current = stoppingForCredential && staged.enabled ? { ...staged, enabled: false } : staged;
  const { allowedSenders, issue, changingBot } = prepare(row, draft && stale ? draft : current);
  useEffect(() => {
    if (senderList.current && changingBot && row.allowedSenders.length) senderList.current.open = true;
  }, [changingBot, row.allowedSenders.length, active]);
  const ownerPrompt = useOwnerPrompt(row, active && !unavailable && !busy && !draft &&
    (row.allowedSenders.length < limits.senders || row.allowedSenders.includes(ownerCandidate(row) ?? "")));
  // A failed read hides stale account and QR data without discarding another channel’s edits.
  if (unavailable) return null;
  const locked = busy || waiting(row) || stale;
  const connected = row.status === "connected";
  const needsConnection = !row.enabled || row.status === "error";
  const connectionDraft = needsConnection && !stoppingForCredential && draft && !stale
    ? { ...current, enabled: true } : undefined;
  const readyDraft = connectionDraft && !prepare(row, connectionDraft).issue;
  const provider = uiI18n.exists("mintbot.connections." + row.id);
  const name = channelName(row);
  const configured = row.configuredSecrets.length > 0 || Object.values(row.values).some(Boolean);
  const canRetry = row.fields.every(field => !field.required ||
    (field.secret ? row.configuredSecrets.includes(field.key) : !!row.values[field.key]));
  const connectionResult = connectionFeedback?.phase === "pending" || connectionFeedback?.revision === row.revision
    ? connectionFeedback : undefined;
  const hint = provider ? label((row.id === "lark" ? "feishu" : row.id) + "Hint") : row.description;
  const lastSender = changingBot || draft && draft.revision !== row.revision ? undefined : row.lastSenderId;
  const ownerOnly = hasOwnerBinding(row);
  const candidate = changingBot ? undefined : ownerCandidate(row);
  const paired = changingBot || row.login || row.ownerSenderId ? undefined : row.pairingSenderId;
  const stamp = (time: number) => formatDate(time, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  function change(patch: Partial<Draft>) {
    setDraft({ ...staged, ...patch });
    setFeedback(undefined); setConnectionFeedback(undefined);
  }
  async function save(connect = false) {
    if (locked || !draft || (connect && !readyDraft)) return;
    const submission = connect ? connectionDraft : current;
    if (!submission) return;
    const { allowedSenders, values, issue, groups, groupForwarding } = prepare(row, submission);
    if (issue) return;
    setFeedback("saving");
    const ok = await write(async () => {
      const next = await window.electronAPI.mintBot.saveHostConnection({
        id: row.id, instanceId, revision: draft.revision, enabled: submission.enabled, values, allowedSenders,
        ...(groupForwarding && { groupForwarding }),
        ...(groups && { groupChat: { groups, ...(defaults?.tools && { toolsEdited: true as const }) } }),
        ...(draft.autoWake !== undefined && { autoWake: draft.autoWake }),
        ...(draft.clearSecrets.length ? { clearSecrets: draft.clearSecrets } : {}),
      });
      const updated = next.channels.find(channel => channel.id === row.id);
      if (!updated || updated.revision <= draft.revision || updated.enabled !== submission.enabled ||
        (!submission.enabled && updated.status !== "disabled") ||
        draft.clearSecrets.some(key => updated.configuredSecrets.includes(key)) ||
        (draft.autoWake !== undefined && updated.autoWake !== draft.autoWake)) throw new Error("save unconfirmed");
      if (groupForwarding && (updated.groupForwarding?.enabled !== groupForwarding.enabled ||
        JSON.stringify(updated.groupForwarding.rules) !== JSON.stringify(groupForwarding.rules))) throw new Error("forwarding save unconfirmed");
      if (groups && (!updated.groupChat || updated.groupChat.groups.length !== groups.length || groups.some(expected =>
        !updated.groupChat?.groups.some(g => g.groupId === expected.groupId && samePolicy(g, expected) &&
          (g.receiveMode ?? "mentions") === (expected.receiveMode ?? "mentions") &&
          (g.replyMode ?? "mentions") === (expected.replyMode ?? "mentions"))))) throw new Error("group save unconfirmed");
      return next;
    });
    if (ok) setDraft(undefined);
    setFeedback(ok ? (connect ? "retryStarted" : stoppingForCredential ? "credentialCleared" : row.enabled && !submission.enabled ? "stopped" : "saved") : "error");
  }

  function focusCredentials() {
    const scope = credentialFields.current;
    const firstMissing = row.fields.find(field => field.required && !current.values[field.key]?.trim() &&
      !(field.secret && row.configuredSecrets.includes(field.key) && !current.clearSecrets.includes(field.key)));
    const target = (firstMissing && document.getElementById(id + "-" + firstMissing.key)) ||
      scope?.querySelector<HTMLInputElement>("input:not([disabled])");
    if (target?.closest("details")) target.closest("details")!.open = true;
    target?.focus();
    scope?.scrollIntoView?.({ block: "nearest" });
  }

  async function changeConnection(action: ConnectionAction) {
    if (locked || draft || connectionWriting.current ||
        (action === "unlink" && confirmUnlink !== row.revision) || (action === "retry" && !canRetry)) return;
    connectionWriting.current = true;
    setConfirmUnlink(undefined); setFeedback(undefined);
    setConnectionFeedback({ action, phase: "pending", revision: row.revision });
    try {
      const revision = await applyConnectionAction(row, instanceId, write, action);
      setConnectionFeedback({ action, phase: revision === undefined ? "failed" : "done", revision: revision ?? row.revision });
    } finally { connectionWriting.current = false; }
  }

  // Bind the ID shown on this button, never a mutable "last sender" lookup at apply time.
  async function bindOwner(ownerSenderId: string) {
    if (row.id === "qq" || locked || draft || row.autoWake === undefined) return;
    const enabled = row.enabled || (row.id === "weixin" && !!ownerSenderId && ownerSenderId === paired);
    if (ownerOnly && ownerSenderId && (ownerSenderId !== candidate || row.ownerSenderId)) return;
    const previous = ownerOnly && !ownerSenderId ? row.allowedSenders.filter(id => id !== row.ownerSenderId) : row.allowedSenders;
    const senders = [...new Set([...previous, ...(ownerSenderId ? [ownerSenderId] : [])])];
    if (senders.length > limits.senders || !senders.every(validMiBoSenderId)) return;
    setFeedback("saving");
    const ok = await write(async () => {
      const next = await window.electronAPI.mintBot.saveHostConnection({
        instanceId, id: row.id, revision: row.revision, enabled, allowedSenders: senders, values: {}, ownerSenderId,
      });
      const updated = next.channels.find(item => item.id === row.id);
      if (!updated || updated.enabled !== enabled || updated.revision <= row.revision || (updated.ownerSenderId ?? "") !== ownerSenderId) throw new Error("binding unconfirmed");
      return next;
    });
    setFeedback(ok ? (ownerSenderId ? "saved" : "unbound") : "error");
  }
  async function clearHistory() {
    if (locked || !row.historyCount || clearRevision !== row.revision) return;
    setClearRevision(undefined); setClearFailed(false);
    const ok = await write(() => window.electronAPI.mintBot.clearHostConnectionHistory({
      instanceId, id: row.id, revision: row.revision, confirmed: true,
    }));
    setClearFailed(!ok);
  }
  const credentials = <div ref={credentialFields} className="grid gap-3">
    <ConnectionScreenshot key={row.revision} channel={row} values={current.values} clearing={current.clearSecrets}
      disabled={locked} onFill={values => change({ values })} />
    {row.fields.map(field => {
      const configured = field.secret && row.configuredSecrets.includes(field.key);
      const clearing = current.clearSecrets.includes(field.key);
      const inputId = id + "-" + field.key;
      const fieldProps = {
        id: inputId, value: current.values[field.key] ?? "", maxLength: limits.value, spellCheck: false,
        className: "em-input w-full min-w-0 px-3 py-2", disabled: locked || clearing,
        "aria-required": current.enabled && field.required && (!configured || clearing),
        placeholder: clearing ? label("clearing") : field.label,
        onChange: (e: React.ChangeEvent<HTMLInputElement>) => change({ values: { ...current.values, [field.key]: e.target.value } }),
      };
      return <div className="mintbot-setting-field" key={field.key}>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={inputId}>{field.label}
            {field.required && !configured && <span className="ml-2 text-xs text-text-muted">{label("mandatory")}</span>}
            {configured && !clearing && <span className="ml-2 text-xs text-text-muted">{label("retained")}</span>}
            {!field.required && !configured && <span className="ml-2 text-xs text-text-muted">{label("optional")}</span>}
          </label>
          {configured && <button type="button" data-tone={clearing ? "quiet" : "danger"} className={action} disabled={locked}
            onClick={() => change({ clearSecrets: clearing ? current.clearSecrets.filter(k => k !== field.key)
              : [...current.clearSecrets, field.key], values: { ...current.values, [field.key]: "" } })}>
            {label(clearing ? "undoClear" : "clearKey")}
          </button>}
        </div>
        {field.secret ? <SecretInput {...fieldProps} configured={configured && !clearing}
          aria-description={configured && !clearing ? uiText("mintbot.providerKeyReplacement") : undefined} />
          : <input {...fieldProps} type="text" autoComplete="off" />}
        {field.hint && !provider && <small>{field.hint}</small>}
      </div>;
    })}
  </div>;
  return <section id={panelId} data-connection-draft={draft ? "" : undefined} hidden={!active}
    className="mibo-platform-card min-w-0 rounded-[var(--radius-lg)] bg-surface-alt" aria-label={name}>
    {active && <header className="flex items-center justify-between gap-3 px-3 py-3 text-sm">
      <h3 className="min-w-0 break-words font-medium">{name}</h3>
      <span className={"flex shrink-0 items-center gap-1.5 text-xs " + statusColors[row.status]}>
        <span className="size-1.5 rounded-full bg-current" />{channelStatus(row)}
      </span>
    </header>}
    {ownerPrompt.sender && <Modal tier="modal" onClose={ownerPrompt.dismiss} overlayClassName="bg-black/40">
      <section className="mintbot-panel mintbot-confirm" role="dialog" aria-modal="true" aria-labelledby={id + "-confirm"}>
        <h2 id={id + "-confirm"}>{uiText("mintbot.connections.confirmTitle", { platform: name })}</h2>
        <code className="select-text break-all">{ownerPrompt.sender}</code>
        <p>{label(row.id === "weixin" && !row.enabled ? "enableAndLink" : "ownerHint")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="settings-action" data-tone="quiet" onClick={ownerPrompt.dismiss}>{uiText("environment.later")}</button>
          <button type="button" className="settings-action" data-tone="accent" onClick={() => {
            if (!ownerPrompt.sender) return;
            ownerPrompt.dismiss();
            void bindOwner(ownerPrompt.sender);
          }}>{label("confirmOwner")}</button>
        </div>
      </section>
    </Modal>}
    {active && confirmUnlink === row.revision && <Modal tier="modal" onClose={() => setConfirmUnlink(undefined)} overlayClassName="bg-black/40">
      <section className="mintbot-panel mintbot-confirm" role="dialog" aria-modal="true" aria-labelledby={id + "-unlink"}>
        <h2 id={id + "-unlink"}>{label(row.id === "weixin" ? "weixinDisconnect" : "unlinkPlatform")}</h2>
        <p>{label("unlinkPlatformHint")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={action} onClick={() => setConfirmUnlink(undefined)}>{uiText("common.cancel")}</button>
          <button type="button" className={action} data-tone="danger" disabled={locked || dirty}
            onClick={() => void changeConnection("unlink")}>{label("unlinkPlatformConfirm")}</button>
        </div>
      </section>
    </Modal>}
    {active && <form noValidate className={"grid min-w-0 gap-3 px-3 pt-1 text-sm " + (row.historyCount === undefined ? "pb-5" : "pb-2.5")} onSubmit={e => { e.preventDefault(); void save(); }}>
        <div data-connection-actions className="grid gap-2">
          {row.id === "weixin" && <WeixinLogin row={row} instanceId={instanceId} write={write} dirty={dirty} busy={busy} />}
        <div className="flex flex-wrap items-center gap-2">
          {needsConnection && (readyDraft
            ? <button type="button" className={action + " btn-accent"} disabled={locked} onClick={() => void save(true)}>{label("saveConnect")}</button>
            : canRetry && !dirty && (!row.enabled || row.id !== "weixin")
              ? <button type="button" className={action + " btn-accent"} disabled={locked} onClick={() => void changeConnection("retry")}>
                  {label("retryConnection")}
                </button>
              : row.id !== "weixin" && !canRetry &&
                <button type="button" className={action + " btn-accent"} disabled={locked}
                  onClick={focusCredentials}>{label("setupConnect")}</button>)}
          {row.enabled && <button type="button" className={action} disabled={locked || dirty}
            onClick={() => void changeConnection("stop")}>{label("stopConnection")}</button>}
          {(configured || row.ownerSenderId) && <button type="button" className={action} data-tone="danger" disabled={locked || dirty}
            onClick={() => setConfirmUnlink(row.revision)}>{label(row.id === "weixin" ? "weixinDisconnect" : "unlinkPlatform")}</button>}
          {feedback === "retryStarted" && <small className="text-xs text-success" role="status">{label("retryStarted")}</small>}
          {connectionResult && <small className={"text-xs " + (connectionResult.phase === "done" ? "text-success" : "text-text-secondary")}
            role={connectionResult.phase === "failed" ? "alert" : "status"}>
            {label(connectionResult.phase === "failed" ? "saveError" : connectionResult.phase === "pending"
              ? (connectionResult.action === "retry" ? "connecting" : "disconnecting")
              : connectionResult.action === "retry" ? "retryStarted"
              : connectionResult.action === "unlink" ? "platformUnlinked" : "connectionStopped")}
          </small>}
        </div>
        {row.id === "qq" && connected && row.enabled && !changingBot && (row.ownerSenderId
          ? <span role="status" className="text-xs text-success">{uiText("mintbot.connections.ownerBound", { platform: name })}</span>
          : row.qqPairing && <QQPairingCode key={row.qqPairing.expiresAt + ":" + row.qqPairing.code} {...row.qqPairing} />)}
        {row.status !== "disabled" && (row.error || row.status === "error") && <p className="text-xs" role="alert">
          {locale === "zh-CN" && row.error ? row.error : label("errorHint")}
        </p>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 basis-52 text-xs text-text-secondary">{hint}</p>
          {guide && provider && <button type="button" className={action} disabled={busy} onClick={() => guide(row.id)}>
            {label("guidePlatform")}
          </button>}
        </div>
        <div className="flex items-center justify-between gap-3">
          <span>{label("enable")}</span>
          <Toggle checked={connected && current.enabled} ariaLabel={label("enable")} disabled={locked || !connected || stoppingForCredential} onChange={enabled => { if (connected) change({ enabled }); }} />
        </div>
        {row.autoWake !== undefined && <div className="flex items-center justify-between gap-3">
          <div className="mintbot-setting-field"><span>{label("wake")}</span>
            {current.autoWake === false && <small>{label("poll")}</small>}
          </div>
          <Toggle checked={current.autoWake !== false} ariaLabel={label("wake")} disabled={locked || !connected} onChange={autoWake => change({ autoWake })} />
        </div>}
        {row.id === "weixin" ? <details className="min-w-0 space-y-2">
          <SettingsSummary className="text-xs text-text-secondary">{label("manualToken")}</SettingsSummary>
          {credentials}
        </details> : credentials}
        {row.id === "qq" ? null : ownerOnly ? <div className="mintbot-setting-field">
          {changingBot ? <small>{label("replaceOwner")}</small> : row.ownerSenderId ?
            <div className="flex items-center justify-between gap-3">
              <span>{uiText("mintbot.connections.ownerBound", { platform: name })}</span>
              {row.id !== "weixin" && <button type="button" className={action} disabled={locked || !!draft}
                onClick={() => void bindOwner("")}>{label("unbindOwner")}</button>}
            </div>
            : candidate ? <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-text-secondary">{label("pairedAccount")} <code className="break-all">{candidate}</code></span>
              <button type="button" className={action} disabled={locked || !!draft ||
                (!allowedSenders.includes(candidate) && allowedSenders.length >= limits.senders)}
                onClick={() => void bindOwner(candidate)}>{label("confirmOwner")}</button>
            </div> : <small>{label(row.id === "weixin" ? "weixinOwnerPending" : "ownerPending")}</small>}
        </div> : <div className="mintbot-setting-field">
          {!allowedSenders.length && !lastSender && !paired && <small>{label("discover")}</small>}
          {paired && row.autoWake !== undefined && validMiBoSenderId(paired) && paired !== lastSender &&
            <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
              <span>{label("pairedAccount")}</span><code className="select-text break-all">{paired}</code>
              <button type="button" className={action + " btn-accent"}
                disabled={locked || !!draft || (!allowedSenders.includes(paired) && allowedSenders.length >= limits.senders)}
                onClick={() => void bindOwner(paired)}>{label("asOwner")}</button>
            </div>}
          {row.ownerSenderId && <div className="flex flex-wrap items-center gap-2 text-xs text-success">
            <span>{label("owner")}</span><code className="select-text break-all">{row.ownerSenderId}</code>
            {row.id !== "weixin" && <button type="button" className={action} disabled={locked || !!draft}
              onClick={() => void bindOwner("")}>{label("unlink")}</button>}
          </div>}
          {lastSender && lastSender !== row.ownerSenderId && <div key={lastSender} className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
            <span>{label("latest")}</span><code className="select-text break-all">{lastSender}</code>
            {row.autoWake !== undefined && !row.ownerSenderId && validMiBoSenderId(lastSender) &&
              (lastSender === paired || (row.lastSenderDirect ?? !row.groupChat)) &&
              <button type="button" className={action + " btn-accent"}
                disabled={locked || !!draft || (!allowedSenders.includes(lastSender) && allowedSenders.length >= limits.senders)}
                onClick={() => void bindOwner(lastSender)}>{label("asOwner")}</button>}
            {validMiBoSenderId(lastSender) && !allowedSenders.includes(lastSender) && <button type="button" className={action}
              disabled={locked || allowedSenders.length >= limits.senders} onClick={() => change({ senders: [...allowedSenders, lastSender].join("\n") })}>
              {row.autoWake !== undefined ? label("regular") : uiText("ui.TodoButton.add")}
            </button>}
          </div>}
          {row.autoWake !== undefined && !row.ownerSenderId && (paired || (lastSender && (row.lastSenderDirect ?? !row.groupChat))) && <small>{label("ownerHint")}</small>}
          <details className="min-w-0 space-y-2" ref={senderList}>
            <SettingsSummary className="text-text-secondary">{label("senders")} · {allowedSenders.length}</SettingsSummary>
            <textarea rows={2} id={id + "-senders"} aria-label={label("senders")} className="em-input w-full min-w-0 resize-y px-3 py-2" value={current.senders}
              disabled={locked} spellCheck={false} placeholder={label("senderHint")} onChange={e => change({ senders: e.target.value })} />
            {(row.lastReceivedAt || row.lastReplyAt) ? <small className="flex flex-wrap gap-x-4">
              {row.lastReceivedAt && <span>{label("received")} {stamp(row.lastReceivedAt)}</span>}
              {row.lastReplyAt && <span>{label("replied")} {stamp(row.lastReplyAt)}</span>}
            </small> : null}
          </details>
        </div>}
        {row.id !== "weixin" && row.groupChat && !changingBot && <GroupSettings defaults={defaults} row={row} write={write} instanceId={instanceId} chat={row.groupChat} groups={current.groups ?? row.groupChat.groups}
          selection={groupSelection} select={setGroupSelection} locked={locked} onChange={groups => change({ groups })} />}
        {row.id !== "weixin" && row.groupChat && row.groupForwarding && !changingBot && <GroupForwarding
          value={current.groupForwarding ?? row.groupForwarding} locked={locked} onChange={groupForwarding => change({ groupForwarding })} />}
        <div className="flex flex-wrap items-center justify-end gap-2">
            {draft && <button type="button" className={action} data-tone="quiet" disabled={busy}
              onClick={() => { setDraft(undefined); setFeedback(undefined); }}>{label("discard")}</button>}
            <button type="submit" className={action + " btn-accent"} disabled={locked || !draft || !!issue}>
              {feedback === "saving" ? uiText("pi.saving") : current.enabled === row.enabled ? uiText("mintbot.connections.saveChannel", { name })
                : label(current.enabled ? "connect" : "disconnect")}
            </button>
        </div>
        {stoppingForCredential && <small className="text-xs text-text-secondary">{label("clearCredentialStops")}</small>}
        {(issue || feedback === "error") && <small className="text-xs" role="alert">{issue || label("saveError")}</small>}
        {(feedback === "saved" || feedback === "unbound" || feedback === "credentialCleared" || feedback === "stopped") &&
          <small role="status" className="text-xs text-success">{feedback === "saved" ? uiText("ui.EditorPanel.saved") :
            label(feedback === "unbound" ? "ownerUnbound" : feedback === "credentialCleared" ? "credentialCleared" : "connectionStopped")}</small>}
        {row.historyCount !== undefined && <div className="grid gap-2 border-t border-border pt-1.5 text-xs text-text-secondary">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{uiText("mintbot.connections.history", { name, count: row.historyCount })}</span>
            {clearRevision !== row.revision && <button type="button" className={action} data-tone="danger" disabled={locked || !row.historyCount}
              onClick={() => { setClearRevision(row.revision); setClearFailed(false); }}>{label("clearHistory")}</button>}
          </div>
          {clearRevision === row.revision && <>
            <p role="alert">{uiText("mintbot.connections.clearPrompt", { name })}</p>
            <div className="flex justify-end gap-2">
              <button type="button" className={action} disabled={busy} onClick={() => setClearRevision(undefined)}>{uiText("common.cancel")}</button>
              <button type="button" className={action} data-tone="danger" disabled={locked || !row.historyCount} onClick={() => void clearHistory()}>{label("clearConfirm")}</button>
            </div>
          </>}
          {clearFailed && <span role="alert">{label("clearFailed")}</span>}
        </div>}
    </form>}
  </section>;
}

type SettingsProps = { instanceId?: string; target?: ConnectionTarget; onGuidedChat?: () => void };
const connectionPlatforms = ["weixin", "qq", "feishu", "dingtalk", "wecom", "lark"];
function connectionOrder(id: string) {
  const index = connectionPlatforms.indexOf(id);
  return index === -1 ? connectionPlatforms.length : index;
}

export function MiBoConnectionsSettings({ instanceId, target, onGuidedChat }: SettingsProps) {
  return <BoundConnections onGuidedChat={onGuidedChat} key={instanceId ?? "local"} instanceId={instanceId} target={target} />;
}

function GroupTraffic({ rows, names }: { rows: NonNullable<MiBoHostConnections["groupTraffic"]>; names?: Record<string,string> }) {
  const stamp = (time: number) => formatDate(time, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const ordered = [...rows].sort((a, b) => (b.alert?.lastAt ?? 0) - (a.alert?.lastAt ?? 0) || b.lastAt - a.lastAt);
  const warned = !!ordered[0]?.alert;
  const [expanded, setExpanded] = useState(warned);
  const title = label("trafficTitle");
  return <section aria-label={title} className="grid min-w-0 gap-2 rounded-[var(--radius-lg)] bg-surface-alt p-3 text-xs">
    <button type="button" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}
      className="flex flex-wrap items-center gap-2 text-left text-text-primary">
      <ChevronRight aria-hidden size={14} className={expanded ? "rotate-90" : ""} />
      <span className="font-medium">{title}</span>
      {warned && <span className="flex items-center gap-1 text-warning">
        <TriangleAlert aria-hidden size={14} />
        {uiText("mintbot.connections.trafficAlert", { time: stamp(ordered[0]!.alert!.lastAt) })}
      </span>}
    </button>
    {expanded && <>
      <p className="text-text-secondary">{label("trafficHint")}</p>
      <ul className="grid max-h-64 min-w-0 gap-1 overflow-y-auto">
        {ordered.map(({ groupId, received, blocked, lastAt, alert }) => <li key={groupId}
          className={"grid min-w-0 gap-1 rounded-[var(--radius-lg)] p-2 " + (alert ? "bg-warning-soft" : "bg-surface")}>
          <div className="flex flex-wrap justify-between gap-x-2">
            <bdi className="min-w-0 break-words">{knownGroupName(names, groupId) ?? uiText("mintbot.connections.trafficRoom", { id: groupId })}</bdi>
            <span className="tabular-nums">{uiText("mintbot.connections.trafficTotal", { received, blocked })}</span>
          </div>
          {alert && <div className="flex flex-wrap justify-between gap-x-2 font-medium">
            <span>{alert.kind === "member" ? uiText("mintbot.connections.trafficMember", { count: alert.count })
              : uiText("mintbot.connections.trafficGroup", { count: alert.count })}</span>
          </div>}
          <div className="flex flex-wrap justify-between gap-x-2 text-text-secondary">
            {alert && <span>{uiText("mintbot.connections.trafficAlert", { time: stamp(alert.lastAt) })}</span>}
            <span>{uiText("mintbot.connections.trafficLast", { time: stamp(lastAt) })}</span>
          </div>
        </li>)}
      </ul>
    </>}
  </section>;
}

function BoundConnections({ instanceId, target, onGuidedChat }: SettingsProps) {
  useUiLocale();
  const [host, setHost] = useState<MiBoHostConnections>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const panel = useId();
  const [selection, setSelection] = useState<string>();
  const [dirtyChannels, setDirtyChannels] = useState<Record<string, boolean>>({});
  const reportDraft = useCallback((id: string, dirty: boolean) => {
    setDirtyChannels(previous => !!previous[id] === dirty ? previous : { ...previous, [id]: dirty });
  }, []);
  useEffect(() => {
    if (target) setSelection(target.id);
  }, [target]);
  const page = useRef<HTMLDivElement>(null);
  const [guideError, setGuideError] = useState("");
  const [guiding, setGuiding] = useState(false);
  const pendingGuide = useRef(false);
  const retry = useRef<{ key: string; id: string; accepted: boolean } | undefined>(undefined);
  const generation = useRef(0);
  const writing = useRef(false);
  const bound = useRef(instanceId);
  const reading = useRef(false);
  const requested = useRef(false);
  const read = useCallback(async () => {
    if (writing.current || reading.current) { requested.current = true; return; }
    reading.current = true;
    const request = ++generation.current;
    try {
      const next = await window.electronAPI.mintBot.hostConnections();
      if (request !== generation.current) return;
      if (!next.instanceId || !Array.isArray(next.channels) || (bound.current && bound.current !== next.instanceId)) {
        setHost(undefined); setFailed(true); return;
      }
      bound.current = next.instanceId;
      setHost(next); setFailed(false);
    } catch {
      if (request === generation.current) setFailed(true);
    } finally {
      if (request === generation.current) {
        reading.current = false;
        if (requested.current) { requested.current = false; void read(); }
      }
    }
  }, []);
  useEffect(() => {
    void read();
    let timer: number | undefined;
    const refresh = () => {
      if (document.hidden || timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; if (!document.hidden) void read(); }, 180);
    };
    const stop = window.electronAPI.mintBot.onProviderSettingsChanged?.(refresh);
    const stopTraffic = window.electronAPI.mintBot.onGroupTrafficAlert?.(refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      ++generation.current; reading.current = requested.current = false;
      window.clearTimeout(timer); document.removeEventListener("visibilitychange", refresh); stop?.(); stopTraffic?.();
    };
  }, [read]);
  useEffect(() => {
    if (busy || !host) return;
    const fast = host.channels.some(c => waiting(c) || c.status === "connecting" || (c.enabled && (hasOwnerBinding(c) ? !c.ownerSenderId && !ownerCandidate(c) : !c.allowedSenders.length && !c.lastSenderId)));
    if (!fast && !host.channels.some(c => c.enabled)) return;
    const timer = window.setInterval(() => { if (!document.hidden && !reading.current) void read(); }, failed ? 15000 : fast ? 2000 : 12000);
    return () => window.clearInterval(timer);
  }, [host, busy, failed, read]);

  const write: Write = async operation => {
    if (writing.current) return false;
    writing.current = true; reading.current = false; setBusy(true);
    const request = ++generation.current;
    try {
      const next = await operation();
      if (request !== generation.current) return false;
      if (next.instanceId !== bound.current || !Array.isArray(next.channels)) {
        setHost(undefined); setFailed(true); return false;
      }
      setHost(next); setFailed(false);
      return true;
    } catch {
      return false;
    } finally {
      writing.current = false;
      if (request === generation.current) {
        setBusy(false);
        if (requested.current) { requested.current = false; void read(); }
      }
    }
  };

  // Only send a localized, app-owned request. Never serialize the form, QR, sender or chat draft.
  async function guide(channel?: string) {
    const node = page.current;
    if (!node || !host || !onGuidedChat || pendingGuide.current || writing.current || failed) return;
    if (node.querySelector("[data-connection-draft]") || host.channels.some(waiting)) {
      setGuideError("guideDraft");
      node.scrollIntoView?.({ block: "start" });
      return;
    }
    pendingGuide.current = true;
    setGuiding(true); setGuideError("");
    const api = window.electronAPI.mintBot;
    const name = channel && ["weixin", "qq", "feishu", "lark", "wecom", "dingtalk"].includes(channel) ? label(channel) : label("guideAny");
    const text = uiText("mintbot.connections.guidePrompt", { name });
    try {
      const view = await api.view(1);
      if (page.current !== node) return;
      const key = JSON.stringify([host.instanceId, view.generation, view.target, text]);
      const request = retry.current?.key === key ? retry.current : { key, id: crypto.randomUUID(), accepted: false };
      retry.current = request;
      if (!request.accepted) {
        const receipt = await api.send(text, request.id,
          { projectId: view.target?.projectId ?? null, sessionId: view.target?.sessionId }, [],
          { instanceId: host.instanceId, generation: view.generation, sequence: view.sequence });
        if (receipt !== "accepted") throw new Error("unconfirmed");
        request.accepted = true;
      }
      if (page.current !== node) return;
      await api.open();
      if (page.current === node) {
        window.dispatchEvent(new Event(guidedChatSent));
        onGuidedChat();
      }
    } catch {
      setGuideError("guideFailed");
      node.scrollIntoView?.({ block: "start" });
    } finally {
      pendingGuide.current = false; setGuiding(false);
    }
  }
  const [displayError,setDisplayError]=useState(false);
  const offer = onGuidedChat && !failed && host?.channels.length ? guide : undefined;
  const channels = host?.channels ?? [];
  const orderedChannels = channels.slice().sort((a, b) => connectionOrder(a.id) - connectionOrder(b.id));
  const selected = channels.find(row => row.id === selection)
    ?? channels.find(row => row.id === target?.id) ?? orderedChannels[0];
  // Once a platform is displayed, polling must not move the user to a different one.
  useEffect(() => {
    if (!selection && selected) setSelection(selected.id);
  }, [selection, selected]);
  return <div ref={page} className="grid min-w-0 gap-2">
    {offer && <div className="em-settings-note-card flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-lg)] bg-surface-alt p-3">
      <p className="min-w-0 flex-1 basis-52 text-xs text-text-secondary">{label("guideHint")}</p>
      <button type="button" className={action + " btn-accent"} disabled={busy || guiding} onClick={() => void offer()}>
        {label("guide")}
      </button>
      {guideError && <p role="alert" className="w-full text-xs text-danger">{label(guideError)}</p>}
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-3 px-3 text-xs text-text-secondary">
      <span>{label(host?.channels.length && host.channels.every(row => row.autoWake === undefined) ? "legacy" : "intro")}</span>
      <div className="flex flex-wrap items-center gap-2">
        {host?.groupDefaults && <GroupDefaults host={host} defaults={host.groupDefaults} busy={busy || guiding} write={write}
          unavailable={failed || selected?.id === "weixin" || !channels.some(row => row.id !== "weixin" && row.groupChat)} />}
        <button type="button" className={action} disabled={busy || guiding} onClick={() => void read()}>
          {uiText(failed ? "mintbot.hostWeb.retry" : "mintbot.refreshDevices")}
        </button>
      </div>
    </div>
    {failed ? <p className="px-3 text-xs" role="alert">{label("loadError")}</p>
      : !host && <p className="px-3 text-xs" role="status">{uiText("messages.loadingSystemConfiguration")}</p>}
    {host?.channels.length === 0 && <p className="px-3 text-xs" role="status">{label("empty")}</p>}
    {host && channels.length > 0 && <div hidden={failed} className={failed ? undefined : "grid min-w-0 grid-cols-[clamp(72px,25%,144px)_minmax(0,1fr)] items-start gap-3"}>
      {!failed && <nav aria-label={label("platformNavigation")} className="grid min-w-0 gap-1">
          {orderedChannels.map(row => <button type="button" key={row.id}
            aria-current={selected?.id === row.id ? "true" : undefined} aria-controls={panel + "-" + row.id}
            onClick={() => setSelection(row.id)}
            className="mibo-platform-tab flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-2 text-left text-xs text-text-secondary hover:bg-surface-hover focus-visible:bg-surface-hover aria-[current=true]:bg-surface-alt aria-[current=true]:font-semibold aria-[current=true]:text-text-primary">
            <span className={"size-1.5 shrink-0 rounded-full bg-current " + statusColors[row.status]} aria-hidden />
            <span className="min-w-0 flex-1 break-words">{channelName(row)}</span>
            <span className="sr-only">{channelStatus(row)}</span>
            {dirtyChannels[row.id] && <span className="shrink-0 text-warning" aria-label={uiText("ui.DevicePanel.unsavedChanges")}>*</span>}
          </button>)}
      </nav>}
      <div className="grid min-w-0 gap-3">
        {orderedChannels.map(row => <ChannelSettings guide={offer} defaults={host.groupDefaults}
          active={row.id === selected?.id} panelId={panel + "-" + row.id} reportDraft={reportDraft}
          target={row.id === target?.id ? target : undefined} key={host.instanceId + ":" + row.id} row={row} instanceId={host.instanceId}
          busy={busy || guiding} write={write} unavailable={failed} />)}
        {!failed && selected?.id === "qq" && !!host.groupTraffic?.length && <GroupTraffic rows={host.groupTraffic} names={selected.groupChat?.groupNames} />}
      </div>
    </div>}
    {!failed && host?.platformChatDisplay && <div className="grid gap-1 rounded-[var(--radius-lg)] bg-surface-alt p-3">
      <div className="flex items-center justify-between gap-3 text-sm"><span>{label("showPlatformChat")}</span>
        <Toggle ariaLabel={label("showPlatformChat")} checked={host.platformChatDisplay.enabled} disabled={busy || guiding} onChange={enabled=>{
          const revision=host.platformChatDisplay!.revision;
          setDisplayError(false);
          void write(async()=>{
            const next=await window.electronAPI.mintBot.saveHostConnection({instanceId:host.instanceId,id:"chat-display",revision,enabled});
            if(next.platformChatDisplay?.enabled!==enabled || next.platformChatDisplay.revision<=revision) throw new Error("unconfirmed");
            return next;
          }).then(ok=>setDisplayError(!ok));
        }}/>
      </div>
      <p className="text-xs text-text-secondary">{label("showPlatformChatHint")}</p>
      {displayError && <p role="alert" className="text-xs text-danger">{label("loadError")}</p>}
    </div>}
  </div>;
}
