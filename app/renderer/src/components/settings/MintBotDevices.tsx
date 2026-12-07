import { useEffect, useId, useState } from "react";
import type { MiBoDeviceInfo, MiBoDeviceSettingsAction, MiBoDeviceSettingsResult } from "@shared/mibo-runtime";
import { appText, uiText } from "../../lib/i18n";
import { toast } from "../ui/Toast";
import { Select } from "../Select";
import { Toggle } from "../ui/Toggle";
import { SettingsHelp } from "./SettingsHelp";

const platformNames = { darwin: "macOS", win32: "Windows", linux: "Linux" };
type DeviceConnection = Extract<MiBoDeviceSettingsResult, { connection: unknown }>;

export function MiBoPairingForm({ onDone }: { onDone(): void }) {
  const field = useId();
  const [information, setInformation] = useState("");
  const [manual, setManual] = useState(false);
  const [address, setAddress] = useState("");
  const [invite, setInvite] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = manual ? !!(address.trim() && invite.trim()) : !!information.trim();
  async function connect() {
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    try {
      const host = address.trim();
      const pairing = manual ? JSON.stringify({ url: host.includes("://") ? host : "https://" + host,
        invite: invite.trim(), fingerprint: fingerprint.trim() || undefined }) : information;
      const result = await window.electronAPI.mintBot.deviceSettings({ action: "pair", information: pairing });
      if ("status" in result && result.status === "done") onDone();
    } catch (reason) { setError(appText(String(reason))); }
    finally { setBusy(false); }
  }
  return <form className="mintbot-device-editor mintbot-pairing-form em-flat-fields" onSubmit={event => { event.preventDefault(); void connect(); }}>
    {manual ? <>
      <label htmlFor={field + "-address"}>{uiText("mintbot.pairingAddress")}</label>
      <input className="em-input" id={field + "-address"} value={address} disabled={busy} spellCheck={false} onChange={event => setAddress(event.target.value)} />
      <label htmlFor={field + "-invite"}>{uiText("mintbot.pairingInvite")}</label>
      <input className="em-input" id={field + "-invite"} value={invite} disabled={busy} autoComplete="off" onChange={event => setInvite(event.target.value)} />
      <label htmlFor={field + "-fingerprint"}>{uiText("mintbot.pairingFingerprint")}</label>
      <input className="em-input" id={field + "-fingerprint"} value={fingerprint} disabled={busy} onChange={event => setFingerprint(event.target.value)} />
    </> : <>
      <label htmlFor={field}>{uiText("mintbot.pairingInformation")}</label>
      <textarea className="em-input" id={field} rows={3} spellCheck={false} value={information} disabled={busy} onChange={event => setInformation(event.target.value)} />
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="mintbot-device-actions">
      <button type="submit" className="settings-action btn-accent" disabled={busy || !ready}>
        {uiText(busy ? "mintbot.pairingInProgress" : "mintbot.connectExisting")}
      </button>
      <button type="button" className="settings-action" disabled={busy} onClick={() => { setManual(value => !value); setError(""); }}>
        {uiText(manual ? "mintbot.pastePairing" : "mintbot.manualPairing")}
      </button>
    </div>
  </form>;
}

function LocalNetworkAccess({ lan, busy, update }: {
  lan: NonNullable<DeviceConnection["lan"]>; busy: boolean; update(action: MiBoDeviceSettingsAction): Promise<void>;
}) {
  const [address, setAddress] = useState("");
  const enabled = !!lan.host && lan.addresses.includes(lan.host);
  const chosen = lan.addresses.includes(address) ? address : lan.addresses.length === 1 ? lan.addresses[0]! : "";
  return <section className="mintbot-device-editor">
    <h3>{uiText("mintbot.lanAccess")}</h3>
    {!enabled && <p>{uiText(lan.host ? "mintbot.lanAddressChanged" : "mintbot.lanExplanation")}</p>}
    <div className="mintbot-device-actions">
      {!enabled && lan.addresses.length > 0 && <>
        <Select value={chosen} options={lan.addresses.map(value => ({ value, label: value }))} disabled={busy}
          aria-label={uiText("mintbot.lanAddress")} placeholder={uiText("mintbot.lanAddress")} onChange={setAddress} />
        <button type="button" className="settings-action" disabled={busy || !chosen}
          onClick={() => void update({ action: "set-lan", host: chosen })}>{uiText("mintbot.startLan")}</button>
      </>}
      {!enabled && !lan.addresses.length && <small>{uiText("mintbot.lanUnavailable")}</small>}
      {lan.host && <button type="button" className="settings-action" disabled={busy}
        onClick={() => void update({ action: "set-lan", host: null })}>{uiText("mintbot.stopLan")}</button>}
    </div>
  </section>;
}

export function MiBoDeviceSettings({ reachable }: { reachable: boolean }) {
  const api = window.electronAPI.mintBot;
  const [host, setHost] = useState<DeviceConnection>();
  const [roster, setRoster] = useState<{ instanceId: string; deviceId: string; devices: MiBoDeviceInfo[] }>();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState<MiBoDeviceSettingsAction["action"]>();
  const [error, setError] = useState("");
  const busy = !!pending;
  const connection = host?.connection;
  const local = host?.localProjects;
  const devices = roster && roster.instanceId === local?.instanceId && roster.deviceId === local.deviceId ? roster.devices : [];
  const manage = reachable && devices.some(row => row.currentClient && row.access?.manage);
  const unclaimed = reachable && devices.some(row => row.currentClient && row.access) && !devices.some(row => row.access?.manage);

  useEffect(() => api.onDevicesChanged?.(() => setRevision(value => value + 1)), [api]);
  useEffect(() => {
    let active = true;
    void api.deviceSettings({ action: "connection" }).then(async info => {
      if (!active || !("connection" in info)) return;
      setHost(info);
      const { localProjects } = info;
      if (!reachable || info.connection.state === "offline" || !localProjects) return;
      const { instanceId, deviceId } = localProjects;
      const rows = await api.devices();
      if (active) setRoster(rows.some(row => row.currentClient && row.id === deviceId) ? { instanceId, deviceId, devices: rows } : undefined);
    }).catch(reason => { if (active) setError(appText(String(reason))); });
    return () => { active = false; };
  }, [api, reachable, revision]);

  async function update(action: MiBoDeviceSettingsAction) {
    if (busy) return;
    setPending(action.action);
    setError("");
    try {
      const result = await api.deviceSettings(action);
      if ("status" in result && result.status === "done" && action.action === "invite") toast(uiText("mintbot.inviteCopied"));
    } catch (reason) { setError(appText(String(reason))); }
    finally { setPending(undefined); setRevision(value => value + 1); }
  }

  async function copyClaim() {
    if (!local) return;
    await navigator.clipboard.writeText(JSON.stringify({ instanceId: local.instanceId, deviceId: local.deviceId }));
    toast(uiText("mintbot.deviceClaimCopied"));
  }

  return <div className="mintbot-device-settings">
    <section className="mintbot-device-editor">
      <div className="mintbot-device-actions mintbot-device-header">
        <div>
          <h3>{uiText("mintbot.currentConnection")}</h3>
          {connection?.address && <small className="mintbot-device-address">{connection.address}</small>}
          <p role="status">{uiText(connection?.paused ? "mintbot.connectionPaused" : reachable ? "mintbot.deviceOnline" : "mintbot.deviceOffline")}</p>
        </div>
        {connection?.mode && <button type="button" className="settings-action" disabled={busy}
          onClick={() => void update({ action: "set-paused", paused: reachable && !connection.paused })}>
          {uiText(reachable && !connection.paused ? "mintbot.pauseConnection" : "mintbot.startConnection")}
        </button>}
      </div>
      {host?.lan && !connection?.paused && connection?.access?.manage !== false &&
        <LocalNetworkAccess lan={host.lan} busy={busy} update={update} />}
      {pending === "set-lan" && <p role="status">{uiText("mintbot.updatingLan")}</p>}
    </section>
    {error && <p role="alert">{error}</p>}
    <section className="mintbot-device-editor">
      <div className="mintbot-device-actions mintbot-device-header">
        <h3 className="me-auto">{uiText("mintbot.deviceList")}</h3>
        {manage && host?.canInvite && <>
          <button type="button" className="settings-action" disabled={busy}
            onClick={() => void update({ action: "invite" })}>{uiText("mintbot.addDevice")}</button>
          <SettingsHelp label={uiText("mintbot.pairingHelpLabel")}>
            <p>{uiText("mintbot.pairingHelp")}</p>
          </SettingsHelp>
        </>}
      </div>
      {unclaimed && <div className="mintbot-device-editor">
        <p>{uiText("mintbot.deviceOwnerMissing")}</p>
        <div className="mintbot-device-actions">
          <button type="button" className="settings-action" disabled={!local}
            onClick={() => void copyClaim().catch(reason => setError(appText(String(reason))))}>{uiText("mintbot.copyDeviceClaim")}</button>
          <button type="button" className="settings-action" onClick={() => setRevision(value => value + 1)}>{uiText("mintbot.refreshDevices")}</button>
        </div>
      </div>}
      {manage && host && !host.canInvite && !host.lan && <p role="status">{uiText("mintbot.inviteNeedsReachableHost")}</p>}
      {!reachable && <p>{uiText("mintbot.resumeToRefreshDevices")}</p>}
      <ul className="mintbot-device-list">{devices.map(device => <li key={device.id}>
        <span>{device.label}{device.platform && ` · ${platformNames[device.platform]}`}{device.currentClient && ` · ${uiText("mintbot.currentClient")}`}</span>
        {reachable && <small data-online={device.online}>{uiText(device.online ? "mintbot.deviceOnline" : "mintbot.deviceOffline")}</small>}
        {device.currentClient && <button type="button" className="settings-action" disabled={busy}
          onClick={() => void update({ action: "disconnect", deviceId: device.id })}>{uiText("mintbot.disconnectDevice")}</button>}
      </li>)}</ul>
    </section>
    <div className="mintbot-device-actions mintbot-device-header">
      <div>
        <h3>{uiText("mintbot.manageLocalProjects")}</h3>
        <small>{uiText("mintbot.manageLocalProjectsDetail")}</small>
      </div>
      <Toggle ariaLabel={uiText("mintbot.manageLocalProjects")} checked={!!local?.enabled} disabled={busy || !local}
        onChange={enabled => { if (local) void update({ action: "manage-projects", instanceId: local.instanceId, deviceId: local.deviceId, enabled }); }} />
    </div>
  </div>;
}
